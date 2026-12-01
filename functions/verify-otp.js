import { json, readJson, clean, hmacHex, safeEqual, randomHex, sha256Hex } from '../_lib/utils.js';

const MAX_OTP_TRIES = 5;
const SESSION_SECONDS = 8 * 60 * 60;

// POST /api/verify-otp
// Body: { challengeId, otp }
// Step 2 of login: checks the OTP and starts a session (HttpOnly cookie).
export async function onRequestPost({ request, env }) {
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

  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  await env.DB.batch([
    env.DB.prepare('UPDATE otps SET used = 1 WHERE challenge_id = ?').bind(challengeId),
    env.DB.prepare('INSERT INTO sessions (token_hash, dealer_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(tokenHash, dealer.dealer_id, now + SESSION_SECONDS * 1000, now),
  ]);

  return json(
    { success: true, dealer: { dealerId: dealer.dealer_id, name: dealer.name, shopName: dealer.shop_name } },
    200,
    { 'Set-Cookie': `cf_dealer=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_SECONDS}` },
  );
}
