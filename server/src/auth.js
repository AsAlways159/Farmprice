import argon2 from "argon2";
import crypto from "node:crypto";
import { pool } from "./db.js";
import { config } from "./config.js";
import { HttpError } from "./errors.js";

// Argon2id is the current best-practice password hash. Each hash has its own random salt.
const ARGON = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 };
export const hashPassword = (pw) => argon2.hash(pw, ARGON);
// A fake hash so "unknown phone" takes the same time as "wrong password".
const DUMMY_HASH = await argon2.hash(crypto.randomBytes(16).toString("hex"), ARGON);

export async function verifyPassword(storedHash, pw) {
  try {
    return await argon2.verify(storedHash ?? DUMMY_HASH, pw);
  } catch {
    return false;
  }
}
export const needsRehash = (h) => argon2.needsRehash(h, ARGON);

const COOKIE = config.cookieSecure ? "__Host-fp_session" : "fp_session";
const sha256 = (s) => crypto.createHash("sha256").update(s).digest();

export async function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  // Only a hash of the token is stored, so a database leak does not leak live sessions.
  await pool.execute(
    "INSERT INTO AUTH_SESSION (SES_ID, USR_ID, SES_CREATED, SES_EXPIRES) VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL ? DAY))",
    [sha256(token), userId, config.SESSION_DAYS]
  );
  res.cookie(COOKIE, token, {
    httpOnly: true, // JavaScript on the page can not read it
    secure: config.cookieSecure,
    sameSite: "strict", // the browser will not send it from other sites
    path: "/",
    maxAge: config.SESSION_DAYS * 86400000,
  });
}

export async function endSession(req, res) {
  const token = req.cookies?.[COOKIE];
  if (typeof token === "string" && token.length < 100) {
    await pool.execute("DELETE FROM AUTH_SESSION WHERE SES_ID = ?", [sha256(token)]);
  }
  res.clearCookie(COOKIE, { httpOnly: true, secure: config.cookieSecure, sameSite: "strict", path: "/" });
}

export async function requireAuth(req, _res, next) {
  const token = req.cookies?.[COOKIE];
  if (typeof token !== "string" || token.length > 100) throw new HttpError(401, "Please log in.");
  const [rows] = await pool.execute(
    `SELECT u.USR_ID, u.USR_FNAME, u.USR_LNAME, u.USR_PHONE, u.USR_ROLE, u.USR_BUSINESS, u.USR_LANGUAGE, u.USR_VERIFIED
     FROM AUTH_SESSION s JOIN USER_ACCOUNT u ON u.USR_ID = s.USR_ID
     WHERE s.SES_ID = ? AND s.SES_EXPIRES > NOW()`,
    [sha256(token)]
  );
  if (rows.length !== 1) throw new HttpError(401, "Please log in.");
  const u = rows[0];
  req.user = { id: u.USR_ID, firstName: u.USR_FNAME, lastName: u.USR_LNAME, phone: u.USR_PHONE, role: u.USR_ROLE, business: u.USR_BUSINESS, language: u.USR_LANGUAGE, verified: u.USR_VERIFIED === "Y" };
  next();
}

export const requireRole = (...roles) => (req, _res, next) => {
  if (!roles.includes(req.user.role)) throw new HttpError(403, "You are not allowed to do that.");
  next();
};

export const publicUser = (u) => ({ id: u.id, firstName: u.firstName, lastName: u.lastName, phone: u.phone, role: u.role, business: u.business, language: u.language, verified: u.verified });
