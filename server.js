
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const http = require("http");
const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");

const authMiddleware = require("./middleware/authMiddleware");
const { User, ChatMessage, Notification } = require("./models");
const cloudinary = require("./config/cloudinary");
const sequelize = require("./config/database");
const indexRoute = require("./routes/indexRoute");
const orderRoutes = require("./routes/orderRoutes");

const notificationRoutes = require("./routes/notificationRoutes");

const app = express();
const PORT = process.env.PORT || 5001;
const HOST = "0.0.0.0";

// =========================================================
// 1. SECURITY & CORS
// =========================================================

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5174",
  "http://127.0.0.1:5175",
  "http://127.0.0.1:3000",
  "https://sole-slay-frontend.vercel.app",
  ...(process.env.FRONTEND_URL || "").split(","),
].map((url) => url.trim().replace(/\/+$/, "")).filter(Boolean);

const isAllowedOrigin = (origin) =>
  !origin || allowedOrigins.includes(origin);

const checkOrigin = (origin, callback) => {
  if (isAllowedOrigin(origin)) return callback(null, true);

  console.warn("CORS blocked:", origin);
  callback(new Error("CORS origin denied"));
};

app.use(
  cors({
    origin: checkOrigin,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// =========================================================
// 2. HEALTH CHECKS
// =========================================================

app.get("/", (req, res) => {
  res.send("Sole Slay API is running");
});

app.get("/api/test", (req, res) => {
  res.json({ message: "Sole Slay Express is working" });
});

app.get("/api/cloudinary-test", async (req, res) => {
  try {
    const result = await cloudinary.api.ping();
    res.json({ message: "Cloudinary connected successfully", result });
  } catch (error) {
    console.error("CLOUDINARY ERROR:", error.message);
    res.status(500).json({ message: "Cloudinary connection failed" });
  }
});

// =========================================================
// 3. ADMIN CHAT CUSTOMER LIST
// =========================================================

app.get("/api/chat/customers", authMiddleware, async (req, res) => {
  try {
    const admin = await User.findByPk(req.user?.id);

    if (!admin || admin.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const users = await User.findAll({
      where: { role: "user" },
      attributes: ["id", "name", "email", "mobile"],
      order: [["id", "DESC"]],
    });

    const latestIds = await ChatMessage.findAll({
      attributes: [[sequelize.fn("MAX", sequelize.col("id")), "latestId"]],
      group: ["userId"],
      raw: true,
    });

    const ids = latestIds.map((item) => item.latestId);

    const latestMessages = ids.length
      ? await ChatMessage.findAll({ where: { id: ids } })
      : [];

    const messageMap = new Map(
      latestMessages.map((msg) => [String(msg.userId), msg])
    );

    res.json(
      users.map((user) => {
        const latest = messageMap.get(String(user.id));

        return {
          userId: String(user.id),
          userName: user.name,
          email: user.email,
          mobile: user.mobile,
          lastMessage: latest?.message || "",
          lastMessageAt: latest?.createdAt || null,
          hasMessages: Boolean(latest),
        };
      })
    );
  } catch (error) {
    console.error("CUSTOMER LIST ERROR:", error.message);
    res.status(500).json({ message: "Unable to load customers" });
  }
});

// =========================================================
// 4. EXISTING API ROUTES
// =========================================================
app.use("/api/notifications", notificationRoutes);

app.use("/api", indexRoute);
app.use("/orders", orderRoutes);

app.use((req, res) => {
  res.status(404).json({ message: "API route not found" });
});

// =========================================================
// 5. GLOBAL ERROR HANDLING
// =========================================================

app.use((err, req, res, next) => {
  console.error("SERVER ERROR:", err.message);

  if (res.headersSent) return next(err);

  if (err.message?.includes("CORS")) {
    return res.status(403).json({ message: "Access denied" });
  }

  if (err.type === "entity.too.large" || err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ message: "Payload or file too large" });
  }

  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON request" });
  }

  const status = err.status || err.statusCode;

  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ message: "Invalid request" });
  }

  res.status(500).json({ message: "An internal server error occurred" });
});

