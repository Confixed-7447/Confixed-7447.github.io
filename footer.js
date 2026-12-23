(function () {
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  fetch('/api/footer', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    var f = d && d.footer, el = document.querySelector('footer'); if (!f || !el) return;
    var social = [];
    if (f.facebook) social.push('<a href="' + esc(f.facebook) + '" target="_blank" rel="noopener">Facebook</a>');
    if (f.instagram) social.push('<a href="' + esc(f.instagram) + '" target="_blank" rel="noopener">Instagram</a>');
    if (f.youtube) social.push('<a href="' + esc(f.youtube) + '" target="_blank" rel="noopener">YouTube</a>');
    el.innerHTML = '<div class="foot">' +
      '<div><h4>' + esc(f.brand) + '</h4><p>' + esc(f.tagline) + '</p>' + (f.offices && f.offices.length ? f.offices.map(function (o) { return '<div class="office">' + (o.label ? '<b>' + esc(o.label) + '</b>' : '') + (o.address ? '<br>' + esc(o.address).replace(/\n/g, '<br>') : '') + '</div>'; }).join('') : '') + (f.extraLine ? '<p>' + esc(f.extraLine) + '</p>' : '') + '</div>' +
      '<div><h4>Pages</h4><a href="index.html">Home</a><a href="products.html">Products</a><a href="about.html">About Us</a><a href="contact.html">Contact</a><a href="careers.html">Careers</a><a href="employee-login.html">Employee Login</a><a href="dealer-login.html">Dealer Login</a></div>' +
      '<div><h4>Contact</h4>' + (f.email ? '<a href="mailto:' + esc(f.email) + '">' + esc(f.email) + '</a>' : '') + (f.phone ? '<a href="tel:' + esc(f.phone.replace(/\s/g, '')) + '">' + esc(f.phone) + '</a>' : '') + (f.whatsapp ? '<a href="https://wa.me/' + esc(f.whatsapp) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') + (social.length ? '<h4 style="margin-top:14px">Follow us</h4>' + social.join('') : '') + '</div>' +
      '</div><div class="copy">&copy; ' + new Date().getFullYear() + ' <strong>' + esc(f.copyrightName) + '</strong>. All rights reserved.</div>';
  }).catch(function () {});
})();
