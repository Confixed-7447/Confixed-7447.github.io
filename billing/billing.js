// Billing & Payments module: bills, new invoice, payments log, stock, customer accounts, transactions.
(function () {
  var el = P.el, $ = P.$;
  function sel(opts, val) { var s = el('select'); opts.forEach(function (o) { var x = el('option', '', o[1]); x.value = o[0]; s.appendChild(x); }); if (val) s.value = val; return s; }
  function field(label, node) { var d = el('div'); d.appendChild(el('label', '', label)); d.appendChild(node); return d; }
  function btn(t, cls, fn) { var b = el('button', 'b ' + (cls || '') + ' sm', t); b.onclick = fn; return b; }
  function tag(t, cls) { return el('span', 'tag ' + (cls || ''), t); }
  function empty(l, t) { l.appendChild(el('p', '', t)); }
  function billRefresh(k) { if (location.hash === '#' + k) P.refresh(); else location.hash = '#' + k; }
  var MODES = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer', cheque: 'Cheque', card: 'Card', other: 'Other' };
  // ---------- Billing & Stock (stock, bills with print, dealer accounts, ledger) ----------
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function dealerSelect(allowAll) { var s = sel(allowAll ? [['ALL', 'All dealers']] : [['', 'Choose a dealer']], allowAll ? 'ALL' : ''); P.api('GET', '/api/admin/dealers?status=all').then(function (r) { (r.data.dealers || []).forEach(function (d) { var o = el('option', '', d.shop_name + ' \u2013 ' + d.name + ' (' + d.dealer_id + ')'); o.value = d.dealer_id; s.appendChild(o); }); }); return s; }
  function itemSelect(items) { var s = sel(items.map(function (i) { return [String(i.id), i.name + ' (' + i.qty + ' ' + i.unit + ' in stock)']; })); return s; }

  function stockView(v, items) {
    var box = P.box('Stock items'), list = el('div'); box.appendChild(list); v.appendChild(box);
    var f = P.box('Add or edit an item'); var fId = el('input'); fId.type = 'hidden';
    var fName = el('input'), fCode = el('input'), fUnit = el('input'), fPrice = el('input'), fRe = el('input'), fOpen = el('input');
    fName.placeholder = 'Item name'; fCode.placeholder = 'Item code, e.g. PUTTY-20'; fUnit.placeholder = 'Unit (pcs, bag, kg)'; fUnit.value = 'pcs';
    fPrice.placeholder = 'Selling price (\u20B9)'; fPrice.type = 'number'; fRe.placeholder = 'Reorder when stock falls to'; fRe.type = 'number'; fOpen.placeholder = 'Opening stock'; fOpen.type = 'number';
    [fName, fCode, fUnit, fPrice, fRe, fOpen].forEach(function (x) { f.appendChild(x); });
    var save = el('button', 'b', 'Save item'), clear = el('button', 'b ghost', 'Clear'); f.appendChild(save); f.appendChild(clear); v.appendChild(f);
    function fill(it) { fId.value = it.id; fName.value = it.name; fCode.value = it.sku; fUnit.value = it.unit; fPrice.value = it.price_inr; fRe.value = it.reorder_level; fOpen.value = ''; fOpen.style.display = 'none'; }
    clear.onclick = function () { fId.value = ''; fName.value = fCode.value = ''; fUnit.value = 'pcs'; fPrice.value = fRe.value = fOpen.value = ''; fOpen.style.display = ''; };
    save.onclick = async function () {
      var r = await P.api('POST', '/api/admin/stock', { id: fId.value || undefined, name: fName.value, sku: fCode.value, unit: fUnit.value, priceInr: Number(fPrice.value), reorderLevel: Number(fRe.value), openingQty: Number(fOpen.value) });
      if (r.ok) { P.say('Item saved.', true); billRefresh('stock'); } else P.say(r.data.error || 'Could not save.', false);
    };
    items.forEach(function (it) {
      var low = it.qty <= it.reorder_level, row = el('div', 'row'), i = el('div');
      i.appendChild(el('b', '', it.name + ' \u00B7 ' + it.sku)); i.appendChild(el('small', '', 'Price ' + P.inr(it.price_inr) + ' per ' + it.unit));
      var t = el('small'); t.appendChild(tag(P.n(it.qty) + ' ' + it.unit + ' in stock', low ? 'red' : 'on')); if (low) t.appendChild(tag('Reorder')); i.appendChild(t); row.appendChild(i);
      var a = el('div', 'acts');
      a.appendChild(btn('Edit', 'dark', function () { fill(it); }));
      [['Add stock (purchase)', 'purchase', 1], ['Adjust', 'adjust', 1], ['Record damage', 'damage', -1]].forEach(function (m) {
        a.appendChild(btn(m[0], m[1] === 'damage' ? 'bad' : '', async function () {
          var q = prompt(m[0] + ' \u2013 quantity (' + it.unit + '):', ''); if (q === null) return; var n = Number(q); if (!n) return P.say('Enter a quantity.', false);
          var note = prompt('Reference or note (optional):', '') || '';
          var r = await P.api('POST', '/api/admin/stock/move', { itemId: it.id, change: m[1] === 'adjust' ? n : Math.abs(n), reason: m[1], note: note });
          r.ok ? (P.say('Stock updated.', true), billRefresh('stock')) : P.say(r.data.error || 'Failed', false);
        }));
      });
      row.appendChild(a); list.appendChild(row);
    });
    if (!items.length) list.appendChild(el('p', 'note', 'No items yet. Add your first item below.'));
  }

  function billingView(v, items) {
    var box = P.box('Create a bill'), dl = dealerSelect(false), lines = [];
    var tax = el('input'); tax.type = 'number'; tax.value = '18'; tax.min = 0; tax.max = 28; tax.step = '0.5';
    var due = el('input'); due.type = 'number'; due.placeholder = 'Due in days (0 = none)'; due.min = 0;
    var note = el('input'); note.placeholder = 'Note (optional)';
    box.appendChild(field('Dealer', dl));
    var lineBox = el('div'); box.appendChild(lineBox);
    var addLine = el('button', 'b ghost sm', '+ Add item'); box.appendChild(addLine);
    var bar = el('div', 'bar'); bar.appendChild(field('GST %', tax)); bar.appendChild(field('Due in (days)', due)); bar.appendChild(field('Note', note)); box.appendChild(bar);
    var tot = el('p', 'note', ''); box.appendChild(tot);
    var pChk = el('input'); pChk.type = 'checkbox'; pChk.checked = true; var pLab = el('label', ''); pLab.appendChild(pChk); pLab.appendChild(document.createTextNode(' Print the bill after creating it'));
    var create = el('button', 'b', 'Create bill'); var prevNew = el('button', 'b ghost', 'Create and preview'); box.appendChild(pLab); box.appendChild(create); box.appendChild(prevNew); v.appendChild(box);
    prevNew.onclick = function () { previewAfter = true; send(false); };
    function drawLines() {
      lineBox.innerHTML = '';
      lines.forEach(function (ln, i) {
        var row = el('div', 'bar'); var s = itemSelect(items); s.value = ln.itemId || (items[0] && String(items[0].id)); ln.itemId = s.value;
        var q = el('input'); q.type = 'number'; q.min = 0; q.step = 'any'; q.value = ln.qty || ''; q.placeholder = 'Qty';
        var r = el('input'); r.type = 'number'; r.min = 0; r.step = 'any'; r.value = ln.rate != null ? ln.rate : ((items.filter(function (x) { return String(x.id) === s.value; })[0] || {}).price_inr || ''); r.placeholder = 'Rate';
        s.onchange = function () { ln.itemId = s.value; var it = items.filter(function (x) { return String(x.id) === s.value; })[0]; if (it) { r.value = it.price_inr; ln.rate = it.price_inr; } recalc(); };
        q.oninput = function () { ln.qty = q.value; recalc(); }; r.oninput = function () { ln.rate = r.value; recalc(); };
        var rm = el('button', 'b bad sm', 'Remove'); rm.onclick = function () { lines.splice(i, 1); drawLines(); };
        row.appendChild(field('Item', s)); row.appendChild(field('Qty', q)); row.appendChild(field('Rate (\u20B9)', r)); row.appendChild(rm); lineBox.appendChild(row);
      });
      recalc();
    }
    function recalc() {
      var sub = lines.reduce(function (s2, l) { return s2 + (Number(l.qty) || 0) * (Number(l.rate) || 0); }, 0);
      var t2 = sub * (Number(tax.value) || 0) / 100; tot.textContent = 'Subtotal \u20B9' + sub.toFixed(2) + ' \u00B7 GST \u20B9' + t2.toFixed(2) + ' \u00B7 Total \u20B9' + (sub + t2).toFixed(2);
    }
    tax.oninput = recalc;
    addLine.onclick = function () { lines.push({ itemId: items[0] ? String(items[0].id) : '', qty: '', rate: null }); drawLines(); };
    var previewAfter = false;
    async function send(over) {
      var body = { dealerId: dl.value, taxPct: Number(tax.value) || 0, dueDays: Number(due.value) || 0, note: note.value, overrideCredit: !!over,
        lines: lines.filter(function (l) { return Number(l.qty) > 0; }).map(function (l) { return { itemId: Number(l.itemId), qty: Number(l.qty), rate: l.rate === null || l.rate === '' ? undefined : Number(l.rate) }; }) };
      if (!body.dealerId) return P.say('Choose a dealer.', false);
      if (!body.lines.length) return P.say('Add at least one item with a quantity.', false);
      var r = await P.api('POST', '/api/admin/invoices', body);
      if (r.ok) { P.say('Bill ' + r.data.invoiceNo + ' created for \u20B9' + r.data.total + '.', true); if (r.data.id && (pChk.checked || previewAfter)) printBill(r.data.id, previewAfter); previewAfter = false; billRefresh('bills'); return; }
      if (r.data.creditExceeded && !over && confirm(r.data.error + '\n\nCreate the bill anyway (override the credit limit)?')) return send(true);
      P.say(r.data.error || 'Could not create the bill.', false);
    }
    create.onclick = function () { send(false); };
    addLine.onclick();
  }

  async function billsList(v) {
    var st = sel([['open', 'Open (unpaid)'], ['paid', 'Paid'], ['void', 'Void'], ['all', 'All']], 'open'), dl = dealerSelect(true);
    var bar = el('div', 'bar'); bar.appendChild(field('Show', st)); bar.appendChild(field('Dealer', dl)); v.appendChild(bar);
    var box = P.box('Bills'), list = el('div'); box.appendChild(list); v.appendChild(box);
    async function load() {
      var r = await P.api('GET', '/api/admin/invoices?status=' + st.value + '&dealer=' + encodeURIComponent(dl.value)), a = r.data.invoices || [];
      list.innerHTML = ''; if (!a.length) return empty(list, 'No bills here.');
      a.forEach(function (x) {
        var row = el('div', 'row'), i = el('div'); i.appendChild(el('b', '', x.invoice_no + ' \u00B7 ' + P.inr(x.total)));
        i.appendChild(el('small', '', x.shop_name + ' (' + x.name + ', ' + x.dealer_id + ') \u00B7 ' + P.date(x.created_at)));
        var t = el('small'); t.appendChild(tag(x.status === 'paid' ? 'Paid' : x.status === 'part' ? 'Part paid' : x.status === 'void' ? 'Void' : 'Unpaid', x.status === 'paid' ? 'on' : x.status === 'void' ? 'red' : 'warn'));
        t.appendChild(tag('Paid ' + P.inr(x.paid))); t.appendChild(tag('Due ' + P.inr(x.total - x.paid))); i.appendChild(t); row.appendChild(i);
        var a2 = el('div', 'acts');
        a2.appendChild(btn('Preview', '', function () { printBill(x.id, true); }));
        a2.appendChild(btn('Print', 'dark', function () { printBill(x.id, false); }));
        if (x.status === 'unpaid' || x.status === 'part') {
          a2.appendChild(btn('Record payment', '', async function () {
            var amt = prompt('Amount received (\u20B9). Due: \u20B9' + (x.total - x.paid).toFixed(2), String((x.total - x.paid).toFixed(2))); if (amt === null) return;
            var meth = prompt('Payment mode: cash, upi, bank, cheque, card or other', 'cash') || 'cash'; var ref = prompt('Reference (UPI ID, cheque no., etc.) (optional):', '') || '';
            var r2b = await P.api('POST', '/api/admin/invoices/pay', { invoiceId: x.id, amount: Number(amt), method: meth, ref: ref });
            r2b.ok ? (P.say('Payment recorded.', true), load()) : P.say(r2b.data.error || 'Failed', false);
          }));
          if (x.paid === 0) a2.appendChild(btn('Void', 'bad', async function () {
            if (!confirm('Void bill ' + x.invoice_no + '? Its stock will be returned.')) return;
            var r3 = await P.api('POST', '/api/admin/invoices/void', { id: x.id }); r3.ok ? (P.say('Bill voided, stock returned.', true), load()) : P.say(r3.data.error || 'Failed', false);
          }));
        }
        row.appendChild(a2); list.appendChild(row);
      });
    }
    st.onchange = load; dl.onchange = load; load();
  }

  function printCfg() { var d = { paper: 'A4', company: 'ConFixed Buildochem', address: '', gst: '', footer: 'Thank you for your business.', showPayments: true, showLogo: true }; try { return Object.assign(d, JSON.parse(localStorage.getItem('cf_print_cfg') || '{}')); } catch (e) { return d; } }
  async function printBill(id, previewOnly) {
    // Preview opens its window at once (browsers block a window opened after a delay).
    var w = previewOnly ? window.open('', '_blank') : null;
    if (previewOnly && !w) return P.say('Allow pop-ups to preview the bill.', false);
    var cfg = printCfg(); var r = await P.api('GET', '/api/admin/invoice?id=' + id);
    if (!r.ok) { if (w) w.close(); return P.say(r.data.error || 'Could not load the bill.', false); }
    var b = r.data, inv = b.invoice;
    var rows = b.lines.map(function (l, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(l.description) + '</td><td class="n">' + l.qty + '</td><td class="n">' + Number(l.rate).toFixed(2) + '</td><td class="n">' + Number(l.amount).toFixed(2) + '</td></tr>'; }).join('');
    var pays = !cfg.showPayments ? '' : b.payments.map(function (p) { return '<tr><td>' + new Date(p.created_at).toLocaleDateString('en-IN') + '</td><td>' + esc(p.method) + ' ' + esc(p.ref || '') + '</td><td class="n">' + Number(p.amount).toFixed(2) + '</td></tr>'; }).join('');
    var due = (inv.total - inv.paid).toFixed(2);
    var docHtml = ('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(inv.invoice_no) + '</title><style>' +
      '@page{size:' + (cfg.paper === 'A5' ? 'A5' : 'A4') + ';margin:12mm}body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:' + (cfg.paper === 'A5' ? '18px' : '32px') + ';font-size:' + (cfg.paper === 'A5' ? '11px' : '13px') + '}' +
      '.top{display:flex;justify-content:space-between;border-bottom:3px solid #009999;padding-bottom:12px}' +
      'h1{margin:0;font-size:22px}.brand{font-weight:800;font-size:20px}.brand span{color:#009999}' +
      'table{width:100%;border-collapse:collapse;margin-top:14px}th,td{border-bottom:1px solid #ddd;padding:7px 6px;text-align:left}th{background:#f1f5f5}.n{text-align:right}' +
      '.tot{margin-top:12px;width:300px;margin-left:auto}.tot td{border:0}.big{font-size:16px;font-weight:700}' +
      '.muted{color:#555}h3{margin:18px 0 4px;font-size:13px}@media print{body{margin:14mm}button{display:none}}</style></head><body>' +
      '<div class="top"><div>' + (cfg.showLogo ? '<img src="/file_000000000f1882128d5e4441aa72ca8b.png" style="height:46px" alt=""><br>' : '<div class="brand"><span>CON</span>Fixed</div>') + '<div class="muted">' + esc(cfg.company) + '</div>' + (cfg.address ? '<div class="muted">' + esc(cfg.address) + '</div>' : '') + (cfg.gst ? '<div class="muted">GSTIN: ' + esc(cfg.gst) + '</div>' : '') + '</div>' +
      '<div style="text-align:right"><h1>INVOICE</h1><div>' + esc(inv.invoice_no) + '</div><div class="muted">Date: ' + new Date(inv.created_at).toLocaleDateString('en-IN') + '</div>' +
      (inv.due_at ? '<div class="muted">Due: ' + new Date(inv.due_at).toLocaleDateString('en-IN') + '</div>' : '') + '</div></div>' +
      '<h3>Bill to</h3><div><b>' + esc(inv.shop_name) + '</b><div>' + esc(inv.name) + '</div><div>' + esc(inv.address || '') + '</div><div>' + esc(inv.phone || '') + ' \u00B7 ' + esc(inv.dealer_id) + '</div></div>' +
      '<table><thead><tr><th>#</th><th>Item</th><th class="n">Qty</th><th class="n">Rate (\u20B9)</th><th class="n">Amount (\u20B9)</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<table class="tot"><tr><td>Subtotal</td><td class="n">' + Number(inv.subtotal).toFixed(2) + '</td></tr><tr><td>GST ' + inv.tax_pct + '%</td><td class="n">' + Number(inv.tax).toFixed(2) + '</td></tr>' +
      '<tr><td class="big">Total</td><td class="n big">\u20B9' + Number(inv.total).toFixed(2) + '</td></tr><tr><td>Paid</td><td class="n">' + Number(inv.paid).toFixed(2) + '</td></tr><tr><td class="big">Balance due</td><td class="n big">\u20B9' + due + '</td></tr></table>' +
      (pays ? '<h3>Payments</h3><table><thead><tr><th>Date</th><th>Method</th><th class="n">Amount (\u20B9)</th></tr></thead><tbody>' + pays + '</tbody></table>' : '') +
      (inv.note ? '<p class="muted">Note: ' + esc(inv.note) + '</p>' : '') +
      '<p class="muted" style="margin-top:28px">' + esc(cfg.footer) + '</p><p class="muted" style="font-size:11px">This is an auto-generated bill. No signature is required.</p>' +
      '</body></html>');
    if (previewOnly) { w.document.open(); w.document.write(docHtml); w.document.close(); return; }
    // Print: a hidden frame holds the bill and only that frame is printed.
    var frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
    document.body.appendChild(frame);
    frame.contentDocument.open(); frame.contentDocument.write(docHtml); frame.contentDocument.close();
    setTimeout(function () {
      try { frame.contentWindow.focus(); frame.contentWindow.print(); }
      catch (e) { P.say('Printing did not start. Use Preview, then print from that window.', false); }
      setTimeout(function () { frame.remove(); }, 4000);
    }, 500);

  }

// ---------- Dealer statement: bills (out) and payments received (in), with running balance ----------
  async function printStatement(dealerId, previewOnly) {
    var w = previewOnly ? window.open('', '_blank') : null;
    if (previewOnly && !w) return P.say('Allow pop-ups to preview the statement.', false);
    var r = await P.api('GET', '/api/admin/dealer-account?id=' + encodeURIComponent(dealerId));
    if (!r.ok) { if (w) w.close(); return P.say(r.data.error || 'Could not load the statement.', false); }
    var a = r.data, d = a.dealer, cfg = printCfg();
    var ev = [];
    a.invoices.forEach(function (x) { if (x.status !== 'void') ev.push({ t: x.created_at, what: 'Bill ' + x.invoice_no, billed: x.total, received: 0 }); });
    a.payments.forEach(function (x) { ev.push({ t: x.created_at, what: 'Payment received (' + (x.method || 'cash') + (x.invoice_no ? ', ' + x.invoice_no : '') + ')', billed: 0, received: x.amount }); });
    ev.sort(function (p1, p2) { return p1.t - p2.t; });
    var run = 0, billedSum = 0, recvSum = 0;
    var rows = ev.map(function (e) { run += e.billed - e.received; billedSum += e.billed; recvSum += e.received; return '<tr><td>' + new Date(e.t).toLocaleDateString('en-IN') + '</td><td>' + esc(e.what) + '</td><td class="n">' + (e.billed ? e.billed.toFixed(2) : '') + '</td><td class="n">' + (e.received ? e.received.toFixed(2) : '') + '</td><td class="n">' + run.toFixed(2) + '</td></tr>'; }).join('');
    var html = ('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Statement ' + esc(d.dealer_id) + '</title><style>' +
      '@page{size:' + (cfg.paper === 'A5' ? 'A5' : 'A4') + ';margin:12mm}body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:24px;font-size:12px}' +
      '.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #009999;padding-bottom:10px}' +
      'table{width:100%;border-collapse:collapse;margin-top:14px}th,td{border-bottom:1px solid #ddd;padding:6px;text-align:left}th{background:#f1f5f5}.n{text-align:right}' +
      '.sum{display:flex;gap:18px;margin-top:14px}.sum div{border:1px solid #ddd;padding:8px 12px;border-radius:6px}.muted{color:#555}' +
      '</style></head><body><div class="top"><div><img src="/file_000000000f1882128d5e4441aa72ca8b.png" style="height:52px" alt="ConFixed"><div class="muted">' + esc(cfg.company) + '</div></div>' +
      '<div style="text-align:right"><h2 style="margin:0">Account statement</h2><div class="muted">As on ' + new Date().toLocaleDateString('en-IN') + '</div></div></div>' +
      '<div style="margin-top:12px"><b>' + esc(d.shop_name) + '</b><div>' + esc(d.name) + ' \u00B7 ' + esc(d.phone) + ' \u00B7 ' + esc(d.dealer_id) + '</div><div>' + esc(d.address || '') + '</div></div>' +
      '<table><thead><tr><th>Date</th><th>Details</th><th class="n">Bill (Out, Rs.)</th><th class="n">Received (In, Rs.)</th><th class="n">Balance (Rs.)</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="sum"><div>Total billed: <b>Rs. ' + billedSum.toFixed(2) + '</b></div><div>Total received: <b>Rs. ' + recvSum.toFixed(2) + '</b></div><div>Balance due: <b>Rs. ' + (billedSum - recvSum).toFixed(2) + '</b></div></div>' +
      '<p class="muted" style="margin-top:24px">This is an auto-generated statement. No signature is required.</p></body></html>');
    if (previewOnly) { w.document.open(); w.document.write(html); w.document.close(); return; }
    var frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
    document.body.appendChild(frame);
    frame.contentDocument.open(); frame.contentDocument.write(html); frame.contentDocument.close();
    setTimeout(function () { try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (e) { P.say('Printing did not start. Use Preview, then print from there.', false); } setTimeout(function () { frame.remove(); }, 4000); }, 500);
  }

  async function accountsView(v) {
    var dl = dealerSelect(false), out = el('div');
    v.appendChild(field('Dealer', dl)); v.appendChild(out);
    async function show() {
      out.innerHTML = ''; if (!dl.value) return;
      var r = await P.api('GET', '/api/admin/dealer-account?id=' + encodeURIComponent(dl.value)); if (!r.ok) return P.say(r.data.error || 'Could not load.', false);
      var a = r.data, d = a.dealer;
      out.appendChild(P.box('Profile')).appendChild(el('p', '', d.shop_name + ' \u00B7 ' + d.name + ' \u00B7 ' + d.phone + ' \u00B7 ' + d.dealer_id + ' \u00B7 ' + d.status + '\n' + d.address));
      var limitIn = el('input'); limitIn.type = 'number'; limitIn.min = 0; limitIn.value = d.credit_limit; limitIn.placeholder = 'Credit limit (\u20B9, 0 = no limit)';
      var setL = el('button', 'b', 'Save credit limit');
      setL.onclick = async function () { var r2c = await P.api('POST', '/api/admin/dealer-account', { dealerId: d.dealer_id, creditLimit: Number(limitIn.value) }); r2c.ok ? (P.say('Credit limit saved.', true), show()) : P.say(r2c.data.error || 'Failed', false); };
      var cb = P.box('Credit'); cb.appendChild(P.cards([['Credit limit', d.credit_limit > 0 ? P.inr(d.credit_limit) : 'No limit'], ['Outstanding', P.inr(a.outstanding), a.outstanding > 0], ['Available credit', d.credit_limit > 0 ? P.inr(a.available) : '\u2013']]));
      cb.appendChild(field('Credit limit (\u20B9)', limitIn)); cb.appendChild(setL); var stB = el('button', 'b dark', 'Print statement'), stP = el('button', 'b ghost', 'Preview statement'); stB.onclick = function () { printStatement(d.dealer_id, false); }; stP.onclick = function () { printStatement(d.dealer_id, true); }; cb.appendChild(stB); cb.appendChild(stP); out.appendChild(cb);
      var ab = P.box('Active orders (unpaid bills)'); if (!a.activeOrders.length) ab.appendChild(el('p', 'note', 'No active orders.'));
      else ab.appendChild(P.table(['Bill', 'Date', 'Total', 'Paid', 'Due'], a.activeOrders.map(function (x) { return [x.invoice_no, P.date(x.created_at), P.inr(x.total), P.inr(x.paid), P.inr(x.total - x.paid)]; }), 2));
      out.appendChild(ab);
      var pb = P.box('Payment history'); if (!a.payments.length) pb.appendChild(el('p', 'note', 'No payments yet.'));
      else pb.appendChild(P.table(['Date', 'Bill', 'Method', 'Reference', 'Amount'], a.payments.map(function (x) { return [P.date(x.created_at), x.invoice_no, x.method || '', x.ref || '', P.inr(x.amount)]; }), 4));
      out.appendChild(pb);
      var hb = P.box('All bills'); hb.appendChild(a.invoices.length ? P.table(['Bill', 'Date', 'Total', 'Paid', 'Status'], a.invoices.map(function (x) { return [x.invoice_no, P.date(x.created_at), P.inr(x.total), P.inr(x.paid), x.status]; }), 2) : el('p', 'note', 'No bills.'));
      out.appendChild(hb);
    }
    dl.onchange = show; show();
  }

  async function ledgerView(v) {
    var days = sel([['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']], '90');
    var bar = el('div', 'bar'); bar.appendChild(field('Period', days)); v.appendChild(bar);
    var box = P.box('Transactions'), list = el('div'); box.appendChild(list); v.appendChild(box);
    async function load() {
      var r = await P.api('GET', '/api/admin/ledger?days=' + days.value), a = r.data.rows || []; list.innerHTML = '';
      if (!a.length) return empty(list, 'No transactions in this period.');
      list.appendChild(P.table(['Date & time', 'Type', 'Detail', 'Party', 'Qty / amount', 'Ref'], a.map(function (x) {
        var kind = x.kind === 'stock' ? 'Stock ' + x.what : x.kind === 'bill' ? 'Bill ' + x.what : 'Payment ' + x.what;
        var amt = x.kind === 'stock' ? (x.qty > 0 ? '+' : '') + P.n(x.qty) : P.inr(x.amount);
        return [P.date(x.t), kind, x.kind === 'stock' ? (x.note || '') : '', x.party || '', amt, x.ref || ''];
      }), 4));
    }
    days.onchange = load; load();
  }



  // ---------- Payments log: every payment by mode ----------
  async function paymentsView(v) {
    var mode = sel([['all', 'All modes']].concat(Object.keys(MODES).map(function (k) { return [k, MODES[k]]; })), 'all');
    var days = sel([['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']], '90');
    var dl = sel([['ALL', 'All customers']], 'ALL');
    P.api('GET', '/api/admin/dealers?status=all').then(function (r) { (r.data.dealers || []).forEach(function (d) { var o = el('option', '', d.shop_name + ' (' + d.dealer_id + ')'); o.value = d.dealer_id; dl.appendChild(o); }); });
    var bar = el('div', 'bar'); bar.appendChild(field('Mode', mode)); bar.appendChild(field('Period', days)); bar.appendChild(field('Customer', dl)); v.appendChild(bar);
    var totals = el('div'), box = P.box('Payments'), list = el('div'); box.appendChild(list); v.appendChild(totals); v.appendChild(box);
    async function load() {
      var r = await P.api('GET', '/api/admin/payments?method=' + mode.value + '&days=' + days.value + '&dealer=' + encodeURIComponent(dl.value));
      if (!r.ok) return P.say(r.data.error || 'Could not load payments.', false);
      var rows = r.data.payments || [], byMode = r.data.byMode || {};
      totals.innerHTML = ''; list.innerHTML = '';
      var cards = Object.keys(MODES).filter(function (k) { return byMode[k]; }).map(function (k) { return [MODES[k], P.inr(byMode[k])]; });
      totals.appendChild(P.cards([['Payments received', P.n(rows.length)], ['Total received', P.inr(rows.reduce(function (s, x) { return s + x.amount; }, 0))]].concat(cards)));
      if (!rows.length) return empty(list, 'No payments in this period.');
      list.appendChild(P.table(['Received', 'Bill', 'Customer', 'Mode', 'Reference', 'Amount', 'Bill status'], rows.map(function (x) {
        return [P.date(x.created_at), x.invoice_no, x.shop_name + ' (' + x.dealer_id + ')', MODES[x.method] || x.method, x.ref || '', P.inr(x.amount), x.bill_status];
      }), 5));
    }
    mode.onchange = load; days.onchange = load; dl.onchange = load; load();
  }

  // ---------- Print settings (used by Print and Preview) ----------
  function printSettings(v) {
    var c = printCfg(), box = P.box('Print settings'), f = {};
    f.paper = sel([['A4', 'A4'], ['A5', 'A5 (half sheet)']], c.paper);
    f.company = el('input'); f.company.value = c.company;
    f.address = el('input'); f.address.value = c.address; f.address.placeholder = 'Address and phone';
    f.gst = el('input'); f.gst.value = c.gst; f.gst.placeholder = 'GSTIN (optional)';
    f.footer = el('input'); f.footer.value = c.footer;
    f.showPayments = el('input'); f.showPayments.type = 'checkbox'; f.showPayments.checked = !!c.showPayments;
    f.showLogo = el('input'); f.showLogo.type = 'checkbox'; f.showLogo.checked = !!c.showLogo;
    box.appendChild(field('Paper', f.paper)); box.appendChild(field('Company name', f.company)); box.appendChild(field('Address', f.address));
    box.appendChild(field('GSTIN', f.gst)); box.appendChild(field('Footer note', f.footer));
    var lab1 = el('label', ''); lab1.appendChild(f.showPayments); lab1.appendChild(document.createTextNode(' Show payment history on the bill'));
    var lab2 = el('label', ''); lab2.appendChild(f.showLogo); lab2.appendChild(document.createTextNode(' Show ConFixed logo'));
    box.appendChild(lab1); box.appendChild(lab2);
    var save = el('button', 'b', 'Save print settings'); box.appendChild(save);
    save.onclick = function () {
      var cfg = { paper: f.paper.value, company: f.company.value, address: f.address.value, gst: f.gst.value, footer: f.footer.value, showPayments: f.showPayments.checked, showLogo: f.showLogo.checked };
      localStorage.setItem('cf_print_cfg', JSON.stringify(cfg)); P.say('Print settings saved. They apply to new prints and previews.', true);
    };
    v.appendChild(box);
  }

  // ---------- Pages ----------
  async function renderBills(v) { printSettings(v); billsList(v); }
  async function renderNew(v) { var r = await P.api('GET', '/api/admin/stock'); billingView(v, r.data.items || []); }
  async function renderStock(v) { var r = await P.api('GET', '/api/admin/stock'); stockView(v, r.data.items || []); }
  function renderCustomers(v) { accountsView(v); }
  function renderLedger(v) { ledgerView(v); }

  P.init({ key: 'cf_billing', title: 'Billing & Payments', verify: '/api/admin/stock', tabs: [
    { id: 'bills', label: 'Bills', render: renderBills },
    { id: 'new', label: 'New invoice', render: renderNew },
    { id: 'payments', label: 'Payments', render: paymentsView },
    { id: 'stock', label: 'Stock', render: renderStock },
    { id: 'customers', label: 'Customers', render: renderCustomers },
    { id: 'ledger', label: 'Transactions', render: renderLedger }] });
})();