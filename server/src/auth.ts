import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import type { Config } from "./config.js";
import type { DB } from "./db.js";
import { now } from "./db.js";

export const COOKIE = "dc_session";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const Credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

/** Very small in-memory limiter for login/signup attempts per IP. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? "unknown";
    const t = Date.now();
    const h = hits.get(key);
    if (!h || h.until < t) hits.set(key, { n: 1, until: t + windowMs });
    else if (++h.n > max) return res.status(429).json({ error: "Too many attempts. Try again in a few minutes." });
    next();
  };
}

export function authRouter(db: DB, cfg: Config) {
  const r = Router();
  const limit = limiter(20, 10 * 60 * 1000);

  const setSession = (res: Response, userId: string) => {
    const token = jwt.sign({ sub: userId }, cfg.jwtSecret, { expiresIn: "7d" });
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: cfg.secureCookies,
      maxAge: 7 * 24 * 3600 * 1000,
      path: "/",
    });
  };

  r.post("/signup", limit, async (req, res) => {
    const parsed = Credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    const { email, password } = parsed.data;
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
      return res.status(409).json({ error: "An account with this email already exists." });
    }
    const id = randomUUID();
    const hash = await bcrypt.hash(password, 11);
    db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?,?,?,?)").run(id, email, hash, now());
    setSession(res, id);
    res.status(201).json({ user: { id, email } });
  });

  r.post("/login", limit, async (req, res) => {
    const parsed = Credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid email and password." });
    const { email, password } = parsed.data;
    const u = db.prepare("SELECT id, password_hash FROM users WHERE email = ?").get(email) as
      | { id: string; password_hash: string }
      | undefined;
    // Same error for "no user" and "wrong password", so emails can't be enumerated.
    if (!u || !(await bcrypt.compare(password, u.password_hash))) {
      return res.status(401).json({ error: "Wrong email or password." });
    }
    setSession(res, u.id);
    res.json({ user: { id: u.id, email } });
  });

  r.post("/logout", (_req, res) => {
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  return r;
}

export function requireAuth(db: DB, cfg: Config) {
  return (req: Request, res: Response, next: NextFunction) => {
    const token = req.cookies?.[COOKIE];
    if (!token) return res.status(401).json({ error: "Not signed in." });
    try {
      const payload = jwt.verify(token, cfg.jwtSecret) as { sub: string };
      const exists = db.prepare("SELECT 1 FROM users WHERE id = ?").get(payload.sub);
      if (!exists) return res.status(401).json({ error: "Not signed in." });
      req.userId = payload.sub;
      next();
    } catch {
      return res.status(401).json({ error: "Session expired. Please sign in again." });
    }
  };
}
