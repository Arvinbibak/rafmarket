import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "../lib/logger.js";

export interface AuthUser {
  id: number;
  piUid?: string;
  piUsername: string;
  role: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const SESSION_COOKIE_NAME = "raf_session";
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  // Pi Browser hosts the app in an embedded context; cross-site session cookies require SameSite=None and Secure.
  sameSite: process.env.NODE_ENV === "production" ? ("none" as const) : ("lax" as const),
  path: "/api",
};

const APP_ENVIRONMENT =
  process.env.VERCEL_ENV ??
  (process.env.NODE_ENV === "production" ? "production" : "development");
const JWT_ISSUER = `rafmarket:${APP_ENVIRONMENT}`;
const JWT_AUDIENCE = `rafmarket-api:${APP_ENVIRONMENT}`;

const JWT_SECRET =
  process.env["SESSION_SECRET"] ??
  (process.env.NODE_ENV === "production"
    ? (() => {
        throw new Error("SESSION_SECRET must be configured in production");
      })()
    : "rafmarket-local-development-only-secret");

export function signToken(user: AuthUser): string {
  return jwt.sign(user, JWT_SECRET, {
    expiresIn: "8h",
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
}

function readSessionToken(req: Request): string | undefined {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.length > 0) return cookieToken;

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) return authHeader.slice(7);
  return undefined;
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = readSessionToken(req);
  if (!token) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET, {
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }) as AuthUser;

    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, payload.id));

    if (!user) {
      res.status(401).json({ error: "User not found" });
      return;
    }

    req.user = {
      id: user.id,
      piUid: user.piUid,
      piUsername: user.piUsername,
      role: user.role,
    };
    next();
  } catch (err) {
    logger.warn({ err }, "Invalid auth token");
    res.status(401).json({ error: "Invalid token" });
  }
}

export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = readSessionToken(req);
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET, {
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      }) as AuthUser;

      const [user] = await db
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, payload.id));

      if (user) {
        req.user = {
          id: user.id,
          piUid: user.piUid,
          piUsername: user.piUsername,
          role: user.role,
        };
      }
    } catch {
      // Invalid optional authentication is treated as anonymous.
    }
  }
  next();
}

export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user || req.user.role !== "admin") {
    res.status(403).json({ error: "Admin access required" });
    return;
  }
  next();
}
