(function () {
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  fetch('/api/footer', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    var f = d && d.footer, el = document.querySelector('footer'); if (!f || !el) return;
    var a = document.querySelector('header a'); if (a && f.headerRest) {
      a.innerHTML = '<span style="display:inline-block"><span style="display:inline-block;background:#009999;color:#fff;font:bold 1.7rem Georgia,serif;padding:2px 8px;margin-right:3px;letter-spacing:.5px">' + esc(f.headerTeal) + '</span><span style="font:bold 1.7rem Georgia,serif;color:#111;letter-spacing:.5px">' + esc(f.headerRest) + '</span>' +
        (f.headerTagline ? '<div style="font:800 .62rem Segoe UI,Arial,sans-serif;letter-spacing:1.4px;color:#111;margin-top:4px">' + esc(f.headerTagline) + '</div>' : '') + '</span>';
    }
    var social = [];
    if (f.facebook) social.push('<a href="' + esc(f.facebook) + '" target="_blank" rel="noopener">Facebook</a>');
    if (f.instagram) social.push('<a href="' + esc(f.instagram) + '" target="_blank" rel="noopener">Instagram</a>');
    if (f.youtube) social.push('<a href="' + esc(f.youtube) + '" target="_blank" rel="noopener">YouTube</a>');
    el.innerHTML = '<div class="foot">' +
      '<div><h4>' + esc(f.brand) + '</h4><p>' + esc(f.tagline) + '</p>' + (f.address ? '<p>' + esc(f.address).replace(/\n/g, '<br>') + '</p>' : '') + (f.extraLine ? '<p>' + esc(f.extraLine) + '</p>' : '') + '</div>' +
      '<div><h4>Pages</h4><a href="index.html">Home</a><a href="products.html">Products</a><a href="about.html">About Us</a><a href="contact.html">Contact</a><a href="careers.html">Careers</a><a href="employee-login.html">Employee Login</a><a href="dealer-login.html">Dealer Login</a></div>' +
      '<div><h4>Contact</h4>' + (f.email ? '<a href="mailto:' + esc(f.email) + '">' + esc(f.email) + '</a>' : '') + (f.phone ? '<a href="tel:' + esc(f.phone.replace(/\s/g, '')) + '">' + esc(f.phone) + '</a>' : '') + (f.whatsapp ? '<a href="https://wa.me/' + esc(f.whatsapp) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') + (social.length ? '<h4 style="margin-top:14px">Follow us</h4>' + social.join('') : '') + '</div>' +
      '</div><div class="copy">&copy; ' + new Date().getFullYear() + ' <strong>' + esc(f.copyrightName) + '</strong>. All rights reserved.</div>';
  }).catch(function () {});
})();
