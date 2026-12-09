require("dotenv").config();
require("./models");

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const http = require("http");
const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const authMiddleware = require("./middleware/authMiddleware");
const {User, ChatMessage} = require("./models");

const cloudinary = require("./config/cloudinary");
const sequelize = require("./config/database");

const indexRoute = require("./routes/indexRoute");
const orderRoutes = require("./routes/orderRoutes");

const app = express();

// =========================================================
// 1. HTTP SECURITY HEADERS (Helmet)
// =========================================================
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" } // Permits Cloudinary & static asset delivery
  })
);

// =========================================================
// 2. CORS RESTRICTIONS
// =========================================================
const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5174",
  "http://127.0.0.1:5175",
  process.env.FRONTEND_URL
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, internal tests)
      if (!origin) return callback(null, true);

      const isAllowedLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      const isAllowedDomain =
        origin.endsWith(".vercel.app") ||
        origin.endsWith(".onrender.com") ||
        origin.endsWith(".netlify.app");

      if (
        isAllowedLocal ||
        isAllowedDomain ||
        allowedOrigins.includes(origin) ||
        process.env.NODE_ENV !== "production"
      ) {
        return callback(null, true);
      } else {
        return callback(new Error("CORS policy violation: Access denied from this origin."));
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
  })
);

// =========================================================
// 3. REQUEST BODY LIMITS (Anti-DoS)
// =========================================================
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// =========================================================
// 4. HEALTH CHECKS
// =========================================================
app.get("/api/test", (req, res) => {
  res.json({
    message: "Sole Slay Express is working"
  });
});

app.get("/api/cloudinary-test", async (req, res) => {
  try {
    const result = await cloudinary.api.ping();
    res.json({
      message: "Cloudinary connected successfully",
      result: result
    });
  } catch (error) {
    console.error("CLOUDINARY ERROR:", error);
    res.status(500).json({
      message: "Cloudinary connection failed"
    });
  }
});

// =========================================================
// 5. API ROUTES
// =========================================================
app.use("/api", indexRoute);
app.use("/orders", orderRoutes); // backward-compatibility alias

app.get("/", (req, res) => {
  res.send("Sole Slay API is running");
});

// =========================================================
// 6. SOCKET.IO SETUP

app.get("/api/chat/customers", authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const users = await User.findAll({
      where: { role: "user" },
      attributes: ["id", "name", "email", "mobile"],
      order: [["id", "DESC"]],
    });

    const allMessages = await ChatMessage.findAll({
      order: [["createdAt", "DESC"]],
    });

    const latestMessages = {};

    allMessages.forEach((msg) => {
      if (!latestMessages[msg.userId]) {
        latestMessages[msg.userId] = msg;
      }
    });

    res.json(
      users.map((user) => {
        const latest = latestMessages[user.id];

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
    console.error("CUSTOMER LIST ERROR:", error);
    res.status(500).json({ message: "Unable to load customers" });
  }
});

// =========================================================
// 6. GLOBAL ERROR HANDLING MIDDLEWARE (Leak Prevention)
// =========================================================
app.use((err, req, res, next) => {
  console.error("GLOBAL SERVER ERROR:", err);

  if (err.message && err.message.includes("CORS")) {
    return res.status(403).json({
      message: err.message
    });
  }

  if (err.type === "entity.too.large") {
    return res.status(413).json({
      message: "Payload too large. Maximum body size is 1MB."
    });
  }

  return res.status(500).json({
    message: "An internal server error occurred"
  });
});

// ==================================*======================
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      if (
        !origin ||
        allowedOrigins.includes(origin)  
      ) {
        return callback(null, true);
      }

      if (origin === process.env.FRONTEND_URL) {
        return callback(null, true);
      }

      callback(new Error("Socket CORS blocked"));
    },
    methods: ["GET", "POST"],
    credentials: true,
  },
});

// Authenticate every socket using the existing JWT.
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("Authentication required"));
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findByPk(decoded.id);

    if (!user) {
      return next(new Error("User not found"));
    }

    socket.data.user = {
      id: user.id,
      name: user.name,
      role: user.role,
    };

    next();
  } catch (error) {
    next(new Error("Invalid or expired token"));
  }
});

io.on("connection", (socket) => {
  const currentUser = socket.data.user;

  socket.on("chat:join", async () => {
    if (currentUser.role === "admin") {
      socket.join("admins");
      return;
    }

    socket.join(`user:${currentUser.id}`);

    const history = await ChatMessage.findAll({
      where: { userId: currentUser.id },
      order: [["createdAt", "ASC"]],
    });

    socket.emit("chat:history", history);
  });

  socket.on("chat:userMessage", async (data) => {
    if (currentUser.role !== "user" || !data.message?.trim()) return;

    const saved = await ChatMessage.create({
      userId: currentUser.id,
      userName: currentUser.name,
      sender: "user",
      message: data.message.trim(),
    });

    io.to("admins").emit("chat:newUserMessage", saved);
    io.to(`user:${currentUser.id}`).emit("chat:receiveMessage", saved);
  });

  socket.on("chat:loadUser", async ({ userId }) => {
    if (currentUser.role !== "admin" || !userId) return;

    const history = await ChatMessage.findAll({
      where: { userId: Number(userId) },
      order: [["createdAt", "ASC"]],
    });

    socket.emit("chat:userHistory", {
      userId: String(userId),
      messages: history,
    });
  });

  socket.on("chat:adminMessage", async (data) => {
    if (currentUser.role !== "admin") return;

    const { userId, message } = data;

    if (!userId || !message?.trim()) return;

    const customer = await User.findByPk(userId);

    if (!customer || customer.role !== "user") return;

    const saved = await ChatMessage.create({
      userId: customer.id,
      userName: "Admin",
      sender: "admin",
      message: message.trim(),
    });

    io.to(`user:${customer.id}`).emit("chat:receiveMessage", saved);
    io.to("admins").emit("chat:adminReply", saved);
  });
});

// 7. DATABASE & SERVER INITIALIZATION
// =========================================================
sequelize.authenticate()
  .then(() => {
    console.log("MySQL connected successfully");
    return sequelize.sync();
  })
  .then(() => {
    console.log("Database synced successfully");
  })
  .catch((error) => {
    console.error("Database connection failed:", error.message);
  });

const PORT = process.env.PORT || 5000;
const HOST = "0.0.0.0";

server.listen(PORT, HOST, () => {
  console.log(`Sole Slay API running at http://${HOST}:${PORT}`);
});