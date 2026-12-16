import { Router } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { pool } from "./db.js";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import { hashPassword, verifyPassword, needsRehash, startSession, endSession, requireAuth, requireRole, publicUser } from "./auth.js";
import { parse, idParam, registerSchema, loginSchema, postSchema, offerSchema, acceptSchema, ratingSchema } from "./validators.js";

export const api = Router();

/* ---------------- rate limits ---------------- */
const tooMany = (what) => (_req, res) => res.status(429).json({ error: `Too many ${what}. Please wait a few minutes and try again.` });
const base = { standardHeaders: "draft-8", legacyHeaders: false };

// Everything under /api: 300 requests per 15 minutes per IP
api.use(rateLimit({ ...base, windowMs: 15 * 60 * 1000, limit: 300, handler: tooMany("requests") }));
// Sign-up: 10 successful sign-ups per hour per IP (typos and errors do not count against a real person)
const registerLimiter = rateLimit({ ...base, windowMs: 60 * 60 * 1000, limit: 10, skipFailedRequests: true, handler: tooMany("sign-ups") });
// Login: 10 wrong tries per 15 min per IP + number, AND 10 wrong tries per number from anywhere
const loginByIp = rateLimit({ ...base, windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.body?.phone ?? "").slice(0, 20)}`, handler: tooMany("login tries") });
const loginByPhone = rateLimit({ ...base, windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, keyGenerator: (req) => `phone|${String(req.body?.phone ?? "").slice(0, 20)}`, handler: tooMany("login tries") });
// Writes: 120 per 15 minutes per IP (a barangay hall or internet cafe may share one IP)
const writeLimiter = rateLimit({ ...base, windowMs: 15 * 60 * 1000, limit: 120, skip: (req) => req.method === "GET", handler: tooMany("changes") });

/* ---------------- auth ---------------- */
api.post("/auth/register", registerLimiter, async (req, res) => {
  const d = parse(registerSchema, req.body);
  if (d.role === "B" && !d.business) throw new HttpError(400, "Please fix the highlighted fields.", { business: "Business name is required for buyers" });
  const hash = await hashPassword(d.password);
  const conn = await pool.getConnection();
  let userId;
  try {
    await conn.beginTransaction();
    const [found] = await conn.execute("SELECT LOC_ID FROM LOCATION WHERE LOC_BARANGAY = ? AND LOC_TOWN = ? AND LOC_PROVINCE = ?", [d.barangay, d.town, d.province]);
    let locId = found[0]?.LOC_ID;
    if (!locId) {
      const [r] = await conn.execute("INSERT INTO LOCATION (LOC_BARANGAY, LOC_TOWN, LOC_PROVINCE) VALUES (?, ?, ?)", [d.barangay, d.town, d.province]);
      locId = r.insertId;
    }
    const [r2] = await conn.execute(
      `INSERT INTO USER_ACCOUNT (USR_FNAME, USR_LNAME, USR_PHONE, USR_EMAIL, USR_PASSWORD, USR_ROLE, USR_BUSINESS, USR_LANGUAGE, USR_VERIFIED, USR_DATEJOINED, LOC_ID)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'N', CURDATE(), ?)`,
      [d.firstName, d.lastName, d.phone, d.email || null, hash, d.role, d.role === "B" ? d.business : null, d.language, locId]
    );
    userId = r2.insertId;
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    if (e.code === "ER_DUP_ENTRY") {
      if (String(e.sqlMessage).includes("uq_user_phone")) throw new HttpError(409, "That mobile number is already registered. Try logging in.", { phone: "Already registered" });
      if (String(e.sqlMessage).includes("uq_user_email")) throw new HttpError(409, "That email is already used.", { email: "Already used" });
      throw new HttpError(409, "Please try again.");
    }
    throw e;
  } finally {
    conn.release();
  }
  await startSession(res, userId);
  res.status(201).json({ user: { id: userId, firstName: d.firstName, lastName: d.lastName, phone: d.phone, role: d.role, business: d.role === "B" ? d.business : null, language: d.language, verified: false } });
});

api.post("/auth/login", loginByIp, loginByPhone, async (req, res) => {
  const d = parse(loginSchema, req.body);
  const [rows] = await pool.execute("SELECT USR_ID, USR_PASSWORD FROM USER_ACCOUNT WHERE USR_PHONE = ?", [d.phone]);
  const row = rows[0];
  const ok = await verifyPassword(row?.USR_PASSWORD, d.password); // same work whether or not the number exists
  if (!row || !ok) throw new HttpError(401, "Wrong mobile number or password.");
  if (needsRehash(row.USR_PASSWORD)) await pool.execute("UPDATE USER_ACCOUNT SET USR_PASSWORD = ? WHERE USR_ID = ?", [await hashPassword(d.password), row.USR_ID]);
  await pool.execute("DELETE FROM AUTH_SESSION WHERE USR_ID = ? AND SES_EXPIRES <= NOW()", [row.USR_ID]);
  await startSession(res, row.USR_ID);
  const [[u]] = await pool.execute("SELECT USR_ID, USR_FNAME, USR_LNAME, USR_PHONE, USR_ROLE, USR_BUSINESS, USR_LANGUAGE, USR_VERIFIED FROM USER_ACCOUNT WHERE USR_ID = ?", [row.USR_ID]);
  res.json({ user: { id: u.USR_ID, firstName: u.USR_FNAME, lastName: u.USR_LNAME, phone: u.USR_PHONE, role: u.USR_ROLE, business: u.USR_BUSINESS, language: u.USR_LANGUAGE, verified: u.USR_VERIFIED === "Y" } });
});

api.post("/auth/logout", async (req, res) => {
  await endSession(req, res);
  res.json({ ok: true });
});

api.get("/auth/me", requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

/* ---------------- public price list (read only) ---------------- */
api.get("/prices", async (_req, res) => {
  const [rows] = await pool.execute(
    `SELECT p.CRP_ID, c.CRP_NAME, p.PRC_PERKILO, p.PRC_DATE, p.PRC_SOURCE, m.MKT_NAME
     FROM MARKET_PRICE p JOIN CROP c ON c.CRP_ID = p.CRP_ID JOIN MARKET m ON m.MKT_ID = p.MKT_ID
     ORDER BY p.PRC_DATE DESC, p.PRC_ID DESC LIMIT 500`
  );
  const byCrop = new Map();
  for (const r of rows) {
    const cur = byCrop.get(r.CRP_ID) ?? [];
    if (cur.length < 2) cur.push(r);
    byCrop.set(r.CRP_ID, cur);
  }
  const today = Date.now();
  const out = [...byCrop.values()].map(([now, before]) => ({
    cropId: now.CRP_ID,
    crop: now.CRP_NAME,
    price: now.PRC_PERKILO,
    date: now.PRC_DATE,
    market: now.MKT_NAME,
    source: now.PRC_SOURCE,
    trend: !before ? "same" : now.PRC_PERKILO > before.PRC_PERKILO ? "up" : now.PRC_PERKILO < before.PRC_PERKILO ? "down" : "same",
    stale: (today - Date.parse(now.PRC_DATE + "T00:00:00Z")) / 86400000 > 7,
  }));
  out.sort((a, b) => a.crop.localeCompare(b.crop));
  res.json({ prices: out });
});

/* ---------------- everything below needs a login ---------------- */
api.use(requireAuth, writeLimiter);

api.get("/crops", async (_req, res) => {
  const [rows] = await pool.execute("SELECT CRP_ID AS id, CRP_NAME AS name FROM CROP ORDER BY CRP_NAME");
  res.json({ crops: rows });
});

/* ----- farmer: harvest posts ----- */
api.post("/posts", requireRole("F"), async (req, res) => {
  const d = parse(postSchema, req.body);
  const days = (Date.parse(d.readyDate + "T00:00:00Z") - Date.now()) / 86400000;
  if (days < -1 || days > 90) throw new HttpError(400, "Please fix the highlighted fields.", { readyDate: "Choose a date within the next 90 days" });
  const [[c]] = await pool.execute("SELECT COUNT(*) AS n FROM HARVEST_POST WHERE USR_ID = ? AND PST_STATUS = 'O'", [req.user.id]);
  if (c.n >= 50) throw new HttpError(409, "You have too many open harvest posts. Close some first.");
  let cropId = d.cropId;
  if (cropId !== undefined) {
    const [crop] = await pool.execute("SELECT CRP_ID FROM CROP WHERE CRP_ID = ?", [cropId]);
    if (!crop.length) throw new HttpError(400, "Please fix the highlighted fields.", { cropId: "Choose a crop" });
  } else {
    // The farmer typed a crop that is not on the list. Reuse it if it already exists (not case sensitive), else add it.
    const name = d.cropName.charAt(0).toUpperCase() + d.cropName.slice(1);
    const find = async () => (await pool.execute("SELECT CRP_ID FROM CROP WHERE CRP_NAME = ?", [name]))[0][0]?.CRP_ID;
    cropId = await find();
    if (!cropId) {
      const [[n]] = await pool.execute("SELECT COUNT(*) AS n FROM CROP");
      if (n.n >= 300) throw new HttpError(409, "The crop list is full. Please pick a crop from the list.");
      try {
        const [ins] = await pool.execute("INSERT INTO CROP (CRP_NAME, CRP_CATEGORY, CRP_UNIT) VALUES (?, 'Other', 'KG')", [name]);
        cropId = ins.insertId;
      } catch (e) {
        if (e.code !== "ER_DUP_ENTRY") throw e;
        cropId = await find(); // someone added the same crop at the same moment
      }
    }
  }
  const [r] = await pool.execute("INSERT INTO HARVEST_POST (PST_KILOS, PST_ASKPRICE, PST_READYDATE, PST_STATUS, USR_ID, CRP_ID) VALUES (?, ?, ?, 'O', ?, ?)", [d.kilos, d.askPrice ?? null, d.readyDate, req.user.id, cropId]);
  res.status(201).json({ id: r.insertId });
});

api.get("/posts/mine", requireRole("F"), async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT p.PST_ID AS id, c.CRP_NAME AS crop, p.PST_KILOS AS kilos, p.PST_ASKPRICE AS askPrice, p.PST_READYDATE AS readyDate, p.PST_STATUS AS status,
            (SELECT COUNT(*) FROM OFFER o WHERE o.PST_ID = p.PST_ID AND o.OFR_STATUS = 'P') AS pendingOffers
     FROM HARVEST_POST p JOIN CROP c ON c.CRP_ID = p.CRP_ID WHERE p.USR_ID = ? ORDER BY p.PST_ID DESC LIMIT 100`,
    [req.user.id]
  );
  res.json({ posts: rows });
});

