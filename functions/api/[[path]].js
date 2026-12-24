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
  const h = request.headers.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) return false;
  const t = h.slice(7);
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const cms = /^\/api\/admin\/(products|upload-image|email|site|seo|gallery|footer)/.test(path);           // website-content endpoints
  const readProducts = request.method === 'GET' && path === '/api/admin/products'; // loyalty may read the product list
  const ok = (v) => !!v && safeEqual(t, v);
  return ok(env.ADMIN_TOKEN) || (cms && ok(env.CMS_ADMIN_TOKEN)) || ((!cms || readProducts) && ok(env.LOYALTY_ADMIN_TOKEN));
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
  const sp = new URL(request.url).searchParams;
  const status = sp.get('status') || 'pending';
  const q = '%' + clean(sp.get('q') || '', 40).replace(/[%_]/g, '') + '%';
  const { results } = await env.DB.prepare(
    `SELECT d.dealer_id, d.name, d.phone, d.shop_name, d.address, d.status, d.created_at, d.approved_at,
       COALESCE((SELECT SUM(points) FROM points_ledger l WHERE l.dealer_id = d.dealer_id), 0) AS balance,
       COALESCE((SELECT SUM(points) FROM points_ledger l WHERE l.dealer_id = d.dealer_id AND l.type = 'scan'), 0) AS lifetime,
       COALESCE((SELECT SUM(z.amount_inr) FROM prizes z WHERE z.redeemed_by = d.dealer_id AND z.status = 'redeemed'), 0) AS cash_paid,
       (SELECT COALESCE(SUM(i.total - i.paid), 0) FROM invoices i WHERE i.dealer_id = d.dealer_id AND i.status IN ('unpaid','part')) AS outstanding,
       (SELECT COUNT(*) FROM invoices i WHERE i.dealer_id = d.dealer_id AND i.status != 'void') AS bill_count
     FROM dealers d WHERE (?1 = 'all' OR d.status = ?1)
       AND (d.name LIKE ?2 OR d.phone LIKE ?2 OR d.shop_name LIKE ?2 OR d.dealer_id LIKE ?2)
     ORDER BY d.created_at DESC LIMIT 300`).bind(status, q).all();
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


// ================= Rewards: coupons, points, milestones, redemptions =================
// Tables are created automatically on first use (no manual SQL needed).
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
const REDEEM_MIN = { cash: 500, bill_adjustment: 200, gift_card: 500 }; // minimum points per request (change freely)
const pointValue = (env) => (Number(env.POINT_VALUE_INR) > 0 ? Number(env.POINT_VALUE_INR) : 1); // Rs per point
const claimDeducts = (env) => env.MILESTONE_CLAIM_DEDUCTS !== 'false'; // claiming a milestone costs its points unless set to 'false'
let rewardsReady = false;

async function ensureRewards(env) {
  if (rewardsReady) return;
  const T = [
    `CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, points INTEGER NOT NULL CHECK (points > 0), active INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS coupons (id INTEGER PRIMARY KEY AUTOINCREMENT, code_hash TEXT NOT NULL UNIQUE, code_hint TEXT NOT NULL, product_id INTEGER NOT NULL, points INTEGER NOT NULL, batch TEXT, status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused','used','void')), used_by TEXT, used_at INTEGER, claim_id TEXT, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_coupons_claim ON coupons(claim_id)`,
    `CREATE TABLE IF NOT EXISTS points_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, dealer_id TEXT NOT NULL, points INTEGER NOT NULL, type TEXT NOT NULL CHECK (type IN ('scan','redeem','refund','adjust')), ref TEXT, note TEXT, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_ledger_dealer ON points_ledger(dealer_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS redemptions (id TEXT PRIMARY KEY, dealer_id TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('cash','bill_adjustment','gift_card')), points INTEGER NOT NULL, amount_inr REAL NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), admin_note TEXT, created_at INTEGER NOT NULL, processed_at INTEGER)`,
    `CREATE TABLE IF NOT EXISTS milestones (id INTEGER PRIMARY KEY AUTOINCREMENT, points INTEGER NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT)`,
    `CREATE TABLE IF NOT EXISTS achievements (dealer_id TEXT NOT NULL, milestone_id INTEGER NOT NULL, unlocked_at INTEGER NOT NULL, PRIMARY KEY (dealer_id, milestone_id))`,
    `CREATE TABLE IF NOT EXISTS milestone_claims (dealer_id TEXT NOT NULL, milestone_id INTEGER NOT NULL, points INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','fulfilled','rejected')), admin_note TEXT, created_at INTEGER NOT NULL, processed_at INTEGER, PRIMARY KEY (dealer_id, milestone_id))`,
    `CREATE TABLE IF NOT EXISTS scan_limits (dealer_id TEXT PRIMARY KEY, fails INTEGER NOT NULL, window_start INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS app_meta (k TEXT PRIMARY KEY, v TEXT)`,
    `CREATE TABLE IF NOT EXISTS dealer_documents (dealer_id TEXT NOT NULL, kind TEXT NOT NULL, image_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (dealer_id, kind))`,
    `CREATE TABLE IF NOT EXISTS stock_items (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'pcs', qty REAL NOT NULL DEFAULT 0 CHECK (qty >= 0), price_inr REAL NOT NULL DEFAULT 0, reorder_level REAL NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS stock_moves (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, change REAL NOT NULL, reason TEXT NOT NULL, ref TEXT, note TEXT, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_stock_moves_item ON stock_moves(item_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_no TEXT NOT NULL UNIQUE, dealer_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','part','paid','void')), subtotal REAL NOT NULL, tax_pct REAL NOT NULL DEFAULT 0, tax REAL NOT NULL DEFAULT 0, total REAL NOT NULL, paid REAL NOT NULL DEFAULT 0, due_at INTEGER, note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_invoices_dealer ON invoices(dealer_id, status)`,
    `CREATE TABLE IF NOT EXISTS invoice_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, item_id INTEGER, description TEXT NOT NULL, qty REAL NOT NULL, rate REAL NOT NULL, amount REAL NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_invoice_lines_inv ON invoice_lines(invoice_id)`,
    `CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, dealer_id TEXT NOT NULL, amount REAL NOT NULL CHECK (amount > 0), method TEXT, ref TEXT, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_payments_dealer ON payments(dealer_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS email_log (id INTEGER PRIMARY KEY AUTOINCREMENT, recipients TEXT NOT NULL, subject TEXT NOT NULL, status TEXT NOT NULL, detail TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS site_content (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS cash_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, dealer_id TEXT NOT NULL, amount_inr INTEGER NOT NULL CHECK (amount_inr > 0), status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), note TEXT, created_at INTEGER NOT NULL, decided_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_cash_claims_dealer ON cash_claims(dealer_id, status)`,
    `CREATE TABLE IF NOT EXISTS payout_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, payout_id INTEGER NOT NULL UNIQUE, dealer_id TEXT NOT NULL, amount_inr INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), note TEXT, created_at INTEGER NOT NULL, decided_at INTEGER)`,
    `CREATE TABLE IF NOT EXISTS manual_payouts (id INTEGER PRIMARY KEY AUTOINCREMENT, dealer_id TEXT NOT NULL, contractor_name TEXT NOT NULL, phone TEXT, product TEXT, amount_inr INTEGER NOT NULL CHECK (amount_inr BETWEEN 10 AND 50000), note TEXT, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_manual_dealer ON manual_payouts(dealer_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS prizes (id INTEGER PRIMARY KEY AUTOINCREMENT, coupon_id INTEGER NOT NULL UNIQUE, code_hash TEXT NOT NULL UNIQUE, code_hint TEXT NOT NULL, amount_inr INTEGER NOT NULL CHECK (amount_inr BETWEEN 10 AND 500), status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused','redeemed','void')), redeemed_by TEXT, redeemed_at INTEGER, claim_id TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS settlements (id TEXT PRIMARY KEY, dealer_id TEXT NOT NULL, total_inr INTEGER NOT NULL, prize_count INTEGER NOT NULL, method TEXT NOT NULL CHECK (method IN ('bill_adjustment','paid_to_dealer')), note TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')), created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS product_images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  ];
  await env.DB.batch(T.map((q) => env.DB.prepare(q)));
  // Website-content columns on products (added to existing databases automatically)
  const have = (await env.DB.prepare('PRAGMA table_info(products)').all()).results.map((r) => r.name);
  const want = { published: 'INTEGER NOT NULL DEFAULT 0', category: 'TEXT', description: 'TEXT', price: 'TEXT', image_id: 'TEXT', sort_order: 'INTEGER NOT NULL DEFAULT 0' };
  for (const [col, def] of Object.entries(want)) {
    if (!have.includes(col)) await env.DB.prepare(`ALTER TABLE products ADD COLUMN ${col} ${def}`).run();
  }
  const cHave = (await env.DB.prepare('PRAGMA table_info(coupons)').all()).results.map((r) => r.name);
  if (!cHave.includes('prize_inr')) await env.DB.prepare('ALTER TABLE coupons ADD COLUMN prize_inr INTEGER NOT NULL DEFAULT 0').run(); // legacy, no longer used
  const pCols = (await env.DB.prepare('PRAGMA table_info(prizes)').all()).results.map((r) => r.name);
  if (!pCols.includes('settlement')) await env.DB.prepare("ALTER TABLE prizes ADD COLUMN settlement TEXT NOT NULL DEFAULT 'pending'").run();
  if (!pCols.includes('settled_at')) await env.DB.prepare('ALTER TABLE prizes ADD COLUMN settled_at INTEGER').run();
  if (!pCols.includes('settle_note')) await env.DB.prepare('ALTER TABLE prizes ADD COLUMN settle_note TEXT').run();
  if (!pCols.includes('contractor_ref')) await env.DB.prepare('ALTER TABLE prizes ADD COLUMN contractor_ref TEXT').run();
  const siCols = (await env.DB.prepare('PRAGMA table_info(stock_items)').all()).results.map((r) => r.name);
  if (!siCols.includes('gst_rate')) await env.DB.prepare('ALTER TABLE stock_items ADD COLUMN gst_rate REAL NOT NULL DEFAULT 0').run();
  if (!siCols.includes('price_incl_gst')) await env.DB.prepare('ALTER TABLE stock_items ADD COLUMN price_incl_gst INTEGER NOT NULL DEFAULT 0').run();
  const ilCols = (await env.DB.prepare('PRAGMA table_info(invoice_lines)').all()).results.map((r) => r.name);
  if (!ilCols.includes('gst_rate')) await env.DB.prepare('ALTER TABLE invoice_lines ADD COLUMN gst_rate REAL NOT NULL DEFAULT 0').run();
  if (!ilCols.includes('tax')) await env.DB.prepare('ALTER TABLE invoice_lines ADD COLUMN tax REAL NOT NULL DEFAULT 0').run();
  const dCols = (await env.DB.prepare('PRAGMA table_info(dealers)').all()).results.map((r) => r.name);
  if (!dCols.includes('upi_id')) await env.DB.prepare('ALTER TABLE dealers ADD COLUMN upi_id TEXT').run();
  if (!dCols.includes('credit_limit')) await env.DB.prepare('ALTER TABLE dealers ADD COLUMN credit_limit REAL NOT NULL DEFAULT 0').run();
  if (!cHave.includes('batch_id')) await env.DB.prepare('ALTER TABLE coupons ADD COLUMN batch_id TEXT').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_coupons_batch ON coupons(batch_id)').run();
  const zHave = (await env.DB.prepare('PRAGMA table_info(prizes)').all()).results.map((r) => r.name);
  if (!zHave.includes('settlement_id')) await env.DB.prepare('ALTER TABLE prizes ADD COLUMN settlement_id TEXT').run();
  // one-time migration (bill adjustments removed): revert them to Pending and cancel the receipts that created them
  const mig = await env.DB.prepare("SELECT v FROM app_meta WHERE k = 'no_bill_v1'").first();
  if (!mig) {
    const hasReceipts = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settlements'").first();
    await env.DB.batch([
      ...(hasReceipts ? [env.DB.prepare("UPDATE settlements SET status = 'cancelled' WHERE method = 'bill_adjustment' AND status = 'active'")] : []),
      env.DB.prepare("UPDATE prizes SET settlement = 'pending', settled_at = NULL, settle_note = NULL, settlement_id = NULL WHERE settlement = 'bill'"),
      env.DB.prepare("INSERT OR REPLACE INTO app_meta (k, v) VALUES ('no_bill_v1', '1')"),
    ]);
  }
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_prizes_dealer ON prizes(redeemed_by, redeemed_at)').run();
  const seed = await env.DB.prepare("INSERT OR IGNORE INTO app_meta (k, v) VALUES ('milestones_seeded', '1')").run();
  if (seed.meta.changes) {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO milestones (points, title, description) VALUES (1000, 'ConFixed T-Shirt', 'Free ConFixed branded T-shirt')"),
      env.DB.prepare("INSERT OR IGNORE INTO milestones (points, title, description) VALUES (5000, 'Dealer Tour', 'Sponsored ConFixed dealer tour')"),
    ]);
  }
  rewardsReady = true;
}

async function authDealer(request, env) {
  const token = getCookie(request, 'cf_dealer');
  if (!token) return null;
  return env.DB.prepare(
    `SELECT d.dealer_id, d.name, d.shop_name FROM sessions s JOIN dealers d ON d.dealer_id = s.dealer_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND d.status = 'active'`)
    .bind(await sha256Hex(token), Date.now()).first();
}

function normalizeCode(v) {
  const c = String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 12 && [...c].every((ch) => CODE_CHARS.includes(ch)) ? c : null;
}
const couponHash = (env, code) => hmacHex(env.COUPON_SECRET || env.OTP_SECRET, 'coupon:' + code);

// Prize codes are completely independent from the points QR code: own table, own random code, own hash (prefix + optional PRIZE_SECRET).
const prizeHash = (env, code) => hmacHex(env.PRIZE_SECRET || env.COUPON_SECRET || env.OTP_SECRET, 'prize:' + code);
function normalizePrizeCode(v) { const c = String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return c.length === 8 && [...c].every((ch) => CODE_CHARS.includes(ch)) ? c : null; }
function newPrizeCode() { let c = ''; for (let i = 0; i < 8; i++) c += CODE_CHARS[randomInt(CODE_CHARS.length)]; return c.slice(0, 4) + '-' + c.slice(4); }
async function limitLocked(env, key, now) { const r = await env.DB.prepare('SELECT locked_until FROM scan_limits WHERE dealer_id = ?').bind(key).first(); return !!r && r.locked_until > now; }
async function limitFail(env, key, now) { // 8 wrong codes within 10 minutes locks that action for 30 minutes
  await env.DB.prepare(
    `INSERT INTO scan_limits (dealer_id, fails, window_start, locked_until) VALUES (?1, 1, ?2, 0)
     ON CONFLICT(dealer_id) DO UPDATE SET
       fails = CASE WHEN ?2 - window_start > 600000 THEN 1 ELSE fails + 1 END,
       window_start = CASE WHEN ?2 - window_start > 600000 THEN ?2 ELSE window_start END,
       locked_until = CASE WHEN (CASE WHEN ?2 - window_start > 600000 THEN 1 ELSE fails + 1 END) >= 8 THEN ?3 ELSE locked_until END`)
    .bind(key, now, now + 30 * 60000).run();
}
function newCouponCode() {
  let s = '';
  for (let i = 0; i < 12; i++) s += CODE_CHARS[randomInt(CODE_CHARS.length)];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

// balance = spendable points; lifetime = total ever earned by scanning (drives milestones)
async function totals(env, dealerId) {
  const r = await env.DB.prepare(
    `SELECT COALESCE(SUM(points),0) AS balance,
            COALESCE(SUM(CASE WHEN type='scan' THEN points ELSE 0 END),0) AS lifetime
     FROM points_ledger WHERE dealer_id = ?`).bind(dealerId).first();
  return { balance: r.balance, lifetime: r.lifetime };
}

// Unlocks every milestone the dealer has reached and returns the newly unlocked ones.
async function syncAchievements(env, dealerId, lifetime) {
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.points, m.title, m.description FROM milestones m
     WHERE m.points <= ? AND NOT EXISTS (SELECT 1 FROM achievements a WHERE a.dealer_id = ? AND a.milestone_id = m.id)
     ORDER BY m.points`).bind(lifetime, dealerId).all();
  if (results.length) {
    await env.DB.batch(results.map((m) =>
      env.DB.prepare('INSERT OR IGNORE INTO achievements (dealer_id, milestone_id, unlocked_at) VALUES (?, ?, ?)')
        .bind(dealerId, m.id, Date.now())));
  }
  return results;
}

