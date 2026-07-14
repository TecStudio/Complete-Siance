// ============================================================
// ACCOUNTS — Siance by Syntyc Co.
// LowDB + bcrypt + sessions + user/password
// ============================================================

import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, 'db.json');

// ── DB setup ──────────────────────────────────────────────────
const adapter = new JSONFile(DB_PATH);
const db = new Low(adapter, {
  users: [],
  sessions: [],
});

async function loadDB() {
  await db.read();
  db.data ||= { users: [], sessions: [] };
}

async function saveDB() {
  await db.write();
}

// ── Planes ────────────────────────────────────────────────────
export const PLANS = {
  free: {
    name: 'Free',
    price: 0,
    limits: { per5hrs: 350, weekly: 2150 },
  },
  plus: {
    name: 'Plus',
    price: 4.99,
    gumroadPermalink: process.env.GUMROAD_PLUS_PERMALINK,
    limits: { per5hrs: 9000, weekly: 560000 },
  },
  pro: {
    name: 'Pro',
    price: 10,
    gumroadPermalink: process.env.GUMROAD_PRO_PERMALINK,
    limits: { per5hrs: 24000, weekly: 1479000 },
  },
};

// ── Helpers ───────────────────────────────────────────────────
function generateId() {
  return randomBytes(8).toString('hex').toUpperCase();
}

function generateToken() {
  return randomBytes(32).toString('hex');
}

function now() { return Date.now(); }

function startOfWeek() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  return d.getTime();
}

// ── Registro ──────────────────────────────────────────────────
export async function registerUser(username, password) {
  await loadDB();

  if (!username || !password) return { error: 'username y password requeridos' };
  if (username.length < 3 || username.length > 32) return { error: 'username debe tener entre 3 y 32 caracteres' };
  if (!/^[a-zA-Z0-9_]+$/.test(username)) return { error: 'username solo puede tener letras, números y _' };
  if (password.length < 6) return { error: 'password debe tener al menos 6 caracteres' };

  const exists = db.data.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (exists) return { error: 'username ya existe' };

  const hashedPassword = await bcrypt.hash(password, 10);
  const id = generateId();

  const user = {
    id,
    username,
    password: hashedPassword,
    plan: 'free',
    createdAt: now(),
    gumroadEmail: null,
    usage: {
      window5hr: { count: 0, windowStart: now() },
      weekly: { count: 0, weekStart: startOfWeek() },
    },
  };

  db.data.users.push(user);
  await saveDB();

  // Crear sesión automáticamente al registrarse
  const token = generateToken();
  db.data.sessions.push({ token, userId: id, createdAt: now() });
  await saveDB();

  return { success: true, token, username, plan: 'free' };
}

// ── Login ─────────────────────────────────────────────────────
export async function loginUser(username, password) {
  await loadDB();

  const user = db.data.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (!user) return { error: 'usuario o contraseña incorrectos' };

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) return { error: 'usuario o contraseña incorrectos' };

  // Crear nueva sesión
  const token = generateToken();
  db.data.sessions.push({ token, userId: user.id, createdAt: now() });

  // Limpiar sesiones viejas (más de 30 días)
  const thirtyDays = 30 * 24 * 60 * 60 * 1000;
  db.data.sessions = db.data.sessions.filter(s => now() - s.createdAt < thirtyDays);

  await saveDB();

  return { success: true, token, username: user.username, plan: user.plan };
}

// ── Logout ────────────────────────────────────────────────────
export async function logoutUser(token) {
  await loadDB();
  db.data.sessions = db.data.sessions.filter(s => s.token !== token);
  await saveDB();
  return { success: true };
}

// ── Obtener usuario por token ─────────────────────────────────
export async function getUserByToken(token) {
  await loadDB();
  const session = db.data.sessions.find(s => s.token === token);
  if (!session) return null;
  return db.data.users.find(u => u.id === session.userId) || null;
}

// ── Verificar límites ─────────────────────────────────────────
export async function checkLimits(token) {
  await loadDB();
  const user = await getUserByToken(token);
  if (!user) return { allowed: false, reason: 'sesión inválida' };

  const plan = PLANS[user.plan] || PLANS.free;
  const usage = user.usage;
  const n = now();
  const fiveHrs = 5 * 60 * 60 * 1000;

  if (n - usage.window5hr.windowStart > fiveHrs) {
    usage.window5hr = { count: 0, windowStart: n };
  }
  if (usage.weekly.weekStart < startOfWeek()) {
    usage.weekly = { count: 0, weekStart: startOfWeek() };
  }

  if (usage.window5hr.count >= plan.limits.per5hrs) {
    const resetIn = Math.ceil((fiveHrs - (n - usage.window5hr.windowStart)) / 60000);
    return { allowed: false, reason: `Límite de ${plan.limits.per5hrs} mensajes por 5 horas alcanzado. Resetea en ${resetIn} min.`, resetIn };
  }
  if (usage.weekly.count >= plan.limits.weekly) {
    return { allowed: false, reason: `Límite semanal de ${plan.limits.weekly.toLocaleString()} mensajes alcanzado.` };
  }

  return {
    allowed: true,
    remaining: {
      per5hrs: plan.limits.per5hrs - usage.window5hr.count,
      weekly: plan.limits.weekly - usage.weekly.count,
    },
  };
}

// ── Registrar uso ─────────────────────────────────────────────
export async function recordUsage(token) {
  await loadDB();
  const session = db.data.sessions.find(s => s.token === token);
  if (!session) return;
  const user = db.data.users.find(u => u.id === session.userId);
  if (!user) return;
  user.usage.window5hr.count++;
  user.usage.weekly.count++;
  await saveDB();
}

// ── Status de cuenta ──────────────────────────────────────────
export async function getAccountStatus(token) {
  await loadDB();
  const user = await getUserByToken(token);
  if (!user) return null;
  const plan = PLANS[user.plan] || PLANS.free;
  const limits = await checkLimits(token);
  return {
    username: user.username,
    plan: user.plan,
    planName: plan.name,
    limits: plan.limits,
    remaining: limits.remaining || null,
    allowed: limits.allowed,
  };
}

// ── Upgrade por webhook de Gumroad ────────────────────────────
export async function upgradeByEmail(email, newPlan) {
  await loadDB();
  const user = db.data.users.find(u => u.gumroadEmail === email);
  if (!user) return { error: 'usuario no encontrado con ese email de Gumroad' };
  user.plan = newPlan;
  user.upgradedAt = now();
  await saveDB();
  return { success: true, username: user.username, plan: newPlan };
}

// ── Upgrade manual por admin ──────────────────────────────────
export async function upgradeByUsername(username, newPlan) {
  await loadDB();
  const user = db.data.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (!user) return { error: `usuario "${username}" no encontrado` };
  user.plan = newPlan;
  user.upgradedAt = now();
  await saveDB();
  return { success: true, username: user.username, plan: newPlan };
}

// ── Conectar email de Gumroad ─────────────────────────────────
export async function setGumroadEmail(token, email) {
  await loadDB();
  const user = await getUserByToken(token);
  if (!user) return { error: 'sesión inválida' };
  user.gumroadEmail = email.toLowerCase();
  await saveDB();
  return { success: true };
}