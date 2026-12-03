// Shared shell for the admin modules (login, navigation, API calls, small helpers).
window.P = (function () {
  var cfg, token = '', view, side;
  function $(id) { return document.getElementById(id); }
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x !== undefined) e.textContent = x; return e; }
  function n(v) { return Number(v || 0).toLocaleString('en-IN'); }
  function inr(v) { return '\u20B9' + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
  function date(ms) { return new Date(ms).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }); }
  function say(t, ok) { var x = el('div', 'toast ' + (ok ? 'ok' : 'err'), t); document.body.appendChild(x); setTimeout(function () { x.remove(); }, ok ? 3000 : 5000); }
  async function api(m, p, b) {
    var r = await fetch(p, { method: m, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    var d = {}; try { d = await r.json(); } catch (e) {}
    if (r.status === 401) { logout('Token not accepted. Please log in again.'); }
    return { status: r.status, data: d, ok: r.status >= 200 && r.status < 300 };
  }
  function table(head, rows, numFrom) {
    var w = el('div', 'scroll'), t = el('table'), h = el('tr');
    head.forEach(function (x, i) { h.appendChild(el('th', i >= (numFrom == null ? 99 : numFrom) ? 'n' : '', x)); }); t.appendChild(h);
    rows.forEach(function (r) { var tr = el('tr'); r.forEach(function (x, i) { tr.appendChild(el('td', i >= (numFrom == null ? 99 : numFrom) ? 'n' : '', x)); }); t.appendChild(tr); });
    w.appendChild(t); return w;
  }
  function cards(list) {
    var g = el('div', 'cards');
    list.forEach(function (x) { var c = el('div', 'c' + (x[2] ? ' warn' : '')); c.appendChild(el('b', '', x[1])); c.appendChild(el('span', '', x[0])); g.appendChild(c); });
    return g;
  }
  function box(title) { var b = el('div', 'box'); if (title) b.appendChild(el('h2', '', title)); return b; }
  var loaded = {};
  function loadScript(url) {
    if (loaded[url]) return loaded[url];
    return (loaded[url] = new Promise(function (res, rej) { var s = document.createElement('script'); s.src = url; s.onload = res; s.onerror = function () { delete loaded[url]; rej(new Error('Could not load ' + url)); }; document.head.appendChild(s); }));
  }
  function download(name, blob) { var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); }
  function csv(name, rows) {
    var q = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    download(name, new Blob(['\uFEFF' + rows.map(function (r) { return r.map(q).join(','); }).join('\n')], { type: 'text/csv' }));
  }
  function logout(msg) {
    token = ''; sessionStorage.removeItem(cfg.key); document.getElementById('app').innerHTML = ''; showLogin(msg);
  }
  function showLogin(msg) {
    var app = $('app'); app.innerHTML = '';
    var w = el('div', 'login'), b = box(cfg.title + ' \u2013 Login');
    b.appendChild(el('label', '', 'Access token')); var i = el('input'); i.type = 'password'; i.autocomplete = 'off'; b.appendChild(i);
    var btn = el('button', 'b', 'Enter'); b.appendChild(btn);
    if (msg) b.appendChild(el('p', 'note', msg));
    b.appendChild(el('p', 'note', 'This area is private. Your token is kept only while this tab is open.'));
    btn.onclick = function () { token = i.value.trim(); if (token) { sessionStorage.setItem(cfg.key, token); start(); } };
    i.onkeydown = function (e) { if (e.key === 'Enter') btn.onclick(); };
    w.appendChild(b); app.appendChild(w);
  }
  async function start() {
    var r = await api('GET', cfg.verify);
    if (!r.ok) { if (r.status !== 401) { token = ''; sessionStorage.removeItem(cfg.key); showLogin('Server error. Please try again.'); } return; }
    var app = $('app'); app.innerHTML = '';
    var top = el('div', 'top'), t = el('b'); t.innerHTML = '<span>CON</span>Fixed \u00B7 '; t.appendChild(document.createTextNode(cfg.title));
    var r2 = el('div'); var home = el('a', '', '\u2190 Admin home'); home.href = '../admin.html'; var lo = el('button', '', 'Logout'); lo.onclick = function () { logout(); };
    r2.appendChild(home); r2.appendChild(lo); top.appendChild(t); top.appendChild(r2); app.appendChild(top);
    var lay = el('div', 'layout'); side = el('nav', 'side'); view = el('main');
    cfg.tabs.forEach(function (tb) { var a = el('a', '', tb.label); a.href = '#' + tb.id; a.id = 'tab-' + tb.id; side.appendChild(a); });
    lay.appendChild(side); lay.appendChild(view); app.appendChild(lay);
    window.onhashchange = route; route();
  }
  function route() {
    var id = location.hash.slice(1) || cfg.tabs[0].id, tb = cfg.tabs.filter(function (x) { return x.id === id; })[0] || cfg.tabs[0];
    Array.prototype.forEach.call(side.children, function (a) { a.classList.toggle('on', a.id === 'tab-' + tb.id); });
    view.innerHTML = ''; view.appendChild(el('h1', '', tb.label)); var c = el('div'); view.appendChild(c); tb.render(c); // fresh container per visit
  }
  function init(c) { cfg = c; token = sessionStorage.getItem(c.key) || ''; token ? start() : showLogin(); }
  return { init: init, api: api, el: el, $: $, n: n, inr: inr, date: date, say: say, table: table, cards: cards, box: box, csv: csv, download: download, loadScript: loadScript };
})();
