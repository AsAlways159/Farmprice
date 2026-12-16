import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  // Debug is OFF unless you deliberately set NODE_ENV=development
  NODE_ENV: z.enum(["development", "production", "test"]).default("production"),
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_ORIGIN: z.string().url(), // the public address of your site, no trailing slash
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  SESSION_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  DB_HOST: z.string().min(1).default("127.0.0.1"),
  DB_PORT: z.coerce.number().int().default(3306),
  DB_USER: z.string().min(1),
  DB_PASSWORD: z.string().min(16, "must be at least 16 characters"),
  DB_NAME: z.string().min(1),
  DB_SSL: z.enum(["true", "false"]).default("false"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Print only the NAMES of the bad variables. Never print their values.
  console.error("Invalid environment variables:");
  for (const issue of parsed.error.issues) console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
  process.exit(1);
}

const env = parsed.data;
const isHttps = env.APP_ORIGIN.startsWith("https://");
const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.APP_ORIGIN);
if (env.NODE_ENV === "production" && !isHttps && !isLocal) {
  console.error("In production, APP_ORIGIN must start with https://");
  process.exit(1);
}
if (env.APP_ORIGIN.endsWith("/")) {
  console.error("APP_ORIGIN must not end with a slash");
  process.exit(1);
}

export const config = Object.freeze({
  ...env,
  isProd: env.NODE_ENV === "production",
  cookieSecure: isHttps,
});
