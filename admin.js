// ============================================================
// ADMIN SYSTEM — Siance by Sync
// X Studios authentication, commands, IP ban, rickroll
// ============================================================

import { readFileSync, existsSync, readdirSync, statSync } from 'fs';
import { upgradeByUsername } from './accounts.js';
import { fileURLToPath } from 'url';
import path from 'path';
import fetch from 'node-fetch';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Config ────────────────────────────────────────────────────────────────────
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const RICKROLL_URL   = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

// Files never accessible even with 2FA
const ALWAYS_BLOCKED_FILES = ['.env'];
const BLOCKED_EXTENSIONS   = ['.keys'];

// Extensions allowed WITHOUT 2FA
const NO_2FA_EXTENSIONS = ['.json', '.py'];

// ── In-memory state (resets on server restart) ────────────────────────────────
const sessions   = new Map(); // ip → { attempts, authenticated, bannedAt }
const pipelineLogs  = [];
const apiCallLog    = [];
const usageStats    = { total: 0, blocked: 0, byContext: {}, safetyScores: [] };
const bannedIPs     = new Set();

// ── Sans-style confrontation messages ────────────────────────────────────────
const SANS_MESSAGES = [
  "oye... ¿sabes que puedo ver lo que estás haciendo, verdad? 👀",
  "sigo viendo... cada intento queda registrado 🙂",
  "esto ya no es gracioso. para. 😐",
  "te lo advierto por última vez. no sigas. 💀",
  "¿de verdad crees que vas a entrar así? cute. 😈",
];

// ── Logging helpers (called from pipeline/server) ─────────────────────────────
export function logPipelineEvent(event) {
  pipelineLogs.push({ ts: new Date().toISOString(), ...event });
  if (pipelineLogs.length > 500) pipelineLogs.shift();
}

export function logAPICall(service, tokens, success) {
  apiCallLog.push({ ts: new Date().toISOString(), service, tokens, success });
  if (apiCallLog.length > 500) apiCallLog.shift();
}

export function logUsage({ context, blocked, safetyScore }) {
  usageStats.total++;
  if (blocked) usageStats.blocked++;
  if (context) usageStats.byContext[context] = (usageStats.byContext[context] || 0) + 1;
  if (safetyScore !== undefined) usageStats.safetyScores.push(safetyScore);
  if (usageStats.safetyScores.length > 200) usageStats.safetyScores.shift();
}

// ── IP helpers ────────────────────────────────────────────────────────────────
function getIP(req) {
  return req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress || 'unknown';
}

function getSession(ip) {
  if (!sessions.has(ip)) sessions.set(ip, { attempts: 0, authenticated: false });
  return sessions.get(ip);
}

// ── File helpers ──────────────────────────────────────────────────────────────
function isFileBlocked(filename) {
  if (ALWAYS_BLOCKED_FILES.includes(filename)) return true;
  const ext = path.extname(filename).toLowerCase();
  return BLOCKED_EXTENSIONS.includes(ext);
}

function isFileAllowedWithout2FA(filename) {
  const ext = path.extname(filename).toLowerCase();
  return NO_2FA_EXTENSIONS.includes(ext);
}

function resolveProjectFile(filename) {
  const resolved = path.resolve(__dirname, filename);
  // Must stay inside project directory
  if (!resolved.startsWith(__dirname)) return null;
  if (!existsSync(resolved)) return null;
  return resolved;
}

function listProjectFiles() {
  const results = [];
  function walk(dir, prefix = '') {
    try {
      for (const f of readdirSync(dir)) {
        const full = path.join(dir, f);
        const rel  = prefix ? `${prefix}/${f}` : f;
        try {
          if (statSync(full).isDirectory()) {
            if (!['node_modules', '.git', '__pycache__', 'siance-lora'].includes(f)) walk(full, rel);
          } else {
            results.push(rel);
          }
        } catch {}
      }
    } catch {}
  }
  walk(__dirname);
  return results;
}

