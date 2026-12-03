// Loyalty & Rewards module: Overview, Dealers, Coupons, Redemptions, Milestones & Claims, Reports (reports.js).
(function () {
  var el = P.el, $ = P.$;
  function sel(opts, val) { var s = el('select'); opts.forEach(function (o) { var x = el('option', '', o[1]); x.value = o[0]; s.appendChild(x); }); if (val) s.value = val; return s; }
  function field(label, node) { var d = el('div'); d.appendChild(el('label', '', label)); d.appendChild(node); return d; }
  function input(ph, type) { var i = el('input'); if (ph) i.placeholder = ph; if (type) i.type = type; return i; }
  function btn(t, cls, fn) { var b = el('button', 'b ' + (cls || '') + ' sm', t); b.onclick = fn; return b; }
  function tag(t, cls) { return el('span', 'tag ' + (cls || ''), t); }
  function empty(l, t) { l.appendChild(el('p', '', t)); }

  // ---------- Overview ----------
  async function overview(v) {
    var r = await P.api('GET', '/api/admin/overview'); if (!r.ok) return v.appendChild(el('p', '', r.data.error || 'Could not load.'));
    var d = r.data;
    v.appendChild(P.cards([['Dealers', P.n(d.dealers.total)], ['Active dealers', P.n(d.dealers.active)], ['Waiting for approval', P.n(d.dealers.pending), d.dealers.pending > 0],
      ['Coupons issued', P.n(d.coupons.total)], ['Coupons used', P.n(d.coupons.used)], ['Scans today', P.n(d.today.scans)], ['Points issued today', P.n(d.today.pts)],
      ['Redemptions to process', P.n(d.pendingRedemptions.n) + ' (' + P.inr(d.pendingRedemptions.inr) + ')', d.pendingRedemptions.n > 0], ['Gift claims to deliver', P.n(d.pendingClaims), d.pendingClaims > 0]]));
    var b = P.box('Go to'); [['Review dealers', '#dealers'], ['Generate coupons', '#coupons'], ['Process redemptions', '#redemptions'], ['Gift claims', '#milestones'], ['Reports', '#reports']].forEach(function (x) { var a = el('a', 'b', x[0]); a.href = x[1]; a.style.cssText = 'margin:0 .5rem .5rem 0'; b.appendChild(a); });
    v.appendChild(b);
  }

  // ---------- Dealers ----------
  function dealers(v) {
    var st = sel([['all', 'All'], ['pending', 'Waiting for approval'], ['active', 'Active'], ['suspended', 'Suspended'], ['rejected', 'Rejected']], 'all'), q = input('Search name, phone, shop or ID'), go = el('button', 'b', 'Search');
    var bar = el('div', 'bar'); bar.appendChild(field('Status', st)); bar.appendChild(field('Search', q)); bar.appendChild(go); v.appendChild(bar);
    var box = P.box(), list = el('div'); box.appendChild(list); v.appendChild(box);
    async function act(d, action) {
      if ((action === 'reject' || action === 'suspend') && !confirm(action + ' ' + d.name + '?')) return;
      var r = await P.api('POST', '/api/admin/dealers', { dealerId: d.dealer_id, action: action }); r.ok ? (P.say(d.name + ' is now ' + r.data.status, true), load()) : P.say(r.data.error || 'Failed', false);
    }
    async function load() {
      var r = await P.api('GET', '/api/admin/dealers?status=' + st.value + '&q=' + encodeURIComponent(q.value)); list.innerHTML = '';
      var a = r.data.dealers || []; if (!a.length) return empty(list, 'No dealers found.');
      a.forEach(function (d) {
        var row = el('div', 'row'), i = el('div'); i.appendChild(el('b', '', d.shop_name + ' \u2013 ' + d.name));
        i.appendChild(el('small', '', d.phone + ' \u00B7 ' + d.dealer_id + ' \u00B7 registered ' + P.date(d.created_at)));
        i.appendChild(el('small', '', d.address));
        var t = el('small'); t.appendChild(tag(d.status, d.status === 'active' ? 'on' : d.status === 'pending' ? 'warn' : 'red')); t.appendChild(tag('Balance ' + P.n(d.balance) + ' pts')); t.appendChild(tag('Earned ' + P.n(d.lifetime) + ' pts')); i.appendChild(t);
        row.appendChild(i); var a2 = el('div', 'acts');
        if (d.status === 'pending') { a2.appendChild(btn('Approve', '', function () { act(d, 'approve'); })); a2.appendChild(btn('Reject', 'bad', function () { act(d, 'reject'); })); }
        else if (d.status === 'active') { a2.appendChild(btn('Suspend', 'bad', function () { act(d, 'suspend'); })); var w = el('a', 'b sm', 'WhatsApp'); w.href = 'https://wa.me/91' + d.phone; w.target = '_blank'; a2.appendChild(w); }
        else a2.appendChild(btn('Approve / Reactivate', '', function () { act(d, 'approve'); }));
        row.appendChild(a2); list.appendChild(row);
      });
    }
    go.onclick = load; q.onkeydown = function (e) { if (e.key === 'Enter') load(); }; st.onchange = load; load();
  }

  // ---------- Coupons ----------
  async function coupons(v) {
    var pr = await P.api('GET', '/api/admin/products'), ps = (pr.data.products || []).filter(function (p) { return p.active; });
    var box = P.box('Generate coupons');
    if (!ps.length) { box.appendChild(el('p', '', 'No product has coupons enabled yet. In the Website Content module, edit a product and tick "Enable reward coupons".')); v.appendChild(box); }
    else {
      var s = sel(ps.map(function (p) { return [p.sku, p.name + ' (' + p.points + ' pts)']; })), qn = input('', 'number'); qn.value = 10; qn.min = 1; qn.max = 500; var bt = input('e.g. Dec-2026-lot1'), go = el('button', 'b', 'Generate');
      var bar = el('div', 'bar'); bar.appendChild(field('Product', s)); bar.appendChild(field('Quantity (max 500)', qn)); bar.appendChild(field('Batch label (optional)', bt)); bar.appendChild(go); box.appendChild(bar);
      var warn = el('p', 'warnbox', 'Save these codes now. For security they cannot be shown again.'); warn.style.display = 'none'; var out = el('textarea'); out.readOnly = true; out.style.display = 'none'; out.style.fontFamily = 'monospace';
      var dl = el('button', 'b dark', 'Download CSV'); dl.style.display = 'none'; box.appendChild(warn); box.appendChild(out); box.appendChild(dl); v.appendChild(box);
      var last = null;
      go.onclick = async function () {
        var r = await P.api('POST', '/api/admin/coupons/generate', { sku: s.value, quantity: Number(qn.value), batch: bt.value }); if (!r.ok) return P.say(r.data.error || 'Failed', false);
        last = r.data; out.value = last.codes.join('\n'); [warn, out, dl].forEach(function (x) { x.style.display = 'block'; }); P.say(last.codes.length + ' coupons created.', true); batches();
      };
      dl.onclick = function () { P.csv('coupons-' + last.sku + '-' + last.batch + '.csv', [['code', 'sku', 'batch', 'points']].concat(last.codes.map(function (c) { return [c, last.sku, last.batch, last.points]; }))); };
    }
    var bb = P.box('Coupon batches'), bl = el('div'); bb.appendChild(bl); v.appendChild(bb);
    async function batches() {
      var r = await P.api('GET', '/api/admin/batches'), a = r.data.batches || []; bl.innerHTML = '';
      if (!a.length) return empty(bl, 'No coupons generated yet.');
      bl.appendChild(P.table(['Created', 'Batch', 'Product', 'Total', 'Used', 'Unused'], a.map(function (x) { return [P.date(x.created_at), x.batch, x.product, P.n(x.total), P.n(x.used), P.n(x.total - x.used)]; }), 3));
    }
    batches();
  }

  // ---------- Redemptions ----------
  function redemptions(v) {
    var st = sel([['pending', 'To process'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['all', 'All']]); var bar = el('div', 'bar'); bar.appendChild(field('Show', st)); v.appendChild(bar);
    var box = P.box(), list = el('div'); box.appendChild(list); v.appendChild(box);
    async function act(x, action) {
      var note = prompt(action === 'approve' ? 'Note for the dealer, e.g. paid by UPI (optional):' : 'Reason for rejecting (optional). Points will be refunded:'); if (note === null) return;
      var r = await P.api('POST', '/api/admin/redemptions', { id: x.id, action: action, note: note }); r.ok ? (P.say(x.id + ' ' + r.data.status, true), load()) : P.say(r.data.error || 'Failed', false);
    }
    async function load() {
      var r = await P.api('GET', '/api/admin/redemptions?status=' + st.value), a = r.data.redemptions || []; list.innerHTML = '';
      if (!a.length) return empty(list, 'Nothing here.');
      a.forEach(function (x) {
        var row = el('div', 'row'), i = el('div'), gift = x.type === 'gift_card';
        i.appendChild(el('b', '', P.inr(x.amount_inr) + ' \u00B7 ' + P.n(x.points) + ' pts \u00B7 ' + x.type.replace('_', ' ')));
        i.appendChild(el('small', '', x.shop_name + ' (' + x.name + ') \u00B7 ' + x.phone + ' \u00B7 ' + x.dealer_id));
        i.appendChild(el('small', '', 'Details: ' + x.note + ' \u00B7 ' + x.id + ' \u00B7 ' + P.date(x.created_at) + (x.admin_note ? ' \u00B7 Note: ' + x.admin_note : '')));
        var t = el('small'); t.appendChild(tag(gift ? 'Gift settlement' : 'Cash settlement', gift ? 'warn' : 'on')); t.appendChild(tag(x.status, x.status === 'approved' ? 'on' : x.status === 'rejected' ? 'red' : 'warn')); i.appendChild(t);
        row.appendChild(i);
        if (x.status === 'pending') { var a2 = el('div', 'acts'); a2.appendChild(btn('Approve', '', function () { act(x, 'approve'); })); a2.appendChild(btn('Reject', 'bad', function () { act(x, 'reject'); })); row.appendChild(a2); }
        list.appendChild(row);
      });
    }
    st.onchange = load; load();
  }

  // ---------- Milestones & gift claims ----------
  function milestones(v) {
    var cb = P.box('Gift claims'), st = sel([['pending', 'To deliver'], ['fulfilled', 'Delivered'], ['rejected', 'Rejected'], ['all', 'All']]), cl = el('div');
    var bar = el('div', 'bar'); bar.appendChild(field('Show', st)); cb.appendChild(bar); cb.appendChild(cl); v.appendChild(cb);
    async function act(x, action) {
      var note = prompt(action === 'fulfil' ? 'Delivery note (optional):' : 'Reason (optional). Points will be refunded:'); if (note === null) return;
      var r = await P.api('POST', '/api/admin/claims', { dealerId: x.dealer_id, milestoneId: x.milestone_id, action: action, note: note }); r.ok ? (P.say('Done.', true), claims()) : P.say(r.data.error || 'Failed', false);
    }
    async function claims() {
      var r = await P.api('GET', '/api/admin/claims?status=' + st.value), a = r.data.claims || []; cl.innerHTML = '';
      if (!a.length) return empty(cl, 'No claims here.');
      a.forEach(function (x) {
        var row = el('div', 'row'), i = el('div'); i.appendChild(el('b', '', x.title + ' \u00B7 ' + P.n(x.points) + ' pts'));
        i.appendChild(el('small', '', x.shop_name + ' (' + x.name + ') \u00B7 ' + x.phone + ' \u00B7 ' + P.date(x.created_at) + (x.admin_note ? ' \u00B7 ' + x.admin_note : '')));
        var t = el('small'); t.appendChild(tag(x.status, x.status === 'fulfilled' ? 'on' : x.status === 'rejected' ? 'red' : 'warn')); i.appendChild(t); row.appendChild(i);
        if (x.status === 'pending') { var a2 = el('div', 'acts'); a2.appendChild(btn('Mark delivered', '', function () { act(x, 'fulfil'); })); a2.appendChild(btn('Reject', 'bad', function () { act(x, 'reject'); })); row.appendChild(a2); }
        cl.appendChild(row);
      });
    }
    st.onchange = claims; claims();
    var mb = P.box('Milestones (rewards dealers can unlock)'), ml = el('div'); mb.appendChild(ml);
    var pts = input('', 'number'), title = input('Gold Dealer Hamper'), desc = input(''), save = el('button', 'b', 'Save milestone');
    var f = el('div', 'bar'); f.appendChild(field('Points needed', pts)); f.appendChild(field('Title', title)); f.appendChild(field('Description', desc)); f.appendChild(save); mb.appendChild(f); v.appendChild(mb);
    async function ms() {
      var r = await P.api('GET', '/api/admin/milestones'), a = r.data.milestones || []; ml.innerHTML = '';
      a.forEach(function (m) { var row = el('div', 'row'), i = el('div'); i.appendChild(el('b', '', P.n(m.points) + ' pts \u00B7 ' + m.title)); i.appendChild(el('small', '', m.description || '')); row.appendChild(i);
        var a2 = el('div', 'acts'); a2.appendChild(btn('Delete', 'bad', async function () { if (confirm('Delete this milestone?')) { await P.api('POST', '/api/admin/milestones', { action: 'delete', id: m.id }); ms(); } })); row.appendChild(a2); ml.appendChild(row); });
      if (!a.length) empty(ml, 'No milestones yet.');
    }
    save.onclick = async function () { var r = await P.api('POST', '/api/admin/milestones', { points: Number(pts.value), title: title.value, description: desc.value }); r.ok ? (P.say('Saved.', true), ms()) : P.say(r.data.error || 'Failed', false); };
    ms();
  }

  window.LOYALTY = { key: 'cf_loyalty', title: 'Loyalty & Rewards', verify: '/api/admin/overview', tabs: [
    { id: 'overview', label: 'Overview', render: overview }, { id: 'dealers', label: 'Dealers', render: dealers }, { id: 'coupons', label: 'Coupons', render: coupons },
    { id: 'redemptions', label: 'Redemptions', render: redemptions }, { id: 'milestones', label: 'Milestones & Claims', render: milestones },
    { id: 'reports', label: 'Reports', render: function (v) { window.renderReports(v); } }] };
})();