api.post("/posts/:id/close", requireRole("F"), async (req, res) => {
  const id = idParam(req.params.id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[p]] = await conn.execute("SELECT PST_STATUS FROM HARVEST_POST WHERE PST_ID = ? AND USR_ID = ? FOR UPDATE", [id, req.user.id]);
    if (!p) throw new HttpError(404, "Not found.");
    if (p.PST_STATUS !== "O") throw new HttpError(409, "Only open harvest posts can be closed.");
    await conn.execute("UPDATE HARVEST_POST SET PST_STATUS = 'C' WHERE PST_ID = ?", [id]);
    await conn.execute("UPDATE OFFER SET OFR_STATUS = 'D' WHERE PST_ID = ? AND OFR_STATUS = 'P'", [id]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  res.json({ ok: true });
});

api.get("/posts/:id/offers", requireRole("F"), async (req, res) => {
  const id = idParam(req.params.id);
  const [own] = await pool.execute("SELECT PST_ID FROM HARVEST_POST WHERE PST_ID = ? AND USR_ID = ?", [id, req.user.id]);
  if (!own.length) throw new HttpError(404, "Not found.");
  const [rows] = await pool.execute(
    `SELECT o.OFR_ID AS id, o.OFR_PRICE AS price, o.OFR_KILOS AS kilos, o.OFR_PAYTYPE AS payType, o.OFR_STATUS AS status,
            u.USR_FNAME AS firstName, u.USR_BUSINESS AS business, (u.USR_VERIFIED = 'Y') AS verified,
            (SELECT ROUND(AVG(r.RAT_SCORE), 1) FROM RATING r JOIN SALE s ON s.SAL_ID = r.SAL_ID JOIN OFFER o2 ON o2.OFR_ID = s.OFR_ID WHERE o2.USR_ID = u.USR_ID) AS avgRating
     FROM OFFER o JOIN USER_ACCOUNT u ON u.USR_ID = o.USR_ID WHERE o.PST_ID = ? ORDER BY o.OFR_PRICE DESC, o.OFR_ID LIMIT 100`,
    [id]
  );
  res.json({ offers: rows.map((r) => ({ ...r, verified: !!r.verified })) });
});

/* ----- buyer: browse and offer ----- */
api.get("/posts/open", requireRole("B"), async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT p.PST_ID AS id, c.CRP_NAME AS crop, p.PST_KILOS AS kilos, p.PST_ASKPRICE AS askPrice, p.PST_READYDATE AS readyDate,
            u.USR_FNAME AS farmerFirstName, l.LOC_TOWN AS town, l.LOC_PROVINCE AS province,
            (SELECT COUNT(*) FROM OFFER o WHERE o.PST_ID = p.PST_ID AND o.USR_ID = ?) AS alreadyOffered
     FROM HARVEST_POST p JOIN CROP c ON c.CRP_ID = p.CRP_ID JOIN USER_ACCOUNT u ON u.USR_ID = p.USR_ID JOIN LOCATION l ON l.LOC_ID = u.LOC_ID
     WHERE p.PST_STATUS = 'O' AND p.PST_READYDATE >= CURDATE() - INTERVAL 7 DAY ORDER BY p.PST_ID DESC LIMIT 100`,
    [req.user.id]
  );
  res.json({ posts: rows.map((r) => ({ ...r, alreadyOffered: r.alreadyOffered > 0 })) });
});

api.post("/posts/:id/offers", requireRole("B"), async (req, res) => {
  const id = idParam(req.params.id);
  const d = parse(offerSchema, req.body);
  const [[p]] = await pool.execute("SELECT PST_KILOS, PST_STATUS FROM HARVEST_POST WHERE PST_ID = ?", [id]);
  if (!p) throw new HttpError(404, "Not found.");
  if (p.PST_STATUS !== "O") throw new HttpError(409, "This harvest is no longer open.");
  if (d.kilos > p.PST_KILOS) throw new HttpError(400, "Please fix the highlighted fields.", { kilos: `The farmer only has ${p.PST_KILOS} kilos` });
  if (Math.round(d.price * d.kilos * 100) / 100 > 9999999.99) throw new HttpError(400, "That total is too big.");
  try {
    const [r] = await pool.execute("INSERT INTO OFFER (OFR_PRICE, OFR_KILOS, OFR_PAYTYPE, OFR_STATUS, PST_ID, USR_ID) VALUES (?, ?, ?, 'P', ?, ?)", [d.price, d.kilos, d.payType, id, req.user.id]);
    res.status(201).json({ id: r.insertId });
  } catch (e) {
    if (e.code === "ER_DUP_ENTRY") throw new HttpError(409, "You already sent an offer for this harvest.");
    throw e;
  }
});

api.get("/offers/mine", requireRole("B"), async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT o.OFR_ID AS id, o.OFR_PRICE AS price, o.OFR_KILOS AS kilos, o.OFR_PAYTYPE AS payType, o.OFR_STATUS AS status, c.CRP_NAME AS crop
     FROM OFFER o JOIN HARVEST_POST p ON p.PST_ID = o.PST_ID JOIN CROP c ON c.CRP_ID = p.CRP_ID
     WHERE o.USR_ID = ? ORDER BY o.OFR_ID DESC LIMIT 100`,
    [req.user.id]
  );
  res.json({ offers: rows });
});

