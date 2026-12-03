// Reports: daily / monthly / yearly, all dealers or one dealer, cash vs gift settlement, PDF + Excel + CSV downloads.
(function () {
  var el = P.el;
  var XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  var PDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
  var AT_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js';
  var PERIOD = { day: 'Daily', month: 'Monthly', year: 'Yearly' };

  function nowIST() { return new Date(Date.now() + 330 * 60000).toISOString(); }
  function bucketLabel(period, b) { return period === 'day' ? b + ':00' : b; }
  function pct(a, b) { return b > 0 ? Math.round(a / b * 100) : 0; }

  // Plain tables (numbers stay numbers so Excel can calculate with them)
  function build(R) {
    var T = R.totals, S = R.settlement, who = R.dealer ? (R.dealerName || '') + ' (' + R.dealer + ')' : 'All dealers';
    var title = 'ConFixed Loyalty Report \u2013 ' + PERIOD[R.period] + ' \u2013 ' + R.date + ' \u2013 ' + who;
    return {
      title: title, file: 'confixed-' + R.period + '-' + R.date + (R.dealer ? '-' + R.dealer : ''),
      summary: [['Active dealers', T.activeDealers], ['Coupons scanned', T.couponsScanned], ['Points earned', T.pointsEarned], ['Points redeemed', T.pointsRedeemed],
        ['Money used - approved (INR)', T.moneyUsedInr], ['Money pending (INR)', T.moneyPendingInr], ['Gifts claimed', T.giftsClaimed], ['Points spent on gifts', T.giftPoints]],
      settleHead: ['Settlement', 'Requests', 'Points', 'Paid (INR)', 'Pending (INR)'],
      settle: [['Cash (cash + bill adjustment)', S.cash.requests, S.cash.points, S.cash.paidInr, S.cash.pendingInr], ['Gift (gift cards + milestone gifts)', S.gift.requests, S.gift.points, S.gift.paidInr, S.gift.pendingInr]]
        .concat(Object.keys(R.redemptionsByType).map(function (k) { var x = R.redemptionsByType[k]; return ['  ' + k.replace('_', ' '), x.requests, x.points, x.paidInr, x.pendingInr]; })),
      giftHead: ['Gift', 'Claimed', 'Delivered', 'Pending', 'Points'], gifts: R.gifts.map(function (g) { return [g.title, g.claimed, g.fulfilled, g.pending, g.points]; }),
      trendHead: [R.period === 'day' ? 'Hour' : R.period === 'month' ? 'Date' : 'Month', 'Coupons scanned', 'Points earned', 'Points redeemed', 'Money paid (INR)'],
      trend: R.series.map(function (x) { return [bucketLabel(R.period, x.bucket), x.scans, x.earned, x.redeemedPoints, x.paidInr]; }),
      dealerHead: ['Dealer ID', 'Name', 'Shop', 'Phone', 'Coupons', 'Points earned', 'Points redeemed', 'Money used (INR)', 'Money pending (INR)', 'Gifts'],
      dealers: R.dealers.map(function (d) { return [d.dealerId, d.name, d.shop, d.phone, d.coupons, d.pointsEarned, d.pointsRedeemed, d.moneyUsedInr, d.moneyPendingInr, d.gifts]; })
    };
  }

  async function toExcel(R) {
    await P.loadScript(XLSX_URL);
    var B = build(R), wb = XLSX.utils.book_new();
    function add(name, aoa) { var ws = XLSX.utils.aoa_to_sheet(aoa); ws['!cols'] = aoa[0].map(function (_, i) { return { wch: Math.min(40, Math.max.apply(null, aoa.map(function (r) { return String(r[i] == null ? '' : r[i]).length; })) + 2) }; }); XLSX.utils.book_append_sheet(wb, ws, name); }
    add('Summary', [[B.title], [], ['Metric', 'Value']].concat(B.summary));
    add('Settlement', [B.settleHead].concat(B.settle)); add('Gifts', [B.giftHead].concat(B.gifts)); add('Trend', [B.trendHead].concat(B.trend)); add('Dealers', [B.dealerHead].concat(B.dealers));
    XLSX.writeFile(wb, B.file + '.xlsx');
  }

  async function toPdf(R) {
    await P.loadScript(PDF_URL); await P.loadScript(AT_URL);
    var B = build(R), doc = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    var L = function (s) { return String(s == null ? '' : s).replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '?'); }; // built-in PDF fonts: Latin text only
    var M = function (v) { return typeof v === 'number' ? v.toLocaleString('en-IN') : L(v); };
    doc.setFontSize(15); doc.text(L(B.title), 40, 40); doc.setFontSize(9); doc.setTextColor(100); doc.text('Generated ' + new Date().toLocaleString('en-IN') + ' (amounts in Rs.)', 40, 56); doc.setTextColor(0);
    var y = 70, head = { fillColor: [0, 153, 153] };
    function sect(name, h, rows) { if (!rows.length) return; doc.autoTable({ startY: y, head: [h.map(L)], body: rows.map(function (r) { return r.map(M); }), headStyles: head, styles: { fontSize: 8.5 }, margin: { left: 40, right: 40 }, didDrawPage: function () {} }); y = doc.lastAutoTable.finalY + 16; }
    doc.autoTable({ startY: y, head: [['Metric', 'Value']], body: B.summary.map(function (r) { return [L(r[0]), M(r[1])]; }), headStyles: head, styles: { fontSize: 9 }, margin: { left: 40, right: 40 }, tableWidth: 360 });
    y = doc.lastAutoTable.finalY + 16;
    sect('Settlement', B.settleHead, B.settle); sect('Gifts', B.giftHead, B.gifts); sect('Trend', B.trendHead, B.trend); sect('Dealers', B.dealerHead, B.dealers);
    var pages = doc.getNumberOfPages(); for (var i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(8); doc.text('ConFixed Buildochem \u2013 page ' + i + ' of ' + pages, 40, doc.internal.pageSize.getHeight() - 20); }
    doc.save(B.file + '.pdf');
  }

  function toCsv(R) { var B = build(R); P.csv(B.file + '.csv', [[B.title], [], B.dealerHead].concat(B.dealers)); }

  function renderReports(v) {
    var R = null;
    var period = el('select'); Object.keys(PERIOD).forEach(function (k) { var o = el('option', '', PERIOD[k]); o.value = k; period.appendChild(o); }); period.value = 'month';
    var date = el('input'), dealer = el('select'), go = el('button', 'b', 'Generate report');
    var all = el('option', '', 'All dealers'); all.value = 'all'; dealer.appendChild(all);
    function setDate() { var t = nowIST(), p = period.value; date.type = p === 'day' ? 'date' : p === 'month' ? 'month' : 'number'; date.value = t.slice(0, p === 'day' ? 10 : p === 'month' ? 7 : 4); if (p === 'year') { date.min = 2020; date.max = 2100; } }
    function fld(l, n) { var d = el('div'); d.appendChild(el('label', '', l)); d.appendChild(n); return d; }
    var bar = el('div', 'bar'); bar.appendChild(fld('Report type', period)); bar.appendChild(fld('Date', date)); bar.appendChild(fld('Dealer', dealer)); bar.appendChild(go); v.appendChild(bar);
    var dl = el('div', 'bar no-print'); dl.style.display = 'none';
    [['Download Excel', toExcel], ['Download PDF', toPdf], ['Download CSV', toCsv]].forEach(function (x) { var b = el('button', 'b dark', x[0]); b.onclick = async function () { b.disabled = true; try { await x[1](R); } catch (e) { P.say(e.message.indexOf('Could not load') === 0 ? 'Could not load the export library. Check your internet connection.' : 'Export failed: ' + e.message, false); } b.disabled = false; }; dl.appendChild(b); });
    v.appendChild(dl); var out = el('div'); v.appendChild(out);
    period.onchange = setDate; setDate();
    P.api('GET', '/api/admin/dealers?status=all').then(function (r) { (r.data.dealers || []).forEach(function (d) { var o = el('option', '', d.name + ' \u2013 ' + d.shop_name + ' (' + d.dealer_id + ')'); o.value = d.dealer_id; dealer.appendChild(o); }); });

    go.onclick = async function () {
      var r = await P.api('GET', '/api/admin/report?period=' + period.value + '&date=' + encodeURIComponent(date.value) + '&dealer=' + encodeURIComponent(dealer.value));
      if (!r.ok) return P.say(r.data.error || 'Could not load report.', false);
      R = r.data; out.innerHTML = ''; dl.style.display = 'flex'; var T = R.totals, S = R.settlement;
      var head = P.box(); head.appendChild(el('b', '', PERIOD[R.period] + ' report \u2013 ' + R.date + ' \u2013 ' + (R.dealer ? (R.dealerName || '') + ' (' + R.dealer + ')' : 'All dealers'))); out.appendChild(head);
      out.appendChild(P.cards([['Active dealers', P.n(T.activeDealers)], ['Coupons scanned', P.n(T.couponsScanned)], ['Points earned', P.n(T.pointsEarned)], ['Points redeemed', P.n(T.pointsRedeemed)],
        ['Money used (approved)', P.inr(T.moneyUsedInr)], ['Money pending', P.inr(T.moneyPendingInr), T.moneyPendingInr > 0], ['Gifts claimed', P.n(T.giftsClaimed)], ['Points on gifts', P.n(T.giftPoints)]]));
      // cash vs gift
      var tot = S.cash.points + S.gift.points, two = el('div', 'two');
      [['Cash settlement', 'Cash + bill adjustment', S.cash, false], ['Gift settlement', 'Gift cards + milestone gifts', S.gift, true]].forEach(function (x) {
        var b = P.box(x[0]), s = x[2]; b.appendChild(el('small', '', x[1]));
        var sh = el('div', 'share'), i = el('i'); i.style.width = pct(s.points, tot) + '%'; sh.appendChild(i); b.appendChild(sh);
        b.appendChild(el('p', '', pct(s.points, tot) + '% of redeemed points (' + P.n(s.points) + ')'));
        b.appendChild(el('p', '', 'Requests: ' + P.n(s.requests))); b.appendChild(el('p', '', 'Paid: ' + P.inr(s.paidInr) + ' \u00B7 Pending: ' + P.inr(s.pendingInr)));
        if (x[3]) b.appendChild(el('p', 'note', 'Milestone gifts are counted in requests and points; they have no rupee value.')); two.appendChild(b);
      }); out.appendChild(two);
      var B = build(R), tb = P.box('Settlement by type'); tb.appendChild(P.table(B.settleHead, B.settle.map(function (r) { return [r[0], P.n(r[1]), P.n(r[2]), P.inr(r[3]), P.inr(r[4])]; }), 1)); out.appendChild(tb);
      var gb = P.box('Gifts claimed'); gb.appendChild(B.gifts.length ? P.table(B.giftHead, B.gifts.map(function (r) { return [r[0], P.n(r[1]), P.n(r[2]), P.n(r[3]), P.n(r[4])]; }), 1) : el('p', '', 'No gifts claimed in this period.')); out.appendChild(gb);
      var rb = P.box('Trend'); rb.appendChild(B.trend.length ? P.table(B.trendHead, B.trend.map(function (r) { return [r[0], P.n(r[1]), P.n(r[2]), P.n(r[3]), P.inr(r[4])]; }), 1) : el('p', '', 'No activity in this period.')); out.appendChild(rb);
      var db = P.box('Dealer-wise'); db.appendChild(B.dealers.length ? P.table(B.dealerHead, B.dealers.map(function (r) { return [r[0], r[1], r[2], r[3], P.n(r[4]), P.n(r[5]), P.n(r[6]), P.inr(r[7]), P.inr(r[8]), P.n(r[9])]; }), 4) : el('p', '', 'No dealer activity in this period.')); out.appendChild(db);
      out.appendChild(el('p', 'note no-print', 'Periods follow Indian time. Redemptions and gifts are counted on the day they were requested; rejected ones are excluded because their points were refunded. PDF files use plain Latin text, so non-English names may show as "?"; Excel keeps all characters.'));
    };
    go.onclick();
  }
  window.renderReports = renderReports;
  renderReports.build = build; // exposed for testing
})();
