const enc = new TextEncoder();

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

export async function readJson(request, maxChars = 8192) {
  try {
    const text = await request.text();
    if (text.length > maxChars) return null;
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

export const clean = (v, max) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';

// Accepts 9876543210, +91 98765 43210, 09876543210 -> returns 10 digits or null
export function normalizePhone(v) {
  if (typeof v !== 'string') return null;
  let d = v.replace(/[\s\-()]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.startsWith('91') && d.length === 12) d = d.slice(2);
  else if (d.startsWith('0') && d.length === 11) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

export const toB64 = (u8) => btoa(String.fromCharCode(...u8));
export const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const toHex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
export const randomHex = (bytes = 32) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));

export function randomInt(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  let v;
  do { v = crypto.getRandomValues(new Uint32Array(1))[0]; } while (v >= limit);
  return v % max;
}

export const generateOtp = () => String(randomInt(1000000)).padStart(6, '0');

export function generateDealerId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alike characters
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[randomInt(chars.length)];
  return 'CF-' + s;
}

export function safeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// PBKDF2-SHA256. 100000 is the maximum iteration count Workers allows.
export async function hashPassword(password, saltB64) {
  const salt = saltB64 ? fromB64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return { hash: toB64(new Uint8Array(bits)), salt: toB64(salt) };
}

export async function verifyPassword(password, hash, salt) {
  const r = await hashPassword(password, salt);
  return safeEqual(r.hash, hash);
}

export async function sha256Hex(str) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(str))));
}

export async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg))));
}

export function getCookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  for (const part of c.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

export function isAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const h = request.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') && safeEqual(h.slice(7), env.ADMIN_TOKEN);
}
