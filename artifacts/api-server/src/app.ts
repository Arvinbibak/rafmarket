import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import router from "./routes/index.js";

const app: Express = express();

// Vercel terminates the client connection at its trusted proxy. Use the
// nearest proxy hop so req.ip identifies the originating client for throttling.
if (process.env.VERCEL_ENV) {
  app.set("trust proxy", 1);
}

const appEnvironment =
  process.env.VERCEL_ENV ??
  (process.env.NODE_ENV === "production" ? "production" : "development");

const environmentDefaultOrigins =
  appEnvironment === "production"
    ? [
        "https://rafmarket-mainnet-web.vercel.app",
        "https://rafmarket5937.pinet.com",
        "https://raf.pi",
      ]
    : appEnvironment === "preview"
      ? [
          "https://rafmarket-mainnet-preview-arvinbibak.vercel.app",
          "https://rafmarket-mainnet-web-git-mainnet-arvinbibaks-projects.vercel.app",
          "https://rafmarket-mainnet-web-git-security-c9b1dd-arvinbibaks-projects.vercel.app",
        ]
      : ["http://localhost:5173", "http://127.0.0.1:5173"];

const allowedOrigins = new Set([
  ...environmentDefaultOrigins,
  ...(process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
]);

function isAllowedOrigin(origin: string): boolean {
  return allowedOrigins.has(origin);
}

app.use(cors({
  origin(origin, callback) {
    if (!origin || isAllowedOrigin(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
  credentials: true,
}));

// Reject cross-origin state-changing browser requests. Requests without an
// Origin header remain available for trusted server-to-server integrations.
app.use((req: Request, res: Response, next: NextFunction) => {
  const isStateChanging = !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());
  const origin = req.headers.origin;
  if (isStateChanging && origin && !isAllowedOrigin(origin)) {
    res.status(403).json({ error: "Origin is not allowed" });
    return;
  }
  next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.use("/api", router);

export default app;
