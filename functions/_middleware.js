// Applies the SEO settings saved in the admin panel (CMS module -> SEO) to the public pages,
// and serves /robots.txt and /sitemap.xml. If anything is missing or fails, pages are served unchanged.
const PAGES = { home: '/', products: '/products', about: '/about', contact: '/contact', careers: '/careers',
  'dealer-login': '/dealer-login', 'dealer-register': '/dealer-register', 'employee-login': '/employee-login' };
let cache = { t: 0, v: null };

async function getSeo(env) {
  if (Date.now() - cache.t < 60000) return cache.v; // settings are cached for a minute
  let v = null;
  try { const r = await env.DB.prepare("SELECT v FROM site_content WHERE k = 'seo'").first(); v = r ? JSON.parse(r.v) : null; } catch (e) { v = null; }
  cache = { t: Date.now(), v };
  return v;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const slugOf = (p) => { p = p.replace(/\/+$/, '').replace(/\.html$/, ''); return p === '' || p === '/index' ? 'home' : p.slice(1); };

function special(path, url, seo) {
  const base = (seo && seo.global && seo.global.canonicalHost) || url.origin;
  if (path === '/robots.txt') {
    return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /cms/\nDisallow: /loyalty/\nDisallow: /admin\nDisallow: /dealer-dashboard\n\nSitemap: ${base}/sitemap.xml\n`,
      { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
  }
  const hidden = (s) => s === 'employee-login' || (seo && seo.pages && seo.pages[s] && seo.pages[s].noindex);
  const urls = Object.keys(PAGES).filter((s) => !hidden(s)).map((s) => `<url><loc>${esc(base + PAGES[s])}</loc></url>`).join('');
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>\n`,
    { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
}

async function rewrite(res, seo, slug, url) {
  let html = await res.text();
  const g = seo.global || {}, p = seo.pages[slug] || {}, base = g.canonicalHost || url.origin;
  const m = /<title>([\s\S]*?)<\/title>/i.exec(html);
  const title = p.title ? esc(p.title) : (m ? m[1].trim() : esc(g.siteName || ''));
  const desc = p.description || g.description || '', keys = p.keywords || g.keywords || '';
  const image = g.ogImageId ? `${base}/api/image?id=${g.ogImageId}` : '';
  html = html.replace(/<meta\s+[^>]*?(?:name|property)\s*=\s*["'](?:description|keywords|og:[^"']*|twitter:[^"']*)["'][^>]*>\s*/gi, '')
    .replace(/<link\s+[^>]*?rel\s*=\s*["']canonical["'][^>]*>\s*/gi, '');
  if (p.noindex) html = html.replace(/<meta\s+[^>]*?name\s*=\s*["']robots["'][^>]*>\s*/gi, '');
  if (p.title) html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`);
  const L = [];
  if (desc) L.push(`<meta name="description" content="${esc(desc)}">`);
  if (keys) L.push(`<meta name="keywords" content="${esc(keys)}">`);
  if (p.noindex) L.push('<meta name="robots" content="noindex, nofollow">');
  L.push(`<link rel="canonical" href="${esc(base + PAGES[slug])}">`,
    '<meta property="og:type" content="website">', `<meta property="og:site_name" content="${esc(g.siteName || '')}">`,
    `<meta property="og:title" content="${title}">`, `<meta property="og:url" content="${esc(base + PAGES[slug])}">`);
  if (desc) L.push(`<meta property="og:description" content="${esc(desc)}">`);
  if (image) L.push(`<meta property="og:image" content="${esc(image)}">`);
  L.push(`<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`, `<meta name="twitter:title" content="${title}">`);
  if (desc) L.push(`<meta name="twitter:description" content="${esc(desc)}">`);
  if (image) L.push(`<meta name="twitter:image" content="${esc(image)}">`);
  html = html.replace(/<\/head>/i, L.join('\n') + '\n</head>');
  const h = new Headers(res.headers); ['content-length', 'content-encoding', 'etag'].forEach((k) => h.delete(k));
  return new Response(html, { status: res.status, headers: h });
}

export async function onRequest({ request, env, next }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return next();
  const url = new URL(request.url), path = url.pathname;
  if (path === '/robots.txt' || path === '/sitemap.xml') return special(path, url, await getSeo(env));
  if (path.startsWith('/api/')) return next();
  const slug = slugOf(path);
  const res = await next();
  if (res.status !== 200 || !(res.headers.get('content-type') || '').includes('text/html')) return res;
  let out = res;
  if (Object.prototype.hasOwnProperty.call(PAGES, slug)) {
    try { const seo = await getSeo(env); if (seo && seo.pages) out = await rewrite(res.clone(), seo, slug, url); } catch (e) { out = res; }
  }
  // every public page loads the editable footer (admin pages are excluded)
  if (!/^\/(cms|billing|loyalty|admin)(\/|\.html|$)/.test(path)) {
    try { out = await addFooterScript(out); } catch (e) { /* keep the page as it is */ }
  }
  return out;
}

async function addFooterScript(res) {
  const text = await res.text();
  if (text.includes('/footer.js') || text.indexOf('</body>') < 0) return new Response(text, { status: res.status, headers: res.headers });
  const k = text.lastIndexOf('</body>');
  const html = text.slice(0, k) + '<script src="/footer.js" defer></script>\n' + text.slice(k);
  const h = new Headers(res.headers); h.delete('content-length'); h.delete('etag');
  return new Response(html, { status: res.status, headers: h });
}
