import { json, getCookie, sha256Hex } from '../_lib/utils.js';

// POST /api/logout
export async function onRequestPost({ request, env }) {
  const token = getCookie(request, 'cf_dealer');
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  return json({ success: true }, 200, {
    'Set-Cookie': 'cf_dealer=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0',
  });
}
