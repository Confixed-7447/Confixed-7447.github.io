import { json, getCookie, sha256Hex } from '../_lib/utils.js';

// GET /api/me  -> returns the logged-in dealer (use this to protect dealer-only pages)
export async function onRequestGet({ request, env }) {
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