// =========================================================
// 6. SOCKET.IO CONFIGURATION
// =========================================================

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: checkOrigin,
    methods: ["GET", "POST"],
    credentials: true,
  },
  allowRequest: (req, callback) => {
    callback(null, isAllowedOrigin(req.headers.origin));
  },
  maxHttpBufferSize: 100000,
  pingInterval: 25000,
  pingTimeout: 20000,
});

//Share Socket.IO with controllers and routes.
app.set("io", io);

// =========================================================
// 7. SOCKET AUTHENTICATION
// =========================================================

io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (typeof token !== "string" || !token.trim()) {
      return next(new Error("Authentication required"));
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    if (!decoded?.id) return next(new Error("Invalid token"));

    const user = await User.findByPk(decoded.id);

    if (!user || !["user", "admin"].includes(user.role)) {
      return next(new Error("Unauthorized user"));
    }

    socket.data.user = {
      id: user.id,
      name: user.name,
      role: user.role,
    };

    socket.data.expiresAt = decoded.exp ? decoded.exp * 1000 : null;
    next();
  } catch (error) {
    console.error("SOCKET AUTH ERROR:", error.message);
    next(new Error("Invalid or expired token. Please log in again."));
  }
});

// =========================================================
// 8. CHAT HELPERS
// =========================================================

const validMessage = (message) =>
  typeof message === "string" &&
  message.trim().length > 0 &&
  message.trim().length <= 2000;

const validUserId = (id) => Number.isSafeInteger(id) && id > 0;

const getHistory = (userId) =>
  ChatMessage.findAll({
    where: { userId },
    order: [["createdAt", "ASC"], ["id", "ASC"]],
  });

const respond = (socket, ack, success, message, extra = {}) => {
  const response = { success, message, ...extra };

  if (typeof ack === "function") ack(response);
  else if (!success) socket.emit("chat:error", response);
};

const rateLimits = new Map();

const isRateLimited = (userId) => {
  const now = Date.now();
  const times = (rateLimits.get(userId) || [])
    .filter((time) => now - time < 10000);

  if (times.length >= 10) return true;

  rateLimits.set(userId, [...times, now]);
  return false;
};

setInterval(() => {
  for (const [id, times] of rateLimits) {
    if (Date.now() - times[times.length - 1] >= 10000) {
      rateLimits.delete(id);
    }
  }
}, 60000).unref();

// =========================================================
// 9. SOCKET CHAT EVENTS
// =========================================================