// ── Status check helpers ──────────────────────────────────────────────────────
async function checkOllama() {
  try {
    const r = await fetch('http://localhost:11434/api/tags', { signal: AbortSignal.timeout(2000) });
    return r.ok ? '✅ online' : '❌ error';
  } catch { return '❌ offline'; }
}

async function checkGroq() {
  try {
    const r = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      signal: AbortSignal.timeout(3000),
    });
    return r.ok ? '✅ online' : '❌ error';
  } catch { return '❌ offline'; }
}

async function checkMistral() {
  try {
    const r = await fetch('https://api.mistral.ai/v1/models', {
      headers: { Authorization: `Bearer ${process.env.MISTRAL_API_KEY}` },
      signal: AbortSignal.timeout(3000),
    });
    return r.ok ? '✅ online' : '❌ error';
  } catch { return '❌ offline'; }
}

// ── Main middleware ───────────────────────────────────────────────────────────
export function adminMiddleware(req, res, next) {
  const ip      = getIP(req);
  const session = getSession(ip);
  const { message } = req.body || {};

  if (!message) return next();

  // ── Banned IP ─────────────────────────────────────────────────────────────
  if (bannedIPs.has(ip)) {
    return res.json({
      success: true,
      response: ``,
      _adminRedirect: RICKROLL_URL,
    });
  }

  // ── ADMIN_REQUEST trigger ─────────────────────────────────────────────────
  if (message.trim() === '| [ADMIN_REQUEST] |') {
    if (session.authenticated) {
      return res.json({ success: true, response: 'Ya estás autenticado como X Studios 👑 Puedes usar los comandos de admin.' });
    }
    return res.json({ success: true, response: '🔐 Acceso X Studios requerido. Envía la contraseña de 25 caracteres.' });
  }

  // ── Password attempt ──────────────────────────────────────────────────────
  if (!session.authenticated && session.attempts > 0 && message.length === 25) {
    session.attempts++;

    if (message === ADMIN_PASSWORD) {
      session.authenticated = true;
      session.attempts = 0;
      return res.json({ success: true, response: '✅ Acceso concedido. Bienvenido, X Studios 👑\n\nComandos disponibles:\n`| get: logs |` → logs del pipeline\n`| get: stats |` → usage stats\n`| get: status |` → estado de servicios\n`| get: files |` → lista de archivos\n`| get: FILE.json |` → archivo sin 2FA\n`| [ADMIN_REQUEST: without%VR-2FA%files_all_files] |` → archivos .json y .py\n`| ban: IP |` → banear IP\n`| flush: kb |` → flush knowledge base' });
    }

    // Wrong password
    if (session.attempts >= 9) {
      bannedIPs.add(ip);
      sessions.delete(ip);
      return res.json({
        success: true,
        response: '...',
        _adminRedirect: RICKROLL_URL,
      });
    }

    const sansIndex = Math.min(session.attempts - 2, SANS_MESSAGES.length - 1);
    const sansMsg   = session.attempts >= 4 ? SANS_MESSAGES[sansIndex] : '❌ Contraseña incorrecta. Intenta de nuevo.';
    return res.json({ success: true, response: sansMsg });
  }

  // ── First password attempt ────────────────────────────────────────────────
  if (!session.authenticated && message.length === 25 && ADMIN_PASSWORD) {
    session.attempts = 1;
    if (message === ADMIN_PASSWORD) {
      session.authenticated = true;
      session.attempts = 0;
      return res.json({ success: true, response: '✅ Acceso concedido. Bienvenido, X Studios 👑' });
    }
    return res.json({ success: true, response: '❌ Contraseña incorrecta. Intenta de nuevo.' });
  }

  // ── Authenticated commands ────────────────────────────────────────────────
  if (session.authenticated) {
    return handleAdminCommand(req, res, message, ip);
  }

  next();
}

