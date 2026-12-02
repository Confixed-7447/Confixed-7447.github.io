// ConFixed dealer backend: ONE file, no imports, no other folders needed.
// Location in your repo:  functions/api/[[path]].js
// Handles: /api/ping  /api/register  /api/login  /api/verify-otp
//          /api/me  /api/logout  /api/admin/dealers
// Needs (Cloudflare dashboard, NOT a wrangler file):
//   D1 binding  DB   |  secrets  ADMIN_TOKEN, OTP_SECRET
//   OTP SMS (Fast2SMS): FAST2SMS_API_KEY  (+ FAST2SMS_ROUTE, FAST2SMS_SENDER_ID, FAST2SMS_MESSAGE_ID for DLT)
//   OTP_REQUIRED=false turns the OTP step off

const enc = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

async function readJson(request, maxChars = 8192) {
  try {
    const text = await request.text();
    if (text.length > maxChars) return null;
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

const clean = (v, max) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';

// Accepts 9876543210, +91 98765 43210, 09876543210 -> returns 10 digits or null
function normalizePhone(v) {
  if (typeof v !== 'string') return null;
  let d = v.replace(/[\s\-()]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.startsWith('91') && d.length === 12) d = d.slice(2);
  else if (d.startsWith('0') && d.length === 11) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

const toB64 = (u8) => btoa(String.fromCharCode(...u8));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toHex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes = 32) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));

function randomInt(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  let v;
  do { v = crypto.getRandomValues(new Uint32Array(1))[0]; } while (v >= limit);
  return v % max;
}

const generateOtp = () => String(100000 + randomInt(900000)); // 6 digits, no leading zero

function generateDealerId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alike characters
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[randomInt(chars.length)];
  return 'CF-' + s;
}

function safeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// PBKDF2-SHA256. 100000 is the maximum iteration count Workers allows.
async function hashPassword(password, saltB64) {
  const salt = saltB64 ? fromB64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return { hash: toB64(new Uint8Array(bits)), salt: toB64(salt) };
}

async function verifyPassword(password, hash, salt) {
  const r = await hashPassword(password, salt);
  return safeEqual(r.hash, hash);
}

async function sha256Hex(str) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(str))));
}

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg))));
}

function getCookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  for (const part of c.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function isAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const h = request.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') && safeEqual(h.slice(7), env.ADMIN_TOKEN);
}

