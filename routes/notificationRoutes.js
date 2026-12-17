
const express = require("express");
const router = express.Router();

const { Notification, User } = require("../models");
const authMiddleware = require("../middleware/authMiddleware");
const adminMiddleware = require("../middleware/adminMiddleware");

// Protect all notification routes.
router.use(authMiddleware, adminMiddleware);

// Verify current admin role from the database.
router.use(async (req, res, next) => {
  try {
    const user = await User.findByPk(req.user.id);

    if (!user || user.role !== "admin") {
      return res.status(403).json({
        message: "Admin access required",
      });
    }

    next();
  } catch (error) {
    console.error("NOTIFICATION AUTH ERROR:", error);

    res.status(500).json({
      message: "Unable to verify administrator",
    });
  }
});

// GET: Notification history and unread count.
router.get("/", async (req, res) => {
  try {
    const [notifications, unreadCount] = await Promise.all([
      Notification.findAll({
        order: [["id", "DESC"]],
        limit: 100,
      }),

      Notification.count({
        where: { isRead: false },
      }),
    ]);

    res.status(200).json({
      notifications,
      unreadCount,
    });
  } catch (error) {
    console.error("GET NOTIFICATIONS ERROR:", error);

    res.status(500).json({
      message: "Unable to load notifications",
    });
  }
});

// PATCH: Mark all notifications as read.
router.patch("/read-all", async (req, res) => {
  try {
    await Notification.update(
      { isRead: true },
      { where: { isRead: false } }
    );

    const io = req.app.get("io");

    io?.to("admins").emit("notification:updated");

    res.status(200).json({
      success: true,
      message: "All notifications marked as read",
    });
  } catch (error) {
    console.error("MARK ALL NOTIFICATIONS ERROR:", error);

    res.status(500).json({
      message: "Unable to update notifications",
    });
  }
});

// PATCH: Mark an individual notification as read.
router.patch("/:id/read", async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        message: "Invalid notification ID",
      });
    }

    const notification = await Notification.findByPk(id);

    if (!notification) {
      return res.status(404).json({
        message: "Notification not found",
      });
    }

    await notification.update({
      isRead: true,
    });

    const io = req.app.get("io");

    io?.to("admins").emit("notification:updated");

    res.status(200).json({
      success: true,
      message: "Notification marked as read",
    });
  } catch (error) {
    console.error("MARK NOTIFICATION ERROR:", error);

    res.status(500).json({
      message: "Unable to update notification",
    });
  }
});

module.exports = router;