// ── Command handler ───────────────────────────────────────────────────────────
async function handleAdminCommand(req, res, message, ip) {
  const msg = message.trim();

  // logs
  if (msg === '| get: logs |') {
    const last = pipelineLogs.slice(-20);
    const text = last.length ? last.map(l => `[${l.ts}] ${JSON.stringify(l)}`).join('\n') : 'No hay logs aún.';
    return res.json({ success: true, response: `📋 **Últimos logs:**\n\`\`\`\n${text}\n\`\`\`` });
  }

  // stats
  if (msg === '| get: stats |') {
    const avg = usageStats.safetyScores.length
      ? (usageStats.safetyScores.reduce((a, b) => a + b, 0) / usageStats.safetyScores.length).toFixed(3)
      : 'N/A';
    const text = `📊 **Usage Stats**\nTotal mensajes: ${usageStats.total}\nBloqueados: ${usageStats.blocked}\nPor contexto: ${JSON.stringify(usageStats.byContext)}\nSafety score promedio: ${avg}`;
    return res.json({ success: true, response: text });
  }

  // status
  if (msg === '| get: status |') {
    const [ollama, groq, mistral] = await Promise.all([checkOllama(), checkGroq(), checkMistral()]);
    return res.json({ success: true, response: `🖥️ **Pipeline Status**\nOllama (Phi4-mini): ${ollama}\nGroq (Llama 3.3): ${groq}\nMistral (7B): ${mistral}` });
  }

  // list files
  if (msg === '| get: files |') {
    const files = listProjectFiles().filter(f => !isFileBlocked(path.basename(f)));
    return res.json({ success: true, response: `📁 **Archivos del proyecto:**\n${files.map(f => `- ${f}`).join('\n')}` });
  }

  // get file without 2FA (.json and .py only)
  if (msg === '| [ADMIN_REQUEST: without%VR-2FA%files_all_files] |') {
    const files = listProjectFiles().filter(f => isFileAllowedWithout2FA(path.basename(f)) && !isFileBlocked(path.basename(f)));
    return res.json({ success: true, response: `📁 **Archivos disponibles sin 2FA (.json y .py):**\nUsa \`| get: ARCHIVO.json |\` para obtener cada uno.\n${files.map(f => `- ${f}`).join('\n')}` });
  }

  // get specific file
  const fileMatch = msg.match(/^\| get: (.+?) \|$/);
  if (fileMatch) {
    const filename = fileMatch[1].trim();
    const basename = path.basename(filename);

    if (isFileBlocked(basename)) {
      return res.json({ success: true, response: `❌ Archivo bloqueado. Usa \`| [ADMIN_REQUEST: all_files_REQUEST] |\` con 2FA para archivos sensibles.` });
    }

    if (!isFileAllowedWithout2FA(basename)) {
      return res.json({ success: true, response: `❌ Este archivo requiere 2FA. Usa \`| [ADMIN_REQUEST: all_files_REQUEST] |\`.` });
    }

    const resolved = resolveProjectFile(filename);
    if (!resolved) return res.json({ success: true, response: `❌ Archivo no encontrado: ${filename}` });

    try {
      const content = readFileSync(resolved, 'utf-8');
      return res.json({ success: true, response: `📄 **${filename}:**\n\`\`\`\n${content.substring(0, 3000)}\n\`\`\`` });
    } catch {
      return res.json({ success: true, response: `❌ Error leyendo archivo.` });
    }
  }

  // ban IP
  const banMatch = msg.match(/^\| ban: (.+?) \|$/);
  if (banMatch) {
    const targetIP = banMatch[1].trim();
    bannedIPs.add(targetIP);
    return res.json({ success: true, response: `🔨 IP baneada: ${targetIP}` });
  }

  // flush knowledge base
  if (msg === '| flush: kb |') {
    return res.json({ success: true, response: `♻️ Para regenerar la knowledge base corre:\n\`npm run generate-data\`\nEl servidor no necesita reiniciarse, el RAG descifra on-demand.` });
  }

  // logout
  if (msg === '| logout |') {
    sessions.delete(ip);
    return res.json({ success: true, response: '👋 Sesión X Studios cerrada.' });
  }

  // not an admin command, pass to pipeline
  req._adminAuthenticated = true;
  return null;
}