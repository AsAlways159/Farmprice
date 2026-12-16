import { z } from "zod";
import { HttpError } from "./errors.js";

// Clean every text field: normalise, remove control / invisible characters, squash spaces, trim.
const clean = (s) =>
  s
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202F\u2060\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();

// Only allow safe characters. "<", ">", quotes, "=", ";" and backslashes are rejected.
const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u;
const PLACE_RE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'’()-]*$/u;
const BUSINESS_RE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'’&()-]*$/u;
const CROP_RE = /^[\p{L}\p{M}][\p{L}\p{M} ()'’-]*$/u;
const COMMENT_RE = /^[\p{L}\p{M}\p{N} .,!?'’()-]*$/u;

const text = (min, max, re, what) =>
  z
    .string({ error: `${what} is required` })
    .transform(clean)
    .pipe(
      z
        .string()
        .min(min, `${what} is too short`)
        .max(max, `${what} is too long`)
        .regex(re, `${what} has characters that are not allowed`)
    );

const twoDecimals = (v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
const money = (what, max) =>
  z
    .number({ error: `${what} must be a number` })
    .finite()
    .min(0.01, `${what} must be more than 0`)
    .max(max, `${what} is too big`)
    .refine(twoDecimals, `${what} can have at most 2 decimals`);

const COMMON = new Set(["password12", "password123", "1234567890", "12345678910", "qwertyuiop", "09123456789", "iloveyou12", "farmprice123"]);

export const phone = z.string({ error: "Mobile number is required" }).transform(clean).pipe(z.string().regex(/^09\d{9}$/, "Use 11 digits, like 09171234567"));

export const registerSchema = z
  .object({
    role: z.enum(["F", "B"], { error: "Choose Farmer or Buyer" }),
    firstName: text(1, 30, NAME_RE, "First name"),
    lastName: text(1, 30, NAME_RE, "Last name"),
    phone,
    email: z
      .string()
      .transform(clean)
      .pipe(z.union([z.literal(""), z.string().max(50).email("Email is not valid")]))
      .optional(),
    password: z
      .string({ error: "Password is required" })
      .min(10, "Password must be at least 10 characters")
      .max(128, "Password is too long")
      .refine((p) => !COMMON.has(p.toLowerCase()), "That password is too common")
      .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), "Use letters and numbers"),
    language: z.enum(["Filipino", "English", "Cebuano", "Ilocano", "Ilonggo"]).default("Filipino"),
    province: text(2, 40, PLACE_RE, "Province"),
    town: text(2, 40, PLACE_RE, "Town or city"),
    barangay: text(2, 40, PLACE_RE, "Barangay"),
    business: text(2, 50, BUSINESS_RE, "Business name").optional().or(z.literal("").transform(() => undefined)),
  })
  .strict()
  .refine((d) => d.password !== d.phone, { path: ["password"], message: "Password cannot be your mobile number" });

export const loginSchema = z
  .object({
    phone,
    password: z.string({ error: "Password is required" }).min(1).max(128),
  })
  .strict();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31").refine((s) => !Number.isNaN(Date.parse(s + "T00:00:00Z")), "Not a real date");

export const postSchema = z
  .object({
    cropId: z.number().int().positive().optional(), // a crop from the list ...
    cropName: text(2, 30, CROP_RE, "Crop name").optional(), // ... OR a new crop the farmer types in
    kilos: money("Kilos", 99999.99),
    askPrice: money("Asking price", 9999.99).optional(),
    readyDate: isoDate,
  })
  .strict()
  .refine((d) => (d.cropId !== undefined) !== (d.cropName !== undefined), { path: ["cropId"], message: "Choose a crop, or type its name" });

export const offerSchema = z
  .object({
    price: money("Price", 9999.99),
    kilos: money("Kilos", 99999.99),
    payType: z.enum(["C", "E"], { error: "Choose cash or e-wallet" }),
  })
  .strict();

export const acceptSchema = z.object({ delivery: z.enum(["P", "D"]).default("P") }).strict();

export const ratingSchema = z
  .object({
    score: z.number().int().min(1).max(5),
    comment: z.string().transform(clean).pipe(z.string().max(100).regex(COMMENT_RE, "Comment has characters that are not allowed")).optional(),
  })
  .strict();

export function parse(schema, body) {
  const r = schema.safeParse(body ?? {});
  if (r.success) return r.data;
  const fields = {};
  for (const i of r.error.issues) {
    const key = i.path.join(".") || "form";
    if (!fields[key]) fields[key] = i.message === "Invalid input" ? "This is not valid" : i.message;
  }
  throw new HttpError(400, "Please fix the highlighted fields.", fields);
}

export function idParam(v) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(404, "Not found.");
  return n;
}
