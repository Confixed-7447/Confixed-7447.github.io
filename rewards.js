(function () {
  // A coupon QR can open this page as /dealer-dashboard?c=CODE. Keep the code so it is credited after login.
  try { var qc = new URLSearchParams(location.search).get('c'); if (qc) { sessionStorage.setItem('cf_pending_code', qc); history.replaceState(null, '', location.pathname); } } catch (e) {}
  var root = document.getElementById('rewards');
  if (!root) return;
  function $(id) { return document.getElementById(id); }
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x !== undefined) e.textContent = x; return e; }
  function note(id, msg, type) { var n = $(id); n.className = 'note ' + type; n.style.display = 'block'; n.textContent = msg; }
  function fmt(n) { return Number(n).toLocaleString('en-IN'); }
  function toast(t) { var x = $('toast'); x.textContent = t; x.style.display = 'block'; setTimeout(function () { x.style.display = 'none'; }, 3000); }
  async function api(m, p, b) {
    var r = await fetch(p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    var d = {}; try { d = await r.json(); } catch (e) {}
    return { status: r.status, data: d };
  }
  var S = null, stream = null, scanning = false;

  function claimLink(m) {
    return 'https://wa.me/918001513568?text=' + encodeURIComponent('Hello ConFixed, I unlocked "' + m.title + '" (' + fmt(m.points) + ' points). Dealer ID: ' + S.dealer.dealerId);
  }

  function render() {
    $('rwBal').textContent = fmt(S.balance);
    $('rwLife').textContent = fmt(S.lifetime);
    var ms = S.milestones, max = ms.length ? ms[ms.length - 1].points : 1000;
    function pct(p) { return Math.min(100, p / max * 100); }
    $('meterFill').style.width = pct(S.lifetime) + '%';
    var marks = $('meterMarks'); marks.innerHTML = '';
    ms.forEach(function (m) {
      var d = el('div', 'mark' + (m.unlocked_at ? ' on' : '')); d.style.left = pct(m.points) + '%';
      d.appendChild(el('span', 'dot', m.unlocked_at ? '\u2713' : '\uD83D\uDD12'));
      d.appendChild(el('span', 'mk', fmt(m.points)));
      marks.appendChild(d);
    });
    var nx = ms.filter(function (m) { return !m.unlocked_at; })[0];
    $('nextTxt').textContent = nx ? fmt(nx.points - S.lifetime) + ' more points to unlock "' + nx.title + '"'
      : (ms.length ? 'All achievements unlocked! \uD83C\uDF89' : '');
    var list = $('msList'); list.innerHTML = '';
    ms.forEach(function (m) {
      var r = el('div', 'ms' + (m.unlocked_at ? '' : ' off'));
      r.appendChild(el('span', 'ic', m.unlocked_at ? '\uD83C\uDFC6' : '\uD83D\uDD12'));
      var t = el('div'); t.appendChild(el('b', '', m.title + ' \u00B7 ' + fmt(m.points) + ' pts')); t.appendChild(el('small', '', m.description || ''));
      r.appendChild(t);
      if (m.unlocked_at) {
        var cs = m.claim_status;
        if (cs && cs !== 'rejected') r.appendChild(el('small', 'pos', cs === 'fulfilled' ? 'Delivered \u2713' : 'Claimed \u00B7 awaiting delivery'));
        else { var b = el('button', 'btn', 'Claim'); b.type = 'button'; b.style.cssText = 'margin-left:auto;padding:.4rem 1rem;width:auto'; b.onclick = function () { claim(m); }; r.appendChild(b); }
      }
      list.appendChild(r);
    });
    var h = $('histList'); h.innerHTML = '';
    if (!S.history.length) h.appendChild(el('p', '', 'No activity yet. Scan your first coupon!'));
    S.history.forEach(function (x) {
      var r = el('div', 'row');
      r.appendChild(el('span', '', (x.type === 'scan' ? x.note : x.type === 'redeem' ? (/^Milestone/.test(x.note) ? x.note : 'Redeemed (' + x.note.replace('_', ' ') + ')') : x.note || x.type) + ' \u00B7 ' + new Date(x.created_at).toLocaleDateString('en-IN')));
      r.appendChild(el('span', x.points > 0 ? 'pos' : 'neg', (x.points > 0 ? '+' : '') + fmt(x.points)));
      h.appendChild(r);
    });
    var q = $('redList'); q.innerHTML = '';
    if (!S.redemptions.length) q.appendChild(el('p', '', 'No requests yet.'));
    S.redemptions.forEach(function (x) {
      var r = el('div', 'row');
      r.appendChild(el('span', '', x.id + ' \u00B7 ' + x.type.replace('_', ' ') + ' \u00B7 \u20B9' + fmt(x.amount_inr) + (x.admin_note ? ' (' + x.admin_note + ')' : '')));
      r.appendChild(el('span', x.status === 'rejected' ? 'neg' : 'pos', x.status));
      q.appendChild(r);
    });
    var cp = S.cashPaid || { count: 0, inr: 0 };
    $('cashTotal').textContent = '\u20B9' + fmt(cp.inr); $('cashCount').textContent = cp.count;
    var cl = $('cashList'); cl.innerHTML = '';
    (S.recentPrizes || []).forEach(function (x) { var r = el('div', 'row'); r.appendChild(el('span', '', new Date(x.redeemed_at).toLocaleDateString('en-IN') + ' \u00B7 cash prize paid')); r.appendChild(el('span', 'pos', '\u20B9' + fmt(x.amount_inr))); cl.appendChild(r); });
    updateValue();
  }

  function celebrate(list) {
    if (!list.length) return;
    var m = $('modalBody'); m.innerHTML = '';
    m.appendChild(el('div', 'big', '\uD83C\uDF89'));
    m.appendChild(el('h3', '', 'Achievement unlocked!'));
    list.forEach(function (x) {
      m.appendChild(el('p', '', x.title + ' \u00B7 ' + fmt(x.points) + ' points'));
      var b = el('button', 'btn', 'Claim now'); b.type = 'button'; b.onclick = function () { $('modal').style.display = 'none'; claim(x); }; m.appendChild(b);
    });
    var c = el('button', 'btn dark', 'Close'); c.onclick = function () { $('modal').style.display = 'none'; }; m.appendChild(c);
    $('modal').style.display = 'flex';
  }

  async function load() {
    var r = await api('GET', '/api/rewards/summary');
    if (r.status === 401) { location.replace('dealer-login.html'); return; }
    if (r.status !== 200) { root.style.display = 'block'; note('scanNote', r.data.error || 'Could not load rewards.', 'err'); return; }
    S = r.data; root.style.display = 'block'; render();
    celebrate(S.milestones.filter(function (m) { return S.newlyUnlocked.indexOf(m.id) >= 0; }));
    var pend = sessionStorage.getItem('cf_pending_code'); if (pend) { sessionStorage.removeItem('cf_pending_code'); submit(pend); }
  }

  // ---------- Milestone claim ----------
  async function claim(m) {
    var cost = S.rules.milestoneClaimDeducts ? ' ' + fmt(m.points) + ' points will be deducted from your balance.' : '';
    if (!confirm('Claim "' + m.title + '"?' + cost)) return;
    try {
      var r = await api('POST', '/api/rewards/claim', { milestoneId: m.id });
      if (r.status === 200) { note('msNote', '"' + r.data.title + '" claimed! New balance: ' + fmt(r.data.balance) + ' points. ConFixed will contact you for delivery.', 'ok'); toast('Reward claimed \uD83C\uDF81'); await load(); }
      else if (r.status === 401) location.replace('dealer-login.html');
      else if (r.status === 404 && !r.data.error) note('msNote', 'The server does not have the claim feature yet. Upload the latest functions/api/[[path]].js and redeploy.', 'err');
      else note('msNote', r.data.error || 'Could not claim.', 'err');
    } catch (e) { note('msNote', 'Network error. Please try again.', 'err'); }
  }

  // ---------- Pay a contractor's cash prize (separate from points) ----------
  var pendingPrize = null;
  function pzReset() { pendingPrize = null; $('pzConfirm').style.display = 'none'; }
  $('pzForm').onsubmit = async function (e) {
    e.preventDefault(); var code = $('pzCode').value.trim(); if (!code) return; var b = $('pzCheck'); b.disabled = true; $('pzNote').style.display = 'none';
    try {
      var r = await api('POST', '/api/rewards/prize', { code: code, confirm: false });
      if (r.status === 200 && r.data.success) {
        pendingPrize = code; $('pzAmt').textContent = '\u20B9' + fmt(r.data.amountInr);
        $('pzText').textContent = 'Prize for ' + r.data.product + '. Pay \u20B9' + fmt(r.data.amountInr) + ' in cash to the contractor, then press Confirm.'; $('pzConfirm').style.display = 'block';
      } else { pzReset(); if (r.status === 401) location.replace('dealer-login.html'); else note('pzNote', r.data.error || 'Could not check the prize.', 'err'); }
    } catch (err) { note('pzNote', 'Network error. Please try again.', 'err'); }
    b.disabled = false;
  };
  $('pzCancel').onclick = pzReset;
  $('pzOk').onclick = async function () {
    if (!pendingPrize) return; var b = this; b.disabled = true;
    try {
      var r = await api('POST', '/api/rewards/prize', { code: pendingPrize, confirm: true });
      if (r.status === 200 && r.data.confirmed) { toast('\u20B9' + fmt(r.data.amountInr) + ' prize recorded'); note('pzNote', 'Recorded: \u20B9' + fmt(r.data.amountInr) + ' paid to the contractor.', 'ok'); $('pzCode').value = ''; pzReset(); await load(); }
      else note('pzNote', r.data.error || 'Could not record the payment.', 'err');
    } catch (err) { note('pzNote', 'Network error. Please try again.', 'err'); }
    b.disabled = false;
  };

  // ---------- Scanning ----------
  function extractCode(raw) {
    raw = String(raw || '');
    try { var c = new URL(raw).searchParams.get('c'); if (c) raw = c; } catch (e) {}
    var m = raw.toUpperCase().match(/[A-Z0-9]{4}-?[A-Z0-9]{4}-?[A-Z0-9]{4}/);
    return m ? m[0] : raw;
  }
  async function submit(raw) {
    var btn = $('codeBtn'); btn.disabled = true;
    try {
      var r = await api('POST', '/api/rewards/scan', { code: extractCode(raw) });
      if (r.status === 200 && r.data.success) {
        var old = S ? S.lifetime : 0;
        note('scanNote', '+' + fmt(r.data.points) + ' points for ' + r.data.product + '!', 'ok');
        toast('+' + fmt(r.data.points) + ' points \uD83C\uDF89');
        $('codeIn').value = '';
        await load();
        celebrate(r.data.unlocked || []);
      } else if (r.status === 401) location.replace('dealer-login.html');
      else note('scanNote', r.data.error || 'Could not add points.', 'err');
    } catch (e) { note('scanNote', 'Network error. Please try again.', 'err'); }
    btn.disabled = false;
  }
  function stopCam() { scanning = false; if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; } $('scanVideo').style.display = 'none'; $('scanBtn').textContent = 'Scan Coupon QR'; }
  async function startCam() {
    if (scanning) return stopCam();
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) return note('scanNote', 'QR scanning is not supported in this browser. Please type the coupon code below.', 'err');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      var v = $('scanVideo'); v.srcObject = stream; v.style.display = 'block'; await v.play();
      scanning = true; $('scanBtn').textContent = 'Stop camera';
      var fm = await BarcodeDetector.getSupportedFormats(), want = ['qr_code', 'code_128'].filter(function (x) { return fm.indexOf(x) >= 0; }); var det = new BarcodeDetector(want.length ? { formats: want } : undefined);
      while (scanning) {
        try { var f = await det.detect(v); if (f.length) { stopCam(); submit(f[0].rawValue); return; } } catch (e) {}
        await new Promise(function (x) { setTimeout(x, 250); });
      }
    } catch (e) { stopCam(); note('scanNote', 'Could not open the camera. Allow camera permission or type the code.', 'err'); }
  }
  $('scanBtn').onclick = startCam;
  $('codeForm').onsubmit = function (e) { e.preventDefault(); if ($('codeIn').value.trim()) submit($('codeIn').value.trim()); };

  // ---------- Redemption ----------
  function updateValue() {
    if (!S) return;
    var t = $('rdType').value, min = S.rules.minPoints[t], p = Number($('rdPts').value) || 0;
    $('rdHint').textContent = 'Minimum ' + fmt(min) + ' points' + (p ? ' \u00B7 worth \u20B9' + fmt(p * S.rules.pointValueInr) : '');
  }
  $('rdType').onchange = updateValue; $('rdPts').oninput = updateValue;
  $('rdForm').onsubmit = async function (e) {
    e.preventDefault();
    var b = $('rdBtn'); b.disabled = true;
    try {
      var r = await api('POST', '/api/rewards/redeem', { type: $('rdType').value, points: Number($('rdPts').value), note: $('rdNote').value });
      if (r.status === 201) { note('rdNote2', 'Request ' + r.data.id + ' submitted. We will process it soon.', 'ok'); $('rdPts').value = ''; $('rdNote').value = ''; await load(); }
      else note('rdNote2', r.data.error || 'Could not submit request.', 'err');
    } catch (err) { note('rdNote2', 'Network error. Please try again.', 'err'); }
    b.disabled = false;
  };
  load();
})();
