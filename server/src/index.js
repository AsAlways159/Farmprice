import { config } from "./config.js";
import { pool } from "./db.js";
import { app } from "./app.js";

try {
  await pool.query("SELECT 1"); // fail fast if the database is not reachable
} catch (e) {
  console.error("Can not connect to the database:", e.code || "unknown error", "- check the DB_* values in your .env");
  process.exit(1);
}
setInterval(() => pool.execute("DELETE FROM AUTH_SESSION WHERE SES_EXPIRES <= NOW()").catch(() => {}), 60 * 60 * 1000).unref();

const server = app.listen(config.PORT, config.HOST, () => console.log(`FarmPrice running on ${config.HOST}:${config.PORT} (${config.NODE_ENV})`));
const stop = () => server.close(() => pool.end().then(() => process.exit(0)));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
