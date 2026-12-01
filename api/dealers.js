import { json, readJson, clean, isAdmin } from '../../_lib/utils.js';

// Admin only. Header: Authorization: Bearer <ADMIN_TOKEN>
// Also protect /api/admin/* with Cloudflare Access for extra safety.

// GET /api/admin/dealers?status=pending   (pending | active | rejected | suspended | all)
export async function onRequestGet({ request, env }) {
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
export async function onRequestPost({ request, env }) {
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
