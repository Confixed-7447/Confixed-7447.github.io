(function () {
  function $(id) { return document.getElementById(id); }
  function note(el, msg, type) { el.className = 'note ' + type; el.style.display = 'block'; el.textContent = msg; }
  async function post(path, body) {
    var r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    var d = {};
    try { d = await r.json(); } catch (e) {}
    return { status: r.status, data: d };
  }

  // ---------- Registration ----------
  var reg = $('dRegForm');
  if (reg) reg.onsubmit = async function (e) {
    e.preventDefault();
    var n = $('regNote'), btn = reg.querySelector('button');
    if ($('rpw').value !== $('rpw2').value) return note(n, 'Passwords do not match.', 'err');
    btn.disabled = true; btn.textContent = 'Submitting...';
    try {
      var r = await post('/api/register', {
        name: $('rn').value, phone: $('rp').value, shopName: $('rs').value,
        address: $('ra').value, password: $('rpw').value
      });
      if (r.status === 201) {
        reg.style.display = 'none';
        $('regDone').style.display = 'block';
        $('regId').textContent = r.data.dealerId;
        $('regWa').href = 'https://wa.me/918001513568?text=' + encodeURIComponent(
          'Hello ConFixed, I registered as a dealer. Dealer ID: ' + r.data.dealerId + ', Shop: ' + $('rs').value);
      } else {
        note(n, r.data.error || 'Registration failed.', 'err');
      }
    } catch (err) { note(n, 'Network error. Please try again.', 'err'); }
    btn.disabled = false; btn.textContent = 'Submit Registration';
  };

  // ---------- Login (+ optional OTP) ----------
  var challenge = '';
  var lf = $('dLoginForm');
  if (lf) lf.onsubmit = async function (e) {
    e.preventDefault();
    var n = $('loginNote'), btn = lf.querySelector('button');
    btn.disabled = true;
    try {
      var r = await post('/api/login', { dealerId: $('di').value, password: $('dpw').value });
      if (r.status === 200 && r.data.success) { location.href = 'dealer-dashboard.html'; return; }
      if (r.status === 200 && r.data.otpRequired) {
        challenge = r.data.challengeId;
        lf.style.display = 'none';
        $('dOtpForm').style.display = 'block';
        $('otpHint').textContent = 'We sent a 6-digit OTP to ' + r.data.phoneHint + '.';
        if (r.data.devOtp) note($('otpNote'), 'Test mode OTP: ' + r.data.devOtp, 'ok');
        return;
      }
      note(n, (r.data.error || 'Login failed.') + (r.data.detail ? ' [' + r.data.detail + ']' : ''), r.data.status === 'pending' ? 'ok' : 'err');
    } catch (err) { note(n, 'Network error. Please try again.', 'err'); }
    btn.disabled = false;
  };
  var of = $('dOtpForm');
  if (of) of.onsubmit = async function (e) {
    e.preventDefault();
    var n = $('otpNote'), btn = of.querySelector('button');
    btn.disabled = true;
    try {
      var r = await post('/api/verify-otp', { challengeId: challenge, otp: $('otp').value });
      if (r.status === 200 && r.data.success) { location.href = 'dealer-dashboard.html'; return; }
      note(n, r.data.error || 'OTP verification failed.', 'err');
    } catch (err) { note(n, 'Network error. Please try again.', 'err'); }
    btn.disabled = false;
  };

  // ---------- Dashboard ----------
  var dash = $('dash');
  if (dash) {
    fetch('/api/me', { credentials: 'same-origin' }).then(function (r) {
      if (r.status !== 200) { location.replace('dealer-login.html'); return null; }
      return r.json();
    }).then(function (d) {
      if (!d) return;
      $('checking').style.display = 'none';
      dash.style.display = 'block';
      $('dName').textContent = d.name;
      $('dShop').textContent = d.shopName;
      $('dId').textContent = d.dealerId;
      $('dOrder').href = 'https://wa.me/918001513568?text=' + encodeURIComponent(
        'Hello ConFixed, I want to place an order. Dealer ID: ' + d.dealerId + ', Shop: ' + d.shopName);
    }).catch(function () { location.replace('dealer-login.html'); });
    $('dLogout').onclick = async function () {
      try { await post('/api/logout'); } catch (e) {}
      location.href = 'dealer-login.html';
    };
  }
})();
