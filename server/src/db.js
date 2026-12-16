import mysql from "mysql2/promise";
import { config } from "./config.js";

// One pool. Every query in this app uses pool.execute / conn.execute (prepared statements),
// so user input is never glued into SQL text.
export const pool = mysql.createPool({
  host: config.DB_HOST,
  port: config.DB_PORT,
  user: config.DB_USER,
  password: config.DB_PASSWORD,
  database: config.DB_NAME,
  charset: "utf8mb4",
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 100,
  connectTimeout: 10000,
  multipleStatements: false, // blocks "stacked query" injection
  dateStrings: true,
  decimalNumbers: true,
  ssl: config.DB_SSL === "true" ? { rejectUnauthorized: true, minVersion: "TLSv1.2" } : undefined,
});