// POST /api/rewards/scan  { code }
async function handleScan({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  if (!(env.COUPON_SECRET || env.OTP_SECRET)) return json({ error: 'Server is not configured.' }, 500);
  const body = await readJson(request);
  const now = Date.now();

  const lim = await env.DB.prepare('SELECT locked_until FROM scan_limits WHERE dealer_id = ?').bind(dealer.dealer_id).first();
  if (lim && lim.locked_until > now) return json({ error: 'Too many invalid attempts. Please try again later.' }, 429);

  const invalid = async () => { // 8 wrong codes within 10 minutes locks scanning for 30 minutes
    await env.DB.prepare(
      `INSERT INTO scan_limits (dealer_id, fails, window_start, locked_until) VALUES (?1, 1, ?2, 0)
       ON CONFLICT(dealer_id) DO UPDATE SET
         fails = CASE WHEN ?2 - window_start > 600000 THEN 1 ELSE fails + 1 END,
         window_start = CASE WHEN ?2 - window_start > 600000 THEN ?2 ELSE window_start END,
         locked_until = CASE WHEN (CASE WHEN ?2 - window_start > 600000 THEN 1 ELSE fails + 1 END) >= 8 THEN ?3 ELSE locked_until END`)
      .bind(dealer.dealer_id, now, now + 30 * 60000).run();
    return json({ error: 'Invalid coupon code.' }, 400);
  };

  const code = normalizeCode(body && body.code);
  if (!code) return invalid();
  const hash = await couponHash(env, code);
  const c = await env.DB.prepare(
    'SELECT c.status, c.points, p.name FROM coupons c JOIN products p ON p.id = c.product_id WHERE c.code_hash = ?')
    .bind(hash).first();
  if (!c) return invalid();
  if (c.status === 'used') return json({ error: 'This coupon has already been used.' }, 409);
  if (c.status !== 'unused') return json({ error: 'This coupon is not valid.' }, 400);

  // Claim + credit in ONE atomic batch: the ledger row is only written if this request won the claim.
  const claim = randomHex(12);
  const r = await env.DB.batch([
    env.DB.prepare(`UPDATE coupons SET status='used', used_by=?, used_at=?, claim_id=? WHERE code_hash=? AND status='unused'`)
      .bind(dealer.dealer_id, now, claim, hash),
    env.DB.prepare(`INSERT INTO points_ledger (dealer_id, points, type, ref, note, created_at)
                    SELECT ?, c.points, 'scan', ?, ?, ? FROM coupons c WHERE c.claim_id = ?`)
      .bind(dealer.dealer_id, claim, c.name, now, claim),
  ]);
  if (!r[0].meta.changes) return json({ error: 'This coupon has already been used.' }, 409);

  const t = await totals(env, dealer.dealer_id);
  const unlocked = await syncAchievements(env, dealer.dealer_id, t.lifetime);
  return json({ success: true, product: c.name, points: c.points, ...t, unlocked });
}

// GET /api/rewards/summary
async function handleSummary({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const id = dealer.dealer_id;
  const t = await totals(env, id);
  const fresh = await syncAchievements(env, id, t.lifetime);
  const [ms, hist, reds, cashR, recentR] = await Promise.all([
    env.DB.prepare(`SELECT m.id, m.points, m.title, m.description, a.unlocked_at, c.status AS claim_status FROM milestones m
                    LEFT JOIN achievements a ON a.milestone_id = m.id AND a.dealer_id = ?1
                    LEFT JOIN milestone_claims c ON c.milestone_id = m.id AND c.dealer_id = ?1 ORDER BY m.points`).bind(id).all(),
    env.DB.prepare('SELECT points, type, note, created_at FROM points_ledger WHERE dealer_id = ? ORDER BY id DESC LIMIT 300').bind(id).all(),
    env.DB.prepare('SELECT id, type, points, amount_inr, status, admin_note, created_at FROM redemptions WHERE dealer_id = ? ORDER BY created_at DESC LIMIT 10').bind(id).all(),
    env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_inr), 0) AS inr FROM prizes WHERE redeemed_by = ? AND status = 'redeemed'").bind(id).first(),
    env.DB.prepare("SELECT amount_inr, redeemed_at FROM prizes WHERE redeemed_by = ? AND status = 'redeemed' ORDER BY redeemed_at DESC LIMIT 8").bind(id).all(),
  ]);
  return json({
    dealer: { dealerId: id, name: dealer.name, shopName: dealer.shop_name }, ...t,
    milestones: ms.results, newlyUnlocked: fresh.map((m) => m.id),
    history: hist.results, redemptions: reds.results, cashPaid: await cashTotals(env, id), manualPayouts: await manualPayoutList(env, id),
    receipts: (await env.DB.prepare("SELECT id, total_inr, prize_count, method, created_at FROM settlements WHERE dealer_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 5").bind(id).all()).results, recentPrizes: recentR.results,
    rules: { minPoints: REDEEM_MIN, pointValueInr: pointValue(env), milestoneClaimDeducts: claimDeducts(env) },
  });
}

