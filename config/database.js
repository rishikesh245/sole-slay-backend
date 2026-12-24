const { Sequelize } = require("sequelize");

const useSSL = process.env.DB_SSL === "true";

const sequelize = new Sequelize(
  process.env.DB_NAME,
  process.env.DB_USER,
  process.env.DB_PASSWORD,
  {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    dialect: "mysql",
    logging: false,

    pool: {
      max: 10,
      min: 2,
      acquire: 30000,
      idle: 10000,
    },

    dialectOptions: useSSL
      ? {
          ssl: {
            rejectUnauthorized: true,
          },
        }
      : {},
  }
);

module.exports = sequelize;