io.on("connection", (socket) => {
  const user = socket.data.user;
  const room = `user:${user.id}`;

  console.log("Chat connected:", user.id, user.role);

  socket.join(user.role === "admin" ? "admins" : room);

  let expiryTimer;

  const checkExpiry = () => {
    if (!socket.data.expiresAt) return;

    const remaining = socket.data.expiresAt - Date.now();

    if (remaining <= 0) {
      socket.emit("chat:error", { message: "Session expired. Please log in again." });
      return socket.disconnect(true);
    }

    expiryTimer = setTimeout(checkExpiry, Math.min(remaining, 2147483647));
  };

  checkExpiry();

  // Customer history / admin room.
  socket.on("chat:join", async (ack) => {
    try {
      if (user.role === "user") {
        socket.emit("chat:history", await getHistory(user.id));
      }

      respond(socket, ack, true, "Chat joined");
    } catch (error) {
      console.error("CHAT HISTORY ERROR:", error.message);
      respond(socket, ack, false, "Unable to load chat history");
    }
  });

  
// Customer sends message.
socket.on("chat:userMessage", async (data, ack) => {
  try {
    // Validate customer role.
    if (user.role !== "user") {
      return respond(socket, ack, false, "Access denied");
    }

    // Validate message.
    if (!validMessage(data?.message)) {
      return respond(
        socket,
        ack,
        false,
        "Message must contain 1–2000 characters"
      );
    }

    // Prevent message spam.
    if (isRateLimited(user.id)) {
      return respond(
        socket,
        ack,
        false,
        "Too many messages. Please wait"
      );
    }

    const message = data.message.trim();

    // Save message and notification in one transaction.
    const { saved, notification } = await sequelize.transaction(
      async (transaction) => {
        const saved = await ChatMessage.create(
          {
            userId: user.id,
            userName: user.name,
            sender: "user",
            message,
          },
          { transaction }
        );

        // Create admin chat notification.
        const notification = await Notification.create(
          {
            type: "chat",
            orderId: null,
            userId: user.id,
            chatMessageId: saved.id,
            title: "New Customer Message",
            message: `${user.name}: ${message}`,
            isRead: false,
          },
          { transaction }
        );

        return { saved, notification };
      }
    );

    // Preserve existing real-time chat functionality.
    io.to("admins").emit("chat:newUserMessage", saved);
    io.to(room).emit("chat:receiveMessage", saved);

    // Send real-time notification to admins.
    io.to("admins").emit(
      "chat:notification",
      notification.toJSON()
    );

    // Confirm successful message delivery.
    respond(socket, ack, true, "Message sent", {
      messageId: saved.id,
    });
  } catch (error) {
    console.error("USER MESSAGE ERROR:", error.message);

    respond(socket, ack, false, "Unable to send message");
  }
});

  
  // Admin loads customer conversation.
  socket.on("chat:loadUser", async (data, ack) => {
    try {
      if (user.role !== "admin") {
        return respond(socket, ack, false, "Access denied");
      }

      const userId = Number(data?.userId);

      if (!validUserId(userId)) {
        return respond(socket, ack, false, "Invalid customer ID");
      }

      const customer = await User.findByPk(userId);

      if (!customer || customer.role !== "user") {
        return respond(socket, ack, false, "Customer not found");
      }

      socket.emit("chat:userHistory", {
        userId: String(userId),
        messages: await getHistory(userId),
      });

      respond(socket, ack, true, "Conversation loaded");
    } catch (error) {
      console.error("ADMIN HISTORY ERROR:", error.message);
      respond(socket, ack, false, "Unable to load conversation");
    }
  });

  // Admin sends reply.
  socket.on("chat:adminMessage", async (data, ack) => {
    try {
      if (user.role !== "admin") {
        return respond(socket, ack, false, "Access denied");
      }

      const userId = Number(data?.userId);

      if (!validUserId(userId) || !validMessage(data?.message)) {
        return respond(socket, ack, false, "Invalid customer or message");
      }

      if (isRateLimited(user.id)) {
        return respond(socket, ack, false, "Too many messages. Please wait");
      }

      const customer = await User.findByPk(userId);

      if (!customer || customer.role !== "user") {
        return respond(socket, ack, false, "Customer not found");
      }

      const saved = await ChatMessage.create({
        userId: customer.id,
        userName: "Admin",
        sender: "admin",
        message: data.message.trim(),
      });

      io.to(`user:${customer.id}`).emit("chat:receiveMessage", saved);
      io.to("admins").emit("chat:adminReply", saved);

      respond(socket, ack, true, "Reply sent", { messageId: saved.id });
    } catch (error) {
      console.error("ADMIN MESSAGE ERROR:", error.message);
      respond(socket, ack, false, "Unable to send reply");
    }
  });

  socket.on("error", (error) => {
    console.error("SOCKET ERROR:", error.message);
  });

  socket.on("disconnect", (reason) => {
    clearTimeout(expiryTimer);
    console.log("Chat disconnected:", user.id, reason);
  });
});

io.engine.on("connection_error", (error) => {
  console.error("SOCKET CONNECTION ERROR:", error.message);
});

// =========================================================
// 10. DATABASE & SERVER INITIALIZATION
// =========================================================

const startServer = async () => {
  try {
    if (!process.env.JWT_SECRET) {
      throw new Error("JWT_SECRET is missing");
    }

    await sequelize.authenticate();
    console.log("MySQL connected successfully");

    await sequelize.sync();
    console.log("Database synced successfully");

    server.listen(PORT, HOST, () => {
      console.log(`Sole Slay API running at http://${HOST}:${PORT}`);
      console.log("Socket.IO server is ready");
    });
  } catch (error) {
    console.error("SERVER STARTUP FAILED:", error.message);
    process.exit(1);
  }
};

server.on("error", (error) => {
  console.error("HTTP SERVER ERROR:", error.message);
  process.exit(1);
});

startServer();
