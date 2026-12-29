
const { DataTypes } = require("sequelize");
const sequelize = require("../config/database");

const Notification = sequelize.define(
  "Notification",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },

    orderId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      unique: true,
    },

     type: {
      type: DataTypes.ENUM("order", "chat"),
      allowNull: false,
      defaultValue: "order",
    },

    userId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    chatMessageId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      unique: "uq_notification_chat_message",
    },

    title: {
      type: DataTypes.STRING,
      allowNull: false,
    },

    message: {
      type: DataTypes.TEXT,
      allowNull: false,
    },

    isRead: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    tableName: "notifications",
    timestamps: true,
    indexes: [{ fields: ["isRead"] }],
  }
);

module.exports = Notification;