/* ----- farmer: accept / decline ----- */
api.post("/offers/:id/accept", requireRole("F"), async (req, res) => {
  const id = idParam(req.params.id);
  const d = parse(acceptSchema, req.body);
  const conn = await pool.getConnection();
  let saleId;
  try {
    await conn.beginTransaction();
    // The join to HARVEST_POST.USR_ID is the ownership check: you can only touch offers on YOUR posts.
    const [[o]] = await conn.execute(
      `SELECT o.OFR_ID, o.OFR_PRICE, o.OFR_KILOS, o.OFR_PAYTYPE, o.OFR_STATUS, p.PST_ID, p.PST_STATUS
       FROM OFFER o JOIN HARVEST_POST p ON p.PST_ID = o.PST_ID WHERE o.OFR_ID = ? AND p.USR_ID = ? FOR UPDATE`,
      [id, req.user.id]
    );
    if (!o) throw new HttpError(404, "Not found.");
    if (o.OFR_STATUS !== "P" || o.PST_STATUS !== "O") throw new HttpError(409, "This offer can not be accepted any more.");
    const total = Math.round(o.OFR_PRICE * o.OFR_KILOS * 100) / 100;
    await conn.execute("UPDATE OFFER SET OFR_STATUS = 'A' WHERE OFR_ID = ?", [id]);
    await conn.execute("UPDATE OFFER SET OFR_STATUS = 'D' WHERE PST_ID = ? AND OFR_ID <> ? AND OFR_STATUS = 'P'", [o.PST_ID, id]);
    await conn.execute("UPDATE HARVEST_POST SET PST_STATUS = 'R' WHERE PST_ID = ?", [o.PST_ID]);
    const [s] = await conn.execute("INSERT INTO SALE (SAL_TOTAL, SAL_DELIVERY, SAL_STATUS, SAL_DATE, OFR_ID) VALUES (?, ?, 'W', CURDATE(), ?)", [total, d.delivery, id]);
    saleId = s.insertId;
    await conn.execute("INSERT INTO PAYMENT (PAY_METHOD, PAY_AMOUNT, PAY_STATUS, SAL_ID) VALUES (?, ?, 'W', ?)", [o.OFR_PAYTYPE, total, saleId]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  res.status(201).json({ saleId });
});

api.post("/offers/:id/decline", requireRole("F"), async (req, res) => {
  const id = idParam(req.params.id);
  const [r] = await pool.execute(
    `UPDATE OFFER o JOIN HARVEST_POST p ON p.PST_ID = o.PST_ID SET o.OFR_STATUS = 'D' WHERE o.OFR_ID = ? AND p.USR_ID = ? AND o.OFR_STATUS = 'P'`,
    [id, req.user.id]
  );
  if (!r.affectedRows) throw new HttpError(404, "Not found.");
  res.json({ ok: true });
});

/* ----- sales (farmer and buyer, only their own) ----- */
api.get("/sales/mine", async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT s.SAL_ID, s.SAL_TOTAL, s.SAL_DELIVERY, s.SAL_STATUS, s.SAL_DATE, o.OFR_PRICE, o.OFR_KILOS, c.CRP_NAME,
            f.USR_ID AS F_ID, f.USR_FNAME AS F_FN, f.USR_LNAME AS F_LN, f.USR_PHONE AS F_PH,
            b.USR_ID AS B_ID, b.USR_FNAME AS B_FN, b.USR_LNAME AS B_LN, b.USR_PHONE AS B_PH, b.USR_BUSINESS AS B_BIZ,
            pay.PAY_METHOD, pay.PAY_STATUS, r.RAT_SCORE
     FROM SALE s JOIN OFFER o ON o.OFR_ID = s.OFR_ID JOIN HARVEST_POST p ON p.PST_ID = o.PST_ID JOIN CROP c ON c.CRP_ID = p.CRP_ID
     JOIN USER_ACCOUNT f ON f.USR_ID = p.USR_ID JOIN USER_ACCOUNT b ON b.USR_ID = o.USR_ID
     LEFT JOIN PAYMENT pay ON pay.SAL_ID = s.SAL_ID LEFT JOIN RATING r ON r.SAL_ID = s.SAL_ID
     WHERE f.USR_ID = ? OR b.USR_ID = ? ORDER BY s.SAL_ID DESC LIMIT 100`,
    [req.user.id, req.user.id]
  );
  const sales = rows.map((r) => {
    const iAmFarmer = r.F_ID === req.user.id;
    return {
      id: r.SAL_ID, crop: r.CRP_NAME, price: r.OFR_PRICE, kilos: r.OFR_KILOS, total: r.SAL_TOTAL, delivery: r.SAL_DELIVERY, status: r.SAL_STATUS, date: r.SAL_DATE,
      payMethod: r.PAY_METHOD, payStatus: r.PAY_STATUS, rating: r.RAT_SCORE, iAmFarmer,
      // The other person's name and phone are shown ONLY to the two people in the sale.
      other: iAmFarmer ? { name: `${r.B_FN} ${r.B_LN}`, business: r.B_BIZ, phone: r.B_PH } : { name: `${r.F_FN} ${r.F_LN}`, business: null, phone: r.F_PH },
    };
  });
  res.json({ sales });
});

async function withSale(req, role, work) {
  const id = idParam(req.params.id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[s]] = await conn.execute(
      `SELECT s.SAL_ID, s.SAL_STATUS, o.OFR_ID, p.PST_ID, p.USR_ID AS FARMER_ID, o.USR_ID AS BUYER_ID
       FROM SALE s JOIN OFFER o ON o.OFR_ID = s.OFR_ID JOIN HARVEST_POST p ON p.PST_ID = o.PST_ID
       WHERE s.SAL_ID = ? AND (p.USR_ID = ? OR o.USR_ID = ?) FOR UPDATE`,
      [id, req.user.id, req.user.id]
    );
    if (!s) throw new HttpError(404, "Not found."); // not your sale = same answer as "does not exist"
    if (role === "F" && s.FARMER_ID !== req.user.id) throw new HttpError(403, "Only the farmer can do that.");
    await work(conn, s);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

api.post("/sales/:id/confirm-paid", requireRole("F"), async (req, res) => {
  await withSale(req, "F", async (conn, s) => {
    if (s.SAL_STATUS !== "W") throw new HttpError(409, "This sale is not waiting for payment.");
    await conn.execute("UPDATE PAYMENT SET PAY_STATUS = 'P', PAY_DATE = NOW() WHERE SAL_ID = ?", [s.SAL_ID]);
    await conn.execute("UPDATE SALE SET SAL_STATUS = 'D' WHERE SAL_ID = ?", [s.SAL_ID]);
    await conn.execute("UPDATE HARVEST_POST SET PST_STATUS = 'S' WHERE PST_ID = ?", [s.PST_ID]);
  });
  res.json({ ok: true });
});

api.post("/sales/:id/cancel", async (req, res) => {
  await withSale(req, null, async (conn, s) => {
    if (s.SAL_STATUS !== "W") throw new HttpError(409, "Only a sale that is still waiting can be cancelled.");
    await conn.execute("UPDATE SALE SET SAL_STATUS = 'C' WHERE SAL_ID = ?", [s.SAL_ID]);
    await conn.execute("UPDATE PAYMENT SET PAY_STATUS = 'F' WHERE SAL_ID = ?", [s.SAL_ID]);
    await conn.execute("UPDATE OFFER SET OFR_STATUS = 'D' WHERE OFR_ID = ?", [s.OFR_ID]);
    await conn.execute("UPDATE HARVEST_POST SET PST_STATUS = 'O' WHERE PST_ID = ?", [s.PST_ID]);
  });
  res.json({ ok: true });
});

api.post("/sales/:id/rating", requireRole("F"), async (req, res) => {
  const d = parse(ratingSchema, req.body);
  await withSale(req, "F", async (conn, s) => {
    if (s.SAL_STATUS !== "D") throw new HttpError(409, "You can rate a buyer after the sale is done.");
    try {
      await conn.execute("INSERT INTO RATING (RAT_SCORE, RAT_COMMENT, RAT_DATE, SAL_ID) VALUES (?, ?, CURDATE(), ?)", [d.score, d.comment || null, s.SAL_ID]);
    } catch (e) {
      if (e.code === "ER_DUP_ENTRY") throw new HttpError(409, "You already rated this sale.");
      throw e;
    }
  });
  res.status(201).json({ ok: true });
});