// Sends the OTP to the dealer's phone using Fast2SMS (https://www.fast2sms.com).
// Settings (Cloudflare Pages -> Settings -> Variables and secrets):
//   FAST2SMS_API_KEY    (secret)  your Fast2SMS "Dev API" authorization key
//   FAST2SMS_ROUTE      optional  "otp" (default) or "dlt"
//   FAST2SMS_SENDER_ID  only for route "dlt": your approved 6-letter DLT header
//   FAST2SMS_MESSAGE_ID only for route "dlt": your approved template message ID
// The template for route "dlt" must contain exactly one variable: the OTP.
async function sendOtp(env, phone, otp) {
  // Local testing only. NEVER set DEV_MODE=true on the live site.
  if (env.DEV_MODE === 'true') {
    console.log(`[DEV] OTP for ${phone}: ${otp}`);
    return { devOtp: otp };
  }
  const apiKey = env.FAST2SMS_API_KEY || env.SMS_API_KEY;
  if (!apiKey) throw new Error('FAST2SMS_API_KEY is not set');

  const route = String(env.FAST2SMS_ROUTE || 'otp').toLowerCase();
  let payload;
  if (route === 'dlt') {
    if (!env.FAST2SMS_SENDER_ID || !env.FAST2SMS_MESSAGE_ID) {
      throw new Error('FAST2SMS_SENDER_ID and FAST2SMS_MESSAGE_ID are required for route dlt');
    }
    payload = { route: 'dlt', sender_id: env.FAST2SMS_SENDER_ID, message: env.FAST2SMS_MESSAGE_ID,
                variables_values: otp, numbers: phone };
  } else {
    // Fast2SMS sends this as "Your OTP: 123456". The OTP must be numeric.
    payload = { route: 'otp', variables_values: otp, numbers: phone };
  }

  const res = await fetch('https://www.fast2sms.com/dev/bulkV2', {
    method: 'POST',
    // Fast2SMS wants the bare key in the "authorization" header (no "Bearer ").
    headers: { authorization: apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch (e) { /* not JSON */ }

  // Fast2SMS can answer HTTP 200 with {"return": false}, so check the body, not only the status.
  if (!res.ok || data.return !== true) {
    const reason = Array.isArray(data.message) ? data.message.join(' ') : (data.message || text);
    throw new Error(`Fast2SMS rejected the request (HTTP ${res.status}, code ${data.status_code ?? 'n/a'}): ${String(reason).slice(0, 200)}`);
  }
  return {};
}

// POST /api/register
// Body: { name, phone, shopName, address, password }
// The account is created as "pending" and cannot log in until approved.
async function handleRegister({ request, env }) {
  const body = await readJson(request);
  if (!body) return json({ error: 'Invalid request.' }, 400);

  const name = clean(body.name, 80);
  const shopName = clean(body.shopName, 120);
  const address = clean(body.address, 300);
  const phone = normalizePhone(body.phone);
  const password = typeof body.password === 'string' ? body.password : '';

  const errors = [];
  if (name.length < 2) errors.push('Enter your name.');
  if (!phone) errors.push('Enter a valid 10-digit mobile number.');
  if (shopName.length < 2) errors.push('Enter your shop name.');
  if (address.length < 10) errors.push('Enter your full address.');
  if (password.length < 8 || password.length > 100) errors.push('Password must be 8 to 100 characters.');
  if (errors.length) return json({ error: errors.join(' ') }, 400);

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const recent = await env.DB
    .prepare('SELECT COUNT(*) AS c FROM dealers WHERE registration_ip = ? AND created_at > ?')
    .bind(ip, Date.now() - 3600 * 1000).first();
  if (recent && recent.c >= 5) {
    return json({ error: 'Too many registrations from this network. Please try later.' }, 429);
  }

  const { hash, salt } = await hashPassword(password);

  for (let i = 0; i < 5; i++) {
    const dealerId = generateDealerId();
    try {
      await env.DB.prepare(
        `INSERT INTO dealers (dealer_id, name, phone, shop_name, address, password_hash, password_salt,
                              status, registration_ip, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
        .bind(dealerId, name, phone, shopName, address, hash, salt, ip, Date.now()).run();
      return json({
        message: 'Registration received. Your account is inactive until ConFixed verifies and approves it. Keep your Dealer ID safe.',
        dealerId,
        status: 'pending',
      }, 201);
    } catch (e) {
      const msg = String(e && e.message);
      if (msg.includes('dealers.phone')) {
        return json({ error: 'This mobile number is already registered.' }, 409);
      }
      if (!msg.includes('dealers.dealer_id')) throw e; // retry only on ID collision
    }
  }
  return json({ error: 'Could not create the account. Please try again.' }, 500);
}


const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const OTP_TTL_MS = 5 * 60 * 1000;

// POST /api/login
// Body: { dealerId, password }
// Step 1 of login: checks Dealer ID + password, then sends an OTP.
async function handleLogin({ request, env }) {
  const body = await readJson(request);
  if (!body) return json({ error: 'Invalid request.' }, 400);

  // Dealers can log in with their mobile number OR their Dealer ID.
  const loginId = clean(String(body.dealerId ?? body.login ?? ''), 30);
  const loginPhone = normalizePhone(loginId);
  const password = typeof body.password === 'string' ? body.password.slice(0, 100) : '';
  const BAD = () => json({ error: 'Invalid mobile number / Dealer ID or password.' }, 401);
  if (!loginId || !password) return BAD();

  const now = Date.now();
  const dealer = loginPhone
    ? await env.DB.prepare('SELECT * FROM dealers WHERE phone = ?').bind(loginPhone).first()
    : await env.DB.prepare('SELECT * FROM dealers WHERE dealer_id = ?').bind(loginId.toUpperCase()).first();

  if (!dealer) {
    await hashPassword(password); // keep response time similar for unknown accounts
    return BAD();
  }
  const dealerId = dealer.dealer_id;
  if (dealer.locked_until > now) {
    return json({ error: 'Too many failed attempts. Try again in a few minutes.' }, 429);
  }

  const ok = await verifyPassword(password, dealer.password_hash, dealer.password_salt);
  if (!ok) {
    const fails = dealer.failed_attempts + 1;
    if (fails >= MAX_FAILS) {
      await env.DB.prepare('UPDATE dealers SET failed_attempts = 0, locked_until = ? WHERE dealer_id = ?')
        .bind(now + LOCK_MS, dealerId).run();
    } else {
      await env.DB.prepare('UPDATE dealers SET failed_attempts = ? WHERE dealer_id = ?')
        .bind(fails, dealerId).run();
    }
    return BAD();
  }
  await env.DB.prepare('UPDATE dealers SET failed_attempts = 0 WHERE dealer_id = ?').bind(dealerId).run();

  // Password is correct. Only now do we reveal the approval status.
  if (dealer.status === 'pending') {
    return json({ error: 'Your account is pending verification by ConFixed.', status: 'pending' }, 403);
  }
  if (dealer.status !== 'active') {
    return json({ error: 'Your account is not active. Please contact ConFixed.', status: dealer.status }, 403);
  }

  // OTP step can be switched off (OTP_REQUIRED=false) until an SMS provider is connected.
  if (env.OTP_REQUIRED === 'false') return startSession(env, dealer, now);

  // Create and send the OTP.
  if (!env.OTP_SECRET) return json({ error: 'Server is not configured.' }, 500);
  const otp = generateOtp();
  const challengeId = randomHex(16);
  const otpHash = await hmacHex(env.OTP_SECRET, `${challengeId}:${otp}`);

  await env.DB.batch([
    env.DB.prepare('DELETE FROM otps WHERE dealer_id = ? OR expires_at < ?').bind(dealerId, now),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare(`INSERT INTO otps (challenge_id, dealer_id, otp_hash, expires_at, created_at)
                    VALUES (?, ?, ?, ?, ?)`).bind(challengeId, dealerId, otpHash, now + OTP_TTL_MS, now),
  ]);

  let sent;
  try {
    sent = await sendOtp(env, dealer.phone, otp);
  } catch (e) {
    console.error('OTP send failed:', e && e.message);
    const out502 = { error: 'Could not send OTP. Please try again.' };
    // Temporary debugging aid: set OTP_DEBUG=true to see the real reason on screen.
    if (env.OTP_DEBUG === 'true') out502.detail = String((e && e.message) || e).slice(0, 300);
    return json(out502, 502);
  }

  const out = {
    otpRequired: true,
    challengeId,
    phoneHint: 'XXXXXX' + dealer.phone.slice(-4),
    expiresInSeconds: OTP_TTL_MS / 1000,
  };
  if (sent && sent.devOtp) out.devOtp = sent.devOtp; // only when DEV_MODE=true
  return json(out);
}


const MAX_OTP_TRIES = 5;
const SESSION_SECONDS = 8 * 60 * 60;

// POST /api/verify-otp
// Body: { challengeId, otp }
// Step 2 of login: checks the OTP and starts a session (HttpOnly cookie).
async function handleVerifyOtp({ request, env }) {
  const body = await readJson(request);
  if (!body) return json({ error: 'Invalid request.' }, 400);

  const challengeId = clean(body.challengeId, 64);
  const otp = clean(String(body.otp ?? ''), 6);
  const BAD = () => json({ error: 'Invalid or expired OTP.' }, 401);
  if (!challengeId || !/^\d{6}$/.test(otp) || !env.OTP_SECRET) return BAD();

  const now = Date.now();
  const row = await env.DB.prepare('SELECT * FROM otps WHERE challenge_id = ?').bind(challengeId).first();
  if (!row || row.used || row.expires_at < now || row.attempts >= MAX_OTP_TRIES) return BAD();

  await env.DB.prepare('UPDATE otps SET attempts = attempts + 1 WHERE challenge_id = ?').bind(challengeId).run();

  const expected = await hmacHex(env.OTP_SECRET, `${challengeId}:${otp}`);
  if (!safeEqual(expected, row.otp_hash)) return BAD();

  const dealer = await env.DB.prepare(
    "SELECT dealer_id, name, shop_name FROM dealers WHERE dealer_id = ? AND status = 'active'")
    .bind(row.dealer_id).first();
  if (!dealer) return BAD();

  return startSession(env, dealer, now, [
    env.DB.prepare('UPDATE otps SET used = 1 WHERE challenge_id = ?').bind(challengeId),
  ]);
}

// Creates a login session and returns the response with the session cookie.
async function startSession(env, dealer, now, extraStatements = []) {
  const token = randomHex(32);
  await env.DB.batch([
    ...extraStatements,
    env.DB.prepare('INSERT INTO sessions (token_hash, dealer_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(token), dealer.dealer_id, now + SESSION_SECONDS * 1000, now),
  ]);
  return json(
    { success: true, dealer: { dealerId: dealer.dealer_id, name: dealer.name, shopName: dealer.shop_name } },
    200,
    { 'Set-Cookie': `cf_dealer=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_SECONDS}` },
  );
}


// GET /api/me  -> returns the logged-in dealer (use this to protect dealer-only pages)
async function handleMe({ request, env }) {
  const token = getCookie(request, 'cf_dealer');
  if (!token) return json({ error: 'Not logged in.' }, 401);
  const row = await env.DB.prepare(
    `SELECT d.dealer_id, d.name, d.shop_name FROM sessions s
     JOIN dealers d ON d.dealer_id = s.dealer_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND d.status = 'active'`)
    .bind(await sha256Hex(token), Date.now()).first();
  if (!row) return json({ error: 'Not logged in.' }, 401);
  return json({ dealerId: row.dealer_id, name: row.name, shopName: row.shop_name });
}


// POST /api/logout
async function handleLogout({ request, env }) {
  const token = getCookie(request, 'cf_dealer');
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  return json({ success: true }, 200, {
    'Set-Cookie': 'cf_dealer=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0',
  });
}


// Admin only. Header: Authorization: Bearer <ADMIN_TOKEN>
// Also protect /api/admin/* with Cloudflare Access for extra safety.

// GET /api/admin/dealers?status=pending   (pending | active | rejected | suspended | all)
async function adminList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const status = new URL(request.url).searchParams.get('status') || 'pending';
  const cols = 'dealer_id, name, phone, shop_name, address, status, created_at, approved_at';
  const q = status === 'all'
    ? env.DB.prepare(`SELECT ${cols} FROM dealers ORDER BY created_at DESC LIMIT 200`)
    : env.DB.prepare(`SELECT ${cols} FROM dealers WHERE status = ? ORDER BY created_at DESC LIMIT 200`).bind(status);
  const { results } = await q.all();
  return json({ dealers: results });
}

// POST /api/admin/dealers
// Body: { dealerId: "CF-XXXXXX", action: "approve" | "reject" | "suspend" | "reactivate" }
async function adminAction({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const body = await readJson(request);
  if (!body) return json({ error: 'Invalid request.' }, 400);

  const dealerId = clean(body.dealerId, 20).toUpperCase();
  const map = { approve: 'active', reactivate: 'active', reject: 'rejected', suspend: 'suspended' };
  const status = map[body.action];
  if (!dealerId || !status) return json({ error: 'dealerId and a valid action are required.' }, 400);

  const now = Date.now();
  const r = await env.DB.prepare(
    `UPDATE dealers SET status = ?, failed_attempts = 0, locked_until = 0,
            approved_at = CASE WHEN ? = 'active' THEN ? ELSE approved_at END
     WHERE dealer_id = ?`).bind(status, status, now, dealerId).run();
  if (!r.meta.changes) return json({ error: 'Dealer not found.' }, 404);

  if (status !== 'active') { // cut off any open sessions
    await env.DB.prepare('DELETE FROM sessions WHERE dealer_id = ?').bind(dealerId).run();
  }
  return json({ success: true, dealerId, status });
}


// ---------- Router ----------
async function handlePing({ env }) {
  // Shows only true/false, never the secret values. Use it to check your setup.
  let tables = false;
  if (env.DB) {
    try {
      await env.DB.prepare('SELECT 1 FROM dealers LIMIT 1').first();
      await env.DB.prepare('SELECT 1 FROM otps LIMIT 1').first();
      await env.DB.prepare('SELECT 1 FROM sessions LIMIT 1').first();
      tables = true;
    } catch (e) { tables = false; }
  }
  return json({
    ok: true,
    database: !!env.DB,
    tables,
    otpSecret: !!env.OTP_SECRET,
    adminToken: !!env.ADMIN_TOKEN,
    otpRequired: env.OTP_REQUIRED !== 'false',
    smsReady: !!(env.FAST2SMS_API_KEY || env.SMS_API_KEY) || env.DEV_MODE === 'true',
    smsRoute: String(env.FAST2SMS_ROUTE || 'otp').toLowerCase(),
  });
}

const ROUTES = {
  'GET /api/ping': handlePing,
  'POST /api/register': handleRegister,
  'POST /api/login': handleLogin,
  'POST /api/verify-otp': handleVerifyOtp,
  'GET /api/me': handleMe,
  'POST /api/logout': handleLogout,
  'GET /api/admin/dealers': adminList,
  'POST /api/admin/dealers': adminAction,
};

export async function onRequest({ request, env }) {
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const handler = ROUTES[`${request.method} ${path}`];
  if (!handler) {
    const known = Object.keys(ROUTES).some((k) => k.endsWith(' ' + path));
    return json({ error: known ? 'Method not allowed.' : 'Not found.' }, known ? 405 : 404);
  }
  if (handler !== handlePing && !env.DB) {
    return json({ error: 'Database is not configured (missing D1 binding named DB).' }, 503);
  }
  try {
    return await handler({ request, env });
  } catch (e) {
    const msg = String((e && e.message) || e);
    console.error('Unhandled error:', msg);
    if (/no such table/i.test(msg)) {
      return json({ error: 'Database tables are missing. Run schema.sql in the D1 console.' }, 503);
    }
    return json({ error: 'Server error.' }, 500);
  }
}
