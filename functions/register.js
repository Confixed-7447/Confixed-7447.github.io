import { json, readJson, clean, normalizePhone, hashPassword, generateDealerId } from '../_lib/utils.js';

// POST /api/register
// Body: { name, phone, shopName, address, password }
// The account is created as "pending" and cannot log in until approved.
export async function onRequestPost({ request, env }) {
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
