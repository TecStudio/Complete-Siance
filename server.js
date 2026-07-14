// ============================================================
// SERVER - Express API for the pipeline
// ============================================================
import 'dotenv/config';
import express from "express";
import crypto from "crypto";
import { runPipeline } from "./pipeline.js";
import { adminMiddleware, logUsage } from "./admin.js";
import {
  registerUser,
  loginUser,
  logoutUser,
  getUserByToken,
  checkLimits,
  recordUsage,
  getAccountStatus,
  upgradeByEmail,
  upgradeByUsername,
  setGumroadEmail,
} from "./accounts.js";

const app = express();
app.use(express.json());

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

const PORT = process.env.PORT || 3000;

// ── Helper: obtener token del header ──────────────────────────
function getToken(req) {
  const auth = req.headers['authorization'] || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : null;
}

// ── Health ────────────────────────────────────────────────────
app.get("/health", (req, res) => {
  res.json({ status: "ok", version: "fc3-rag-v3" });
});

// ── Registro ──────────────────────────────────────────────────
app.post("/auth/register", async (req, res) => {
  const { username, password } = req.body;
  const result = await registerUser(username, password);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

// ── Login ─────────────────────────────────────────────────────
app.post("/auth/login", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: "username y password requeridos" });
  const result = await loginUser(username, password);
  if (result.error) return res.status(401).json({ error: result.error });
  res.json(result);
});

// ── Logout ────────────────────────────────────────────────────
app.post("/auth/logout", async (req, res) => {
  const token = getToken(req);
  if (!token) return res.status(401).json({ error: "token requerido" });
  await logoutUser(token);
  res.json({ success: true });
});

// ── Status de cuenta ──────────────────────────────────────────
app.get("/account/status", async (req, res) => {
  const token = getToken(req);
  if (!token) return res.status(401).json({ error: "token requerido" });
  const status = await getAccountStatus(token);
  if (!status) return res.status(401).json({ error: "sesión inválida" });
  res.json(status);
});

// ── Conectar email de Gumroad ─────────────────────────────────
app.post("/account/gumroad-email", async (req, res) => {
  const token = getToken(req);
  const { email } = req.body;
  if (!token) return res.status(401).json({ error: "token requerido" });
  if (!email) return res.status(400).json({ error: "email requerido" });
  const result = await setGumroadEmail(token, email);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

// ── Webhook de Gumroad ────────────────────────────────────────
app.post("/webhooks/gumroad", async (req, res) => {
  // Verificar que viene de Gumroad
  const ping = req.body?.ping;
  const email = req.body?.email;
  const permalink = req.body?.product_permalink;
  const refunded = req.body?.refunded;
  const cancelled = req.body?.subscription_cancelled;

  // Si es ping de verificación
  if (ping) return res.json({ success: true });

  if (!email || !permalink) {
    return res.status(400).json({ error: "datos incompletos" });
  }

  // Determinar plan según permalink
  let newPlan = null;
  if (permalink === process.env.GUMROAD_PLUS_PERMALINK) newPlan = 'plus';
  if (permalink === process.env.GUMROAD_PRO_PERMALINK) newPlan = 'pro';

  if (!newPlan) {
    console.log(`⚠️  Webhook: permalink desconocido ${permalink}`);
    return res.status(400).json({ error: "permalink desconocido" });
  }

  // Si es reembolso o cancelación, downgrade a free
  if (refunded || cancelled) {
    const result = await upgradeByEmail(email, 'free');
    console.log(`⬇️  Downgrade: ${email} → free (refund/cancel)`);
    return res.json(result);
  }

  // Upgrade
  const result = await upgradeByEmail(email, newPlan);
  if (result.error) {
    console.log(`⚠️  Webhook: ${result.error} para ${email}`);
    return res.status(404).json(result);
  }

  console.log(`⬆️  Upgrade: ${result.username} → ${newPlan} (via Gumroad)`);
  res.json(result);
});

// ── Chat ──────────────────────────────────────────────────────
app.post("/chat", async (req, res) => {
  const { message, history = [] } = req.body;
  const token = getToken(req);

  if (!message || typeof message !== "string") {
    return res.status(400).json({ error: "message field required" });
  }
  if (message.length > 1000) {
    return res.status(400).json({ error: "message too long (max 1000 chars)" });
  }
  if (!token) {
    return res.status(401).json({ error: "Authorization header requerido" });
  }

  const user = await getUserByToken(token);
  if (!user) return res.status(401).json({ error: "sesión inválida" });

  const limits = await checkLimits(token);
  if (!limits.allowed) {
    return res.status(429).json({
      error: "límite alcanzado",
      reason: limits.reason,
      resetIn: limits.resetIn || null,
    });
  }

  // Admin middleware usa el body directamente
  req._user = user;
  await adminMiddleware(req, res, () => {});
  if (res.headersSent) return;

  try {
    const result = await runPipeline(message, history, user.plan);

    if (result.success) await recordUsage(token);

    logUsage({
      context: result.meta?.context,
      blocked: result.blocked || false,
      safetyScore: result.meta?.inputSafetyScore,
    });

    res.json({
      ...result,
      _usage: {
        plan: user.plan,
        remaining: limits.remaining,
      },
    });
  } catch (err) {
    console.error("Pipeline error:", err);
    res.status(500).json({ error: "Internal pipeline error" });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`👤 POST /auth/register`);
  console.log(`🔑 POST /auth/login`);
  console.log(`🚪 POST /auth/logout`);
  console.log(`📊 GET  /account/status`);
  console.log(`📧 POST /account/gumroad-email`);
  console.log(`🪝 POST /webhooks/gumroad`);
  console.log(`💬 POST /chat`);
  console.log(`❤️  GET  /health`);
});