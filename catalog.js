// Loads the product list managed from the admin dashboard.
// If nothing is published yet (or the server is unreachable), the built-in list from script.js stays as it is.
window.addEventListener('load', function () {
  var grid = document.getElementById('prodGrid'), fil = document.getElementById('filters');
  if (!grid || !fil) return;
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x !== undefined) e.textContent = x; return e; }
  fetch('/api/catalog').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    if (!d || !d.products || !d.products.length) return;
    var P = d.products, cats = ['All'];
    P.forEach(function (p) { var c = p.category || 'Other'; if (cats.indexOf(c) < 0) cats.push(c); });
    function render(c) {
      grid.innerHTML = '';
      P.forEach(function (p) {
        var cat = p.category || 'Other';
        if (c !== 'All' && cat !== c) return;
        var card = el('div', 'card');
        var frame = el('div', 'pimg-wrap');
        if (p.image) { var im = el('img', 'pimg'); im.src = p.image; im.alt = p.name; im.loading = 'lazy'; im.decoding = 'async'; im.style.objectFit = 'cover'; im.style.width = '100%'; im.style.height = '100%'; frame.appendChild(im); }
        else frame.appendChild(el('span', 'ph', 'ConFixed'));
        card.appendChild(frame);
        card.appendChild(el('span', 'tag', cat));
        card.appendChild(el('h3', '', p.name));
        if (p.description) card.appendChild(el('p', 'pdesc', p.description));
        if (p.price) card.appendChild(el('p', 'pprice', p.price));
        var a = el('a', 'enq', 'Enquire on WhatsApp \u2192'); a.target = '_blank'; a.rel = 'noopener';
        a.href = 'https://wa.me/918001513568?text=' + encodeURIComponent('Hello ConFixed, I want to enquire about ' + p.name);
        card.appendChild(a); grid.appendChild(card);
      });
      Array.prototype.forEach.call(fil.children, function (b) { b.classList.toggle('on', b.textContent === c); });
    }
    fil.innerHTML = '';
    cats.forEach(function (c) { var b = el('button', '', c); b.onclick = function () { render(c); }; fil.appendChild(b); });
    render('All');
  }).catch(function () {});
});
