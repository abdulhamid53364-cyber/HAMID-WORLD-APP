const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
require("dotenv").config();

const { db, projectId } = require("./config/firebase");
const { verifyFirebaseToken } = require("./middleware/auth");
const { getCatalog, getPricingConfig } = require("./services/smmProvider");

const ordersRouter = require("./routes/orders");
const walletRouter = require("./routes/wallet");
const supportRouter = require("./routes/support");
const adminRouter = require("./routes/admin");

const app = express();
app.set("trust proxy", 1);

// Security headers (OWASP)
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));

// CORS configuration
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      return cb(null, true);
    }
    return cb(new Error("CORS origin denied"));
  },
  credentials: true
}));

// Rate limiting
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please slow down." }
});

const orderLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  message: { error: "Order rate limit reached. Wait 1 minute." }
});

app.use("/api/", apiLimiter);

// Parse JSON for all routes except raw webhook
app.use((req, res, next) => {
  if (req.originalUrl === "/api/wallet/webhook") return next();
  express.json({ limit: "256kb" })(req, res, next);
});

// Health check
app.get("/", (req, res) => {
  res.json({
    name: "HAMID WORLD SMM API",
    status: "running",
    sandboxMode: process.env.SMM_SANDBOX_MODE === "true",
    timestamp: new Date().toISOString()
  });
});

// Public site & pricing config
app.get("/api/public/settings", async (req, res) => {
  try {
    const [pubSnap, pricing] = await Promise.all([
      db.collection("settings").doc("public").get(),
      getPricingConfig()
    ]);
    const pub = pubSnap.exists ? pubSnap.data() : {};
    res.json({
      siteTitle: pub.siteTitle || "HAMID WORLD",
      supportEmail: pub.supportEmail || "",
      announcement: pub.announcement || "",
      minDeposit: pricing.minDeposit,
      currency: pricing.currency
    });
  } catch (err) {
    res.json({ siteTitle: "HAMID WORLD", minDeposit: 10, currency: "INR" });
  }
});

// Public active services catalog (with optional ?platform= & ?q= filters)
app.get("/api/services", async (req, res) => {
  try {
    let services = await getCatalog();
    const platform = String(req.query.platform || "").trim();
    const q = String(req.query.q || "").trim().toLowerCase();

    if (platform && platform !== "All") {
      services = services.filter(s => s.platform.toLowerCase() === platform.toLowerCase());
    }
    if (q) {
      services = services.filter(s =>
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.serviceId.includes(q)
      );
    }
    res.json({ count: services.length, services });
  } catch (error) {
    res.status(502).json({ error: error.message || "Unable to fetch services" });
  }
});

// Authenticated user profile & wallet summary
app.get("/api/me", verifyFirebaseToken, async (req, res) => {
  try {
    const [uSnap, wSnap] = await Promise.all([
      db.collection("users").doc(req.user.uid).get(),
      db.collection("wallets").doc(req.user.uid).get()
    ]);
    res.json({
      authenticated: true,
      uid: req.user.uid,
      email: req.user.email || null,
      role: req.userRole,
      profile: uSnap.exists ? uSnap.data() : null,
      wallet: wSnap.exists ? wSnap.data() : { balance: 0, currency: "INR" }
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to load user profile" });
  }
});

// Feature routers
app.use("/api/orders", orderLimiter, ordersRouter);
app.use("/api/wallet", walletRouter);
app.use("/api/support", supportRouter);
app.use("/api/admin", adminRouter);

// Global error handler
app.use((err, req, res, next) => {
  console.error("Unhandled API error:", err.message);
  res.status(500).json({ error: "Internal server error" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`HAMID WORLD SMM API running on port ${PORT} (project: ${projectId})`);
});
