(function () {
  'use strict';

  var HASH_KEY = 'd=';
  var MAX_LINKS = 20;

  // Encode text as UTF-8 so labels with emoji/accents survive the QR code.
  qrcode.stringToBytes = function (s) {
    return Array.from(new TextEncoder().encode(s));
  };

  // ---- Payload encoding (links are stored in the URL hash, no server needed) ----

  function toBase64Url(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    bytes.forEach(function (b) { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(b64) {
    var bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
    var bytes = Uint8Array.from(bin, function (c) { return c.charCodeAt(0); });
    return new TextDecoder().decode(bytes);
  }

  function encodeData(data) {
    return toBase64Url(JSON.stringify({ t: data.title, l: data.links.map(function (l) { return [l.label, l.url]; }) }));
  }

  function decodeData(encoded) {
    // Codes made while pictures were supported carry a trailing "&p=..." part. Ignore it.
    var cut = encoded.indexOf('&p=');
    if (cut !== -1) encoded = encoded.slice(0, cut);
    var raw = JSON.parse(fromBase64Url(encoded));
    if (!raw || !Array.isArray(raw.l)) throw new Error('Invalid data');
    return {
      title: typeof raw.t === 'string' ? raw.t : '',
      links: raw.l
        .filter(function (l) { return Array.isArray(l) && isSafeUrl(l[1]); })
        .map(function (l) { return { label: String(l[0] || ''), url: String(l[1]) }; })
    };
  }

  // ---- URL helpers ----

  function normalizeUrl(value) {
    var v = value.trim();
    if (!v) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = 'https://' + v;
    return v;
  }

  // Only allow schemes that are safe to render as links on the landing page.
  function isSafeUrl(value) {
    try {
      var u = new URL(value);
      return ['http:', 'https:', 'mailto:', 'tel:', 'sms:'].indexOf(u.protocol) !== -1;
    } catch (e) {
      return false;
    }
  }

  function displayLabel(link) {
    if (link.label) return link.label;
    try {
      var u = new URL(link.url);
      return u.protocol.indexOf('http') === 0 ? u.host + u.pathname.replace(/\/$/, '') : link.url;
    } catch (e) {
      return link.url;
    }
  }

  function appBaseUrl() {
    return location.href.split('#')[0].split('?')[0];
  }

  // ---- Backend (Supabase) ----
  // With config.js filled in, accounts and saved codes live on the server.
  // Without it, the app falls back to browser-only accounts (below).

  var CFG = window.QRL_CONFIG || {};
  var sb = null;
  try {
    if (CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase) {
      sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' }
      });
    }
  } catch (e) { sb = null; }

  function friendlyError(err) {
    var m = (err && err.message) || '';
    if (/invalid login/i.test(m)) return 'Incorrect email or password.';
    if (/already registered|already been registered/i.test(m)) return 'An account with this email already exists. Try signing in.';
    if (/email not confirmed/i.test(m)) return 'Confirm your email first: check your inbox for the link we sent.';
    if (/rate limit|too many/i.test(m)) return 'Too many attempts. Please wait a minute and try again.';
    if (/password/i.test(m)) return m;
    if (/network|fetch/i.test(m)) return 'Could not reach the server. Check your connection and try again.';
    return 'Something went wrong. Please try again.';
  }

  // Resolves to { email, name } for the signed-in person, or null.
  function currentUser() {
    if (sb) {
      return sb.auth.getSession().then(function (r) {
        var u = r && r.data && r.data.session && r.data.session.user;
        if (!u) return null;
        var meta = u.user_metadata || {};
        return { email: u.email, name: meta.name || u.email };
      }, function () { return null; });
    }
    var s = getSession();
    return Promise.resolve(s ? { email: s.email, name: loadUsers()[s.email].name || s.email } : null);
  }

  // ---- Accounts (local fallback: browser-only, used when no backend is configured) ----

  var USERS_KEY = 'qrl.users';
  var SESSION_KEY = 'qrl.session';
  var memoryStore = {};

  function storeGet(key) {
    try { var v = localStorage.getItem(key); if (v !== null) return v; } catch (e) { /* blocked */ }
    return memoryStore.hasOwnProperty(key) ? memoryStore[key] : null;
  }
  function storeSet(key, value) {
    memoryStore[key] = value;
    try { localStorage.setItem(key, value); } catch (e) { /* blocked: memory only */ }
  }
  function storeRemove(key) {
    delete memoryStore[key];
    try { localStorage.removeItem(key); } catch (e) { /* blocked */ }
  }

  function loadUsers() {
    try { var u = JSON.parse(storeGet(USERS_KEY) || '{}'); return u && typeof u === 'object' ? u : {}; }
    catch (e) { return {}; }
  }
  function getSession() {
    try {
      var s = JSON.parse(storeGet(SESSION_KEY) || 'null');
      if (s && typeof s.email === 'string' && loadUsers()[s.email]) return s;
    } catch (e) { /* ignore */ }
    return null;
  }

  function bytesToB64(buf) {
    var bin = '';
    new Uint8Array(buf).forEach(function (b) { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  // PBKDF2-SHA256 with a per-account random salt.
  function hashPassword(password, saltB64) {
    if (!window.crypto || !crypto.subtle) return Promise.reject(new Error('unsupported'));
    var salt = saltB64
      ? Uint8Array.from(atob(saltB64), function (c) { return c.charCodeAt(0); })
      : crypto.getRandomValues(new Uint8Array(16));
    return crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
      .then(function (key) {
        return crypto.subtle.deriveBits({ name: 'PBKDF2', salt: salt, iterations: 150000, hash: 'SHA-256' }, key, 256);
      })
      .then(function (bits) { return { salt: bytesToB64(salt), hash: bytesToB64(bits) }; });
  }

  function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }

  // Shows an error above the form and flags (and focuses) the field it is about.
  function authError(form, msg, field) {
    var el = form.querySelector('.error');
    el.textContent = msg || '';
    el.classList.remove('ok');
    el.hidden = !msg;
    Array.prototype.forEach.call(form.querySelectorAll('input'), function (i) { i.removeAttribute('aria-invalid'); });
    if (msg && field && form.elements[field]) {
      form.elements[field].setAttribute('aria-invalid', 'true');
      form.elements[field].focus();
    }
  }
  function setBusy(form, busy) {
    var btn = form.querySelector('button[type="submit"]');
    btn.disabled = busy;
  }

  function signUp(form) {
    var name = form.name.value.trim();
    var email = form.email.value.trim().toLowerCase();
    var pw = form.password.value;
    if (!name) return authError(form, 'Enter your name.', 'name');
    if (!isEmail(email)) return authError(form, 'Enter a valid email address.', 'email');
    if (pw.length < 8) return authError(form, 'Password must be at least 8 characters.', 'password');
    if (pw !== form.confirm.value) return authError(form, 'Passwords do not match.', 'confirm');
    if (sb) {
      authError(form, '');
      setBusy(form, true);
      sb.auth.signUp({
        email: email, password: pw,
        options: { data: { name: name }, emailRedirectTo: appBaseUrl() + '#signin' }
      }).then(function (r) {
        if (r.error) return authError(form, friendlyError(r.error), /password/i.test(r.error.message) ? 'password' : 'email');
        if (r.data && r.data.session) { form.reset(); return enterApp(); }
        // Email confirmation is on: the account exists once the link is clicked.
        form.reset();
        var el = form.querySelector('.error');
        el.textContent = 'Almost there! We sent a confirmation link to ' + email + '. Open it, then sign in.';
        el.classList.add('ok'); el.hidden = false;
      }, function (e) { authError(form, friendlyError(e)); }).then(function () { setBusy(form, false); });
      return;
    }
    var users = loadUsers();
    if (users[email]) return authError(form, 'An account with this email already exists. Try signing in.', 'email');
    authError(form, '');
    setBusy(form, true);
    hashPassword(pw).then(function (h) {
      users = loadUsers();
      users[email] = { name: name, salt: h.salt, hash: h.hash, created: Date.now() };
      storeSet(USERS_KEY, JSON.stringify(users));
      storeSet(SESSION_KEY, JSON.stringify({ email: email }));
      form.reset();
      enterApp();
    }, function () {
      authError(form, 'This browser cannot create accounts here (secure context required).');
    }).then(function () { setBusy(form, false); });
  }

  function signIn(form) {
    var email = form.email.value.trim().toLowerCase();
    var pw = form.password.value;
    if (!email || !pw) return authError(form, 'Enter your email and password.', form.email.value.trim() ? 'password' : 'email');
    authError(form, '');
    setBusy(form, true);
    if (sb) {
      sb.auth.signInWithPassword({ email: email, password: pw }).then(function (r) {
        if (r.error) return authError(form, friendlyError(r.error), 'password');
        form.reset();
        enterApp();
      }, function (e) { authError(form, friendlyError(e)); }).then(function () { setBusy(form, false); });
      return;
    }
    var user = loadUsers()[email];
    // Hash even for unknown emails so timing doesn't reveal which accounts exist.
    hashPassword(pw, user ? user.salt : null).then(function (h) {
      if (!user || h.hash !== user.hash) return authError(form, 'Incorrect email or password.', 'password');
      storeSet(SESSION_KEY, JSON.stringify({ email: email }));
      form.reset();
      enterApp();
    }, function () {
      authError(form, 'This browser cannot sign in here (secure context required).');
    }).then(function () { setBusy(form, false); });
  }

  // Auth panels: signin, signup, forgot (ask for a reset link), reset (choose a new password).
  var AUTH_VIEWS = ['signin', 'signup', 'forgot', 'sent', 'reset'];
  // Left pane copy for each auth screen (matches the design boards).
  var PITCH = {
    signin: ['Sign in', 'Welcome<br><span class="ml-line">back.</span>', 'Your links, your codes, one place to pick up where you left off.'],
    signup: ['Create account', 'Make a code<br><span class="ml-line">in a minute.</span>', 'Create a free account, add your links and download your QR code.'],
    forgot: ['Forgot password', 'Forgot?<br><span class="ml-line">No problem.</span>', 'We will email you a link to choose a new password.'],
    sent:   ['Check your email', 'Link on<br><span class="ml-line">its way.</span>', 'Open the link in your email to set a new password.'],
    reset:  ['New password', 'A fresh<br><span class="ml-line">start.</span>', 'Pick a password you have not used before.']
  };
  function setPitch(view) {
    var c = PITCH[view] || PITCH.signin;
    var el = document.getElementById(view === 'signup' ? 'pitch-signup' : 'pitch-signin');
    document.getElementById('pitch-lab').textContent = c[0];
    el.querySelector('h1').innerHTML = c[1];
    el.querySelector('p').textContent = c[2];
  }
  function selectTab(which) {
    if (AUTH_VIEWS.indexOf(which) < 0) which = 'signin';
    if ((which === 'forgot' || which === 'reset') && !sb) which = 'signin';
    var pitch = (which === 'signup') ? 'signup' : 'signin';
    var tabbed = which === 'signin' || which === 'signup';
    document.querySelector('.tabs').hidden = !tabbed;
    AUTH_VIEWS.forEach(function (v) {
      document.getElementById('form-' + v).hidden = v !== which;
      if (v === 'signin' || v === 'signup') {
        var tab = document.getElementById('tab-' + v);
        tab.setAttribute('aria-selected', String(v === which));
        tab.tabIndex = v === which ? 0 : -1;
        document.getElementById('pitch-' + v).hidden = v !== pitch;
      }
    });
    setPitch(which);
    if (which === 'signup') animateSteps();
    var first = document.querySelector('#form-' + which + ' input');
    if (first && !tabbed) first.focus();
  }

  var lastResetEmail = '';

  function forgotSubmit(form) {
    var email = form.email.value.trim().toLowerCase();
    if (!isEmail(email)) return authError(form, 'Enter a valid email address.', 'email');
    authError(form, '');
    setBusy(form, true);
    sb.auth.resetPasswordForEmail(email, { redirectTo: appBaseUrl() + '#reset' }).then(function (r) {
      if (r.error && /rate limit|too many/i.test(r.error.message)) return authError(form, friendlyError(r.error));
      // Same screen whether or not the account exists, so emails cannot be probed.
      lastResetEmail = email;
      document.getElementById('sent-email').textContent = email;
      var sentForm = document.getElementById('form-sent');
      authError(sentForm, '');
      selectTab('sent');
      if (window.QRLMotion) QRLMotion.swap(document.getElementById('pitch-signin'));
    }, function (e) { authError(form, friendlyError(e)); }).then(function () { setBusy(form, false); });
  }

  function resetSubmit(form) {
    var pw = form.password.value;
    if (pw.length < 8) return authError(form, 'Password must be at least 8 characters.', 'password');
    if (pw !== form.confirm.value) return authError(form, 'Passwords do not match.', 'confirm');
    authError(form, '');
    setBusy(form, true);
    sb.auth.updateUser({ password: pw }).then(function (r) {
      if (r.error) return authError(form, friendlyError(r.error), 'password');
      form.reset();
      history.replaceState(null, '', location.pathname + location.search);
      enterApp();
    }, function (e) { authError(form, friendlyError(e)); }).then(function () { setBusy(form, false); });
  }

  // Slide-left-in, character by character, for the sign up steps.
  var stepsSplit = false;
  function animateSteps() {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var n = 0;
    Array.prototype.forEach.call(document.querySelectorAll('#pitch-signup .step-text'), function (el) {
      if (!stepsSplit) {
        var text = el.textContent;
        el.setAttribute('aria-label', text);
        el.textContent = '';
        text.split('').forEach(function (c) {
          var sp = document.createElement('span');
          sp.className = 'ch';
          sp.setAttribute('aria-hidden', 'true');
          sp.textContent = c === ' ' ? '\u00a0' : c;
          el.appendChild(sp);
        });
      }
      if (reduce) return;
      Array.prototype.forEach.call(el.children, function (sp, i) {
        sp.style.animation = 'none';
        void sp.offsetWidth;
        sp.style.animation = '';
        sp.style.animationDelay = ((n + i) * 0.03) + 's';
      });
      n += el.children.length;
    });
    stepsSplit = true;
  }

  // ---- Theme (bright / dark) ----

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', theme === 'light' ? '#F5F5F5' : '#1A1A1A');
    var light = theme === 'light';
    Array.prototype.forEach.call(document.querySelectorAll('.theme-toggle'), function (b) {
      b.setAttribute('aria-pressed', String(light));
      var label = light ? 'Switch to dark mode' : 'Switch to light mode';
      b.setAttribute('aria-label', label);
      b.title = label;
    });
  }
  var themeReady = false;
  function initTheme() {
    if (themeReady) return;
    themeReady = true;
    applyTheme(currentTheme());
    Array.prototype.forEach.call(document.querySelectorAll('.theme-toggle'), function (b) {
      b.addEventListener('click', function () {
        var next = currentTheme() === 'light' ? 'dark' : 'light';
        applyTheme(next);
        storeSet('qrl.theme', next);
      });
    });
  }

  var authReady = false;
  function initAuth() {
    if (authReady) return;
    authReady = true;
    ['signin', 'signup'].forEach(function (name, i) {
      var tab = document.getElementById('tab-' + name);
      tab.addEventListener('click', function () { selectTab(name); if (window.QRLMotion) QRLMotion.swap(document.getElementById('pitch-' + name)); });
      tab.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          var other = i === 0 ? 'signup' : 'signin';
          selectTab(other);
          document.getElementById('tab-' + other).focus();
        }
      });
    });
    document.getElementById('form-signin').addEventListener('submit', function (e) { e.preventDefault(); signIn(e.target); });
    document.getElementById('form-signup').addEventListener('submit', function (e) { e.preventDefault(); signUp(e.target); });
    document.getElementById('form-forgot').addEventListener('submit', function (e) { e.preventDefault(); if (sb) forgotSubmit(e.target); });
    document.getElementById('form-sent').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!sb || !lastResetEmail) return;
      var f = e.target; authError(f, ''); setBusy(f, true);
      sb.auth.resetPasswordForEmail(lastResetEmail, { redirectTo: appBaseUrl() + '#reset' }).then(function (r) {
        if (r.error) authError(f, friendlyError(r.error));
      }, function (er) { authError(f, friendlyError(er)); }).then(function () { setBusy(f, false); });
    });
    document.getElementById('sent-other').addEventListener('click', function () { swapTo('forgot'); });
    document.getElementById('form-reset').addEventListener('submit', function (e) { e.preventDefault(); if (sb) resetSubmit(e.target); });
    if (sb) {
      document.getElementById('forgot-row').hidden = false;
      document.getElementById('auth-note').textContent = 'Pages opened from a scanned QR code never need an account.';
    }
    var swapTo = function (v) { selectTab(v); if (window.QRLMotion) QRLMotion.swap(document.getElementById('pitch-signin')); };
    document.getElementById('to-forgot').addEventListener('click', function () { swapTo('forgot'); });
    Array.prototype.forEach.call(document.querySelectorAll('.back-signin'), function (b) { b.addEventListener('click', function () { swapTo('signin'); }); });
    Array.prototype.forEach.call(document.querySelectorAll('.pw-toggle'), function (btn) {
      btn.addEventListener('click', function () {
        var input = btn.parentNode.querySelector('input');
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.classList.toggle('shown', show);
        btn.setAttribute('aria-pressed', String(show));
        btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      });
    });
    initTheme();
    document.getElementById('sign-out').addEventListener('click', function () {
      var done = function () { if (location.hash === '#home') location.reload(); else location.hash = '#home'; };
      storeRemove(SESSION_KEY);
      if (sb) sb.auth.signOut().then(done, done); else done();
    });
  }

  // The marketing page shown to signed-out visitors.
  // Decorative sample codes on the home and sign in screens.
  var demoDone = false;
  function renderDemoQrs() {
    if (demoDone) return;
    demoDone = true;
    var demo = { title: "Joshua's links", links: [
      { label: 'Portfolio', url: 'https://example.com/portfolio' },
      { label: 'GitHub', url: 'https://github.com/example' },
      { label: 'Email me', url: 'mailto:hello@example.com' },
      { label: 'WhatsApp', url: 'https://wa.me/0000000000' }
    ] };
    var text = appBaseUrl() + '#' + HASH_KEY + encodeData(demo);
    ['home-qr', 'home-qr-mini', 'auth-qr'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      try { el.innerHTML = makeQr(text).createSvgTag({ cellSize: 8, margin: 0, scalable: true }); } catch (e) { /* decorative only */ }
    });
  }

  var homeReady = false;
  function initHome() {
    if (homeReady) return;
    homeReady = true;
    initTheme();
    renderDemoQrs();
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    Array.prototype.forEach.call(document.querySelectorAll('[data-scroll]'), function (a) {
      a.addEventListener('click', function (e) {
        var t = document.getElementById(a.getAttribute('data-scroll'));
        if (!t) return;
        e.preventDefault();
        if (window.QRLMotion) QRLMotion.scrollTo(t); else t.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-home]'), function (a) {
      a.addEventListener('click', function (e) {
        if (!document.getElementById('home').hidden) { e.preventDefault(); window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); }
      });
    });
  }

  function showHome() {
    initHome();
    document.getElementById('auth').hidden = true;
    document.getElementById('builder').hidden = true;
    document.getElementById('landing').hidden = true;
    document.getElementById('home').hidden = false;
    document.title = 'QR Code Linker: one QR code for every link';
    window.scrollTo(0, 0);
    if (window.QRLMotion) QRLMotion.home();
  }

  function showAuth(tab) {
    initAuth();
    document.getElementById('home').hidden = true;
    document.getElementById('builder').hidden = true;
    document.getElementById('landing').hidden = true;
    document.getElementById('auth').hidden = false;
    document.title = 'Sign in · QR Code Linker';
    renderDemoQrs();
    selectTab(tab);
    window.scrollTo(0, 0);
    if (window.QRLMotion) QRLMotion.auth();
  }

  // Shows the editor when signed in, otherwise the sign in / sign up screen.
  function enterApp() {
    initAuth();
    currentUser().then(function (user) {
      if (!user) return showAuth();
      document.getElementById('auth').hidden = true;
      document.getElementById('user-name').textContent = user.name;
      showBuilder();
      if (sb) loadSaved();
      if (window.QRLMotion) QRLMotion.builder();
      document.title = 'QR Code Linker';
      window.scrollTo(0, 0);
    });
  }

  // ---- Landing view ----

  function showLanding(data) {
    initTheme();
    var title = data.title || 'Links';
    document.title = title;
    document.getElementById('landing-title').textContent = title;
    var list = document.getElementById('landing-links');
    list.textContent = '';
    data.links.forEach(function (link) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.href = link.url;
      a.rel = 'noopener noreferrer';
      var text = document.createElement('span');
      text.className = 'link-text';
      var name = document.createElement('span');
      name.className = 'link-name';
      name.textContent = displayLabel(link);
      var sub = document.createElement('span');
      sub.className = 'link-sub';
      sub.textContent = link.url.replace(/^(https?:\/\/|mailto:)/i, '').replace(/\/$/, '');
      text.appendChild(name);
      text.appendChild(sub);
      var badge = document.createElement('span');
      badge.className = 'arrow';
      badge.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12L12 4M5.5 4H12v6.5"/></svg>';
      a.appendChild(text);
      a.appendChild(badge);
      li.appendChild(a);
      list.appendChild(li);
    });
    document.getElementById('builder').hidden = true;
    document.getElementById('auth').hidden = true;
    document.getElementById('landing').hidden = false;
    if (window.QRLMotion) QRLMotion.landing();
  }

  // ---- Builder view ----

  var els = {};
  var current = { svg: '', target: '', filename: 'qr-code' };
  var renderTimer = null;

  function addRow(label, url) {
    if (els.links.children.length >= MAX_LINKS) return;
    var row = document.getElementById('link-row').content.firstElementChild.cloneNode(true);
    row.querySelector('.label').value = label || '';
    row.querySelector('.url').value = url || '';
    row.querySelector('.remove').addEventListener('click', function () {
      row.remove();
      if (!els.links.children.length) addRow();
      scheduleRender();
    });
    els.links.appendChild(row);
    els.addLink.disabled = els.links.children.length >= MAX_LINKS;
    return row;
  }

  function collectLinks() {
    var links = [];
    var invalid = 0;
    Array.prototype.forEach.call(els.links.children, function (row) {
      var urlInput = row.querySelector('.url');
      var url = normalizeUrl(urlInput.value);
      var ok = !url || isSafeUrl(url);
      urlInput.classList.toggle('invalid', !ok);
      if (!url) return;
      if (!ok) { invalid++; return; }
      links.push({ label: row.querySelector('.label').value.trim(), url: url });
    });
    return { links: links, invalid: invalid };
  }

  function buildTarget(data, mode) {
    if (mode === 'text') {
      var lines = data.title ? [data.title] : [];
      data.links.forEach(function (l) {
        lines.push(l.label ? l.label + ': ' + l.url : l.url);
      });
      return lines.join('\n');
    }
    return appBaseUrl() + '#' + HASH_KEY + encodeData(data);
  }

  function makeQr(text) {
    var qr = qrcode(0, 'M');
    qr.addData(text, 'Byte');
    qr.make();
    return qr;
  }

  function setError(msg) {
    els.error.textContent = msg || '';
    els.error.hidden = !msg;
  }

  function render() {
    var collected = collectLinks();
    var data = { title: els.title.value.trim(), links: collected.links };
    var mode = document.querySelector('input[name="mode"]:checked').value;

    if (collected.invalid) {
      setError('Some links are not valid. Use http(s), mailto:, tel: or sms: links.');
    } else {
      setError('');
    }

    if (!data.links.length) {
      els.result.hidden = true;
      return;
    }

    var target = buildTarget(data, mode);
    var qr;
    try {
      qr = makeQr(target);
    } catch (e) {
      els.result.hidden = true;
      setError('Too much data for one QR code. Remove some links or shorten labels.');
      return;
    }

    current.svg = qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true });
    current.target = target;
    current.qr = qr;
    current.filename = (data.title || 'qr-code').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'qr-code';

    els.qr.innerHTML = current.svg;
    els.result.hidden = false;

    var isPage = mode === 'page';
    els.openLink.hidden = !isPage;
    els.copyLink.hidden = !isPage;
    if (isPage) els.openLink.href = target;
    els.fileWarning.hidden = !(isPage && location.protocol === 'file:');
    els.meta.textContent = isPage
      ? 'Scanning opens a page with ' + data.links.length + (data.links.length === 1 ? ' link.' : ' links.')
      : 'Scanning shows ' + data.links.length + (data.links.length === 1 ? ' link' : ' links') + ' as plain text.';
  }

  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 150);
  }

  function download(href, filename) {
    var a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function downloadPng() {
    var qr = current.qr;
    if (!qr) return;
    var cell = 10, margin = 4;
    var count = qr.getModuleCount();
    var size = (count + margin * 2) * cell;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000';
    for (var r = 0; r < count; r++) {
      for (var c = 0; c < count; c++) {
        if (qr.isDark(r, c)) ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
      }
    }
    download(canvas.toDataURL('image/png'), current.filename + '.png');
  }

  function downloadSvg() {
    if (!current.svg) return;
    var blob = new Blob([current.svg], { type: 'image/svg+xml' });
    var url = URL.createObjectURL(blob);
    download(url, current.filename + '.svg');
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function copyLink() {
    var btn = els.copyLink;
    navigator.clipboard.writeText(current.target).then(function () {
      btn.textContent = 'Copied!';
    }, function () {
      btn.textContent = 'Copy failed';
    }).then(function () {
      setTimeout(function () { btn.textContent = 'Copy link'; }, 1500);
    });
  }

  // ---- Saved codes (server only) ----

  var editingId = null;

  function collectData() {
    return { title: els.title.value.trim(), links: collectLinks().links };
  }

  function setSaveLabel() {
    els.saveCode.textContent = editingId ? 'Update saved code' : 'Save to my account';
    els.newCode.hidden = !editingId;
  }

  function saveCode() {
    var data = collectData();
    if (!data.links.length) return;
    var btn = els.saveCode;
    var row = { title: data.title, links: data.links.map(function (l) { return [l.label, l.url]; }) };
    btn.disabled = true;
    var q = editingId
      ? sb.from('codes').update(row).eq('id', editingId).select('id').single()
      : sb.from('codes').insert(row).select('id').single();
    q.then(function (r) {
      if (r.error) { btn.textContent = 'Could not save'; return; }
      editingId = r.data.id;
      btn.textContent = 'Saved!';
      loadSaved();
    }, function () { btn.textContent = 'Could not save'; }).then(function () {
      btn.disabled = false;
      setTimeout(setSaveLabel, 1500);
    });
  }

  function loadSaved() {
    var box = document.getElementById('saved');
    box.hidden = false;
    sb.from('codes').select('id,title,links,updated_at').order('updated_at', { ascending: false }).then(function (r) {
      var list = document.getElementById('saved-list');
      list.innerHTML = '';
      var rows = (r && r.data) || [];
      document.getElementById('saved-empty').hidden = rows.length > 0;
      rows.forEach(function (c) {
        var li = document.createElement('li');
        var t = document.createElement('div'); t.className = 'si-t';
        var b = document.createElement('b'); b.textContent = c.title || 'Untitled code';
        var sm = document.createElement('small');
        var n = Array.isArray(c.links) ? c.links.length : 0;
        sm.textContent = n + (n === 1 ? ' link' : ' links') + ' · ' + new Date(c.updated_at).toLocaleDateString();
        t.appendChild(b); t.appendChild(sm);
        var open = document.createElement('button'); open.type = 'button'; open.className = 'pill-btn'; open.textContent = 'Open';
        open.addEventListener('click', function () { openSaved(c); });
        var del = document.createElement('button'); del.type = 'button'; del.className = 'pill-btn'; del.textContent = 'Delete';
        del.addEventListener('click', function () {
          if (!confirm('Delete "' + (c.title || 'Untitled code') + '"? Codes already printed or shared keep working.')) return;
          sb.from('codes').delete().eq('id', c.id).then(function () {
            if (editingId === c.id) { editingId = null; setSaveLabel(); }
            loadSaved();
          });
        });
        li.appendChild(t); li.appendChild(open); li.appendChild(del);
        list.appendChild(li);
      });
    });
  }

  function openSaved(c) {
    editingId = c.id;
    els.title.value = c.title || '';
    els.links.innerHTML = '';
    (c.links || []).forEach(function (l) { addRow(l[0], l[1]); });
    if (!els.links.children.length) addRow();
    setSaveLabel();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function newCode() {
    editingId = null;
    els.title.value = '';
    els.links.innerHTML = '';
    addRow(); addRow();
    setSaveLabel();
    render();
  }

  function showBuilder() {
    if (els.links) {
      document.getElementById('landing').hidden = true;
      document.getElementById('builder').hidden = false;
      return;
    }
    ['title', 'links', 'error', 'result', 'qr', 'meta'].forEach(function (id) {
      els[id] = document.getElementById(id);
    });
    els.addLink = document.getElementById('add-link');
    els.openLink = document.getElementById('open-link');
    els.copyLink = document.getElementById('copy-link');
    els.fileWarning = document.getElementById('file-warning');
    els.saveCode = document.getElementById('save-code');
    els.newCode = document.getElementById('new-code');
    if (sb) {
      els.saveCode.hidden = false;
      els.saveCode.addEventListener('click', saveCode);
      els.newCode.addEventListener('click', newCode);
    }

    addRow();
    addRow();

    els.addLink.addEventListener('click', function () {
      addRow().querySelector('.url').focus();
    });
    document.getElementById('builder').addEventListener('input', scheduleRender);
    document.getElementById('builder').addEventListener('change', scheduleRender);
    document.getElementById('download-png').addEventListener('click', downloadPng);
    document.getElementById('download-svg').addEventListener('click', downloadSvg);
    els.copyLink.addEventListener('click', copyLink);

    document.getElementById('landing').hidden = true;
    document.getElementById('builder').hidden = false;
  }

  // ---- Boot ----

  function route() {
    var hash = location.hash.slice(1);
    if (hash.indexOf(HASH_KEY) === 0) {
      try {
        var data = decodeData(hash.slice(HASH_KEY.length));
        if (data.links.length) return showLanding(data);
      } catch (e) { /* fall through to the builder */ }
    }
    if (hash === 'forgot') return showAuth(sb ? 'forgot' : 'signin');
    if (hash === 'reset') {
      if (!sb) return showAuth('signin');
      return currentUser().then(function (user) {
        showAuth(user ? 'reset' : 'forgot');
        if (!user) authError(document.getElementById('form-forgot'), 'That reset link has expired or was already used. Request a new one.');
      });
    }
    if (hash === 'signin' || hash === 'signup') {
      return currentUser().then(function (user) { if (user) enterApp(); else showAuth(hash); });
    }
    if (hash === 'home') return showHome();
    currentUser().then(function (user) { if (user) enterApp(); else showHome(); });
  }

  window.addEventListener('hashchange', function () { location.reload(); });
  route();
})();
