import { json, readJson, clean, verifyPassword, hashPassword, generateOtp, hmacHex, randomHex } from '../_lib/utils.js';
import { sendOtp } from '../_lib/sms.js';

const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const OTP_TTL_MS = 5 * 60 * 1000;

// POST /api/login
// Body: { dealerId, password }
// Step 1 of login: checks Dealer ID + password, then sends an OTP.
export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return json({ error: 'Invalid request.' }, 400);

  const dealerId = clean(body.dealerId, 20).toUpperCase();
  const password = typeof body.password === 'string' ? body.password.slice(0, 100) : '';
  const BAD = () => json({ error: 'Invalid Dealer ID or password.' }, 401);
  if (!dealerId || !password) return BAD();

  const now = Date.now();
  const dealer = await env.DB.prepare('SELECT * FROM dealers WHERE dealer_id = ?').bind(dealerId).first();

  if (!dealer) {
    await hashPassword(password); // keep response time similar for unknown IDs
    return BAD();
  }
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
    console.error('OTP send failed', e && e.message);
    return json({ error: 'Could not send OTP. Please try again.' }, 502);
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
