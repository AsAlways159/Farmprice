import express from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { api } from "./routes.js";
import { HttpError } from "./errors.js";

export const app = express();
app.disable("x-powered-by"); // do not advertise "Express"
app.set("trust proxy", config.TRUST_PROXY); // 0 = no proxy. Set 1 if you run behind nginx/Cloudflare/Vercel.

/* ---------- security headers ---------- */
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        fontSrc: ["'self'", "data:"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(config.cookieSecure ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    referrerPolicy: { policy: "no-referrer" },
    strictTransportSecurity: config.cookieSecure ? { maxAge: 63072000, includeSubDomains: true, preload: false } : false,
  })
);
app.use((_req, res, next) => {
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  next();
});

/* ---------- API ---------- */
app.use(cookieParser());
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  // CSRF defence, on top of SameSite=Strict cookies: changes must come from our own site, as JSON.
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.get("origin");
    if (origin && origin !== config.APP_ORIGIN) return next(new HttpError(403, "Request blocked."));
    if (!req.is("application/json")) return next(new HttpError(415, "Send JSON."));
  }
  next();
});
app.use("/api", express.json({ limit: "10kb", strict: true }));
app.use("/api", api);
app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found.")));

/* ---------- the website (only the built files in client/dist are public) ---------- */
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../client/dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { dotfiles: "ignore", index: false, maxAge: "1h", setHeaders: (res, p) => { if (p.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable"); } }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

/* ---------- errors: never show stack traces or SQL to the user ---------- */
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.fields ? { fields: err.fields } : {}) });
  if (err?.type === "entity.parse.failed" || err?.type === "entity.too.large") return res.status(err.status === 413 ? 413 : 400).json({ error: "Bad request." });
  console.error("Server error:", err?.code || err?.name || "unknown", config.isProd ? "" : err?.message);
  res.status(500).json({ error: "Something went wrong. Please try again." });
});
