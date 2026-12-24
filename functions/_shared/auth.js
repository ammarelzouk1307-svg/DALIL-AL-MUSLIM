export const SESSION_COOKIE = "dalil_session";
export const SESSION_SECONDS = 60 * 60 * 24 * 30;

export function apiJson(data, status = 200, extraHeaders = {}) {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(data), { status, headers });
}

export function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
}

export function randomHex(byteLength) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}

function fromHex(value) {
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export async function passwordHash(password, saltHex) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: fromHex(saltHex), iterations: 180000, hash: "SHA-256" },
    key,
    256
  );
  return Array.from(new Uint8Array(bits), value => value.toString(16).padStart(2, "0")).join("");
}

export function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function getCookie(request, name) {
  const cookies = request.headers.get("Cookie") || "";
  for (const part of cookies.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return null;
}

export function sessionCookie(token) {
  return `${SESSION_COOKIE}=${token}; Max-Age=${SESSION_SECONDS}; Path=/api; Secure; HttpOnly; SameSite=Lax`;
}

export function clearedSessionCookie() {
  return `${SESSION_COOKIE}=; Max-Age=0; Path=/api; Secure; HttpOnly; SameSite=Lax`;
}

export async function createSession(env, userId) {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
  ).bind(tokenHash, userId, now + SESSION_SECONDS, now).run();
  return sessionCookie(token);
}

export async function deleteCurrentSession(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return false;
  const tokenHash = await sha256Hex(token);
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
  return true;
}

export async function getSessionUser(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    `SELECT u.*, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
      LIMIT 1`
  ).bind(tokenHash).first();
  if (!row) return null;
  if (Number(row.expires_at) <= now) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  return row;
}

export function publicUser(row) {
  let claims = {};
  try {
    const parsed = JSON.parse(row.claims_json || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) claims = parsed;
  } catch (_) {}
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    points: Number(row.points) || 0,
    listenSeconds: Number(row.listen_seconds) || 0,
    totalAyahsListened: Number(row.total_ayahs_listened) || 0,
    activeDays: Number(row.active_days) || 0,
    lastActiveDay: row.last_active_day || null,
    lastActiveAt: Number(row.last_active_at) || 0,
    claims
  };
}

export function validUsername(value) {
  const username = String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
  return username.length >= 2 && username.length <= 28 ? username : null;
}