// POST /api/rewards/redeem  { type: cash|bill_adjustment|gift_card, points, note }
async function handleRedeem({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const body = (await readJson(request)) || {};
  const type = String(body.type);
  const points = Number(body.points);
  const note = clean(body.note, 200);
  if (!REDEEM_MIN[type]) return json({ error: 'Choose a redemption type.' }, 400);
  if (!Number.isInteger(points) || points < REDEEM_MIN[type] || points > 1000000) {
    return json({ error: `Minimum for this option is ${REDEEM_MIN[type]} points.` }, 400);
  }
  if (note.length < 3) return json({ error: 'Add details (UPI ID / bill number / gift card preference).' }, 400);

  const id = 'RD-' + randomHex(4).toUpperCase();
  const now = Date.now();
  const amount = Math.round(points * pointValue(env) * 100) / 100;
  // Deduct + create request atomically; the deduction only happens if the balance is enough.
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO points_ledger (dealer_id, points, type, ref, note, created_at)
                    SELECT ?, ?, 'redeem', ?, ?, ? WHERE (SELECT COALESCE(SUM(points),0) FROM points_ledger WHERE dealer_id = ?) >= ?`)
      .bind(dealer.dealer_id, -points, id, type, now, dealer.dealer_id, points),
    env.DB.prepare(`INSERT INTO redemptions (id, dealer_id, type, points, amount_inr, note, status, created_at)
                    SELECT ?, ?, ?, ?, ?, ?, 'pending', ? WHERE EXISTS (SELECT 1 FROM points_ledger WHERE ref = ? AND type = 'redeem')`)
      .bind(id, dealer.dealer_id, type, points, amount, note, now, id),
  ]);
  if (!r[1].meta.changes) return json({ error: 'Not enough points.' }, 400);
  return json({ success: true, id, amountInr: amount, ...(await totals(env, dealer.dealer_id)) }, 201);
}

// ---------- Admin (Bearer ADMIN_TOKEN) ----------
// ---------- Product CMS (admin) ----------
const slugSku = (v) => String(v).toUpperCase().replace(/^CONFIXED\s+/, '').replace(/[^A-Z0-9_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

// GET /api/admin/products -> every product with its website fields and coupon counts
async function adminProductsList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.sku, p.name, p.points, p.active, p.published, p.category, p.description, p.price, p.image_id, p.sort_order,
            (SELECT COUNT(*) FROM coupons c WHERE c.product_id = p.id) AS total,
            (SELECT COUNT(*) FROM coupons c WHERE c.product_id = p.id AND c.status = 'used') AS used
     FROM products p ORDER BY p.sort_order, p.name`).all();
  return json({ products: results });
}
// POST /api/admin/products { sku?, name, category, description, price, imageId, removeImage, published, active, points, sortOrder }
// or { action:'delete', sku }.  Old coupons keep the points they were created with.
async function adminProductSave({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {};
  if (b.action === 'delete') {
    const p = await env.DB.prepare('SELECT id, (SELECT COUNT(*) FROM coupons WHERE product_id = products.id) AS n FROM products WHERE sku = ?')
      .bind(clean(b.sku, 30).toUpperCase()).first();
    if (!p) return json({ error: 'Product not found.' }, 404);
    if (p.n > 0) return json({ error: 'This product already has coupons, so it cannot be deleted. Hide it from the website instead.' }, 409);
    await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(p.id).run();
    return json({ success: true });
  }
  const name = clean(b.name, 100);
  const sku = slugSku(clean(b.sku, 30) || name);
  const active = b.active ? 1 : 0; // 1 = coupons / reward points enabled
  let points = Number(b.points);
  if (!active && !(Number.isInteger(points) && points >= 1)) points = 1;
  if (name.length < 2 || !sku) return json({ error: 'Product name is required.' }, 400);
  if (!Number.isInteger(points) || points < 1 || points > 100000) return json({ error: 'Reward points must be a whole number from 1 to 100000.' }, 400);
  const order = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 0;
  const imageId = /^[a-f0-9]{24}$/.test(String(b.imageId || '')) ? b.imageId : null;
  await env.DB.prepare(
    `INSERT INTO products (sku, name, points, active, published, category, description, price, image_id, sort_order)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
     ON CONFLICT(sku) DO UPDATE SET name = excluded.name, points = excluded.points, active = excluded.active,
       published = excluded.published, category = excluded.category, description = excluded.description,
       price = excluded.price, sort_order = excluded.sort_order,
       image_id = CASE WHEN ?11 = 1 THEN NULL ELSE COALESCE(excluded.image_id, products.image_id) END`)
    .bind(sku, name, points, active, b.published === false ? 0 : 1, clean(b.category, 60),
      String(b.description || '').trim().slice(0, 1000), clean(b.price, 40), imageId, order, b.removeImage ? 1 : 0).run();
  // tidy up images nobody uses any more (only ones older than 1 hour, so a fresh upload is never lost)
  await removeUnusedImages(env);
  return json({ success: true, sku });
}
// Every image id referenced anywhere (products, landing page, SEO settings). Checked as text so new settings
// that reference images are protected automatically.
async function referencedImageIds(env) {
  const ids = new Set();
  const grab = (txt) => { for (const m of String(txt || '').matchAll(/[a-f0-9]{24}/g)) ids.add(m[0]); };
  (await env.DB.prepare('SELECT image_id FROM products WHERE image_id IS NOT NULL').all()).results.forEach((r) => grab(r.image_id));
  (await env.DB.prepare('SELECT v FROM site_content').all()).results.forEach((r) => grab(r.v));
  (await env.DB.prepare('SELECT image_id FROM dealer_documents').all()).results.forEach((r) => grab(r.image_id));
  return ids;
}
// Deletes only photos that are older than an hour AND not referenced anywhere.
async function removeUnusedImages(env) {
  const used = await referencedImageIds(env);
  const old = (await env.DB.prepare('SELECT id FROM product_images WHERE created_at < ?').bind(Date.now() - 3600000).all()).results;
  const dead = old.filter((r) => !used.has(r.id));
  for (let i = 0; i < dead.length; i += 50) {
    await env.DB.batch(dead.slice(i, i + 50).map((r) => env.DB.prepare('DELETE FROM product_images WHERE id = ?').bind(r.id)));
  }
}

// POST /api/admin/products/seed  -> one-click import of the current website product list
const SEED = [
  ['Wall Care and Paint', 'ConFixed PuttyMax', 'Wall putty for a smooth, even base before painting.'],
  ['Wall Care and Paint', 'ConFixed PuttyAlpha', 'Wall putty for a clean, durable finish.'],
  ['Wall Care and Paint', 'ConFixed CementPaint', 'Cement-based paint for exterior and rough surfaces.'],
  ['Tile and Stone Fixing', 'TileBond- Pro', 'Tile adhesive for dependable everyday fixing.'],
  ['Tile and Stone Fixing', 'Tilebond- Max', 'High-strength adhesive for demanding tile and stone work.'],
  ['Tile and Stone Fixing', 'ConFixed TileGrout', 'Grout for neat, uniform tile joints.'],
  ['Tile and Stone Fixing', 'ConFixed EpoGrout 3K', 'Three-component epoxy grout for durable joints.'],
  ['Tile and Stone Fixing', 'ConFixed EpoGrout glow', 'Epoxy grout with a glow effect for decorative designs.'],
  ['Waterproofing', 'ConFixed SBR Latex', 'Latex additive for waterproofing and bonding.'],
  ['Waterproofing', 'ConFixed DampCare', 'Protection against dampness on walls.'],
  ['Waterproofing', 'ConFixed RoofCoat', 'Waterproof coating for roofs and terraces.'],
  ['Tile and Stone Care', 'ConFixed TileCare', 'Care product for tile cleaning and upkeep.'],
  ['Tile and Stone Care', 'ConFixed StoneCare', 'Care product for natural stone surfaces.'],
  ['Tools and Accessories', 'ConFixed NotchTrowel', 'Notched trowel for even adhesive spreading.'],
  ['Tools and Accessories', 'ConFixed tile leveling wedges and clips', 'Leveling system for flat, lippage-free tiling.'],
  ['Tools and Accessories', 'ConFixed RubberMallet', 'Rubber mallet for setting tiles without damage.'],
  ['Tools and Accessories', 'ConFixed TileSpacer', 'Spacers for consistent joint widths.'],
  ['Tools and Accessories', 'ConFixed PuttyScraper', 'Scraper for applying and finishing putty.'],
];
async function adminSeed({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const r = await env.DB.batch(SEED.map((x, i) => env.DB.prepare(
    `INSERT OR IGNORE INTO products (sku, name, points, active, published, category, description, sort_order) VALUES (?, ?, 1, 0, 1, ?, ?, ?)`)
    .bind(slugSku(x[1]), x[1], x[0], x[2], i)));
  return json({ success: true, added: r.reduce((n, x) => n + x.meta.changes, 0) });
}
// POST /api/admin/upload-image { dataUrl }  (JPG/PNG/WebP, max ~400 KB; the dashboard shrinks photos automatically)
async function adminUploadImage({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = await readJson(request, 700000);
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String((b && b.dataUrl) || ''));
  if (!m) return json({ error: 'Upload a JPG, PNG or WebP image.' }, 400);
  if (m[2].length > 550000) return json({ error: 'Image is too large (max about 400 KB).' }, 413);
  const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  const ok = (m[1] === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8) ||
    (m[1] === 'image/png' && bytes[0] === 0x89 && bytes[1] === 0x50) ||
    (m[1] === 'image/webp' && bytes[0] === 0x52 && bytes[8] === 0x57);
  if (!ok) return json({ error: 'That file is not a valid image.' }, 400);
  const id = randomHex(12);
  await env.DB.prepare('INSERT INTO product_images (id, mime, data, created_at) VALUES (?, ?, ?, ?)').bind(id, m[1], m[2], Date.now()).run();
  return json({ success: true, id, url: '/api/image?id=' + id });
}

// ---------- Public: website product list + images ----------
// GET /api/catalog
async function handleCatalog({ env }) {
  const { results } = await env.DB.prepare(
    'SELECT sku, name, category, description, price, image_id FROM products WHERE published = 1 ORDER BY sort_order, name').all();
  return json({ products: results.map((p) => ({
    sku: p.sku, name: p.name, category: p.category || '', description: p.description || '', price: p.price || '',
    image: p.image_id ? '/api/image?id=' + p.image_id : null })) }, 200, { 'Cache-Control': 'public, max-age=60' });
}
// GET /api/image?id=...
async function handleImage({ request, env }) {
  const id = new URL(request.url).searchParams.get('id') || '';
  const r = /^[a-f0-9]{24}$/.test(id) ? await env.DB.prepare('SELECT mime, data FROM product_images WHERE id = ?').bind(id).first() : null;
  if (!r) return json({ error: 'Not found.' }, 404);
  return new Response(Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)), {
    headers: { 'Content-Type': r.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });
}

// ---------- Overview, coupon batches (admin) ----------
async function adminOverview({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const IST = 330 * 60000, today = Math.floor((Date.now() + IST) / 86400000) * 86400000 - IST;
  const one = (sql, ...b) => env.DB.prepare(sql).bind(...b).first();
  const [d, r, c, cp, t] = await Promise.all([
    one(`SELECT COUNT(*) AS total, COALESCE(SUM(status='pending'),0) AS pending, COALESCE(SUM(status='active'),0) AS active FROM dealers`),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_inr),0) AS inr FROM redemptions WHERE status = 'pending'`),
    one(`SELECT COUNT(*) AS n FROM milestone_claims WHERE status = 'pending'`),
    one(`SELECT COUNT(*) AS total, COALESCE(SUM(status='used'),0) AS used FROM coupons`),
    one(`SELECT COUNT(*) AS scans, COALESCE(SUM(points),0) AS pts FROM points_ledger WHERE type = 'scan' AND created_at >= ?`, today),
  ]);
  const pc = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_inr),0) AS inr FROM cash_claims WHERE status = 'pending'").first();
  return json({ dealers: d, pendingRedemptions: r, pendingClaims: c.n, payoutClaims: pc, coupons: cp, today: t });
}
async function adminBatches({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const { results } = await env.DB.prepare(
    `SELECT COALESCE(c.batch_id, 'L:' || COALESCE(c.batch, '') || ':' || c.product_id) AS bkey, c.batch, p.name AS product, p.sku,
            COUNT(*) AS total, COALESCE(SUM(c.status = 'used'), 0) AS used, COALESCE(SUM(c.status = 'void'), 0) AS voided,
            COALESCE(SUM(z.amount_inr), 0) AS prize_total, COALESCE(SUM(z.status = 'redeemed'), 0) AS prizes_paid,
            COALESCE(SUM(CASE WHEN z.status = 'redeemed' THEN z.amount_inr END), 0) AS prize_paid_inr, MIN(c.created_at) AS created_at
     FROM coupons c JOIN products p ON p.id = c.product_id LEFT JOIN prizes z ON z.coupon_id = c.id
     GROUP BY bkey ORDER BY MIN(c.created_at) DESC LIMIT 60`).all();
  return json({ batches: results });
}
// POST /api/admin/batches { key, action: 'delete' | 'void' }
// delete = remove the whole batch (only when nothing in it has been used yet); void = switch off the unused coupons of a batch that is already in use.
async function adminBatchAct({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {}, key = String(b.key || '');
  let cond, args;
  if (/^B-[A-F0-9]{8}$/.test(key)) { cond = 'batch_id = ?1'; args = [key]; }
  else { const m = /^L:(.*):(\d+)$/.exec(key); if (!m) return json({ error: 'Unknown batch.' }, 400); cond = 'batch_id IS NULL AND batch IS ?1 AND product_id = ?2'; args = [m[1], Number(m[2])]; }
  const st = await env.DB.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(status = 'used'), 0) AS used FROM coupons WHERE ${cond}`).bind(...args).first();
  if (!st.total) return json({ error: 'Batch not found.' }, 404);
  const paid = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM prizes WHERE status = 'redeemed' AND coupon_id IN (SELECT id FROM coupons WHERE ${cond})`).bind(...args).first()).n;
  if (b.action === 'delete') {
    if (st.used > 0 || paid > 0) return json({ error: `This batch cannot be deleted: ${st.used} coupon(s) were already scanned and ${paid} prize(s) already paid. Use "Void unused" to switch off the rest.`, used: st.used, prizesPaid: paid }, 409);
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM prizes WHERE coupon_id IN (SELECT id FROM coupons WHERE ${cond})`).bind(...args),
      env.DB.prepare(`DELETE FROM coupons WHERE ${cond}`).bind(...args)]);
    return json({ success: true, deleted: st.total });
  }
  if (b.action === 'void') {
    const r = await env.DB.batch([
      env.DB.prepare(`UPDATE prizes SET status = 'void' WHERE status = 'unused' AND coupon_id IN (SELECT id FROM coupons WHERE ${cond})`).bind(...args),
      env.DB.prepare(`UPDATE coupons SET status = 'void' WHERE status = 'unused' AND ${cond}`).bind(...args)]);
    return json({ success: true, voided: r[1].meta.changes });
  }
  return json({ error: 'action must be delete or void.' }, 400);
}
// GET /api/admin/dealer?id=CF-XXXXXX  -> one dealer's profile, including the cash distributed through them
async function adminDealerProfile({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const id = clean(new URL(request.url).searchParams.get('id') || '', 20).toUpperCase();
  const d = await env.DB.prepare('SELECT dealer_id, name, phone, shop_name, address, status, created_at, approved_at FROM dealers WHERE dealer_id = ?').bind(id).first();
  if (!d) return json({ error: 'Dealer not found.' }, 404);
  const q = (sql) => env.DB.prepare(sql).bind(id);
  const [t, cash, prizes, scans, ledger, reds, claims] = await Promise.all([totals(env, id),
    q("SELECT COUNT(*) AS n, COALESCE(SUM(amount_inr), 0) AS inr, MAX(redeemed_at) AS last, COALESCE(SUM(CASE WHEN settlement_id IS NOT NULL THEN amount_inr END), 0) AS settled FROM prizes WHERE redeemed_by = ? AND status = 'redeemed'").first(),
    q(`SELECT z.amount_inr, z.redeemed_at, z.code_hint, p.name AS product, c.batch FROM prizes z JOIN coupons c ON c.id = z.coupon_id JOIN products p ON p.id = c.product_id
       WHERE z.redeemed_by = ? AND z.status = 'redeemed' ORDER BY z.redeemed_at DESC LIMIT 15`).all(),
    q("SELECT COUNT(*) AS n FROM points_ledger WHERE dealer_id = ? AND type = 'scan'").first(),
    q('SELECT points, type, note, created_at FROM points_ledger WHERE dealer_id = ? ORDER BY id DESC LIMIT 10').all(),
    q('SELECT status, COUNT(*) AS n, COALESCE(SUM(amount_inr), 0) AS inr FROM redemptions WHERE dealer_id = ? GROUP BY status').all(),
    q("SELECT COUNT(*) AS n FROM milestone_claims WHERE dealer_id = ? AND status != 'rejected'").first()]);
  return json({ dealer: d, ...t, couponsScanned: scans.n, cashDistributed: { count: cash.n, inr: cash.inr, last: cash.last, settled: cash.settled, pending: cash.inr - cash.settled },
    recentPrizes: prizes.results, recentPoints: ledger.results, redemptions: reds.results, giftClaims: claims.n });
}

// ---------- Cash payouts and settlement receipts (admin) ----------
const prizeLines = `SELECT z.amount_inr, z.redeemed_at, z.claim_id, p.name AS product, c.batch FROM prizes z JOIN coupons c ON c.id = z.coupon_id JOIN products p ON p.id = c.product_id`;
// GET /api/admin/payouts -> every dealer who has paid cash prizes: total, already settled, still pending
async function adminPayouts({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const { results } = await env.DB.prepare(
    `SELECT d.dealer_id, d.name, d.shop_name, d.phone, COUNT(z.id) AS n, COALESCE(SUM(z.amount_inr), 0) AS paid,
            COALESCE(SUM(CASE WHEN z.settlement = 'pending' THEN z.amount_inr END), 0) AS pending,
            COALESCE(SUM(CASE WHEN z.settlement = 'pending' THEN 1 END), 0) AS pending_n, MAX(z.redeemed_at) AS last_paid
     FROM dealers d JOIN prizes z ON z.redeemed_by = d.dealer_id AND z.status = 'redeemed'
     GROUP BY d.dealer_id ORDER BY pending DESC, last_paid DESC`).all();
  return json({ dealers: results });
}
// GET /api/admin/payout?dealer=CF-XXXX -> the unsettled prize payments of one dealer (what a new receipt would contain)
async function adminPayoutDealer({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const id = clean(new URL(request.url).searchParams.get('dealer') || '', 20).toUpperCase();
  const d = await env.DB.prepare('SELECT dealer_id, name, phone, shop_name, address FROM dealers WHERE dealer_id = ?').bind(id).first();
  if (!d) return json({ error: 'Dealer not found.' }, 404);
  const { results } = await env.DB.prepare(prizeLines + " WHERE z.redeemed_by = ? AND z.status = 'redeemed' AND z.settlement = 'pending' ORDER BY z.redeemed_at").bind(id).all();
  return json({ dealer: d, lines: results, total: results.reduce((t, x) => t + x.amount_inr, 0) });
}
async function receiptData(env, id) {
  const s = await env.DB.prepare('SELECT * FROM settlements WHERE id = ?').bind(id).first();
  if (!s) return null;
  const d = await env.DB.prepare('SELECT dealer_id, name, phone, shop_name, address FROM dealers WHERE dealer_id = ?').bind(s.dealer_id).first();
  const { results } = await env.DB.prepare(prizeLines + ' WHERE z.settlement_id = ? ORDER BY z.redeemed_at').bind(id).all();
  return { receipt: s, dealer: d, lines: results };
}
// POST /api/admin/receipts { dealerId, method: 'bill_adjustment' | 'paid_to_dealer', note }
// Creates a numbered receipt for ALL cash prizes this dealer has paid and that are not settled yet, and marks them settled.
async function adminReceiptCreate({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {};
  const dealerId = clean(b.dealerId, 20).toUpperCase(), method = b.method, note = clean(b.note, 200);
  if (method !== 'paid_to_dealer') return json({ error: 'Payouts are settled only as cash (paid to the dealer).' }, 400);
  if (!(await env.DB.prepare('SELECT 1 AS x FROM dealers WHERE dealer_id = ?').bind(dealerId).first())) return json({ error: 'Dealer not found.' }, 404);
  const now = Date.now(), year = new Date(now + 330 * 60000).getUTCFullYear();
  const n0 = (await env.DB.prepare('SELECT COUNT(*) AS n FROM settlements WHERE id LIKE ?').bind(`RC-${year}-%`).first()).n;
  for (let k = 1; k <= 3; k++) {
    const id = `RC-${year}-${String(n0 + k).padStart(4, '0')}`;
    try {
      const r = await env.DB.batch([
        env.DB.prepare("UPDATE prizes SET settlement_id = ?1, settlement = ?4, settled_at = ?5 WHERE redeemed_by = ?2 AND status = 'redeemed' AND settlement = 'pending' AND settlement = 'pending' AND redeemed_at <= ?3").bind(id, dealerId, now, 'cash', now),
        env.DB.prepare("INSERT INTO settlements (id, dealer_id, total_inr, prize_count, method, note, status, created_at) SELECT ?1, ?2, SUM(amount_inr), COUNT(*), ?3, ?4, 'active', ?5 FROM prizes WHERE settlement_id = ?1 HAVING COUNT(*) > 0").bind(id, dealerId, method, note, now),
      ]);
      if (!r[0].meta.changes) return json({ error: 'This dealer has no unsettled cash prizes.' }, 409);
      return json({ success: true, ...(await receiptData(env, id)) });
    } catch (e) { if (!/UNIQUE|constraint/i.test(String((e && e.message) || e))) throw e; }
  }
  return json({ error: 'Could not create the receipt. Please try again.' }, 500);
}
// GET /api/admin/receipts?dealer=  (list)   |   GET /api/admin/receipt?id=RC-2026-0001  (one, with every line)
async function adminReceipts({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const dl = clean(new URL(request.url).searchParams.get('dealer') || '', 20).toUpperCase() || null;
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.dealer_id, s.total_inr, s.prize_count, s.method, s.note, s.status, s.created_at, d.name, d.shop_name
     FROM settlements s JOIN dealers d ON d.dealer_id = s.dealer_id WHERE (?1 IS NULL OR s.dealer_id = ?1) ORDER BY s.created_at DESC LIMIT 100`).bind(dl).all();
  return json({ receipts: results });
}
async function adminReceipt({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const r = await receiptData(env, clean(new URL(request.url).searchParams.get('id') || '', 20).toUpperCase());
  return r ? json(r) : json({ error: 'Receipt not found.' }, 404);
}
// POST /api/admin/receipts/cancel { id } -> the receipt is cancelled and its prize payments become unsettled again
async function adminReceiptCancel({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const id = clean(((await readJson(request)) || {}).id, 20).toUpperCase();
  const r = await env.DB.batch([
    env.DB.prepare("UPDATE prizes SET settlement_id = NULL, settlement = 'pending', settled_at = NULL WHERE settlement_id = ?1 AND EXISTS (SELECT 1 FROM settlements WHERE id = ?1 AND status = 'active')").bind(id),
    env.DB.prepare("UPDATE settlements SET status = 'cancelled' WHERE id = ? AND status = 'active'").bind(id),
  ]);
  return r[1].meta.changes ? json({ success: true, id }) : json({ error: 'Receipt not found or already cancelled.' }, 409);
}

async function cashTotals(env, id) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(amount_inr), 0) AS inr, COALESCE(SUM(CASE WHEN settlement <> 'pending' THEN amount_inr END), 0) AS settledInr FROM prizes WHERE redeemed_by = ? AND status = 'redeemed'").bind(id).first();
  return { count: r.count, inr: r.inr, settledInr: r.settledInr, pendingInr: r.inr - r.settledInr };
}
// ---------- Cash claims: claim money from the scanned cash total ----------
async function cashClaimTotals(env, id) {
  return env.DB.prepare(
    `SELECT COALESCE((SELECT SUM(amount_inr) FROM prizes WHERE redeemed_by = ?1 AND status = 'redeemed'), 0) AS accumulated,
            COALESCE((SELECT SUM(amount_inr) FROM cash_claims WHERE dealer_id = ?1 AND status = 'pending'), 0) AS pending,
            COALESCE((SELECT SUM(amount_inr) FROM cash_claims WHERE dealer_id = ?1 AND status = 'approved'), 0) AS approved`).bind(id).first();
}
// GET /api/rewards/cash-claims
async function handleCashClaims({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const t = await cashClaimTotals(env, dealer.dealer_id);
  const { results } = await env.DB.prepare('SELECT id, amount_inr, status, note, created_at, decided_at FROM cash_claims WHERE dealer_id = ? ORDER BY id DESC LIMIT 100').bind(dealer.dealer_id).all();
  const claimed = t.pending + t.approved;
  return json({ accumulated: t.accumulated, pending: t.pending, approved: t.approved, claimed, available: Math.max(0, t.accumulated - claimed), minClaim: claimMinInr(env), claims: results });
}
// POST /api/rewards/cash-claims { amount }  -> "Claim the money"
async function handleCashClaimCreate({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const b = (await readJson(request)) || {}, amount = Number(b.amount);
  const min = claimMinInr(env);
  if (!Number.isInteger(amount) || amount <= 0) return json({ error: 'Enter the amount to claim (whole rupees).' }, 400);
  if (amount < min) return json({ error: `The minimum claim is ₹${min}.` }, 400);
  const t = await cashClaimTotals(env, dealer.dealer_id);
  const available = t.accumulated - t.pending - t.approved;
  if (amount > available) return json({ error: `You can claim up to ₹${available}.` }, 400);
  await env.DB.prepare("INSERT INTO cash_claims (dealer_id, amount_inr, status, created_at) VALUES (?, ?, 'pending', ?)").bind(dealer.dealer_id, amount, Date.now()).run();
  await notifyAdminCash(env, dealer, amount).catch(() => {});
  return json({ success: true, amount }, 201);
}
async function notifyAdminCash(env, dealer, amount) {
  if (!env.EMAIL_API_KEY || !env.EMAIL_FROM || !env.ADMIN_NOTIFY_EMAIL) return;
  await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [env.ADMIN_NOTIFY_EMAIL], subject: `New cash claim: ₹${amount} (${dealer.dealer_id})`,
      text: `${dealer.shop_name || dealer.name} (${dealer.dealer_id}) claimed ₹${amount}. Review it in Loyalty > Financial Management > Dealer claims.` }) });
}
// GET /api/admin/cash-claims?status=pending|approved|rejected|all
async function adminCashClaimList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const st = new URL(request.url).searchParams.get('status') || 'pending';
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.amount_inr, c.status, c.note, c.created_at, c.decided_at, d.dealer_id, d.name, d.shop_name, d.phone
     FROM cash_claims c JOIN dealers d ON d.dealer_id = c.dealer_id WHERE (?1 = 'all' OR c.status = ?1) ORDER BY c.id DESC LIMIT 300`).bind(st).all();
  return json({ claims: results });
}
// POST /api/admin/cash-claims { id, action: approve | wait | dismiss, note }
async function adminCashClaimAct({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {}, id = Number(b.id), note = clean(b.note, 200);
  if (!Number.isInteger(id)) return json({ error: 'Invalid claim.' }, 400);
  if (b.action === 'wait') {
    const r = await env.DB.prepare("UPDATE cash_claims SET note = ? WHERE id = ? AND status = 'pending'").bind(note || null, id).run();
    return r.meta.changes ? json({ success: true, status: 'pending' }) : json({ error: 'Not found or already decided.' }, 409);
  }
  if (b.action === 'approve') {
    const r = await env.DB.prepare("UPDATE cash_claims SET status = 'approved', note = ?, decided_at = ? WHERE id = ? AND status = 'pending'").bind(note || null, Date.now(), id).run();
    return r.meta.changes ? json({ success: true, status: 'approved' }) : json({ error: 'Not found or already decided.' }, 409);
  }
  if (b.action === 'dismiss') {
    if (note.length < 3) return json({ error: 'Enter a reason for dismissing this claim.' }, 400);
    const r = await env.DB.prepare("UPDATE cash_claims SET status = 'rejected', note = ?, decided_at = ? WHERE id = ? AND status = 'pending'").bind(note, Date.now(), id).run();
    return r.meta.changes ? json({ success: true, status: 'rejected' }) : json({ error: 'Not found or already decided.' }, 409);
  }
  return json({ error: 'action must be approve, wait or dismiss.' }, 400);
}

// GET /api/admin/payment-history?period=month|year&month=YYYY-MM|year=YYYY&dealer=ALL|CF-XXXXXX
// Payments = cash claims that ConFixed approved (counted in the month/year they were approved). Indian time.
async function adminPaymentHistory({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const IST = 330 * 60000, sp = new URL(request.url).searchParams;
  const nowIst = new Date(Date.now() + IST);
  let start, end, label;
  if (sp.get('period') === 'year') {
    let y = Number(sp.get('year')); if (!Number.isInteger(y) || y < 2024 || y > 2100) y = nowIst.getUTCFullYear();
    start = Date.UTC(y, 0, 1) - IST; end = Date.UTC(y + 1, 0, 1) - IST; label = String(y);
  } else {
    let month = sp.get('month') || ''; if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) month = nowIst.toISOString().slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    start = Date.UTC(y, m - 1, 1) - IST; end = Date.UTC(y, m, 1) - IST; label = month;
  }
  const dl = clean(sp.get('dealer') || '', 20).toUpperCase(), dealer = dl && dl !== 'ALL' ? dl : null;
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.amount_inr, c.decided_at, c.note, d.dealer_id, d.name, d.shop_name, d.phone
     FROM cash_claims c JOIN dealers d ON d.dealer_id = c.dealer_id
     WHERE c.status = 'approved' AND c.decided_at >= ?1 AND c.decided_at < ?2 AND (?3 IS NULL OR c.dealer_id = ?3)
     ORDER BY c.decided_at LIMIT 5000`).bind(start, end, dealer).all();
  return json({ period: sp.get('period') === 'year' ? 'year' : 'month', label, dealer, rows: results });
}

// ---------- Contractor payouts & claims ----------
const claimMinInr = (env) => (Number(env.CLAIM_MIN_INR) > 0 ? Math.round(Number(env.CLAIM_MIN_INR)) : 100);
async function notifyAdminClaim(env, dealer, p) {
  if (!env.EMAIL_API_KEY || !env.EMAIL_FROM || !env.ADMIN_NOTIFY_EMAIL) return;
  const msg = `${dealer.shop_name || dealer.name} (${dealer.dealer_id}) submitted a claim for Rs. ${p.amount_inr} paid to ${p.contractor_name}. Review it in Loyalty > Financial Management > Dealer claims.`;
  await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [env.ADMIN_NOTIFY_EMAIL], subject: `New payout claim: Rs. ${p.amount_inr} (${dealer.dealer_id})`, text: msg }) });
}
// POST /api/rewards/claims { payoutId } -> dealer submits one logged payout to the company for approval
async function handleClaimCreate({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const b = (await readJson(request)) || {}, id = Number(b.payoutId);
  if (!Number.isInteger(id)) return json({ error: 'Choose a payout to claim.' }, 400);
  const p = await env.DB.prepare('SELECT id, amount_inr, contractor_name FROM manual_payouts WHERE id = ? AND dealer_id = ?').bind(id, dealer.dealer_id).first();
  if (!p) return json({ error: 'Payout not found.' }, 404);
  if (p.amount_inr < claimMinInr(env)) return json({ error: `A claim must be at least ₹${claimMinInr(env)}. Smaller payouts cannot be claimed.` }, 400);
  const r = await env.DB.prepare("INSERT OR IGNORE INTO payout_claims (payout_id, dealer_id, amount_inr, status, created_at) VALUES (?, ?, ?, 'pending', ?)")
    .bind(id, dealer.dealer_id, p.amount_inr, Date.now()).run();
  if (!r.meta.changes) return json({ error: 'This payout has already been claimed.' }, 409);
  // immediate notification to the admin (email, when EMAIL_API_KEY, EMAIL_FROM and ADMIN_NOTIFY_EMAIL are set)
  await notifyAdminClaim(env, dealer, p).catch(() => {});
  return json({ success: true }, 201);
}
// GET /api/rewards/claims -> the dealer's payouts with claim status, and the totals for the chart
async function handleMyClaims({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const id = dealer.dealer_id;
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.contractor_name, m.phone, m.product, m.amount_inr, m.note, m.created_at, c.id AS claim_id, c.status AS claim_status
     FROM manual_payouts m LEFT JOIN payout_claims c ON c.payout_id = m.id WHERE m.dealer_id = ? ORDER BY m.id DESC LIMIT 200`).bind(id).all();
  const t = await env.DB.prepare(
    `SELECT COALESCE((SELECT SUM(amount_inr) FROM manual_payouts WHERE dealer_id = ?1), 0) AS payouts,
            COALESCE((SELECT SUM(amount_inr) FROM payout_claims WHERE dealer_id = ?1 AND status IN ('pending','approved')), 0) AS claimed,
            COALESCE((SELECT SUM(amount_inr) FROM payout_claims WHERE dealer_id = ?1 AND status = 'approved'), 0) AS approved`).bind(id).first();
  return json({ payouts: results, minClaim: claimMinInr(env), totals: { payouts: t.payouts, claimed: t.claimed, approved: t.approved } });
}
// GET /api/admin/claim-payouts?status=pending|approved|rejected|all
async function adminPayoutClaimList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const st = new URL(request.url).searchParams.get('status') || 'pending';
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.status, c.amount_inr, c.created_at, c.decided_at, c.note, m.contractor_name, m.phone, m.product, m.note AS payout_note,
            d.dealer_id, d.name, d.shop_name
     FROM payout_claims c JOIN manual_payouts m ON m.id = c.payout_id JOIN dealers d ON d.dealer_id = c.dealer_id
     WHERE (?1 = 'all' OR c.status = ?1) ORDER BY c.id DESC LIMIT 300`).bind(st).all();
  return json({ claims: results });
}
// POST /api/admin/claim-payouts { id, action: approve|reject, note }
async function adminPayoutClaimAct({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {}, id = Number(b.id);
  const status = b.action === 'approve' ? 'approved' : b.action === 'reject' ? 'rejected' : null;
  if (!Number.isInteger(id) || !status) return json({ error: 'action must be approve or reject.' }, 400);
  if (status === 'rejected' && clean(b.note, 120).length < 3) return json({ error: 'Enter a short reason for rejecting this claim.' }, 400);
  const r = await env.DB.prepare("UPDATE payout_claims SET status = ?, note = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
    .bind(status, clean(b.note, 120) || null, Date.now(), id).run();
  if (!r.meta.changes) return json({ error: 'Not found or already decided.' }, 409);
  return json({ success: true, status });
}

// GET /api/rewards/payouts -> the dealer's own cash prize payouts and their settlement status
async function handleMyPayouts({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const { results } = await env.DB.prepare(
    `SELECT z.id, z.redeemed_at, z.amount_inr, z.contractor_ref, z.settlement, z.settled_at, z.settle_note, z.code_hint, p.name AS product, c.batch
     FROM prizes z JOIN coupons c ON c.id = z.coupon_id JOIN products p ON p.id = c.product_id
     WHERE z.redeemed_by = ? AND z.status = 'redeemed' ORDER BY z.redeemed_at DESC LIMIT 200`).bind(dealer.dealer_id).all();
  return json({ payouts: results });
}
// GET /api/admin/payouts?status=pending|cash|bill|all&dealer=CF-XXXXXX   (loyalty admin)
async function adminPrizePayouts({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const sp = new URL(request.url).searchParams, status = sp.get('status') || 'pending';
  const dl = clean(sp.get('dealer') || '', 20).toUpperCase() || null;
  const { results } = await env.DB.prepare(
    `SELECT z.id, z.redeemed_at, z.amount_inr, z.contractor_ref, z.settlement, z.settled_at, z.settle_note, z.code_hint,
            z.redeemed_by AS dealer_id, d.name, d.shop_name, d.phone, p.name AS product, c.batch
     FROM prizes z JOIN coupons c ON c.id = z.coupon_id JOIN products p ON p.id = c.product_id LEFT JOIN dealers d ON d.dealer_id = z.redeemed_by
     WHERE z.status = 'redeemed' AND (?1 = 'all' OR z.settlement = ?1) AND (?2 IS NULL OR z.redeemed_by = ?2)
     ORDER BY z.redeemed_at DESC LIMIT 500`).bind(status === 'all' ? 'all' : status, dl).all();
  return json({ payouts: results });
}
// POST /api/admin/payouts { id, action: 'cash' | 'bill', note }  -> records how the company settled it (only once)
async function adminPrizeSettle({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {};
  const id = Number(b.id);
  const settlement = b.action === 'cash' ? 'cash' : null;
  if (!Number.isInteger(id) || !settlement) return json({ error: 'Only "cash" settlement is allowed.' }, 400);
  const r = await env.DB.prepare("UPDATE prizes SET settlement = ?, settled_at = ?, settle_note = ? WHERE id = ? AND status = 'redeemed' AND settlement = 'pending'")
    .bind(settlement, Date.now(), clean(b.note, 120) || null, id).run();
  if (!r.meta.changes) return json({ error: 'Not found, not paid yet, or already settled.' }, 409);
  return json({ success: true, id, settlement });
}
// POST /api/rewards/payouts { contractorName, phone, amountInr, product, note }  -> dealer records a cash payout made to a contractor
async function handleManualPayout({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const b = (await readJson(request)) || {};
  const name = clean(b.contractorName, 80), phone = clean(b.phone, 15).replace(/[^0-9+]/g, '');
  const amount = Number(b.amountInr), product = clean(b.product, 80), note = clean(b.note, 120);
  if (name.length < 2) return json({ error: 'Enter the contractor or applicator name.' }, 400);
  if (phone && !/^\+?\d{10,13}$/.test(phone)) return json({ error: 'Enter a valid phone number or leave it empty.' }, 400);
  if (!Number.isInteger(amount) || amount < 10 || amount > 50000) return json({ error: 'Amount must be a whole number from 10 to 50000.' }, 400);
  await env.DB.prepare('INSERT INTO manual_payouts (dealer_id, contractor_name, phone, product, amount_inr, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(dealer.dealer_id, name, phone || null, product || null, amount, note || null, Date.now()).run();
  return json({ success: true, contractorName: name, amountInr: amount }, 201);
}
async function manualPayoutList(env, id) {
  return (await env.DB.prepare('SELECT contractor_name, phone, product, amount_inr, created_at FROM manual_payouts WHERE dealer_id = ? ORDER BY id DESC LIMIT 15').bind(id).all()).results;
}

// POST /api/rewards/prize { code, confirm }   or, for several prizes at once (bulk scanning):  { codes: [...], confirm }  -> the dealer checks (confirm=false) and then confirms (confirm=true) that the contractor was paid
async function handlePrize({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  if (!(env.PRIZE_SECRET || env.COUPON_SECRET || env.OTP_SECRET)) return json({ error: 'Server is not configured.' }, 500);
  const b = (await readJson(request)) || {}, key = 'P:' + dealer.dealer_id, now = Date.now();
  if (await limitLocked(env, key, now)) return json({ error: 'Too many wrong prize codes. Please try again later.' }, 429);
  if (Array.isArray(b.codes)) { // bulk: check many prize codes, or pay them all in one go (one payout reference)
    const list = [...new Set(b.codes.map(normalizePrizeCode).filter(Boolean))].slice(0, 50);
    if (!list.length) return json({ error: 'No valid prize codes.' }, 400);
    const results = [], payoutId = 'PO-' + randomHex(4).toUpperCase(); let total = 0, paid = 0, wrong = 0;
    for (const c of list) {
      const hash = await prizeHash(env, c);
      const z = await env.DB.prepare('SELECT z.amount_inr, z.status, p.name FROM prizes z JOIN coupons cp ON cp.id = z.coupon_id JOIN products p ON p.id = cp.product_id WHERE z.code_hash = ?').bind(hash).first();
      if (!z) { wrong++; results.push({ code: c, ok: false, error: 'This is not a valid prize barcode.' }); continue; }
      if (z.status === 'redeemed') { results.push({ code: c, ok: false, error: 'Already paid before.' }); continue; }
      if (z.status !== 'unused') { results.push({ code: c, ok: false, error: 'This prize is not valid.' }); continue; }
      if (!b.confirm) { results.push({ code: c, ok: true, amountInr: z.amount_inr, product: z.name }); total += z.amount_inr; continue; }
      const u = await env.DB.prepare("UPDATE prizes SET status = 'redeemed', redeemed_by = ?, redeemed_at = ?, claim_id = ? WHERE code_hash = ? AND status = 'unused'").bind(dealer.dealer_id, now, payoutId, hash).run();
      if (u.meta.changes) { results.push({ code: c, ok: true, amountInr: z.amount_inr, product: z.name }); total += z.amount_inr; paid++; }
      else results.push({ code: c, ok: false, error: 'Already paid before.' });
    }
    for (let i = 0; i < wrong; i++) await limitFail(env, key, now);
    const out = { success: true, confirmed: !!b.confirm, results, totalInr: total };
    if (b.confirm) { out.payoutId = payoutId; out.paidCount = paid; out.cashPaid = await cashTotals(env, dealer.dealer_id); }
    return json(out);
  }
  const bad = async () => { await limitFail(env, key, now); return json({ error: 'Invalid prize code.' }, 400); };
  const code = normalizePrizeCode(b.code); if (!code) return bad();
  const hash = await prizeHash(env, code);
  const z = await env.DB.prepare('SELECT z.amount_inr, z.status, p.name FROM prizes z JOIN coupons c ON c.id = z.coupon_id JOIN products p ON p.id = c.product_id WHERE z.code_hash = ?').bind(hash).first();
  if (!z) return bad();
  if (z.status === 'redeemed') return json({ error: 'This prize has already been paid out.' }, 409);
  if (z.status !== 'unused') return json({ error: 'This prize is not valid.' }, 400);
  if (!b.confirm) return json({ success: true, confirmed: false, amountInr: z.amount_inr, product: z.name });
  const ref = clean(b.reference, 80);
  const r = await env.DB.prepare("UPDATE prizes SET status = 'redeemed', redeemed_by = ?, redeemed_at = ?, claim_id = ?, contractor_ref = ? WHERE code_hash = ? AND status = 'unused'")
    .bind(dealer.dealer_id, now, randomHex(12), ref || null, hash).run();
  if (!r.meta.changes) return json({ error: 'This prize has already been paid out.' }, 409);
  const t = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_inr), 0) AS inr FROM prizes WHERE redeemed_by = ? AND status = 'redeemed'").bind(dealer.dealer_id).first();
  return json({ success: true, confirmed: true, amountInr: z.amount_inr, product: z.name, cashPaid: { count: t.n, inr: t.inr } });
}

// ---------- Reports (admin): day / month / year, all dealers or one dealer ----------
// GET /api/admin/report?period=day|month|year&date=YYYY-MM-DD|YYYY-MM|YYYY&dealer=CF-XXXXXX|all   (Indian time)
async function adminReport({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const IST = 330 * 60000, sp = new URL(request.url).searchParams;
  const period = ['day', 'month', 'year'].includes(sp.get('period')) ? sp.get('period') : 'month';
  let date = sp.get('date') || '';
  const okDate = { day: /^\d{4}-\d{2}-\d{2}$/, month: /^\d{4}-(0[1-9]|1[0-2])$/, year: /^\d{4}$/ }[period];
  if (!okDate.test(date)) date = new Date(Date.now() + IST).toISOString().slice(0, { day: 10, month: 7, year: 4 }[period]);
  const [y, m = 1, d = 1] = date.split('-').map(Number);
  const start = period === 'year' ? Date.UTC(y, 0, 1) - IST : period === 'month' ? Date.UTC(y, m - 1, 1) - IST : Date.UTC(y, m - 1, d) - IST;
  const end = period === 'year' ? Date.UTC(y + 1, 0, 1) - IST : period === 'month' ? Date.UTC(y, m, 1) - IST : start + 86400000;
  const dealerParam = clean(sp.get('dealer') || '', 20).toUpperCase();
  const dl = dealerParam && dealerParam !== 'ALL' ? dealerParam : null;
  const fmt = { day: '%H', month: '%Y-%m-%d', year: '%Y-%m' }[period];
  const bucket = `strftime('${fmt}', (created_at + 19800000) / 1000, 'unixepoch')`;
  const F = '(?3 IS NULL OR dealer_id = ?3)', W = 'created_at >= ?1 AND created_at < ?2';
  const q = (sql) => env.DB.prepare(sql).bind(start, end, dl).all();
  const [earn, red, gift, dlr, sEarn, sRed, prz] = await Promise.all([
    q(`SELECT dealer_id, COUNT(*) AS n, SUM(points) AS pts FROM points_ledger WHERE type = 'scan' AND ${W} AND ${F} GROUP BY dealer_id`),
    q(`SELECT dealer_id, type, status, COUNT(*) AS n, SUM(points) AS pts, SUM(amount_inr) AS inr FROM redemptions WHERE ${W} AND ${F} GROUP BY dealer_id, type, status`),
    q(`SELECT c.dealer_id, m.title, c.status, COUNT(*) AS n, SUM(c.points) AS pts FROM milestone_claims c JOIN milestones m ON m.id = c.milestone_id
       WHERE c.created_at >= ?1 AND c.created_at < ?2 AND (?3 IS NULL OR c.dealer_id = ?3) GROUP BY c.dealer_id, m.title, c.status`),
    env.DB.prepare('SELECT dealer_id, name, shop_name, phone FROM dealers WHERE (?1 IS NULL OR dealer_id = ?1)').bind(dl).all(),
    q(`SELECT ${bucket} AS b, COUNT(*) AS scans, SUM(points) AS earned FROM points_ledger WHERE type = 'scan' AND ${W} AND ${F} GROUP BY b`),
    q(`SELECT ${bucket} AS b, SUM(CASE WHEN status = 'approved' THEN amount_inr ELSE 0 END) AS paid, SUM(points) AS pts FROM redemptions WHERE status != 'rejected' AND ${W} AND ${F} GROUP BY b`),
    env.DB.prepare(`SELECT redeemed_by AS dealer_id, COUNT(*) AS n, SUM(amount_inr) AS inr FROM prizes WHERE status = 'redeemed' AND redeemed_at >= ?1 AND redeemed_at < ?2 AND (?3 IS NULL OR redeemed_by = ?3) GROUP BY redeemed_by`).bind(start, end, dl).all(),
  ]);
  const info = {}; dlr.results.forEach((x) => { info[x.dealer_id] = x; });
  const D = {};
  const row = (id) => (D[id] ||= { dealerId: id, name: (info[id] || {}).name || '', shop: (info[id] || {}).shop_name || '', phone: (info[id] || {}).phone || '',
    coupons: 0, pointsEarned: 0, pointsRedeemed: 0, moneyUsedInr: 0, moneyPendingInr: 0, gifts: 0, giftPoints: 0, cashPrizesInr: 0, cashPrizes: 0 });
  const T = { couponsScanned: 0, pointsEarned: 0, pointsRedeemed: 0, moneyUsedInr: 0, moneyPendingInr: 0, giftsClaimed: 0, giftPoints: 0, cashPrizesInr: 0, cashPrizes: 0 };
  const blank = () => ({ requests: 0, points: 0, paidInr: 0, pendingInr: 0 });
  const settlement = { cash: blank(), gift: blank() }, byType = {}, byGift = {};
  earn.results.forEach((e) => { const r = row(e.dealer_id); r.coupons += e.n; r.pointsEarned += e.pts; T.couponsScanned += e.n; T.pointsEarned += e.pts; });
  prz.results.forEach((x) => { const r = row(x.dealer_id); r.cashPrizesInr += x.inr || 0; r.cashPrizes += x.n; T.cashPrizesInr += x.inr || 0; T.cashPrizes += x.n; });
  red.results.forEach((x) => {
    if (x.status === 'rejected') return; // refunded
    const r = row(x.dealer_id), paid = x.status === 'approved';
    r.pointsRedeemed += x.pts; T.pointsRedeemed += x.pts;
    if (paid) { r.moneyUsedInr += x.inr; T.moneyUsedInr += x.inr; } else { r.moneyPendingInr += x.inr; T.moneyPendingInr += x.inr; }
    const t = (byType[x.type] ||= blank()), g = x.type === 'gift_card' ? settlement.gift : settlement.cash; // cash = cash + bill adjustment
    [t, g].forEach((o) => { o.requests += x.n; o.points += x.pts; if (paid) o.paidInr += x.inr; else o.pendingInr += x.inr; });
  });
  gift.results.forEach((g) => {
    if (g.status === 'rejected') return;
    const r = row(g.dealer_id); r.gifts += g.n; r.giftPoints += g.pts; T.giftsClaimed += g.n; T.giftPoints += g.pts;
    settlement.gift.requests += g.n; settlement.gift.points += g.pts; // milestone gifts have points but no rupee value
    const m = (byGift[g.title] ||= { title: g.title, claimed: 0, fulfilled: 0, pending: 0, points: 0 });
    m.claimed += g.n; m.points += g.pts; if (g.status === 'fulfilled') m.fulfilled += g.n; else m.pending += g.n;
  });
  const S = {};
  sEarn.results.forEach((x) => { (S[x.b] ||= { bucket: x.b, scans: 0, earned: 0, paidInr: 0, redeemedPoints: 0 }); S[x.b].scans = x.scans; S[x.b].earned = x.earned; });
  sRed.results.forEach((x) => { (S[x.b] ||= { bucket: x.b, scans: 0, earned: 0, paidInr: 0, redeemedPoints: 0 }); S[x.b].paidInr = x.paid; S[x.b].redeemedPoints = x.pts; });
  const dealers = Object.values(D).sort((a, b) => b.pointsEarned - a.pointsEarned);
  return json({ period, date, dealer: dl, dealerName: dl && info[dl] ? info[dl].name : null,
    totals: { ...T, activeDealers: dealers.length }, settlement, redemptionsByType: byType,
    gifts: Object.values(byGift), series: Object.values(S).sort((a, b) => a.bucket.localeCompare(b.bucket)), dealers });
}

// GET /api/admin/cash-payouts?month=YYYY-MM&dealer=all|CF-XXXXXX  -> every cash prize paid through dealers in the month (Indian time)
async function adminCashPayouts({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const IST = 330 * 60000, sp = new URL(request.url).searchParams;
  let month = sp.get('month') || '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) month = new Date(Date.now() + IST).toISOString().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1) - IST, end = Date.UTC(y, m, 1) - IST;
  const dl = clean(sp.get('dealer') || '', 20).toUpperCase();
  const dealer = dl && dl !== 'ALL' ? dl : null;
  // basis=settled: count a payout in the month it was marked (Paid in cash / Adjusted in bill). default: month of payment.
  const dateCol = sp.get('basis') === 'settled' ? 'z.settled_at' : 'z.redeemed_at';
  const settle = sp.get('settlement') === 'cash' ? 'cash' : null;
  const { results } = await env.DB.prepare(
    `SELECT z.redeemed_at, z.amount_inr, z.code_hint, z.redeemed_by AS dealer_id, d.name, d.shop_name, d.phone,
            p.name AS product, c.batch, z.settlement, z.contractor_ref
     FROM prizes z JOIN coupons c ON c.id = z.coupon_id JOIN products p ON p.id = c.product_id
     LEFT JOIN dealers d ON d.dealer_id = z.redeemed_by
     WHERE z.status = 'redeemed' AND ${dateCol} >= ?1 AND ${dateCol} < ?2 AND (?3 IS NULL OR z.redeemed_by = ?3)
       AND (?4 IS NULL OR z.settlement = ?4)
     ORDER BY ${dateCol} LIMIT 5000`).bind(start, end, dealer, settle).all();
  return json({ month, dealer, basis: dateCol === 'z.settled_at' ? 'settled' : 'paid', settlement: settle, rows: results });
}

// ---------- Custom email (admin, CMS module) ----------
// Needs secrets EMAIL_API_KEY (Resend) and EMAIL_FROM, e.g.  ConFixed <info@yourdomain.com>
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function emailHtml(msg) {
  const body = msg.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  return `<div style="font-family:Segoe UI,Arial,sans-serif;background:#f4f8f8;padding:20px"><div style="max-width:560px;margin:auto;background:#fff;border-radius:8px;overflow:hidden;border-top:4px solid #009999">
<div style="padding:16px 22px;font:bold 20px Georgia,serif"><span style="background:#009999;color:#fff;padding:2px 8px">CON</span>Fixed</div>
<div style="padding:6px 22px 18px;color:#222;line-height:1.6">${body}</div>
<div style="padding:12px 22px;background:#111;color:#bbb;font-size:12px">ConFixed Buildochem &middot; Build Stronger, Finish Better</div></div></div>`;
}
async function adminEmailSend({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  if (!env.EMAIL_API_KEY || !env.EMAIL_FROM) return json({ error: 'Email is not set up yet. Add the secrets EMAIL_API_KEY and EMAIL_FROM in Cloudflare.' }, 503);
  const b = (await readJson(request, 60000)) || {};
  const valid = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
  const to = [...new Set((Array.isArray(b.to) ? b.to : String(b.to || '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean))];
  const subject = clean(b.subject, 150), message = String(b.message || '').trim().slice(0, 5000);
  if (!to.length || to.length > 50 || !to.every((x) => valid.test(x))) return json({ error: 'Enter 1 to 50 valid email addresses.' }, 400);
  if (!subject || !message) return json({ error: 'Subject and message are required.' }, 400);
  const replyTo = valid.test(String(b.replyTo || '')) ? b.replyTo : env.EMAIL_REPLY_TO;
  let ok = false, detail = '';
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM, to, subject, html: emailHtml(message), text: message, ...(replyTo ? { reply_to: replyTo } : {}) }) });
    const data = await res.json().catch(() => ({}));
    ok = res.ok && !!data.id; detail = ok ? data.id : String(data.message || 'HTTP ' + res.status).slice(0, 200);
  } catch (e) { detail = 'Could not reach the email service.'; }
  await env.DB.prepare('INSERT INTO email_log (recipients, subject, status, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(to.join(', ').slice(0, 500), subject, ok ? 'sent' : 'failed', detail, Date.now()).run();
  return ok ? json({ success: true, sent: to.length }) : json({ error: 'Email was not sent: ' + detail }, 502);
}
async function adminEmailLog({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  return json({ emails: (await env.DB.prepare('SELECT recipients, subject, status, detail, created_at FROM email_log ORDER BY id DESC LIMIT 50').all()).results });
}

// POST /api/admin/coupons/generate { sku, quantity (1-500), batch } -> codes are shown ONCE
async function adminGenerate({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  if (!(env.COUPON_SECRET || env.OTP_SECRET)) return json({ error: 'Server is not configured.' }, 500);
  const b = (await readJson(request)) || {};
  const qty = Number(b.quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 500) return json({ error: 'Quantity must be 1 to 500.' }, 400);
  const p = await env.DB.prepare('SELECT id, sku, name, points FROM products WHERE sku = ? AND active = 1')
    .bind(clean(b.sku, 30).toUpperCase()).first();
  if (!p) return json({ error: 'Active product not found.' }, 404);
  const batch = clean(b.batch, 40).replace(/[^\w -]/g, '') || new Date().toISOString().slice(0, 10);
  const now = Date.now();
  // Optional scratch prizes: b.prizes = [{ amount: 10..500, percent }]. The shares become EXACT counts for this
  // batch (largest-remainder rounding), then the prizes are shuffled so their position on the sheets is unpredictable.
  let prizeList = new Array(qty).fill(0), distribution = [];
  if (Array.isArray(b.prizes) && b.prizes.length) {
    const tiers = b.prizes.slice(0, 12).map((x) => ({ amount: Number(x && x.amount), percent: Number(x && x.percent) }));
    if (!tiers.every((x) => Number.isInteger(x.amount) && x.amount >= 10 && x.amount <= 500 && Number.isFinite(x.percent) && x.percent >= 0)) {
      return json({ error: 'Each prize must be a whole amount from 10 to 500 rupees with a share of 0 or more.' }, 400);
    }
    const sum = tiers.reduce((t, x) => t + x.percent, 0);
    if (sum <= 0) return json({ error: 'The prize shares must add up to more than 0.' }, 400);
    const raw = tiers.map((x) => (x.percent / sum) * qty), counts = raw.map(Math.floor);
    let left = qty - counts.reduce((t, c) => t + c, 0);
    raw.map((r, i) => [r - Math.floor(r), i]).sort((a, c) => c[0] - a[0]).forEach(([, i]) => { if (left > 0) { counts[i]++; left--; } });
    prizeList = []; tiers.forEach((x, i) => { for (let k = 0; k < counts[i]; k++) prizeList.push(x.amount); });
    for (let i = prizeList.length - 1; i > 0; i--) { const j = randomInt(i + 1); [prizeList[i], prizeList[j]] = [prizeList[j], prizeList[i]]; }
    distribution = tiers.map((x, i) => ({ amount: x.amount, count: counts[i] })).filter((x) => x.count > 0);
  }
  const batchId = 'B-' + randomHex(4).toUpperCase();
  const codes = [], prizeCodes = [], groups = [];
  for (let i = 0; i < qty; i++) {
    const code = newCouponCode(), hash = await couponHash(env, code.replace(/-/g, ''));
    codes.push(code);
    const g = [env.DB.prepare('INSERT INTO coupons (code_hash, code_hint, product_id, points, batch, batch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(hash, code.slice(-4), p.id, p.points, batch, batchId, now)];
    if (prizeList[i] > 0) { // the prize has its OWN secret code, stored only as a hash in the prizes table
      const pc = newPrizeCode(); prizeCodes.push(pc);
      g.push(env.DB.prepare('INSERT INTO prizes (coupon_id, code_hash, code_hint, amount_inr, created_at) SELECT id, ?, ?, ?, ? FROM coupons WHERE code_hash = ?')
        .bind(await prizeHash(env, pc.replace(/-/g, '')), pc.slice(-4), prizeList[i], now, hash));
    } else prizeCodes.push('');
    groups.push(g);
  }
  try {
    let cur = [];
    for (const g of groups) { if (cur.length + g.length > 50) { await env.DB.batch(cur); cur = []; } cur.push(...g); }
    if (cur.length) await env.DB.batch(cur);
  } catch (e) { // never leave half a batch behind
    console.error('generate failed:', e && e.message);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM prizes WHERE coupon_id IN (SELECT id FROM coupons WHERE batch_id = ?)').bind(batchId),
      env.DB.prepare('DELETE FROM coupons WHERE batch_id = ?').bind(batchId)]);
    return json({ error: 'Could not create the batch (nothing was kept). Please try again.' }, 500);
  }
  return json({ success: true, batchId, product: p.name, sku: p.sku, points: p.points, batch, codes, prizeCodes, prizes: prizeList,
    prizeTotal: prizeList.reduce((t, x) => t + x, 0), distribution });
}
// GET /api/admin/redemptions?status=pending|approved|rejected|all
async function adminRedemptionsList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const status = new URL(request.url).searchParams.get('status') || 'pending';
  const sql = `SELECT r.id, r.type, r.points, r.amount_inr, r.note, r.status, r.admin_note, r.created_at,
                      d.dealer_id, d.name, d.shop_name, d.phone
               FROM redemptions r JOIN dealers d ON d.dealer_id = r.dealer_id`;
  const q = status === 'all'
    ? env.DB.prepare(sql + ' ORDER BY r.created_at DESC LIMIT 200')
    : env.DB.prepare(sql + ' WHERE r.status = ? ORDER BY r.created_at DESC LIMIT 200').bind(status);
  return json({ redemptions: (await q.all()).results });
}
// POST /api/admin/redemptions { id, action: approve|reject, note }  (reject refunds the points)
async function adminRedemptionAct({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {};
  const id = clean(b.id, 20), note = clean(b.note, 200), now = Date.now();
  if (b.action === 'approve') {
    const r = await env.DB.prepare(`UPDATE redemptions SET status='approved', admin_note=?, processed_at=? WHERE id=? AND status='pending'`)
      .bind(note, now, id).run();
    return r.meta.changes ? json({ success: true, id, status: 'approved' }) : json({ error: 'Not found or already processed.' }, 409);
  }
  if (b.action === 'reject') {
    const r = await env.DB.batch([
      env.DB.prepare(`UPDATE redemptions SET status='rejected', admin_note=?, processed_at=? WHERE id=? AND status='pending'`).bind(note, now, id),
      env.DB.prepare(`INSERT INTO points_ledger (dealer_id, points, type, ref, note, created_at)
                      SELECT r.dealer_id, r.points, 'refund', r.id, 'Redemption rejected', ? FROM redemptions r
                      WHERE r.id = ? AND r.status = 'rejected'
                        AND NOT EXISTS (SELECT 1 FROM points_ledger l WHERE l.ref = r.id AND l.type = 'refund')`).bind(now, id),
    ]);
    return r[0].meta.changes ? json({ success: true, id, status: 'rejected' }) : json({ error: 'Not found or already processed.' }, 409);
  }
  return json({ error: 'action must be approve or reject.' }, 400);
}
// GET /api/admin/milestones ; POST { points, title, description } or { action:'delete', id }
async function adminMilestonesList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  return json({ milestones: (await env.DB.prepare('SELECT id, points, title, description FROM milestones ORDER BY points').all()).results });
}
async function adminMilestoneSave({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {};
  if (b.action === 'delete') {
    const id = Number(b.id);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM achievements WHERE milestone_id = ?').bind(id),
      env.DB.prepare('DELETE FROM milestones WHERE id = ?').bind(id),
    ]);
    return json({ success: true });
  }
  const points = Number(b.points), title = clean(b.title, 80);
  if (!Number.isInteger(points) || points < 1 || !title) return json({ error: 'points (whole number) and title are required.' }, 400);
  await env.DB.prepare(
    `INSERT INTO milestones (points, title, description) VALUES (?, ?, ?)
     ON CONFLICT(points) DO UPDATE SET title = excluded.title, description = excluded.description`)
    .bind(points, title, clean(b.description, 200)).run();
  return json({ success: true });
}


// POST /api/rewards/claim { milestoneId }  -> deducts the milestone's points from the balance (unless MILESTONE_CLAIM_DEDUCTS=false)
async function handleClaim({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const body = (await readJson(request)) || {};
  const mid = Number(body.milestoneId);
  if (!Number.isInteger(mid)) return json({ error: 'Choose a milestone.' }, 400);
  const id = dealer.dealer_id, now = Date.now(), deduct = claimDeducts(env);

  const before = await totals(env, id);
  await syncAchievements(env, id, before.lifetime);

  const stmts = [env.DB.prepare(
    `INSERT INTO milestone_claims (dealer_id, milestone_id, points, status, created_at)
     SELECT ?1, m.id, m.points, 'pending', ?2 FROM milestones m
     WHERE m.id = ?3
       AND EXISTS (SELECT 1 FROM achievements a WHERE a.dealer_id = ?1 AND a.milestone_id = m.id)
       AND (?4 = 0 OR (SELECT COALESCE(SUM(points),0) FROM points_ledger WHERE dealer_id = ?1) >= m.points)
     ON CONFLICT(dealer_id, milestone_id) DO UPDATE SET status='pending', points=excluded.points,
       created_at=excluded.created_at, admin_note=NULL, processed_at=NULL
       WHERE milestone_claims.status = 'rejected'`).bind(id, now, mid, deduct ? 1 : 0)];
  if (deduct) {
    stmts.push(env.DB.prepare(
      `INSERT INTO points_ledger (dealer_id, points, type, ref, note, created_at)
       SELECT ?1, -c.points, 'redeem', ?2, 'Milestone: ' || m.title, ?3
       FROM milestone_claims c JOIN milestones m ON m.id = c.milestone_id
       WHERE c.dealer_id = ?1 AND c.milestone_id = ?4 AND c.created_at = ?3 AND c.status = 'pending'`)
      .bind(id, `MS-${id}-${mid}-${now}`, now, mid));
  }
  const r = await env.DB.batch(stmts);
  if (!r[0].meta.changes) { // explain why nothing happened
    const m = await env.DB.prepare('SELECT title, points FROM milestones WHERE id = ?').bind(mid).first();
    if (!m) return json({ error: 'Milestone not found.' }, 404);
    const ach = await env.DB.prepare('SELECT 1 AS x FROM achievements WHERE dealer_id = ? AND milestone_id = ?').bind(id, mid).first();
    if (!ach) return json({ error: 'This milestone is not unlocked yet.' }, 400);
    const cl = await env.DB.prepare('SELECT status FROM milestone_claims WHERE dealer_id = ? AND milestone_id = ?').bind(id, mid).first();
    if (cl) return json({ error: 'You have already claimed this reward.' }, 409);
    return json({ error: `You need ${m.points} available points to claim this. Your balance is ${before.balance}.` }, 400);
  }
  const m = await env.DB.prepare('SELECT title FROM milestones WHERE id = ?').bind(mid).first();
  return json({ success: true, title: m.title, deducted: deduct, ...(await totals(env, id)) });
}

// GET /api/admin/claims?status=pending|fulfilled|rejected|all
async function adminClaimsList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const status = new URL(request.url).searchParams.get('status') || 'pending';
  const sql = `SELECT c.dealer_id, c.milestone_id, c.points, c.status, c.admin_note, c.created_at, m.title, d.name, d.shop_name, d.phone
               FROM milestone_claims c JOIN milestones m ON m.id = c.milestone_id JOIN dealers d ON d.dealer_id = c.dealer_id`;
  const q = status === 'all' ? env.DB.prepare(sql + ' ORDER BY c.created_at DESC LIMIT 200')
    : env.DB.prepare(sql + ' WHERE c.status = ? ORDER BY c.created_at DESC LIMIT 200').bind(status);
  return json({ claims: (await q.all()).results });
}
// POST /api/admin/claims { dealerId, milestoneId, action: fulfil|reject, note }  (reject refunds the deducted points)
async function adminClaimAct({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {};
  const did = clean(b.dealerId, 20).toUpperCase(), mid = Number(b.milestoneId), note = clean(b.note, 200), now = Date.now();
  if (b.action === 'fulfil') {
    const r = await env.DB.prepare(`UPDATE milestone_claims SET status='fulfilled', admin_note=?, processed_at=? WHERE dealer_id=? AND milestone_id=? AND status='pending'`)
      .bind(note, now, did, mid).run();
    return r.meta.changes ? json({ success: true, status: 'fulfilled' }) : json({ error: 'Not found or already processed.' }, 409);
  }
  if (b.action === 'reject') {
    const r = await env.DB.batch([
      env.DB.prepare(`UPDATE milestone_claims SET status='rejected', admin_note=?, processed_at=? WHERE dealer_id=? AND milestone_id=? AND status='pending'`)
        .bind(note, now, did, mid),
      env.DB.prepare(`INSERT INTO points_ledger (dealer_id, points, type, ref, note, created_at)
                      SELECT c.dealer_id, c.points, 'refund', 'MSR-' || c.dealer_id || '-' || c.milestone_id || '-' || c.created_at, 'Milestone claim rejected', ?
                      FROM milestone_claims c
                      WHERE c.dealer_id = ? AND c.milestone_id = ? AND c.status = 'rejected' AND c.processed_at = ?
                        AND EXISTS (SELECT 1 FROM points_ledger l WHERE l.type = 'redeem'
                                    AND l.ref = 'MS-' || c.dealer_id || '-' || c.milestone_id || '-' || c.created_at)`)
        .bind(now, did, mid, now),
    ]);
    return r[0].meta.changes ? json({ success: true, status: 'rejected' }) : json({ error: 'Not found or already processed.' }, 409);
  }
  return json({ error: 'action must be fulfil or reject.' }, 400);
}

const REWARD_HANDLERS = new Set([handleMyProfile, handleMyProfileSave, handleMyDocument, adminDealerDocs, handleFooter, adminFooterGet, adminFooterSave, adminCustomerLedger, adminInvoiceNumber, adminPaymentLog, adminStockList, adminStockSave, adminStockMove, adminInvoiceCreate, adminInvoiceList, adminInvoiceGet, adminInvoicePay, adminInvoiceVoid, adminDealerAccount, adminDealerCredit, adminLedger, handleGallery, adminGalleryGet, adminGallerySave, adminPaymentHistory, handleCashClaims, handleCashClaimCreate, adminCashClaimList, adminCashClaimAct, handleClaimCreate, handleMyClaims, adminPayoutClaimList, adminPayoutClaimAct, handleMyPayouts, adminPrizePayouts, adminPrizeSettle, adminCashPayouts, handleManualPayout, adminPayouts, adminPayoutDealer, adminReceiptCreate, adminReceipts, adminReceipt, adminReceiptCancel, handlePrize, adminBatchAct, adminDealerProfile, adminSeoGet, adminSeoSave, adminSeoReset, handleSite, adminSiteGet, adminSiteSave, adminSiteReset, adminList, adminOverview, adminBatches, adminEmailSend, adminEmailLog, handleCatalog, handleImage, adminSeed, adminUploadImage, adminReport, handleClaim, adminClaimsList, adminClaimAct, handleScan, handleSummary, handleRedeem, adminProductsList, adminProductSave,
  adminGenerate, adminRedemptionsList, adminRedemptionAct, adminMilestonesList, adminMilestoneSave]);

// ---------- Landing page content (editable from the CMS module) ----------
const DEFAULT_HOME = {
 "announce": {
  "show": false,
  "text": ""
 },
 "hero": {
  "badge": "Build Stronger • Finish Better",
  "title": "Construction Chemicals You Can Trust",
  "text": "ConFixed, managed by ConFixed Buildochem, offers high-quality construction chemicals for the diverse needs of the building and construction industry.",
  "btn1Text": "Explore Products",
  "btn1Link": "products.html",
  "btn2Text": "Chat on WhatsApp",
  "btn2Link": "https://wa.me/918001513568"
 },
 "banner": {
  "show": true,
  "imageId": null
 },
 "solutionsTitle": "Our Solutions",
 "solutions": [
  {
   "icon": "🧱",
   "title": "Wall Care and Paint",
   "text": "Putty and cement paint for smooth, durable wall finishes."
  },
  {
   "icon": "🔲",
   "title": "Tile & Stone Fixing",
   "text": "Adhesives and grouts for strong, long-lasting installations."
  },
  {
   "icon": "💧",
   "title": "Waterproofing",
   "text": "Protection for roofs, walls and damp-prone areas."
  },
  {
   "icon": "✨",
   "title": "Tile and Stone Care",
   "text": "Cleaning and care products that keep surfaces looking new."
  },
  {
   "icon": "🛠️",
   "title": "Tools and Accessories",
   "text": "Trowels, spacers, leveling clips and more for clean workmanship."
  }
 ],
 "whyTitle": "Why Choose ConFixed?",
 "why": [
  {
   "title": "Quality",
   "text": "High-quality products meeting industry standards."
  },
  {
   "title": "Innovation",
   "text": "Innovative solutions for complex construction challenges."
  },
  {
   "title": "Support",
   "text": "Exceptional customer service and technical support."
  },
  {
   "title": "Durability",
   "text": "Commitment to long-lasting performance."
  }
 ],
 "cta": {
  "title": "Become a ConFixed Dealer",
  "text": "Grow your business with a trusted construction chemical brand.",
  "btnText": "Dealer Portal",
  "btnLink": "dealer-login.html"
 }
};
function cleanHome(b) {
  const D = DEFAULT_HOME, t = (v, n) => String(v ?? '').trim().slice(0, n);
  const link = (v, d) => { v = t(v, 300); if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v; return v && !v.includes(':') ? v : d; };
  const list = (a, keys, max) => (Array.isArray(a) ? a : []).slice(0, max)
    .map((x) => Object.fromEntries(Object.entries(keys).map(([k, n]) => [k, t(x && x[k], n)]))).filter((x) => x.title);
  const h = b.hero || {}, c = b.cta || {}, an = b.announce || {}, ban = b.banner || {};
  return {
    announce: { show: !!an.show && !!t(an.text, 200), text: t(an.text, 200) },
    hero: { badge: t(h.badge, 60) || D.hero.badge, title: t(h.title, 120) || D.hero.title, text: t(h.text, 500) || D.hero.text,
      btn1Text: t(h.btn1Text, 40) || D.hero.btn1Text, btn1Link: link(h.btn1Link, D.hero.btn1Link),
      btn2Text: t(h.btn2Text, 40) || D.hero.btn2Text, btn2Link: link(h.btn2Link, D.hero.btn2Link) },
    banner: { show: ban.show !== false, imageId: /^[a-f0-9]{24}$/.test(String(ban.imageId || '')) ? ban.imageId : null },
    solutionsTitle: t(b.solutionsTitle, 80) || D.solutionsTitle, solutions: list(b.solutions, { icon: 8, title: 60, text: 200 }, 8),
    whyTitle: t(b.whyTitle, 80) || D.whyTitle, why: list(b.why, { title: 60, text: 200 }, 8),
    cta: { title: t(c.title, 100) || D.cta.title, text: t(c.text, 300) || D.cta.text, btnText: t(c.btnText, 40) || D.cta.btnText, btnLink: link(c.btnLink, D.cta.btnLink) },
  };
}
// GET /api/site  (public; the landing page uses it)
async function handleSite({ env }) {
  const r = await env.DB.prepare("SELECT v FROM site_content WHERE k = 'home'").first();
  let content = null; try { content = r ? JSON.parse(r.v) : null; } catch (e) { /* ignore */ }
  return json({ content, updatedAt: r ? r.updated_at : 0 }, 200, { 'Cache-Control': 'no-cache' });
}
// GET /api/admin/site
async function adminSiteGet({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const r = await env.DB.prepare("SELECT v, updated_at FROM site_content WHERE k = 'home'").first();
  let content = null; try { content = r ? JSON.parse(r.v) : null; } catch (e) { /* ignore */ }
  return json({ content: content || DEFAULT_HOME, isDefault: !content, updatedAt: r ? r.updated_at : null });
}
// POST /api/admin/site { content }   |   POST /api/admin/site/reset
async function adminSiteSave({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = await readJson(request, 40000);
  if (!b || typeof b.content !== 'object' || !b.content) return json({ error: 'Nothing to save.' }, 400);
  const c = cleanHome(b.content);
  if (c.banner.imageId && !(await env.DB.prepare('SELECT id FROM product_images WHERE id = ?').bind(c.banner.imageId).first())) {
    return json({ error: 'The banner photo is missing from the server. Upload the banner again, then save.' }, 400);
  }
  await env.DB.prepare("INSERT INTO site_content (k, v, updated_at) VALUES ('home', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at")
    .bind(JSON.stringify(c), Date.now()).run();
  return json({ success: true, content: c });
}
async function adminSiteReset({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  await env.DB.prepare("DELETE FROM site_content WHERE k = 'home'").run();
  return json({ success: true, content: DEFAULT_HOME });
}

// ---------- SEO settings (editable from the CMS module; applied to pages by functions/_middleware.js) ----------
const SEO_PAGES = [{"slug": "home", "label": "Home", "path": "/"}, {"slug": "products", "label": "Products", "path": "/products"}, {"slug": "about", "label": "About Us", "path": "/about"}, {"slug": "contact", "label": "Contact", "path": "/contact"}, {"slug": "careers", "label": "Careers", "path": "/careers"}, {"slug": "dealer-login", "label": "Dealer Login", "path": "/dealer-login"}, {"slug": "dealer-register", "label": "Dealer Registration", "path": "/dealer-register"}, {"slug": "employee-login", "label": "Employee Login", "path": "/employee-login"}];
const DEFAULT_SEO = {
 "global": {
  "siteName": "ConFixed",
  "canonicalHost": "",
  "description": "ConFixed offers high-quality construction chemicals: wall putty, tile adhesives, grouts, waterproofing, tile and stone care, and tools. Build Stronger, Finish Better.",
  "keywords": "construction chemicals, wall putty, tile adhesive, epoxy grout, waterproofing, tile care, ConFixed",
  "ogImageId": null
 },
 "pages": {
  "home": {
   "title": "ConFixed | Build Stronger, Finish Better",
   "description": "",
   "keywords": "",
   "noindex": false
  },
  "products": {
   "title": "Products | ConFixed Construction Chemicals",
   "description": "Explore ConFixed wall putty, tile adhesives, epoxy grouts, waterproofing solutions, tile and stone care products and tools.",
   "keywords": "",
   "noindex": false
  },
  "about": {
   "title": "About Us | ConFixed",
   "description": "Learn about ConFixed and ConFixed Buildochem: our mission to provide durable construction chemicals and reliable technical support.",
   "keywords": "",
   "noindex": false
  },
  "contact": {
   "title": "Contact Us | ConFixed",
   "description": "Contact ConFixed for dealership inquiries, bulk orders and technical assistance. WhatsApp +91 8001513568.",
   "keywords": "",
   "noindex": false
  },
  "careers": {
   "title": "Careers | ConFixed",
   "description": "Explore career options at ConFixed in sales, technical support, operations and marketing.",
   "keywords": "",
   "noindex": false
  },
  "dealer-login": {
   "title": "Dealer Login | ConFixed",
   "description": "Approved ConFixed dealers can log in to view reward points and place orders.",
   "keywords": "",
   "noindex": false
  },
  "dealer-register": {
   "title": "Dealer Registration | ConFixed",
   "description": "Apply to become an authorised ConFixed dealer.",
   "keywords": "",
   "noindex": false
  },
  "employee-login": {
   "title": "Employee Login | ConFixed",
   "description": "",
   "keywords": "",
   "noindex": true
  }
 }
};
function cleanSeo(b) {
  const t = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const g = b.global || {}, P = b.pages || {};
  const host = t(g.canonicalHost, 120).replace(/\/+$/, '');
  const pages = {};
  SEO_PAGES.forEach(({ slug }) => { const x = P[slug] || {}; pages[slug] = { title: t(x.title, 120), description: t(x.description, 320), keywords: t(x.keywords, 300), noindex: !!x.noindex }; });
  return { global: { siteName: t(g.siteName, 60) || DEFAULT_SEO.global.siteName, canonicalHost: /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(host) ? host : '',
    description: t(g.description, 320), keywords: t(g.keywords, 300), ogImageId: /^[a-f0-9]{24}$/.test(String(g.ogImageId || '')) ? g.ogImageId : null }, pages };
}
async function adminSeoGet({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const r = await env.DB.prepare("SELECT v FROM site_content WHERE k = 'seo'").first();
  let content = null; try { content = r ? JSON.parse(r.v) : null; } catch (e) { /* ignore */ }
  return json({ content: content || DEFAULT_SEO, isDefault: !content, pages: SEO_PAGES });
}
async function adminSeoSave({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = await readJson(request, 40000);
  if (!b || typeof b.content !== 'object' || !b.content) return json({ error: 'Nothing to save.' }, 400);
  const c = cleanSeo(b.content);
  await env.DB.prepare("INSERT INTO site_content (k, v, updated_at) VALUES ('seo', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at")
    .bind(JSON.stringify(c), Date.now()).run();
  return json({ success: true, content: c });
}
async function adminSeoReset({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  await env.DB.prepare("DELETE FROM site_content WHERE k = 'seo'").run();
  return json({ success: true, content: DEFAULT_SEO });
}

// ---------- Photo gallery (landing page carousel) ----------
// stored as site_content 'gallery': [{ imageId, caption }]. Images are protected from clean-up automatically.
async function galleryItems(env) {
  const r = await env.DB.prepare("SELECT v FROM site_content WHERE k = 'gallery'").first();
  let items = []; try { items = r ? JSON.parse(r.v) : []; } catch (e) { items = []; }
  return Array.isArray(items) ? items : [];
}
// GET /api/gallery  (public)
async function galleryTitle(env) {
  const r = await env.DB.prepare("SELECT v FROM site_content WHERE k = 'gallery_title'").first();
  return r ? String(r.v).slice(0, 80) : '';
}
async function handleGallery({ env }) {
  const items = (await galleryItems(env)).filter((x) => /^[a-f0-9]{24}$/.test(String(x.imageId || '')));
  return json({ title: await galleryTitle(env), items: items.map((x) => ({ image: '/api/image?id=' + x.imageId, caption: String(x.caption || '').slice(0, 120) })) }, 200, { 'Cache-Control': 'no-cache' });
}
// GET /api/admin/gallery
async function adminGalleryGet({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  return json({ items: await galleryItems(env), title: await galleryTitle(env) });
}
// POST /api/admin/gallery { items: [{ imageId, caption }] }  (max 12 slides)
async function adminGallerySave({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request, 20000)) || {};
  if (!Array.isArray(b.items)) return json({ error: 'Nothing to save.' }, 400);
  const title = clean(b.title, 80);
  const items = [];
  for (const x of b.items.slice(0, 12)) {
    const id = String((x && x.imageId) || '');
    if (!/^[a-f0-9]{24}$/.test(id)) continue;
    if (!(await env.DB.prepare('SELECT id FROM product_images WHERE id = ?').bind(id).first())) {
      return json({ error: 'One of the photos is missing on the server. Upload it again.' }, 400);
    }
    items.push({ imageId: id, caption: clean(x.caption, 120) });
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO site_content (k, v, updated_at) VALUES ('gallery', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at").bind(JSON.stringify(items), Date.now()),
    env.DB.prepare("INSERT INTO site_content (k, v, updated_at) VALUES ('gallery_title', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at").bind(title, Date.now()),
  ]);
  return json({ success: true, count: items.length, title });
}

// ---------- Stock & billing (loyalty admin) ----------
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const GST_RATES = [0, 5, 12, 18, 28];
const PAY_MODES = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer', cheque: 'Cheque', card: 'Card', other: 'Other' };
const invNo = (d) => 'INV-' + d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0');
// GET /api/admin/stock
async function adminStockList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const { results } = await env.DB.prepare('SELECT id, sku, name, unit, qty, price_inr, reorder_level, gst_rate, price_incl_gst, created_at FROM stock_items ORDER BY name').all();
  return json({ items: results });
}
// POST /api/admin/stock { id?, sku, name, unit, priceInr, reorderLevel, openingQty }  -> create or edit an item
async function adminStockSave({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {};
  const name = clean(b.name, 100), sku = clean(b.sku, 30).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const unit = clean(b.unit, 12) || 'pcs', price = Number(b.priceInr), reorder = Number(b.reorderLevel) || 0, opening = Number(b.openingQty) || 0;
  if (name.length < 2 || !sku) return json({ error: 'Item name and code are required.' }, 400);
  if (!(price >= 0)) return json({ error: 'Price must be 0 or more.' }, 400);
  const gst = GST_RATES.includes(Number(b.gstRate)) ? Number(b.gstRate) : 0, incl = b.inclGst ? 1 : 0;
  if (b.id) {
    const r = await env.DB.prepare('UPDATE stock_items SET name = ?, sku = ?, unit = ?, price_inr = ?, reorder_level = ?, gst_rate = ?, price_incl_gst = ? WHERE id = ?')
      .bind(name, sku, unit, r2(price), r2(reorder), gst, incl, Number(b.id)).run();
    return r.meta.changes ? json({ success: true }) : json({ error: 'Item not found.' }, 404);
  }
  if (opening < 0) return json({ error: 'Opening stock cannot be negative.' }, 400);
  try {
    await env.DB.prepare('INSERT INTO stock_items (sku, name, unit, qty, price_inr, reorder_level, gst_rate, price_incl_gst, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(sku, name, unit, r2(opening), r2(price), r2(reorder), gst, incl, Date.now()).run();
  } catch (e) { return json({ error: 'That item code is already used.' }, 409); }
  if (opening > 0) {
    const it = await env.DB.prepare('SELECT id FROM stock_items WHERE sku = ?').bind(sku).first();
    await env.DB.prepare("INSERT INTO stock_moves (item_id, change, reason, note, created_at) VALUES (?, ?, 'opening', 'Opening stock', ?)").bind(it.id, r2(opening), Date.now()).run();
  }
  return json({ success: true }, 201);
}
// POST /api/admin/stock/move { itemId, change, reason: purchase|adjust|damage, note }
async function adminStockMove({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {}, id = Number(b.itemId), change = Number(b.change);
  const reason = ['purchase', 'adjust', 'damage'].includes(b.reason) ? b.reason : null;
  if (!Number.isInteger(id) || !(change !== 0) || !reason) return json({ error: 'Choose an item, a non-zero change and a reason.' }, 400);
  const signed = reason === 'purchase' ? Math.abs(change) : reason === 'damage' ? -Math.abs(change) : change;
  try {
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE stock_items SET qty = qty + ? WHERE id = ?').bind(r2(signed), id),
      env.DB.prepare('INSERT INTO stock_moves (item_id, change, reason, note, created_at) SELECT id, ?, ?, ?, ? FROM stock_items WHERE id = ?').bind(r2(signed), reason, clean(b.note, 120) || null, Date.now(), id),
    ]);
    if (!r[0].meta.changes) return json({ error: 'Item not found.' }, 404);
  } catch (e) { return json({ error: 'Stock cannot go below zero.' }, 400); }
  return json({ success: true });
}
// POST /api/admin/invoices { dealerId, lines:[{itemId, qty, rate?}], taxPct, dueDays, note, overrideCredit }
async function adminInvoiceCreate({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request, 20000)) || {};
  const dealerId = clean(b.dealerId, 20).toUpperCase();
  const dealer = await env.DB.prepare('SELECT dealer_id, name, shop_name, credit_limit FROM dealers WHERE dealer_id = ?').bind(dealerId).first();
  if (!dealer) return json({ error: 'Choose a dealer.' }, 400);
  const lines = Array.isArray(b.lines) ? b.lines.slice(0, 40) : [];
  if (!lines.length) return json({ error: 'Add at least one item.' }, 400);
  // Each item has its own GST rate. A price is either GST-inclusive (tax is taken out of it) or GST-exclusive (tax is added).
  const built = [];
  for (const l of lines) {
    const it = await env.DB.prepare('SELECT id, name, qty, price_inr, gst_rate, price_incl_gst FROM stock_items WHERE id = ?').bind(Number(l.itemId)).first();
    if (!it) return json({ error: 'An item on the bill no longer exists.' }, 400);
    const qty = Number(l.qty), shown = l.rate === undefined || l.rate === '' ? it.price_inr : Number(l.rate);
    if (!(qty > 0)) return json({ error: `Enter a quantity for ${it.name}.` }, 400);
    if (!(shown >= 0)) return json({ error: `Enter a valid rate for ${it.name}.` }, 400);
    if (qty > it.qty) return json({ error: `Only ${it.qty} in stock for ${it.name}.` }, 400);
    const g = Number(it.gst_rate) || 0;
    const unitBase = it.price_incl_gst ? shown / (1 + g / 100) : shown;
    const amount = r2(qty * unitBase), tax = r2(amount * g / 100);
    built.push({ item: it, qty: r2(qty), rate: r2(unitBase), amount, gst: g, tax, shown: r2(shown) });
  }
  const subtotal = r2(built.reduce((x, l) => x + l.amount, 0));
  const tax = r2(built.reduce((x, l) => x + l.tax, 0)), total = r2(subtotal + tax);
  const effPct = subtotal > 0 ? r2(tax / subtotal * 100) : 0;
  const owing = await env.DB.prepare("SELECT COALESCE(SUM(total - paid), 0) AS o FROM invoices WHERE dealer_id = ? AND status IN ('unpaid','part')").bind(dealerId).first();
  if (dealer.credit_limit > 0 && owing.o + total > dealer.credit_limit && !b.overrideCredit) {
    return json({ error: `Credit limit exceeded. ${dealer.shop_name} owes ₹${r2(owing.o)} of a ₹${dealer.credit_limit} limit. Record a payment, raise the limit, or confirm the override.`, creditExceeded: true, owing: r2(owing.o), limit: dealer.credit_limit }, 409);
  }
  const now = new Date(), dueDays = Math.max(0, Math.min(365, Number(b.dueDays) || 0));
  const prefix = invNo(now);
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM invoices WHERE invoice_no LIKE ?').bind(prefix + '-%').first();
  const no = prefix + '-' + String(cnt.n + 1).padStart(4, '0');
  const stmts = [env.DB.prepare(`INSERT INTO invoices (invoice_no, dealer_id, status, subtotal, tax_pct, tax, total, paid, due_at, note, created_at, updated_at)
      VALUES (?, ?, 'unpaid', ?, ?, ?, ?, 0, ?, ?, ?, ?)`).bind(no, dealerId, subtotal, effPct, tax, total, dueDays ? now.getTime() + dueDays * 86400000 : null, clean(b.note, 200) || null, now.getTime(), now.getTime())];
  for (const l of built) {
    stmts.push(env.DB.prepare('INSERT INTO invoice_lines (invoice_id, item_id, description, qty, rate, amount, gst_rate, tax) SELECT id, ?, ?, ?, ?, ?, ?, ? FROM invoices WHERE invoice_no = ?').bind(l.item.id, l.item.name, l.qty, l.rate, l.amount, l.gst, l.tax, no));
    stmts.push(env.DB.prepare('UPDATE stock_items SET qty = qty - ? WHERE id = ?').bind(l.qty, l.item.id));
    stmts.push(env.DB.prepare("INSERT INTO stock_moves (item_id, change, reason, ref, created_at) VALUES (?, ?, 'sale', ?, ?)").bind(l.item.id, -l.qty, no, now.getTime()));
  }
  try { await env.DB.batch(stmts); } catch (e) { return json({ error: 'Could not save the bill. Stock may have changed; please check and try again.' }, 409); }
  const made = await env.DB.prepare('SELECT id FROM invoices WHERE invoice_no = ?').bind(no).first();
  return json({ success: true, id: made ? made.id : null, invoiceNo: no, total, tax, subtotal }, 201);
}
// GET /api/admin/invoices?status=open|paid|void|all&dealer=CF-XXXXXX
async function adminInvoiceList({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const sp = new URL(request.url).searchParams, st = sp.get('status') || 'open', dl0 = clean(sp.get('dealer') || '', 20).toUpperCase(), dl = dl0 && dl0 !== 'ALL' ? dl0 : null;
  const { results } = await env.DB.prepare(
    `SELECT i.id, i.invoice_no, i.dealer_id, i.status, i.total, i.paid, i.due_at, i.created_at, d.name, d.shop_name
     FROM invoices i JOIN dealers d ON d.dealer_id = i.dealer_id
     WHERE (?1 = 'all' OR (?1 = 'open' AND i.status IN ('unpaid','part')) OR i.status = ?1) AND (?2 IS NULL OR i.dealer_id = ?2)
     ORDER BY i.id DESC LIMIT 300`).bind(st, dl).all();
  return json({ invoices: results });
}
// GET /api/admin/invoice?id=  -> one bill with lines and payments
async function adminInvoiceGet({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const id = Number(new URL(request.url).searchParams.get('id'));
  const inv = await env.DB.prepare('SELECT i.*, d.name, d.shop_name, d.phone, d.address FROM invoices i JOIN dealers d ON d.dealer_id = i.dealer_id WHERE i.id = ?').bind(id).first();
  if (!inv) return json({ error: 'Bill not found.' }, 404);
  const lines = (await env.DB.prepare('SELECT description, qty, rate, amount, gst_rate, tax FROM invoice_lines WHERE invoice_id = ? ORDER BY id').bind(id).all()).results;
  const pays = (await env.DB.prepare('SELECT amount, method, ref, created_at FROM payments WHERE invoice_id = ? ORDER BY id').bind(id).all()).results;
  return json({ invoice: inv, lines, payments: pays });
}
// POST /api/admin/invoices/pay { invoiceId, amount, method, ref }
async function adminInvoicePay({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {}, id = Number(b.invoiceId), amount = r2(Number(b.amount));
  if (!Number.isInteger(id) || !(amount > 0)) return json({ error: 'Enter an amount greater than zero.' }, 400);
  const mode = String(b.method || 'cash').toLowerCase();
  if (!PAY_MODES[mode]) return json({ error: 'Choose a payment mode: cash, UPI, bank transfer, cheque, card or other.' }, 400);
  const inv = await env.DB.prepare("SELECT id, dealer_id, total, paid, status FROM invoices WHERE id = ?").bind(id).first();
  if (!inv || inv.status === 'void' || inv.status === 'paid') return json({ error: 'This bill cannot take a payment.' }, 400);
  if (amount > r2(inv.total - inv.paid)) return json({ error: `Only ₹${r2(inv.total - inv.paid)} is due on this bill.` }, 400);
  const now = Date.now();
  const up = await env.DB.prepare(`UPDATE invoices SET paid = paid + ?, status = CASE WHEN paid + ? >= total - 0.005 THEN 'paid' ELSE 'part' END, updated_at = ?
     WHERE id = ? AND status IN ('unpaid','part') AND total - paid >= ?`).bind(amount, amount, now, id, amount).run();
  if (!up.meta.changes) return json({ error: 'Payment could not be recorded. Please refresh and try again.' }, 409);
  await env.DB.prepare('INSERT INTO payments (invoice_id, dealer_id, amount, method, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, inv.dealer_id, amount, mode, clean(b.ref, 60) || null, now).run();
  return json({ success: true }, 201);
}
// POST /api/admin/invoices/void { id }  -> only bills with no payments; the stock is returned
async function adminInvoiceVoid({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const id = Number((await readJson(request) || {}).id);
  const inv = await env.DB.prepare('SELECT id, invoice_no, status, paid FROM invoices WHERE id = ?').bind(id).first();
  if (!inv) return json({ error: 'Bill not found.' }, 404);
  if (inv.status === 'void') return json({ error: 'This bill is already cancelled.' }, 409);
  const lines = (await env.DB.prepare('SELECT item_id, qty FROM invoice_lines WHERE invoice_id = ?').bind(id).all()).results;
  const now = Date.now();
  // cancelling a bill returns its stock; any money already received is shown as a refund due
  await env.DB.batch([
    env.DB.prepare("UPDATE invoices SET status = 'void', updated_at = ? WHERE id = ? AND status != 'void'").bind(now, id),
    ...lines.flatMap((l) => [
      env.DB.prepare('UPDATE stock_items SET qty = qty + ? WHERE id = ?').bind(l.qty, l.item_id),
      env.DB.prepare("INSERT INTO stock_moves (item_id, change, reason, ref, created_at) VALUES (?, ?, 'void', ?, ?)").bind(l.item_id, l.qty, inv.invoice_no, now)]),
  ]);
  return json({ success: true, refundDue: r2(inv.paid) });
}
// POST /api/admin/invoices/number { id, invoiceNo }  -> edit the bill number (must stay unique)
async function adminInvoiceNumber({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {}, id = Number(b.id);
  const no = clean(b.invoiceNo, 30).toUpperCase();
  if (!Number.isInteger(id)) return json({ error: 'Bill not found.' }, 404);
  if (!/^[A-Z0-9][A-Z0-9\-\/]{2,29}$/.test(no)) return json({ error: 'Use 3 to 30 letters, numbers, - or /.' }, 400);
  const inv = await env.DB.prepare('SELECT invoice_no FROM invoices WHERE id = ?').bind(id).first();
  if (!inv) return json({ error: 'Bill not found.' }, 404);
  if (await env.DB.prepare('SELECT id FROM invoices WHERE invoice_no = ? AND id != ?').bind(no, id).first()) return json({ error: 'That bill number is already used.' }, 409);
  await env.DB.batch([
    env.DB.prepare('UPDATE invoices SET invoice_no = ?, updated_at = ? WHERE id = ?').bind(no, Date.now(), id),
    env.DB.prepare('UPDATE stock_moves SET ref = ? WHERE ref = ?').bind(no, inv.invoice_no),
  ]);
  return json({ success: true, invoiceNo: no });
}
// GET /api/admin/dealer-account?id=  -> profile, credit, active orders, payments
async function adminDealerAccount({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const id = clean(new URL(request.url).searchParams.get('id') || '', 20).toUpperCase();
  const d = await env.DB.prepare('SELECT dealer_id, name, phone, shop_name, address, status, credit_limit, created_at FROM dealers WHERE dealer_id = ?').bind(id).first();
  if (!d) return json({ error: 'Dealer not found.' }, 404);
  const owing = await env.DB.prepare("SELECT COALESCE(SUM(total - paid), 0) AS o FROM invoices WHERE dealer_id = ? AND status IN ('unpaid','part')").bind(id).first();
  const invoices = (await env.DB.prepare('SELECT id, invoice_no, status, total, paid, created_at, due_at FROM invoices WHERE dealer_id = ? ORDER BY id DESC LIMIT 100').bind(id).all()).results;
  const payments = (await env.DB.prepare('SELECT p.amount, p.method, p.ref, p.created_at, i.invoice_no FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.dealer_id = ? ORDER BY p.id DESC LIMIT 100').bind(id).all()).results;
  return json({ dealer: d, outstanding: r2(owing.o), available: Math.max(0, r2(d.credit_limit - owing.o)), activeOrders: invoices.filter((x) => x.status === 'unpaid' || x.status === 'part'), invoices, payments });
}
// POST /api/admin/dealer-account { dealerId, creditLimit }
async function adminDealerCredit({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request)) || {}, limit = Number(b.creditLimit);
  if (!(limit >= 0) || limit > 10000000) return json({ error: 'Credit limit must be 0 or more (0 means no limit).' }, 400);
  const r = await env.DB.prepare('UPDATE dealers SET credit_limit = ? WHERE dealer_id = ?').bind(r2(limit), clean(b.dealerId, 20).toUpperCase()).run();
  return r.meta.changes ? json({ success: true }) : json({ error: 'Dealer not found.' }, 404);
}
// GET /api/admin/ledger?days=90  -> every stock movement, bill and payment, newest first
async function adminLedger({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const days = Math.min(730, Math.max(1, Number(new URL(request.url).searchParams.get('days')) || 90));
  const since = Date.now() - days * 86400000;
  const { results } = await env.DB.prepare(`
    SELECT m.created_at AS t, 'stock' AS kind, m.reason AS what, COALESCE(m.ref, '') AS ref, s.name AS party, m.change AS qty, NULL AS amount, COALESCE(m.note,'') AS note
      FROM stock_moves m JOIN stock_items s ON s.id = m.item_id WHERE m.created_at >= ?1
    UNION ALL
    SELECT i.created_at, 'bill', i.status, i.invoice_no, d.shop_name, NULL, i.total, COALESCE(i.note,'')
      FROM invoices i JOIN dealers d ON d.dealer_id = i.dealer_id WHERE i.created_at >= ?1
    UNION ALL
    SELECT p.created_at, 'payment', COALESCE(p.method,'cash'), COALESCE(p.ref,''), d.shop_name, NULL, p.amount, i.invoice_no
      FROM payments p JOIN dealers d ON d.dealer_id = p.dealer_id JOIN invoices i ON i.id = p.invoice_id WHERE p.created_at >= ?1
    ORDER BY t DESC LIMIT 500`).bind(since).all();
  return json({ rows: results });
}

// GET /api/admin/payments?method=all|cash|upi|...&days=90&dealer=ALL|CF-XXXXXX   -> payment log with mode totals
async function adminPaymentLog({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const sp = new URL(request.url).searchParams;
  const m = sp.get('method') || 'all', days = Math.min(730, Math.max(1, Number(sp.get('days')) || 90));
  const dl0 = clean(sp.get('dealer') || '', 20).toUpperCase(), dl = dl0 && dl0 !== 'ALL' ? dl0 : null;
  const since = Date.now() - days * 86400000;
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.amount, p.method, p.ref, p.created_at, i.invoice_no, i.total AS bill_total, i.status AS bill_status, d.dealer_id, d.name, d.shop_name
     FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN dealers d ON d.dealer_id = p.dealer_id
     WHERE p.created_at >= ?1 AND (?2 = 'all' OR p.method = ?2) AND (?3 IS NULL OR p.dealer_id = ?3)
     ORDER BY p.created_at DESC LIMIT 1000`).bind(since, m, dl).all();
  const byMode = {};
  results.forEach((p) => { byMode[p.method] = r2((byMode[p.method] || 0) + p.amount); });
  return json({ payments: results, byMode, modes: PAY_MODES });
}
// GET /api/admin/customer-ledger?dealer=CF-XXXXXX&period=month&month=YYYY-MM | period=year&year=YYYY
// Full statement for one customer: opening balance, every bill (out) and payment (in) in the period, closing balance. Indian time.
async function adminCustomerLedger({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const IST = 330 * 60000, sp = new URL(request.url).searchParams;
  const dealerId = clean(sp.get('dealer') || '', 20).toUpperCase();
  const d = await env.DB.prepare('SELECT dealer_id, name, phone, shop_name, address FROM dealers WHERE dealer_id = ?').bind(dealerId).first();
  if (!d) return json({ error: 'Choose a customer.' }, 404);
  const nowIst = new Date(Date.now() + IST);
  let start, end, label;
  if (sp.get('period') === 'year') {
    let y = Number(sp.get('year')); if (!Number.isInteger(y) || y < 2024 || y > 2100) y = nowIst.getUTCFullYear();
    start = Date.UTC(y, 0, 1) - IST; end = Date.UTC(y + 1, 0, 1) - IST; label = 'Year ' + y;
  } else {
    let month = sp.get('month') || ''; if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) month = nowIst.toISOString().slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    start = Date.UTC(y, m - 1, 1) - IST; end = Date.UTC(y, m, 1) - IST; label = 'Month ' + month;
  }
  const billsBefore = await env.DB.prepare("SELECT COALESCE(SUM(total), 0) AS v FROM invoices WHERE dealer_id = ? AND status != 'void' AND created_at < ?").bind(dealerId, start).first();
  const payBefore = await env.DB.prepare('SELECT COALESCE(SUM(p.amount), 0) AS v FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.dealer_id = ? AND p.created_at < ? AND i.status != \'void\'').bind(dealerId, start).first();
  const bills = (await env.DB.prepare("SELECT created_at AS t, invoice_no, total AS amt FROM invoices WHERE dealer_id = ? AND status != 'void' AND created_at >= ? AND created_at < ?").bind(dealerId, start, end).all()).results;
  const pays = (await env.DB.prepare("SELECT p.created_at AS t, p.amount AS amt, p.method, p.ref, i.invoice_no FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.dealer_id = ? AND p.created_at >= ? AND p.created_at < ? AND i.status != 'void'").bind(dealerId, start, end).all()).results;
  const rows = [
    ...bills.map((b) => ({ t: b.t, what: 'Bill ' + b.invoice_no, out: r2(b.amt), inn: 0, method: '', ref: '' })),
    ...pays.map((p) => ({ t: p.t, what: 'Payment against ' + p.invoice_no, out: 0, inn: r2(p.amt), method: p.method || '', ref: p.ref || '' })),
  ].sort((a, b) => a.t - b.t);
  const opening = r2(billsBefore.v - payBefore.v);
  let run = opening; rows.forEach((x) => { run = r2(run + x.out - x.inn); x.balance = run; });
  return json({ dealer: d, label, period: sp.get('period') === 'year' ? 'year' : 'month', opening, totalOut: r2(rows.reduce((a, x) => a + x.out, 0)), totalIn: r2(rows.reduce((a, x) => a + x.inn, 0)), closing: run, rows });
}

// ---------- Footer (editable from the Website card) ----------
const FOOTER_DEFAULT = { brand: 'ConFixed', tagline: 'Build Stronger, Finish Better', copyrightName: 'ConFixed Buildochem',
  address: '', email: 'support@confixed.com', phone: '+91 8001513568', whatsapp: '918001513568', facebook: '', instagram: '', youtube: '', extraLine: '', headerTeal: 'CON', headerRest: 'Fixed', headerTagline: 'BUILD STRONGER | FINISH BETTER' };
const FOOTER_LIMITS = { brand: 60, tagline: 120, copyrightName: 80, address: 300, email: 120, phone: 40, whatsapp: 20, facebook: 200, instagram: 200, youtube: 200, extraLine: 200, headerTeal: 20, headerRest: 40, headerTagline: 80 };
async function footerContent(env) {
  const r = await env.DB.prepare("SELECT v FROM site_content WHERE k = 'footer'").first();
  let saved = {}; try { saved = r ? JSON.parse(r.v) : {}; } catch (e) { saved = {}; }
  const out = {}; Object.keys(FOOTER_DEFAULT).forEach((k) => { out[k] = saved[k] != null ? String(saved[k]) : FOOTER_DEFAULT[k]; });
  out.offices = Array.isArray(saved.offices) ? saved.offices.map((o) => ({ label: String(o.label || ''), address: String(o.address || '') })) : (saved.address ? [{ label: 'Head Office', address: String(saved.address) }] : []);
  return out;
}
// GET /api/footer  (public)
async function handleFooter({ env }) {
  return json({ footer: await footerContent(env) }, 200, { 'Cache-Control': 'no-cache' });
}
// GET /api/admin/footer
async function adminFooterGet({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  return json({ footer: await footerContent(env) });
}
// POST /api/admin/footer { footer: {...} }
async function adminFooterSave({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const b = (await readJson(request, 20000)) || {}, src = b.footer || {}, clean2 = {};
  Object.keys(FOOTER_LIMITS).forEach((k) => { clean2[k] = String(src[k] == null ? FOOTER_DEFAULT[k] : src[k]).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, FOOTER_LIMITS[k]); });
  delete clean2.address;
  // offices: a list of { label, address }; address keeps its line breaks
  clean2.offices = (Array.isArray(src.offices) ? src.offices : []).slice(0, 6).map((o) => ({
    label: clean(String((o && o.label) || ''), 40), address: String((o && o.address) || '').replace(/\r/g, '').replace(/[\u0000-\u0009\u000b\u000c\u000e-\u001f]/g, ' ').split('\n').map((x) => x.trim()).join('\n').trim().slice(0, 300) })).filter((o) => o.label || o.address);
  if (clean2.email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(clean2.email)) return json({ error: 'Enter a valid email address.' }, 400);
  if (clean2.whatsapp && !/^\d{8,15}$/.test(clean2.whatsapp)) return json({ error: 'WhatsApp number: digits only with country code, e.g. 918001513568.' }, 400);
  await env.DB.prepare("INSERT INTO site_content (k, v, updated_at) VALUES ('footer', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at")
    .bind(JSON.stringify(clean2), Date.now()).run();
  return json({ success: true, footer: clean2 });
}

// ---------- Dealer profile and documents (PAN, selfie, shop photo, UPI) ----------
const DOC_KINDS = { pan: 'PAN card', selfie: 'Selfie', shop: 'Shop photo', upi_qr: 'UPI QR / screenshot' };
const UPI_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
async function dealerDocs(env, id) {
  const { results } = await env.DB.prepare('SELECT kind, image_id, created_at FROM dealer_documents WHERE dealer_id = ?').bind(id).all();
  return results.map((x) => ({ kind: x.kind, label: DOC_KINDS[x.kind] || x.kind, image: '/api/image?id=' + x.image_id, createdAt: x.created_at }));
}
// GET /api/rewards/profile
async function handleMyProfile({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const d = await env.DB.prepare('SELECT dealer_id, name, phone, shop_name, address, upi_id FROM dealers WHERE dealer_id = ?').bind(dealer.dealer_id).first();
  return json({ profile: { dealerId: d.dealer_id, name: d.name, phone: d.phone, shopName: d.shop_name, address: d.address, upiId: d.upi_id || '' }, documents: await dealerDocs(env, d.dealer_id), kinds: DOC_KINDS });
}
// POST /api/rewards/profile { shopName, address, upiId }
async function handleMyProfileSave({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const b = (await readJson(request)) || {};
  const shop = clean(b.shopName, 120), address = clean(b.address, 300), upi = clean(b.upiId, 256);
  if (shop.length < 2) return json({ error: 'Enter the shop name.' }, 400);
  if (address.length < 10) return json({ error: 'Enter the full shop address.' }, 400);
  if (upi && !UPI_RE.test(upi)) return json({ error: 'UPI ID must look like name@bank (e.g. shop@upi).' }, 400);
  await env.DB.prepare('UPDATE dealers SET shop_name = ?, address = ?, upi_id = ? WHERE dealer_id = ?').bind(shop, address, upi || null, dealer.dealer_id).run();
  return json({ success: true });
}
// POST /api/rewards/documents { kind, dataUrl }  -> one photo per kind; a new upload replaces the old one
async function handleMyDocument({ request, env }) {
  const dealer = await authDealer(request, env);
  if (!dealer) return json({ error: 'Please log in.' }, 401);
  const b = await readJson(request, 700000);
  const kind = String((b && b.kind) || '');
  if (!DOC_KINDS[kind]) return json({ error: 'Unknown document type.' }, 400);
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String((b && b.dataUrl) || ''));
  if (!m) return json({ error: 'Upload a JPG, PNG or WebP photo.' }, 400);
  if (m[2].length > 550000) return json({ error: 'Photo is too large. Use a smaller photo.' }, 413);
  const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  const ok = (m[1] === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8) || (m[1] === 'image/png' && bytes[0] === 0x89 && bytes[1] === 0x50) || (m[1] === 'image/webp' && bytes[0] === 0x52 && bytes[8] === 0x57);
  if (!ok) return json({ error: 'That file is not a valid image.' }, 400);
  const imgId = randomHex(12);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO product_images (id, mime, data, created_at) VALUES (?, ?, ?, ?)').bind(imgId, m[1], m[2], now),
    env.DB.prepare('INSERT INTO dealer_documents (dealer_id, kind, image_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(dealer_id, kind) DO UPDATE SET image_id = excluded.image_id, created_at = excluded.created_at').bind(dealer.dealer_id, kind, imgId, now),
  ]);
  return json({ success: true, kind, image: '/api/image?id=' + imgId }, 201);
}
// GET /api/admin/dealer-docs?dealer=CF-XXXXXX  (loyalty or CMS admin token)
async function adminDealerDocs({ request, env }) {
  if (!isAdmin(request, env)) return json({ error: 'Unauthorized.' }, 401);
  const id = clean(new URL(request.url).searchParams.get('dealer') || '', 20).toUpperCase();
  const d = await env.DB.prepare('SELECT dealer_id, name, shop_name, phone, address, upi_id FROM dealers WHERE dealer_id = ?').bind(id).first();
  if (!d) return json({ error: 'Customer not found.' }, 404);
  return json({ dealer: d, upiId: d.upi_id || '', documents: await dealerDocs(env, id) });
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
    email: !!(env.EMAIL_API_KEY && env.EMAIL_FROM),
    milestoneClaim: true, // present only in versions that have the milestone-claim route
    receipts: true, bulkPrizes: true,
    manualPayouts: true,
    cashPayoutExport: true,
    cashOnlySettlement: true,
    payoutClaims: true,
    cashClaims: true,
    billing: true,
    billingModules: true,
    paymentModes: Object.keys(PAY_MODES),
    invoiceCancelAndRename: true,
    customerLedger: true,
    footerEditor: true,
    dealerDocuments: true,
    gallery: true,
    paymentHistory: true,
    claimMinInr: claimMinInr(env),
    dealerPayoutSettlement: true,
    expenseReport: true,
    noPointRedemption: true, // points can no longer be cashed out; milestone gifts remain
    dualCoupons: true, // separate cash-prize codes, dealer payout, batch delete/void
    milestoneClaimDeducts: claimDeducts(env),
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
  'GET /api/rewards/summary': handleSummary,
  'POST /api/rewards/scan': handleScan,
  'POST /api/rewards/prize': handlePrize,
  'POST /api/rewards/payouts': handleManualPayout,
  'POST /api/rewards/claims': handleClaimCreate,
  'GET /api/rewards/cash-claims': handleCashClaims,
  'POST /api/rewards/cash-claims': handleCashClaimCreate,
  'GET /api/admin/cash-claims': adminCashClaimList,
  'GET /api/admin/payment-history': adminPaymentHistory,
  'GET /api/admin/stock': adminStockList,
  'POST /api/admin/stock': adminStockSave,
  'POST /api/admin/stock/move': adminStockMove,
  'POST /api/admin/invoices': adminInvoiceCreate,
  'GET /api/admin/invoices': adminInvoiceList,
  'GET /api/admin/invoice': adminInvoiceGet,
  'POST /api/admin/invoices/pay': adminInvoicePay,
  'POST /api/admin/invoices/void': adminInvoiceVoid,
  'POST /api/admin/invoices/number': adminInvoiceNumber,
  'GET /api/admin/customer-ledger': adminCustomerLedger,
  'GET /api/footer': handleFooter,
  'GET /api/rewards/profile': handleMyProfile,
  'POST /api/rewards/profile': handleMyProfileSave,
  'POST /api/rewards/documents': handleMyDocument,
  'GET /api/admin/dealer-docs': adminDealerDocs,
  'GET /api/admin/footer': adminFooterGet,
  'POST /api/admin/footer': adminFooterSave,
  'GET /api/admin/dealer-account': adminDealerAccount,
  'POST /api/admin/dealer-account': adminDealerCredit,
  'GET /api/admin/ledger': adminLedger,
  'GET /api/admin/payments': adminPaymentLog,
  'POST /api/admin/cash-claims': adminCashClaimAct,
  'GET /api/rewards/claims': handleMyClaims,
  'GET /api/admin/claim-payouts': adminPayoutClaimList,
  'POST /api/admin/claim-payouts': adminPayoutClaimAct,
  'GET /api/admin/payouts': adminPayouts,
  'GET /api/rewards/my-payouts': handleMyPayouts,
  'GET /api/admin/prize-payouts': adminPrizePayouts,
  'POST /api/admin/prize-settle': adminPrizeSettle,
  'GET /api/admin/payout': adminPayoutDealer,
  'POST /api/admin/receipts': adminReceiptCreate,
  'GET /api/admin/receipts': adminReceipts,
  'GET /api/admin/receipt': adminReceipt,
  'POST /api/admin/receipts/cancel': adminReceiptCancel,
  'POST /api/admin/batches': adminBatchAct,
  'GET /api/admin/dealer': adminDealerProfile,
  'GET /api/admin/cash-payouts': adminCashPayouts,
  'POST /api/rewards/claim': handleClaim,
  'GET /api/admin/claims': adminClaimsList,
  'POST /api/admin/claims': adminClaimAct,
  'GET /api/admin/products': adminProductsList,
  'POST /api/admin/products': adminProductSave,
  'GET /api/admin/seo': adminSeoGet,
  'POST /api/admin/seo': adminSeoSave,
  'POST /api/admin/seo/reset': adminSeoReset,
  'GET /api/site': handleSite,
  'GET /api/admin/site': adminSiteGet,
  'GET /api/gallery': handleGallery,
  'GET /api/admin/gallery': adminGalleryGet,
  'POST /api/admin/gallery': adminGallerySave,
  'POST /api/admin/site': adminSiteSave,
  'POST /api/admin/site/reset': adminSiteReset,
  'GET /api/admin/overview': adminOverview,
  'GET /api/admin/batches': adminBatches,
  'POST /api/admin/email/send': adminEmailSend,
  'GET /api/admin/email/log': adminEmailLog,
  'POST /api/admin/products/seed': adminSeed,
  'POST /api/admin/upload-image': adminUploadImage,
  'GET /api/admin/report': adminReport,
  'GET /api/catalog': handleCatalog,
  'GET /api/image': handleImage,
  'POST /api/admin/coupons/generate': adminGenerate,
  'GET /api/admin/redemptions': adminRedemptionsList,
  'POST /api/admin/redemptions': adminRedemptionAct,
  'GET /api/admin/milestones': adminMilestonesList,
  'POST /api/admin/milestones': adminMilestoneSave,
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
    if (REWARD_HANDLERS.has(handler)) await ensureRewards(env);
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
