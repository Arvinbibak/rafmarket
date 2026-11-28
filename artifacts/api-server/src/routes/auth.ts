import { Router, type IRouter } from "express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth, signToken } from "../middlewares/auth.js";
import { logger } from "../lib/logger.js";

const router: IRouter = Router();

router.post("/auth/pi", async (req, res): Promise<void> => {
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
    const configuredAdminUid = process.env.ADMIN_PI_UID?.trim();
    const configuredAdminUsername = process.env.ADMIN_PI_USERNAME?.trim().toLowerCase();
    const isConfiguredAdmin =
      (!!configuredAdminUid && piUser.uid === configuredAdminUid) ||
      (!!configuredAdminUsername &&
        piUser.username.trim().toLowerCase() === configuredAdminUsername);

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
        if (!isConfiguredAdmin) {
          res.status(409).json({
            error: "This Pi username is already linked to another account. Contact support.",
          });
          return;
        }

        authStage = "database_user_relink";
        const [relinked] = await db
          .update(usersTable)
          .set({
            piUid: piUser.uid,
            piUsername: piUser.username,
            role: "admin",
          })
          .where(eq(usersTable.id, usernameMatch.id))
          .returning();

        user = relinked ?? usernameMatch;
        logger.info(
          { userId: user.id },
          "Configured admin account linked to current Pi UID",
        );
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
      token,
    });
  } catch (err) {
    logger.error(
      { stage: authStage, err },
      "Pi authentication error",
    );

    res.status(500).json({
      error: "Authentication failed",
    });
  }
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
