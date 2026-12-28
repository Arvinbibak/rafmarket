import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth, signToken, SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS } from "../middlewares/auth.js";
import { logger } from "../lib/logger.js";

const router: IRouter = Router();

const PI_AUTH_WINDOW_MS = 15 * 60 * 1000;
const PI_AUTH_MAX_ATTEMPTS = 10;
const piAuthAttempts = new Map<string, { windowStartedAt: number; count: number }>();

function limitPiAuthAttempts(req: Request, res: Response, next: NextFunction): void {
  const now = Date.now();

  // Keep the in-process limiter bounded. On Vercel this is per warm function
  // instance; use an edge/distributed limiter for a global quota.
  if (piAuthAttempts.size > 1000) {
    for (const [ip, entry] of piAuthAttempts) {
      if (now - entry.windowStartedAt >= PI_AUTH_WINDOW_MS) {
        piAuthAttempts.delete(ip);
      }
    }
  }

  const clientIp = req.ip || req.socket.remoteAddress || "unknown";
  let entry = piAuthAttempts.get(clientIp);

  if (!entry || now - entry.windowStartedAt >= PI_AUTH_WINDOW_MS) {
    entry = { windowStartedAt: now, count: 0 };
    piAuthAttempts.set(clientIp, entry);
  }

  if (entry.count >= PI_AUTH_MAX_ATTEMPTS) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((PI_AUTH_WINDOW_MS - (now - entry.windowStartedAt)) / 1000),
    );
    res.setHeader("Retry-After", String(retryAfterSeconds));
    res.status(429).json({ error: "Too many sign-in attempts. Please try again later." });
    return;
  }

  entry.count += 1;
  next();
}

router.post("/auth/pi", limitPiAuthAttempts, async (req, res): Promise<void> => {
  const { accessToken } = req.body as {
    accessToken?: string;
  };

  if (!accessToken) {
    res.status(400).json({
      error: "accessToken required",
    });
    return;
  }

  let authStage = "pi_api_request";
  try {
    const piResponse = await fetch(
      "https://api.minepi.com/v2/me",
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(10_000),
      },
    );

    authStage = "pi_api_response";
    const piStatus = Number(
      (piResponse as unknown as { status?: number }).status ?? 0,
    );

    if (piStatus < 200 || piStatus >= 300) {
      logger.warn(
        { status: piStatus },
        "Pi authentication failed",
      );

      res.status(401).json({
        error: "Invalid Pi access token",
      });

      return;
    }

    authStage = "pi_user_response";
    const piJson = (piResponse as unknown as {
      json: () => Promise<unknown>;
    }).json;

    const piUser = (await piJson.call(piResponse)) as {
      uid: string;
      username: string;
    };

    if (!piUser?.uid || !piUser?.username) {
      logger.warn("Invalid response from Pi Network API");

      res.status(401).json({
        error: "Invalid Pi user response",
      });

      return;
    }

    authStage = "database_user_lookup";
    // Admin bootstrap is bound to the immutable Pi UID, never a mutable username.
    const configuredAdminUid = process.env.ADMIN_PI_UID?.trim();
    const isConfiguredAdmin = !!configuredAdminUid && piUser.uid === configuredAdminUid;

    let [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.piUid, piUser.uid));

    if (!user) {
      // A pre-existing account may have this Pi username but an older/different UID.
      // Only the explicitly configured admin identity may be safely re-linked by username.
      const [usernameMatch] = await db
        .select()
        .from(usersTable)
        .where(eq(usersTable.piUsername, piUser.username));

      if (usernameMatch) {
        res.status(409).json({
          error: "This Pi username is already linked to another account. Contact support.",
        });
        return;
      } else {
        authStage = "database_user_insert";
        const [created] = await db
          .insert(usersTable)
          .values({
            piUid: piUser.uid,
            piUsername: piUser.username,
            role: isConfiguredAdmin ? "admin" : "user",
          })
          .returning();

        user = created;

        logger.info(
          { userId: user.id },
          "New user registered",
        );
      }
    } else {
      const userUpdates: Partial<typeof usersTable.$inferInsert> = {};

      if (user.piUsername !== piUser.username) {
        userUpdates.piUsername = piUser.username;
      }
      if (isConfiguredAdmin && user.role !== "admin") {
        userUpdates.role = "admin";
      }

      if (Object.keys(userUpdates).length > 0) {
        const [updated] = await db
          .update(usersTable)
          .set(userUpdates)
          .where(eq(usersTable.id, user.id))
          .returning();

        user = updated ?? user;
      }
    }

    authStage = "session_token_creation";
    const token = signToken({
      id: user.id,
      piUsername: user.piUsername,
      role: user.role,
    });

    res.cookie(SESSION_COOKIE_NAME, token, {
      ...SESSION_COOKIE_OPTIONS,
      maxAge: 8 * 60 * 60 * 1000,
    });

    res.json({
      user: {
        id: user.id,
        piUsername: user.piUsername,
        piUid: user.piUid,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        role: user.role,
        createdAt: user.createdAt,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      logger.warn({ stage: authStage }, "Pi authentication request timed out");
      res.status(504).json({ error: "Pi authentication timed out. Please try again." });
      return;
    }

    logger.error(
      { stage: authStage, err },
      "Pi authentication error",
    );

    res.status(500).json({
      error: "Authentication failed",
    });
  }
});

// TEMPORARY: Preview-only diagnostic. Reports booleans and non-sensitive cookie settings only.
router.get("/auth/session-diagnostic", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const cookiePresent =
    typeof req.cookies?.[SESSION_COOKIE_NAME] === "string" &&
    req.cookies[SESSION_COOKIE_NAME].length > 0;
  const authorization = req.headers.authorization;
  const bearerPresent =
    typeof authorization === "string" && authorization.startsWith("Bearer ");

  if (!cookiePresent && !bearerPresent) {
    res.json({
      cookiePresent,
      bearerPresent,
      authenticated: false,
      sameSite: SESSION_COOKIE_OPTIONS.sameSite,
      secure: SESSION_COOKIE_OPTIONS.secure,
      cookiePath: SESSION_COOKIE_OPTIONS.path,
    });
    return;
  }

  await requireAuth(req, res, () => {
    res.json({
      cookiePresent,
      bearerPresent,
      authenticated: true,
      role: req.user?.role ?? null,
      sameSite: SESSION_COOKIE_OPTIONS.sameSite,
      secure: SESSION_COOKIE_OPTIONS.secure,
      cookiePath: SESSION_COOKIE_OPTIONS.path,
    });
  });
});

router.post("/auth/logout", (_req, res): void => {
  res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS);
  res.status(204).end();
});

router.get(
  "/auth/me",
  requireAuth,
  async (req, res): Promise<void> => {
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, req.user!.id));

    if (!user) {
      res.status(401).json({
        error: "User not found",
      });

      return;
    }

    res.json({
      id: user.id,
      piUsername: user.piUsername,
      piUid: user.piUid,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      role: user.role,
      createdAt: user.createdAt,
    });
  },
);

export default router;
