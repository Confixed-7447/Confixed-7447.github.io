// Website Content module: Overview, Products (add / edit / photos), Email.
(function () {
  var el = P.el, $ = P.$;

  // ---------- Overview ----------
  async function overview(v) {
    var pr = await P.api('GET', '/api/admin/products'), em = await P.api('GET', '/api/admin/email/log');
    var ps = pr.data.products || [], sent = (em.data.emails || []).filter(function (e) { return e.status === 'sent'; }).length;
    v.appendChild(P.cards([['Products', P.n(ps.length)], ['Shown on website', P.n(ps.filter(function (p) { return p.published; }).length)],
      ['Hidden', P.n(ps.filter(function (p) { return !p.published; }).length)], ['Without photo', P.n(ps.filter(function (p) { return !p.image_id; }).length), true], ['Emails sent (recent)', P.n(sent)]]));
    var b = P.box('Quick actions');
    [['Add a product', '#products'], ['Send an email', '#email']].forEach(function (x) { var a = el('a', 'b', x[0]); a.href = x[1]; a.style.marginRight = '.5rem'; b.appendChild(a); });
    var s = el('a', 'b ghost', 'View website products page'); s.href = '../products.html'; s.target = '_blank'; b.appendChild(s);
    b.appendChild(el('p', 'note', 'Changes you save here appear on the website within about a minute. No GitHub or Cloudflare steps are needed.'));
    v.appendChild(b);
  }

  // ---------- Products ----------
  function products(v) {
    var editing = null, imageId = null, removeImg = false;
    v.insertAdjacentHTML('beforeend', '<div class="bar"><div><button class="b" id="addBtn">&#43; Add Product</button> <button class="b ghost" id="seedBtn">Import current website products</button></div></div>' +
      '<div class="box" id="form" style="display:none"><h2 id="ft">Add Product</h2>' +
      '<label>Product name *</label><input id="fName" placeholder="ConFixed WaterSeal Pro">' +
      '<div class="two"><div><label>Category</label><input id="fCat" list="cats" placeholder="Waterproofing"><datalist id="cats"></datalist></div><div><label>Price (shown on website)</label><input id="fPrice" placeholder="Rs 850 / 20 kg (optional)"></div></div>' +
      '<label>Description</label><textarea id="fDesc" placeholder="What it is and where to use it"></textarea>' +
      '<label>Photo</label><input id="fFile" type="file" accept="image/jpeg,image/png,image/webp"><img id="prev" alt="" style="display:none;max-width:160px;max-height:160px;border-radius:8px;margin:.4rem 0"><div><button class="b ghost" id="rmImg" style="display:none">Remove photo</button></div>' +
      '<div class="two"><div><label>Position on page (smaller = earlier)</label><input id="fOrder" type="number" value="0"></div><div><label>SKU (code, set once)</label><input id="fSku" placeholder="auto from name"></div></div>' +
      '<label><input type="checkbox" id="fPub" checked style="width:auto;margin-right:.5rem">Show on website</label>' +
      '<label><input type="checkbox" id="fAct" style="width:auto;margin-right:.5rem">Enable reward coupons for this product</label>' +
      '<div id="ptsBox" style="display:none"><label>Reward points per coupon</label><input id="fPts" type="number" min="1" placeholder="e.g. 100"></div>' +
      '<div style="margin-top:1rem"><button class="b" id="saveBtn">Save product</button> <button class="b ghost" id="cancelBtn">Cancel</button></div></div>' +
      '<div class="box"><h2>All products <span id="count" style="color:#555;font-weight:400"></span></h2><div id="list"></div></div>');
    function show(p) {
      editing = p || null; imageId = null; removeImg = false; $('form').style.display = 'block'; $('ft').textContent = p ? 'Edit Product' : 'Add Product';
      $('fName').value = p ? p.name : ''; $('fCat').value = p && p.category || ''; $('fPrice').value = p && p.price || ''; $('fDesc').value = p && p.description || '';
      $('fOrder').value = p ? p.sort_order : 0; $('fSku').value = p ? p.sku : ''; $('fSku').disabled = !!p; $('fPub').checked = p ? !!p.published : true; $('fAct').checked = p ? !!p.active : false;
      $('fPts').value = p && p.active ? p.points : ''; $('ptsBox').style.display = $('fAct').checked ? 'block' : 'none'; $('fFile').value = '';
      var pv = $('prev'); if (p && p.image_id) { pv.src = '/api/image?id=' + p.image_id; pv.style.display = 'block'; $('rmImg').style.display = 'inline-block'; } else { pv.style.display = 'none'; $('rmImg').style.display = 'none'; }
      $('form').scrollIntoView({ behavior: 'smooth' });
    }
    function shrink(file) { // resize in the browser (max 900px, JPEG) so uploads stay small
      return new Promise(function (res, rej) {
        var img = new Image(), u = URL.createObjectURL(file);
        img.onload = function () {
          var s = Math.min(1, 900 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
          var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
          var q = .85, d = c.toDataURL('image/jpeg', q); while (d.length > 520000 && q > .4) { q -= .1; d = c.toDataURL('image/jpeg', q); } res(d);
        };
        img.onerror = function () { rej(new Error('bad image')); }; img.src = u;
      });
    }
    $('fFile').onchange = async function () {
      var f = this.files[0]; if (!f) return;
      try {
        var d = await shrink(f), r = await P.api('POST', '/api/admin/upload-image', { dataUrl: d });
        if (!r.ok) return P.say(r.data.error || 'Upload failed', false);
        imageId = r.data.id; removeImg = false; $('prev').src = d; $('prev').style.display = 'block'; $('rmImg').style.display = 'inline-block'; P.say('Photo ready. Click Save product.', true);
      } catch (e) { P.say('Could not read that image.', false); }
    };
    $('rmImg').onclick = function () { imageId = null; removeImg = true; $('prev').style.display = 'none'; $('fFile').value = ''; this.style.display = 'none'; };
    $('fAct').onchange = function () { $('ptsBox').style.display = this.checked ? 'block' : 'none'; };
    $('addBtn').onclick = function () { show(null); }; $('cancelBtn').onclick = function () { $('form').style.display = 'none'; };
    $('saveBtn').onclick = async function () {
      var b = { name: $('fName').value, sku: editing ? editing.sku : $('fSku').value, category: $('fCat').value, price: $('fPrice').value, description: $('fDesc').value,
        sortOrder: Number($('fOrder').value) || 0, published: $('fPub').checked, active: $('fAct').checked, points: Number($('fPts').value), imageId: imageId, removeImage: removeImg };
      var r = await P.api('POST', '/api/admin/products', b);
      if (r.ok) { P.say('Saved. The website updates within a minute.', true); $('form').style.display = 'none'; load(); } else P.say(r.data.error || 'Save failed', false);
    };
    $('seedBtn').onclick = async function () {
      if (!confirm('Add the 18 products currently on your website to this list? Existing ones are not duplicated.')) return;
      var r = await P.api('POST', '/api/admin/products/seed', {}); r.ok ? (P.say(r.data.added + ' products imported.', true), load()) : P.say(r.data.error || 'Failed', false);
    };
    async function load() {
      var r = await P.api('GET', '/api/admin/products'), all = r.data.products || [], l = $('list'); l.innerHTML = ''; $('count').textContent = '(' + all.length + ')';
      var dl = $('cats'); dl.innerHTML = ''; all.map(function (p) { return p.category; }).filter(function (c, i, a) { return c && a.indexOf(c) === i; }).forEach(function (c) { var o = el('option'); o.value = c; dl.appendChild(o); });
      if (!all.length) l.appendChild(el('p', '', 'No products yet. Click "Add Product", or import your current website products.'));
      all.forEach(function (p) {
        var row = el('div', 'row'), left = el('div'); left.style.display = 'flex'; left.style.gap = '.8rem'; left.style.alignItems = 'center';
        var im = p.image_id ? el('img') : el('div', 'tag', 'No photo'); if (p.image_id) im.src = '/api/image?id=' + p.image_id; im.style.cssText = 'width:60px;height:60px;object-fit:cover;border-radius:8px;flex:none'; left.appendChild(im);
        var i = el('div'); i.appendChild(el('b', '', p.name)); i.appendChild(el('small', '', [p.category, p.price].filter(Boolean).join(' \u00B7 ') || p.sku));
        var t = el('small'); t.appendChild(el('span', 'tag' + (p.published ? ' on' : ''), p.published ? 'On website' : 'Hidden')); t.appendChild(el('span', 'tag' + (p.active ? ' on' : ''), p.active ? 'Coupons ' + p.points + ' pts' : 'No coupons')); i.appendChild(t);
        left.appendChild(i); row.appendChild(left);
        var a = el('div', 'acts'), e = el('button', 'b dark sm', 'Edit'); e.onclick = function () { show(p); }; a.appendChild(e);
        var d = el('button', 'b bad sm', 'Delete'); d.onclick = async function () { if (!confirm('Delete "' + p.name + '"?')) return; var r = await P.api('POST', '/api/admin/products', { action: 'delete', sku: p.sku }); r.ok ? (P.say('Deleted.', true), load()) : P.say(r.data.error || 'Failed', false); }; a.appendChild(d);
        row.appendChild(a); l.appendChild(row);
      });
    }
    load();
  }

  // ---------- Email ----------
  async function email(v) {
    var ping = await fetch('/api/ping').then(function (r) { return r.json(); }).catch(function () { return {}; });
    if (!ping.email) { var w = el('div', 'warnbox'); w.innerHTML = '<b>Email is not set up yet.</b> Create a free account at resend.com, verify your domain, then add two secrets in Cloudflare (Pages &rarr; Settings &rarr; Variables and secrets): <code>EMAIL_API_KEY</code> and <code>EMAIL_FROM</code> (for example <code>ConFixed &lt;info@yourdomain.com&gt;</code>). Redeploy once after adding them.'; v.appendChild(w); }
    var b = P.box('Compose email');
    b.insertAdjacentHTML('beforeend', '<label>To (up to 50, separated by comma or new line)</label><textarea id="eTo" style="min-height:60px" placeholder="dealer@example.com, customer@example.com"></textarea>' +
      '<label>Subject</label><input id="eSub"><label>Reply-to (optional)</label><input id="eRep" type="email" placeholder="support@confixed.com">' +
      '<label>Message</label><textarea id="eMsg" style="min-height:160px" placeholder="Write your message. Leave a blank line between paragraphs."></textarea>' +
      '<p class="note">Emails are sent in the ConFixed template with your brand header and footer.</p><button class="b" id="eSend">Send email</button>');
    v.appendChild(b);
    var h = P.box('Recent emails'); v.appendChild(h); var hl = el('div'); h.appendChild(hl);
    async function hist() {
      var r = await P.api('GET', '/api/admin/email/log'), a = r.data.emails || []; hl.innerHTML = '';
      if (!a.length) return hl.appendChild(el('p', '', 'No emails sent yet.'));
      hl.appendChild(P.table(['When', 'Subject', 'To', 'Status'], a.map(function (x) { return [P.date(x.created_at), x.subject, x.recipients.length > 40 ? x.recipients.slice(0, 40) + '\u2026' : x.recipients, x.status === 'sent' ? 'Sent' : 'Failed: ' + x.detail]; })));
    }
    $('eSend').onclick = async function () {
      var btn = this; btn.disabled = true;
      var r = await P.api('POST', '/api/admin/email/send', { to: $('eTo').value, subject: $('eSub').value, message: $('eMsg').value, replyTo: $('eRep').value });
      btn.disabled = false;
      if (r.ok) { P.say('Email sent to ' + r.data.sent + ' recipient(s).', true); $('eMsg').value = ''; $('eSub').value = ''; hist(); } else P.say(r.data.error || 'Could not send', false);
    };
    hist();
  }

  P.init({ key: 'cf_cms', title: 'Website Content', verify: '/api/admin/products',
    tabs: [{ id: 'overview', label: 'Overview', render: overview }, { id: 'products', label: 'Products', render: products }, { id: 'email', label: 'Email', render: email }] });
})();
