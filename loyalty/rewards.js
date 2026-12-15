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
  var S = null;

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
    var cp = S.cashPaid || { count: 0, inr: 0, settledInr: 0, pendingInr: 0 };
    $('cashTotal').textContent = '\u20B9' + fmt(cp.inr); $('cashSettled').textContent = '\u20B9' + fmt(cp.settledInr || 0); $('cashPending').textContent = '\u20B9' + fmt(cp.pendingInr || 0);
    var rl = $('rcptList'); rl.innerHTML = '';
    (S.receipts || []).forEach(function (x) { var r = el('div', 'row'); r.appendChild(el('span', '', 'Receipt ' + x.id + ' \u00B7 ' + new Date(x.created_at).toLocaleDateString('en-IN') + ' \u00B7 ' + (x.method === 'paid_to_dealer' ? 'paid to you' : 'adjusted in your bill'))); r.appendChild(el('span', 'pos', '\u20B9' + fmt(x.total_inr))); rl.appendChild(r); });
    var mpl = $('mpList'); if (mpl) { mpl.innerHTML = ''; (S.manualPayouts || []).forEach(function (x) { var r = el('div', 'row'); r.appendChild(el('span', '', new Date(x.created_at).toLocaleDateString('en-IN') + ' \u00B7 ' + x.contractor_name + (x.product ? ' \u00B7 ' + x.product : '') + (x.phone ? ' \u00B7 ' + x.phone : ''))); r.appendChild(el('span', 'pos', '\u20B9' + fmt(x.amount_inr))); mpl.appendChild(r); }); }
    var cl = $('cashList'); cl.innerHTML = '';
    (S.recentPrizes || []).forEach(function (x) { var r = el('div', 'row'); r.appendChild(el('span', '', new Date(x.redeemed_at).toLocaleDateString('en-IN') + ' \u00B7 cash prize paid')); r.appendChild(el('span', 'pos', '\u20B9' + fmt(x.amount_inr))); cl.appendChild(r); });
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
    S = r.data; root.style.display = 'block';
    try { render(); } catch (e) { note('scanNote', 'Some dashboard parts could not be drawn: ' + e.message, 'err'); console.error(e); }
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

  // ---------- Camera (shared by all four scan buttons) ----------
  var cam = { stream: null, running: false, owner: null };
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function beep(good) {
    try { var A = window.AudioContext || window.webkitAudioContext, a = new A(), o = a.createOscillator(); o.frequency.value = good ? 880 : 300; o.connect(a.destination); o.start(); setTimeout(function () { o.stop(); a.close(); }, good ? 90 : 220); } catch (e) {}
    try { if (navigator.vibrate) navigator.vibrate(good ? 80 : [60, 40, 60]); } catch (e) {}
  }
  function stopCam() {
    cam.running = false; cam.owner = null;
    if (cam.stream) { cam.stream.getTracks().forEach(function (t) { t.stop(); }); cam.stream = null; }
    $('scanVideo').style.display = 'none'; $('pzVideo').style.display = 'none';
  }
  // Opens the camera and calls onValue(text) for every new barcode. onValue returns false to stop. Returns '' or an error text.
  async function startCam(video, formats, onValue) {
    stopCam();
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) return 'Camera scanning does not work in this browser. Please open this page in Chrome on an Android phone.';
    var owner = {};
    try {
      var st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      cam.stream = st; cam.running = true; cam.owner = owner; video.srcObject = st; video.style.display = 'block'; await video.play();
      var fm = await BarcodeDetector.getSupportedFormats(), want = formats.filter(function (x) { return fm.indexOf(x) >= 0; });
      var det = new BarcodeDetector(want.length ? { formats: want } : undefined), last = '', lastAt = 0;
      (async function loop() {
        while (cam.running && cam.owner === owner) {
          try {
            var found = await det.detect(video);
            for (var i = 0; i < found.length && cam.owner === owner; i++) {
              var val = found[i].rawValue, now = Date.now();
              if (val === last && now - lastAt < 2500) continue; // the same barcode still in view
              last = val; lastAt = now;
              if ((await onValue(val)) === false) { stopCam(); return; }
            }
          } catch (e) { /* keep scanning */ }
          await sleep(250);
        }
      })();
      return '';
    } catch (e) { stopCam(); return 'Could not open the camera. Please allow camera permission and try again.'; }
  }
  function addRow(listId, good, text) {
    var l = $(listId), r = el('div', 'row'); r.appendChild(el('span', '', text)); r.appendChild(el('b', good ? 'pos' : 'neg', good ? '\u2713' : '\u2717'));
    l.insertBefore(r, l.firstChild); while (l.children.length > 15) l.removeChild(l.lastChild);
  }

  // ---------- 1. Points: scan one coupon, or many in a row ----------
  var pts = null, finishing = false;
  function ptsNew() { pts = { seen: {}, ok: 0, points: 0, bad: 0, unlocked: [] }; finishing = false; $('bulkList').innerHTML = ''; $('bulkSum').textContent = 'Ready\u2026 point the camera at a coupon'; }
  function ptsSum() { $('bulkSum').textContent = '\u2713 ' + pts.ok + ' coupon' + (pts.ok === 1 ? '' : 's') + ' \u00B7 +' + fmt(pts.points) + ' points' + (pts.bad ? ' \u00B7 \u2717 ' + pts.bad + ' not accepted' : ''); }
  async function ptsValue(raw, bulk) {
    var code = extractCode(raw);
    if (!/^[A-Z0-9]{4}-?[A-Z0-9]{4}-?[A-Z0-9]{4}$/.test(code)) return true; // not a coupon QR: ignore it and keep looking
    var key = code.replace(/-/g, ''); if (pts.seen[key]) return true; pts.seen[key] = 1;
    var r = await api('POST', '/api/rewards/scan', { code: code });
    if (r.status === 401) { location.replace('dealer-login.html'); return false; }
    if (r.status === 200 && r.data.success) {
      pts.ok++; pts.points += r.data.points; (r.data.unlocked || []).forEach(function (u) { pts.unlocked.push(u); });
      beep(true); addRow('bulkList', true, '+' + fmt(r.data.points) + ' points \u00B7 ' + r.data.product);
    } else { pts.bad++; beep(false); addRow('bulkList', false, r.data.error || 'Could not add points'); }
    ptsSum();
    return bulk; // "scan one" stops after the first coupon
  }
  async function finishPts() {
    if (finishing || !pts) return; finishing = true; stopCam(); $('bulkBox').style.display = 'none';
    if (pts.ok) { note('scanNote', '\u2713 ' + pts.ok + ' coupon' + (pts.ok === 1 ? '' : 's') + ' scanned \u00B7 +' + fmt(pts.points) + ' points' + (pts.bad ? ' \u00B7 ' + pts.bad + ' not accepted' : ''), 'ok'); toast('+' + fmt(pts.points) + ' points \uD83C\uDF89'); }
    else if (pts.bad) note('scanNote', 'No coupon was added: ' + $('bulkList').firstChild.firstChild.textContent, 'err');
    var un = pts.unlocked; await load(); celebrate(un);
  }
  async function startPts(bulk) {
    ptsNew(); $('scanNote').style.display = 'none'; $('bulkBox').style.display = 'block'; $('bulkStop').textContent = bulk ? 'Done \u2713' : 'Stop camera';
    var err = await startCam($('scanVideo'), ['qr_code', 'code_128'], async function (v) { var keep = await ptsValue(v, bulk); if (!keep) setTimeout(finishPts, 0); return keep; });
    if (err) { $('bulkBox').style.display = 'none'; note('scanNote', err, 'err'); }
  }
  $('scanBtn').onclick = function () { startPts(false); }; $('bulkBtn').onclick = function () { startPts(true); }; $('bulkStop').onclick = finishPts;

  // typed code (and the code that arrives from a QR opened with the phone's normal camera)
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
        note('scanNote', '+' + fmt(r.data.points) + ' points for ' + r.data.product + '!', 'ok'); toast('+' + fmt(r.data.points) + ' points \uD83C\uDF89'); $('codeIn').value = '';
        await load(); celebrate(r.data.unlocked || []);
      } else if (r.status === 401) location.replace('dealer-login.html');
      else note('scanNote', r.data.error || 'Could not add points.', 'err');
    } catch (e) { note('scanNote', 'Network error. Please try again.', 'err'); }
    btn.disabled = false;
  }
  $('codeForm').onsubmit = function (e) { e.preventDefault(); if ($('codeIn').value.trim()) submit($('codeIn').value.trim()); };

  // ---------- 2. Cash prizes: scan the barcode under the scratch label (one, or many in a row), then confirm once ----------
  var pzRows = [];
  function pzDraw() {
    var l = $('pzList'); l.innerHTML = '';
    pzRows.forEach(function (r) { var row = el('div', 'row'); row.appendChild(el('span', '', r.ok ? (r.product || 'Cash prize') : (r.error || 'Not accepted'))); row.appendChild(el('b', r.ok ? 'pos' : 'neg', r.ok ? '\u20B9' + fmt(r.amountInr) : '\u2717')); l.appendChild(row); });
    var good = pzRows.filter(function (r) { return r.ok; }), total = good.reduce(function (t, r) { return t + r.amountInr; }, 0);
    $('pzTotalBox').style.display = pzRows.length ? 'block' : 'none';
    $('pzTotal').textContent = '\u20B9' + fmt(total); $('pzCount').textContent = good.length + ' prize' + (good.length === 1 ? '' : 's') + ' to pay';
    $('pzOk').style.display = good.length ? 'block' : 'none'; $('pzOk').textContent = 'Confirm: I paid \u20B9' + fmt(total) + ' in cash';
  }
  async function pzValue(raw, bulk) {
    var code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-Z0-9]{8}$/.test(code)) return true; // not a prize barcode: ignore
    if (pzRows.some(function (r) { return r.code === code; })) return true;
    var r = await api('POST', '/api/rewards/prize', { codes: [code], confirm: false });
    if (r.status === 401) { location.replace('dealer-login.html'); return false; }
    if (r.status !== 200) { note('pzNote', r.data.error || 'Could not check this barcode.', 'err'); beep(false); return false; }
    var res = (r.data.results || [])[0] || { code: code, ok: false, error: 'Could not check this barcode.' };
    pzRows.push(res); beep(!!res.ok); pzDraw();
    return bulk;
  }
  async function startPz(bulk) {
    $('pzNote').style.display = 'none'; $('pzStop').style.display = 'block'; $('pzStop').textContent = bulk ? 'Done scanning' : 'Stop camera';
    var err = await startCam($('pzVideo'), ['code_128'], async function (v) { var keep = await pzValue(v, bulk); if (!keep) setTimeout(function () { stopCam(); $('pzStop').style.display = 'none'; }, 0); return keep; });
    if (err) { $('pzStop').style.display = 'none'; note('pzNote', err, 'err'); }
  }
  $('pzScan').onclick = function () { startPz(false); }; $('pzBulk').onclick = function () { startPz(true); };
  $('pzStop').onclick = function () { stopCam(); this.style.display = 'none'; };
  $('pzClear').onclick = function () { pzRows = []; pzDraw(); };
  $('pzForm').onsubmit = async function (e) { e.preventDefault(); var v = $('pzCode').value; $('pzCode').value = ''; if (v.trim()) await pzValue(v, true); };
  $('pzOk').onclick = async function () {
    var codes = pzRows.filter(function (r) { return r.ok; }).map(function (r) { return r.code; }); if (!codes.length) return;
    var b = this; b.disabled = true;
    try {
      var r = await api('POST', '/api/rewards/prize', { codes: codes, confirm: true });
      if (r.status === 200 && r.data.confirmed) {
        var skipped = (r.data.results || []).filter(function (x) { return !x.ok; }).length;
        note('pzNote', 'Recorded: \u20B9' + fmt(r.data.totalInr) + ' paid for ' + r.data.paidCount + ' prize' + (r.data.paidCount === 1 ? '' : 's') + '.' + (skipped ? ' ' + skipped + ' had already been paid and were skipped.' : ''), 'ok');
        toast('\u20B9' + fmt(r.data.totalInr) + ' recorded'); pzRows = []; pzDraw(); await load();
      } else if (r.status === 401) location.replace('dealer-login.html');
      else note('pzNote', r.data.error || 'Could not record the payment.', 'err');
    } catch (err) { note('pzNote', 'Network error. Please try again.', 'err'); }
    b.disabled = false;
  };

  // ---------- Record a cash payout to a contractor (manual entry, no prize code needed) ----------
  $('mpForm').onsubmit = async function (e) {
    e.preventDefault(); var b = $('mpBtn'); b.disabled = true; note('mpNote', 'Saving\u2026', 'ok');
    try {
      var r = await api('POST', '/api/rewards/payouts', { contractorName: $('mpName').value, phone: $('mpPhone').value, amountInr: Number($('mpAmt').value), product: $('mpProd').value, note: $('mpRef').value });
      if (r.status === 201) { note('mpNote', 'Recorded \u20B9' + fmt(r.data.amountInr) + ' paid to ' + r.data.contractorName + '.', 'ok'); $('mpForm').reset(); await load(); }
      else if (r.status === 401) location.replace('dealer-login.html');
      else note('mpNote', r.data.error || 'Could not record the payout.', 'err');
    } catch (err) { note('mpNote', 'Network error. Please try again.', 'err'); }
    b.disabled = false;
  };
  load();
})();
