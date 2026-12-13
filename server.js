const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const store = require('./store');
const legal = require('./legal');

const PORT = process.env.PORT || 3000;
const SECRET = process.env.JWT_SECRET || store.secret();
const PROD = process.env.NODE_ENV === 'production';
const BASE = (process.env.BASE_URL || 'http://localhost:' + PORT).replace(/\/$/, '');
const VERSION = process.env.RENDER_GIT_COMMIT || String(Date.now());
const GEO = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'geo.json'), 'utf8'));
const COUNTRIES = new Set(GEO.map(c => c.n));
const fmt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const RESERVED = new Set(['admin', 'support', 'login', 'logout', 'register', 'dashboard', 'api', 'photo', 'qr',
  'sitemap', 'robots', 'about', 'terms', 'privacy', 'pricing', 'help', 'static', 'public', 'cpglobal', 'cp_global', 'discover', 'notifications', 'verify', 'publish', 'welcome', 'features', 'plans', 'faq', 'how', 'auth', 'cpadmin', 'about', 'contact', 'takedown', 'refund', 'disclaimer', 'support', 'settings', 'referrals', 'stories', 'analytics', 'pay']);
const USERNAME_RE = /^(?!.*\.\.)[a-z0-9_][a-z0-9._]{1,18}[a-z0-9_]$/;
const CATS = ['Creator', 'Professional', 'Business owner', 'Student', 'Artist', 'Other'];
const GOALS = ['Be found on Google', 'Share my work', 'Build my brand', 'Network', 'Just exploring'];
const SOURCES = ['TikTok', 'Instagram', 'Friend or family', 'Google', 'Other'];
const OPEN_TIERS = process.env.OPEN_TIERS === '1';
const tiersOpen = () => OPEN_TIERS || store.settings().openTiers;
const GID = process.env.GOOGLE_CLIENT_ID;
const GSEC = process.env.GOOGLE_CLIENT_SECRET;
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const pick = (v, list) => list.includes(v) ? v : null;
const LINK_RE = /(https?:|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|me|ng|app|dev|ly|link|site|xyz|info|biz|tv|gg|ai|store|online|shop)\b|@[a-z0-9._-]+\.[a-z]{2,})/i;
const hasLink = (t) => LINK_RE.test(String(t || ''));
const listed = (p) => p.listed !== false;
const THEMES = { default: 'Default', mint: 'Mint', ivory: 'Ivory', slate: 'Slate', sky: 'Sky' };
const themeKey = (label) => Object.keys(THEMES).find(k => THEMES[k] === label) || null;
const cleanTags = (v) => String(v || '').split(/[,\n]/).map(x => x.trim().slice(0, 24)).filter(Boolean).filter((x, i, a) => a.findIndex(y => y.toLowerCase() === x.toLowerCase()) === i).slice(0, 6);
function snippet(p) {
  const showName = !!(p.show_name && p.full_name);
  const bio = p.bio ? String(p.bio).slice(0, (p.tier || 1) === 1 ? 20 : 150) : '';
  const title = p.tier === 3 && p.seo_title ? p.seo_title : '@' + p.username + (showName ? ' | ' + p.full_name : '') + ' | CP Global';
  const desc = p.tier === 3 && p.seo_desc ? p.seo_desc : (bio || (showName ? p.full_name : '@' + p.username) + ' on CP Global' + (p.show_country && p.country ? ', ' + p.country : '') + '. Find @' + p.username + ' first.');
  return { title, desc, url: BASE.replace(/^https?:\/\//, '') + '/' + p.username, longTitle: title.length > 60, longDesc: desc.length > 155 };
}
function readiness(p) {
  const rows = [
    ['Your page is live', isLive(p), 'Publish it from the Go live page.', '/publish'],
    ['Google is allowed to list it', listed(p), 'Switch on "Let Google list my page" in your profile.', '/dashboard/profile'],
    ['Your name is shown', !!(p.show_name && p.full_name), 'Show your name so people can search it.', '/dashboard/profile'],
    ['A verified photo is shown', !!(p.photo_verified && p.show_photo && p.has_photo), 'Verify your face so your photo can show on Google.', '/verify'],
    ['A bio is written', !!p.bio, 'Add a short bio. Google shows it under your name.', '/dashboard/profile'],
    ['Your country is shown', !!(p.show_country && p.country), 'Showing your country helps people find the right you.', '/dashboard/profile'],
    ['People have visited', (p.views || 0) > 0, 'Share your link and QR code.', '/dashboard/qr']
  ];
  return { rows, pct: Math.round(rows.filter(r => r[1]).length / rows.length * 100) };
}
function cleanUrl(u) {
  u = String(u || '').trim().slice(0, 200);
  if (!u) return null;
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (e) { return null; }
}

function usernameError(u) {
  if (!USERNAME_RE.test(u)) return 'Use 3 to 20 letters, numbers, dots or underscores.';
  if (RESERVED.has(u)) return 'That username is reserved.';
  return null;
}
function isLive(p) {
  if (p.suspended || p.unpublished) return false;
  return p.status === 'live' || p.status === 'active' || p.status === 'trial';
}
function ageOf(dob) {
  if (!dob) return null;
  const d = new Date(dob), n = new Date();
  let a = n.getFullYear() - d.getFullYear();
  if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--;
  return a;
}
function sniffImage(buf) {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.slice(0, 4).toString('hex') === '89504e47') return 'image/png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

const app = express();
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.use(helmet({
  contentSecurityPolicy: {
    directives: Object.assign({}, helmet.contentSecurityPolicy.getDefaultDirectives(), {
      'script-src': ["'self'", 'https://cdn.jsdelivr.net', "'wasm-unsafe-eval'"],
      'connect-src': ["'self'", 'https://cdn.jsdelivr.net', 'https://storage.googleapis.com'],
      'worker-src': ["'self'", 'blob:'],
      'img-src': ["'self'", 'data:', 'blob:'],
      'media-src': ["'self'", 'blob:'],
      'form-action': ["'self'", 'https://checkout.paystack.com']
    })
  }
}));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(cookieParser());
app.use(express.static('public', { maxAge: '1h' }));
app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 400, standardHeaders: true, legacyHeaders: false }));
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20 });
const apiLimit = rateLimit({ windowMs: 60 * 1000, limit: 60 });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

app.use((req, res, next) => {
  if (req.query && req.query.ref) res.cookie('ref', String(req.query.ref).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8), { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 30 * 864e5 });
  const S = store.settings();
  res.locals.S = S;
  res.locals.money = (country) => (country === 'Nigeria' ? '₦' + fmt(S.tier3NGN) : '$' + S.tier3USD) + ' / month';
  res.locals.moneyYear = (country) => (country === 'Nigeria' ? '₦' + fmt(S.tier3YearNGN) : '$' + S.tier3YearUSD) + ' / year';
  res.locals.moneyBoth = () => '₦' + fmt(S.tier3NGN) + ' in Nigeria, $' + S.tier3USD + ' elsewhere / month';
  res.locals.aiOn = !!process.env.GROQ_API_KEY;
  res.locals.THEME_LABELS = Object.values(THEMES);
  res.locals.payOn = !!process.env.PAYSTACK_SECRET_KEY;
  res.locals.user = null;
  res.locals.csrf = '';
  res.locals.unread = 0;
  res.locals.admin = false;
  res.locals.liveNow = false;
  res.locals.announce = store.settings().announcement || '';
  res.locals.base = BASE;
  res.locals.v = VERSION;
  res.set('Cache-Control', 'no-cache');
  try {
    const t = req.cookies.cp;
    if (t) {
      const d = jwt.verify(t, SECRET);
      if (!d.sid || !store.hasSession(d.id, d.sid)) throw new Error('session');
      req.user = { id: d.id, c: d.c, sid: d.sid };
      res.locals.user = req.user;
      res.locals.csrf = d.c;
      res.locals.unread = store.unread(d.id);
      const me = store.userById(d.id);
      req.admin = !!(me && ADMIN_EMAIL && me.email === ADMIN_EMAIL);
      res.locals.admin = req.admin;
      const pr = store.profileByUserId(d.id);
      res.locals.liveNow = !!(pr && isLive(pr));
    }
  } catch (e) { res.clearCookie('cp'); }
  next();
});

function authView(res, o) {
  res.render('auth', Object.assign({ mode: 'signup', error: null, v: {}, start: 0, stage: 'home', name: '', email: '' }, o));
}

function requireAuth(req, res, next) {
  if (!req.user) return res.redirect('/login');
  next();
}
function checkCsrf(req, res, next) {
  if (!req.body || req.body.csrf !== req.user.c) return res.status(403).render('message', { title: 'Request blocked', text: 'Reload the page and try again.' });
  next();
}
function deviceOf(ua) {
  ua = String(ua || '');
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iPhone' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Unknown device';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return br + ' on ' + os;
}
function startSession(res, id) {
  const sid = store.createSession(id, deviceOf(res.req && res.req.get('user-agent')));
  const token = jwt.sign({ id, c: crypto.randomBytes(16).toString('hex'), sid }, SECRET, { expiresIn: '7d' });
  res.cookie('cp', token, { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 7 * 864e5 });
}

app.get('/', (req, res) => {
  if (req.user) return res.redirect('/dashboard');
  const examples = store.allProfiles().filter(p => isLive(p) && listed(p) && p.show_example && p.show_name).slice(0, 6).map(p => ({
    username: p.username, name: p.full_name, category: p.tier >= 2 ? p.category_label : null,
    place: p.show_country ? [p.city, p.country].filter(Boolean).join(', ') : '',
    photo: !!(p.photo_verified && p.show_photo && p.has_photo), verified: p.verify_status === 'verified'
  }));
  res.render('home', { examples });
});

app.get('/api/username', apiLimit, async (req, res) => {
  const u = String(req.query.u || '').toLowerCase();
  const err = usernameError(u);
  if (err) return res.json({ ok: false, msg: err });
  res.json(store.profileByUsername(u) ? { ok: false, msg: 'Taken' } : { ok: true, msg: 'Available' });
});

app.get('/register', (req, res) => {
  if (req.user) return res.redirect('/dashboard');
  authView(res, { v: { username: String(req.query.u || '').toLowerCase().slice(0, 20) }, error: req.query.e === 'google' ? 'Google sign-in is not available yet. Use email for now.' : null });
});

app.post('/register', authLimit, async (req, res) => {
  const b = req.body;
  const v = {
    username: String(b.username || '').trim().toLowerCase(),
    email: String(b.email || '').trim().toLowerCase(),
    full_name: String(b.full_name || '').trim().slice(0, 60),
    country: String(b.country || '').trim().slice(0, 56)
  };
  const fail = (error, start, stage) => res.status(400).render('auth', { mode: 'signup', error, v, start: start || 0, stage: stage || 'email', name: '', email: '' });
  if (!store.settings().signupsOpen) return fail('Sign-ups are paused right now. Please check back soon.', 0, 'home');
  const uerr = usernameError(v.username);
  if (uerr) return fail(uerr, 2);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) return fail('Enter a valid email.', 0);
  if (String(b.password || '').length < 8) return fail('Password needs at least 8 characters.', 1);
  if (!v.full_name) return fail('Enter your full name.', 2);
  if (b.age13 !== 'on' || b.terms !== 'on') return fail('Confirm you are 13 or older and accept the terms.', 0, 'home');
  try {
    const hash = await bcrypt.hash(String(b.password), 12);
    const id = store.createAccount({ email: v.email, hash, username: v.username, full_name: v.full_name, country: v.country, referredBy: refOf(req) });
    startSession(res, id);
    res.redirect('/welcome');
  } catch (e) {
    if (e.code === 'duplicate') return fail('That username or email is already taken.', 0);
    console.error(e);
    res.status(500).render('message', { title: 'Something went wrong', text: 'Try again in a moment.' });
  }
});

app.get('/login', (req, res) => req.user ? res.redirect('/dashboard') : authView(res, { mode: 'login', error: req.query.e === 'google' ? 'Google sign-in is not available yet. Use email for now.' : null }));

app.post('/login', authLimit, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = store.userByEmail(email);
  const ok = u && await bcrypt.compare(String(req.body.password || ''), u.password_hash);
  if (!ok) return res.status(401).render('auth', { mode: 'login', error: 'Email or password is wrong.', v: { email }, start: 1, stage: 'email', name: '', email: '' });
  startSession(res, u.id);
  res.redirect(u.email === ADMIN_EMAIL ? '/admin' : '/dashboard');
});

app.post('/logout', requireAuth, checkCsrf, (req, res) => { store.revokeSession(req.user.id, req.user.sid); res.clearCookie('cp'); res.redirect('/'); });

function myProfile(id) { return store.profileByUserId(id); }

app.get('/dashboard', requireAuth, async (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) { res.clearCookie('cp'); return res.redirect('/login'); }
  if (!p.onboarded) return res.redirect('/welcome');
  res.render('dashboard', { p, live: isLive(p), msg: req.query.m || null, error: null, status: statusOf(p), gsc: gscOn() });
});

app.post('/dashboard', requireAuth, checkCsrf, async (req, res) => {
  const b = req.body;
  const full = String(b.full_name || '').trim().slice(0, 60);
  const country = String(b.country || '').trim().slice(0, 56);
  let dob = String(b.dob || '').trim() || null;
  const back = async (error) => {
    const p = myProfile(req.user.id);
    res.status(400).render('profile-edit', { p, msg: null, error, unlock: '', CATS });
  };
  if (!full) return back('Name cannot be empty.');
  if (dob) {
    const a = ageOf(dob);
    if (isNaN(new Date(dob)) || a === null || a < 13 || a > 120) return back('Enter a valid date of birth. You must be 13 or older.');
  }
  store.updateProfile(req.user.id, {
    full_name: full, country: country || null, show_name: b.show_name === 'on',
    show_country: b.show_country === 'on', show_age: b.show_age === 'on', show_photo: b.show_photo === 'on'
  }, dob);
  res.redirect('/dashboard/profile?m=Saved');
});

app.post('/dashboard/photo', requireAuth, upload.single('photo'), checkCsrf, async (req, res) => {
  const type = req.file && sniffImage(req.file.buffer);
  if (!type) return res.redirect('/dashboard/profile?m=Use a JPG, PNG or WebP image under 2 MB');
  store.setPhoto(req.user.id, req.file.buffer, type);
  store.notify(req.user.id, 'verify', { title: 'Verify your profile', body: 'Your new photo needs to be verified before it can show on Google.', label: 'Verify now', url: '/verify' });
  res.redirect('/dashboard/profile?m=Photo uploaded');
});

app.get('/auth/google', (req, res) => {
  const back = req.query.m === 'login' ? '/login' : '/register';
  if (!GID || !GSEC) return res.redirect(back + '?e=google');
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('gs', state, { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 6e5 });
  const q = new URLSearchParams({ client_id: GID, redirect_uri: BASE + '/auth/google/callback', response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account' });
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q);
});

app.get('/auth/google/callback', async (req, res) => {
  try {
    if (!GID || !GSEC || !req.query.code || req.query.state !== req.cookies.gs) return res.redirect('/register?e=google');
    res.clearCookie('gs');
    const tr = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: req.query.code, client_id: GID, client_secret: GSEC, redirect_uri: BASE + '/auth/google/callback', grant_type: 'authorization_code' })
    });
    const t = await tr.json();
    if (!t.access_token) throw new Error('no token');
    const g = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: 'Bearer ' + t.access_token } })).json();
    if (!g.email || !g.email_verified) throw new Error('email not verified');
    const email = String(g.email).toLowerCase();
    const u = store.userByEmail(email);
    if (u) {
      if (!u.google) store.setGoogle(u.id, await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10));
      startSession(res, u.id);
      return res.redirect('/dashboard');
    }
    res.cookie('gp', jwt.sign({ email, name: g.name || '' }, SECRET, { expiresIn: '15m' }), { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 9e5 });
    res.redirect('/register/google');
  } catch (e) {
    console.error(e);
    res.redirect('/register?e=google');
  }
});

function googlePending(req) {
  try { return jwt.verify(req.cookies.gp, SECRET); } catch (e) { return null; }
}

app.get('/register/google', (req, res) => {
  const g = googlePending(req);
  if (!g) return res.redirect('/register');
  authView(res, { mode: 'google', stage: 'email', email: g.email });
});

app.post('/register/google', authLimit, async (req, res) => {
  const g = googlePending(req);
  if (!g) return res.redirect('/register');
  const username = String(req.body.username || '').trim().toLowerCase();
  const fail = (error) => res.status(400).render('auth', { mode: 'google', error, v: { username }, start: 0, stage: 'email', name: '', email: g.email });
  const uerr = usernameError(username);
  if (uerr) return fail(uerr);
  try {
    const hash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
    const id = store.createAccount({ email: g.email, hash, google: true, username, full_name: (g.name || g.email.split('@')[0]).slice(0, 60), country: '', referredBy: refOf(req) });
    res.clearCookie('gp');
    startSession(res, id);
    res.redirect('/welcome');
  } catch (e) {
    if (e.code === 'duplicate') return fail('That username is already taken.');
    console.error(e);
    fail('Something went wrong. Try again.');
  }
});

app.get('/discover', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 60);
  const cat = pick(String(req.query.cat || ''), CATS);
  const loc = String(req.query.loc || '').trim().toLowerCase().slice(0, 60);
  let list = store.allProfiles().filter(p => isLive(p) && listed(p)).map(p => ({
    username: p.username,
    name: p.show_name && p.full_name ? p.full_name : null,
    category: p.tier >= 2 ? p.category_label : null,
    catKey: p.tier >= 2 ? p.category : null,
    place: p.show_country ? [p.city, p.country].filter(Boolean).join(', ') : '',
    photo: !!(p.photo_verified && p.show_photo && p.has_photo),
    views: p.views || 0,
    featured: !!p.featured,
    verified: p.verify_status === 'verified'
  }));
  if (q) list = list.filter(x => x.username.includes(q) || (x.name && x.name.toLowerCase().includes(q)) || (x.category && x.category.toLowerCase().includes(q)));
  if (cat) list = list.filter(x => x.catKey === cat);
  if (loc) list = list.filter(x => x.place.toLowerCase().includes(loc));
  list.sort((a, b) => b.views - a.views);
  res.render('discover', { list: list.slice(0, 24), q: String(req.query.q || '').slice(0, 60), cat: cat || '', loc: String(req.query.loc || '').slice(0, 60), CATS, searching: !!(q || cat || loc) });
});

app.post('/api/share', requireAuth, (req, res) => {
  if (req.get('x-csrf') !== req.user.c) return res.sendStatus(403);
  store.incr(req.user.id, 'shares');
  res.json({ ok: true });
});

const refOf = (req) => { const r = store.profileByRefCode(String(req.cookies.ref || '').toUpperCase()); return r ? r.user_id : null; };
const NEEDED = () => store.settings().referralsNeeded || 5;
const counted = (userId) => store.referralsOf(userId).filter(r => r.referral_counted).length;
const tier2Open = (p) => tiersOpen() || Math.floor(counted(p.user_id) / NEEDED()) >= 1;

function creditReferral(p) {
  if (!p.referred_by || p.referral_counted || !isLive(p)) return;
  store.updateProfile(p.user_id, { referral_counted: true });
  const n = counted(p.referred_by), need = NEEDED();
  store.notify(p.referred_by, 'ref' + p.user_id, { title: 'A referral went live', body: '@' + p.username + ' made their profile live. ' + (n % need === 0 ? 'Tier 2 is unlocked!' : (need - (n % need)) + ' more to unlock Tier 2.'), label: 'See referrals', url: '/referrals' });
}

app.get('/referrals', requireAuth, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  const code = store.ensureRef(req.user.id);
  const list = store.referralsOf(req.user.id).map(r => ({ username: r.username, at: r.joined, counted: !!r.referral_counted }));
  const n = list.filter(x => x.counted).length, need = NEEDED();
  res.render('referrals', { p, code, link: BASE + '/register?ref=' + code, list, n, need, unlocked: Math.floor(n / need) });
});

const GSC_SITE = process.env.GSC_SITE_URL || '';
function gscKey() {
  try { const t = String(process.env.GSC_SERVICE_ACCOUNT || '').trim(); return JSON.parse(t[0] === '{' ? t : Buffer.from(t, 'base64').toString('utf8')); } catch (e) { return null; }
}
const gscOn = () => !!(GSC_SITE && gscKey());
const b64u = (b) => Buffer.from(b).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
async function gscToken() {
  const k = gscKey(), now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3000 }));
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(k.private_key);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + body + '.' + b64u(sig) }) });
  const j = await r.json();
  if (!j.access_token) throw new Error('token');
  return j.access_token;
}
async function gscInspect(url) {
  const t = await gscToken();
  const r = await fetch('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify({ inspectionUrl: url, siteUrl: GSC_SITE, languageCode: 'en-US' }) });
  const j = await r.json();
  const x = j.inspectionResult && j.inspectionResult.indexStatusResult;
  if (!x) throw new Error('no result');
  return { verdict: x.verdict || null, coverage: x.coverageState || null, crawled: x.lastCrawlTime || null };
}

app.post('/visibility/check', requireAuth, checkCsrf, async (req, res) => {
  const p = myProfile(req.user.id);
  const back = (m) => res.redirect('/dashboard?m=' + encodeURIComponent(m));
  if (!gscOn()) return back('Search Console is not connected yet, so there is no real data to show.');
  if (!isLive(p)) return back('Go live first. Google can only check public pages.');
  if (p.vis && Date.now() - Date.parse(p.vis.at) < 6 * 3600e3) return back('You checked recently. Try again in a few hours.');
  try {
    const r = await gscInspect(BASE + '/' + p.username);
    store.updateProfile(req.user.id, { vis: Object.assign({ at: new Date().toISOString() }, r) });
    back('Check complete.');
  } catch (e) { console.error('gsc', e.message); back('The check could not run. Try again later.'); }
});

function statusOf(p) {
  if (p.suspended) return { label: 'Suspended', tone: 'bad', step: 2, text: 'An administrator hid your page.', cta: ['Contact support', '/contact'] };
  if (!p.onboarded) return { label: 'Draft', tone: '', step: 0, text: 'Finish setting up your profile.', cta: ['Continue setup', '/welcome'] };
  if (p.verify_status === 'rejected') return { label: 'Action required', tone: 'warn', step: 1, text: 'Your verification did not pass. Try again with a clear, well-lit photo.', cta: ['Verify again', '/verify'] };
  if (p.verify_status === 'pending') return { label: 'Under review', tone: 'warn', step: 1, text: 'We are reviewing your verification. We will message you when it is done.', cta: null };
  if (isLive(p)) return { label: 'Live', tone: 'ok', step: 2, text: 'Your page is public.', cta: ['View my page', '/' + p.username] };
  if (p.unpublished) return { label: 'Paused', tone: '', step: 2, text: 'You hid your page. It is not on Google right now.', cta: ['Go live again', '/publish'] };
  return { label: 'Draft', tone: '', step: 0, text: 'Your page is not live yet.', cta: ['Go live', '/publish'] };
}

const formLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 });
const TOPICS = ['Question', 'Technical problem', 'Billing', 'Report an issue', 'Other'];
const REQ_TYPES = ['Correction', 'Removal', 'Impersonation', 'Privacy', 'Other'];
const okEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

Object.keys(legal).forEach(k => app.get('/' + k, (req, res) => res.render('legal', { doc: legal[k] })));
app.get('/about', (req, res) => res.render('about'));
app.get('/contact', (req, res) => res.render('contact', { TOPICS, error: null, sent: false, v: {} }));
app.post('/contact', formLimit, (req, res) => {
  const b = req.body;
  const me = req.user ? store.userById(req.user.id) : null;
  const pr = req.user ? store.profileByUserId(req.user.id) : null;
  const v = {
    name: String((me ? (pr && pr.full_name) : b.name) || '').trim().slice(0, 60),
    email: String((me ? me.email : b.email) || '').trim().slice(0, 120),
    topic: pick(b.topic, TOPICS) || 'Question',
    subject: String(b.subject || '').trim().slice(0, 100),
    message: String(b.message || '').trim().slice(0, 2000)
  };
  const fail = (error) => res.status(400).render('contact', { TOPICS, error, sent: false, v });
  if (!okEmail(v.email)) return fail('Enter a valid email address.');
  if (!v.message) return fail('Write your message.');
  const id = store.addTicket({ user_id: req.user ? req.user.id : null, name: v.name, email: v.email, topic: v.topic, subject: v.subject || v.topic, message: v.message });
  if (req.user) return res.redirect('/support/' + id);
  res.render('contact', { TOPICS, error: null, sent: true, v: {} });
});

app.get('/takedown', (req, res) => res.render('takedown', { REQ_TYPES, error: null, sent: false, v: { target: String(req.query.target || '').slice(0, 150) } }));
app.post('/takedown', formLimit, (req, res) => {
  const b = req.body;
  const v = { name: String(b.name || '').trim().slice(0, 60), email: String(b.email || '').trim().slice(0, 120), type: pick(b.type, REQ_TYPES) || 'Other', target: String(b.target || '').trim().slice(0, 150), details: String(b.details || '').trim().slice(0, 2000) };
  const fail = (error) => res.status(400).render('takedown', { REQ_TYPES, error, sent: false, v });
  if (!okEmail(v.email)) return fail('Enter a valid email address.');
  if (!v.target) return fail('Tell us which page or username this is about.');
  if (!v.details) return fail('Explain what needs to change.');
  store.addRequest(v);
  res.render('takedown', { REQ_TYPES, error: null, sent: true, v: {} });
});

app.get('/support', requireAuth, (req, res) => res.render('support', { list: store.ticketsFor(req.user.id) }));
app.get('/support/new', requireAuth, (req, res) => res.redirect('/contact'));
app.get('/support/:id', requireAuth, (req, res) => {
  const t = store.ticket(parseInt(req.params.id, 10));
  if (!t || t.user_id !== req.user.id) return res.status(404).render('message', { title: 'Page not found', text: 'Check the address and try again.' });
  res.render('ticket', { t, asAdmin: false });
});
app.post('/support/:id', requireAuth, checkCsrf, (req, res) => {
  const t = store.ticket(parseInt(req.params.id, 10));
  const text = String(req.body.text || '').trim().slice(0, 2000);
  if (!t || t.user_id !== req.user.id) return res.sendStatus(404);
  if (text) store.replyTicket(t.id, 'user', text, 'open');
  res.redirect('/support/' + t.id);
});

app.get('/settings/export', requireAuth, (req, res) => {
  const u = store.userById(req.user.id);
  const p = store.profileByUserId(req.user.id);
  if (!u || !p) return res.redirect('/login');
  const data = {
    exported_at: new Date().toISOString(),
    account: { email: u.email, date_of_birth: u.dob || null, joined: u.created_at },
    profile: p,
    stories: store.storiesOf(req.user.id),
    payments: store.paymentsFor(req.user.id).map(x => ({ reference: x.ref, period: x.period, currency: x.currency, amount: x.minor / 100, status: x.status, date: x.at }))
  };
  res.set('Content-Disposition', 'attachment; filename="cp-global-my-data.json"');
  res.type('application/json').send(JSON.stringify(data, null, 2));
});
app.get('/settings', requireAuth, (req, res) => res.render('settings'));
app.get('/settings/security', requireAuth, (req, res) => {
  const u = store.userById(req.user.id);
  res.render('security', { sessions: store.sessionsFor(req.user.id), cur: req.user.sid, msg: req.query.m || null, err: req.query.e || null, google: !!(u && u.google) });
});
app.post('/settings/password', requireAuth, checkCsrf, async (req, res) => {
  const u = store.userById(req.user.id);
  const back = (e) => res.redirect('/settings/security?e=' + encodeURIComponent(e));
  const np = String(req.body.password || '');
  if (!(await bcrypt.compare(String(req.body.current || ''), u.password_hash))) return back('Your current password is wrong.');
  if (np.length < 8) return back('Use at least 8 characters for the new password.');
  if (np !== String(req.body.confirm || '')) return back('The new passwords do not match.');
  store.setPassword(u.id, await bcrypt.hash(np, 12));
  store.revokeOthers(u.id, req.user.sid);
  res.redirect('/settings/security?m=' + encodeURIComponent('Password changed. Your other devices were logged out.'));
});
app.post('/settings/sessions', requireAuth, checkCsrf, (req, res) => {
  if (req.body.sid === 'others') store.revokeOthers(req.user.id, req.user.sid);
  else store.revokeSession(req.user.id, String(req.body.sid || ''));
  res.redirect('/settings/security?m=' + encodeURIComponent('Done.'));
});
app.post('/settings/delete', requireAuth, checkCsrf, async (req, res) => {
  const u = store.userById(req.user.id);
  const back = (e) => res.redirect('/settings/security?e=' + encodeURIComponent(e));
  if (u.email === ADMIN_EMAIL) return back('The admin account cannot be deleted here.');
  if (String(req.body.confirm || '').trim() !== 'DELETE') return back('Type DELETE to confirm.');
  if (!u.google && !(await bcrypt.compare(String(req.body.password || ''), u.password_hash))) return back('Your password is wrong.');
  store.deleteUser(u.id);
  res.clearCookie('cp');
  res.render('message', { title: 'Account deleted', text: 'Your account and its data have been deleted. We are sorry to see you go.' });
});

app.get('/admin/tickets', requireAdmin, (req, res) => res.render('admin-tickets', { list: store.allTickets() }));
app.get('/admin/tickets/:id', requireAdmin, (req, res) => {
  const t = store.ticket(parseInt(req.params.id, 10));
  if (!t) return res.redirect('/admin/tickets');
  res.render('ticket', { t, asAdmin: true });
});
app.post('/admin/tickets/:id', requireAdmin, checkCsrf, (req, res) => {
  const t = store.ticket(parseInt(req.params.id, 10));
  if (!t) return res.redirect('/admin/tickets');
  const text = String(req.body.text || '').trim().slice(0, 2000);
  if (req.body.action === 'close') store.replyTicket(t.id, null, null, 'closed');
  else if (text) {
    store.replyTicket(t.id, 'admin', text, 'answered');
    if (t.user_id) store.notify(t.user_id, 'tk' + t.id, { title: 'Support replied', body: 'Your ticket "' + t.subject + '" has a new reply.', label: 'Open ticket', url: '/support/' + t.id });
  }
  audit(req, req.body.action === 'close' ? 'ticket.close' : 'ticket.reply', '#' + t.id);
  res.redirect('/admin/tickets/' + t.id);
});
app.get('/admin/requests', requireAdmin, (req, res) => res.render('admin-requests', { list: store.allRequests() }));
app.post('/admin/requests/:id', requireAdmin, checkCsrf, (req, res) => {
  store.resolveRequest(parseInt(req.params.id, 10), String(req.body.note || '').trim().slice(0, 300));
  audit(req, 'takedown.resolve', '#' + parseInt(req.params.id, 10));
  res.redirect('/admin/requests');
});

function audit(req, action, target, details) {
  try { store.audit(ADMIN_EMAIL, action, target, details); } catch (e) {}
}
app.get('/admin/audit', requireAdmin, (req, res) => res.render('admin-audit', { list: store.allAudit().slice(0, 200) }));

function requireAdmin(req, res, next) {
  if (!req.user) return res.redirect('/login');
  if (!req.admin) return res.status(404).render('message', { title: 'Page not found', text: 'Check the address and try again.' });
  next();
}

app.get('/dashboard/profile', requireAuth, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  const last = p.username_changed_at ? Date.parse(p.username_changed_at) : 0;
  const locked = (p.username_changes || 0) >= 2 && Date.now() - last < 30 * 864e5;
  const unlock = locked ? new Date(last + 30 * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  res.render('profile-edit', { p, msg: req.query.m || null, error: null, unlock, CATS });
});

app.post('/dashboard/field', requireAuth, checkCsrf, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  const id = req.user.id;
  const f = String(req.body.field || '');
  const v = String(req.body.value || '').trim();
  const back = (m) => res.redirect('/dashboard/profile?m=' + encodeURIComponent(m));
  if (f === 'full_name') {
    if (!v) return back('Name cannot be empty.');
    store.updateProfile(id, { full_name: v.slice(0, 60) });
  } else if (f === 'username') {
    const u = v.toLowerCase();
    if (u === p.username) return back('That is already your username.');
    const e = usernameError(u);
    if (e) return back(e);
    const last = p.username_changed_at ? Date.parse(p.username_changed_at) : 0;
    const n = p.username_changes || 0;
    if (n >= 2 && Date.now() - last < 30 * 864e5) return back('You can change your username again on ' + new Date(last + 30 * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) + '.');
    if (store.profileByUsername(u)) return back('That username is taken.');
    store.updateProfile(id, { username: u, username_changes: n >= 2 ? 1 : n + 1, username_changed_at: new Date().toISOString() });
  } else if (f === 'country') {
    if (!COUNTRIES.has(v)) return back('Choose a country from the list.');
    store.updateProfile(id, { country: v, city: v === p.country ? p.city : null });
  } else if (f === 'city') store.updateProfile(id, { city: v.slice(0, 60) || null });
  else if (f === 'category') {
    const c = pick(v, CATS);
    if (!c) return back('Choose a profession.');
    const o = String(req.body.other || '').trim().slice(0, 40);
    if (c === 'Other' && !o) return back('Tell us what you do.');
    store.updateProfile(id, { category: c, category_other: c === 'Other' ? o : '' });
  } else if (f === 'bio') {
    const t = v.slice(0, (p.tier || 1) === 1 ? 20 : 150);
    if (hasLink(t)) return back('Links are not allowed in your bio.');
    store.updateProfile(id, { bio: t });
  }
  else if (f === 'links') store.updateProfile(id, { links: v.split('\n').map(cleanUrl).filter(Boolean).slice(0, 3) });
  else if (f === 'skills') {
    if (p.tier < 2) return back('Skills are part of Tier 2 and Tier 3.');
    const t = cleanTags(v);
    if (hasLink(t.join(' '))) return back('Links are not allowed in skills.');
    store.updateProfile(id, { skills: t });
  }
  else if (f === 'interests') {
    if (p.tier < 2) return back('Interests are part of Tier 2 and Tier 3.');
    const t = cleanTags(v);
    if (hasLink(t.join(' '))) return back('Links are not allowed in interests.');
    store.updateProfile(id, { interests: t });
  }
  else if (f === 'timeline') {
    if (p.tier !== 3) return back('The timeline is part of Tier 3.');
    const rows = v.split('\n').map(l => l.split('|').map(x => x.trim())).filter(a => a[0] && a[1]).slice(0, 8)
      .map(a => ({ year: a[0].slice(0, 10), title: a[1].slice(0, 80), place: (a[2] || '').slice(0, 40) }));
    if (hasLink(rows.map(r => r.year + ' ' + r.title + ' ' + r.place).join(' '))) return back('Links are not allowed in the timeline.');
    store.updateProfile(id, { timeline: rows });
  }
  else if (f === 'theme') {
    if (p.tier < 2) return back('Page colors are part of Tier 2 and Tier 3.');
    const k = themeKey(v);
    if (!k) return back('Choose a color from the list.');
    store.updateProfile(id, { theme: k });
  }
  else if (f === 'seo_title' || f === 'seo_desc') {
    if (p.tier !== 3) return back('A custom Google title is part of Tier 3.');
    const t = v.slice(0, f === 'seo_title' ? 60 : 155);
    if (hasLink(t)) return back('Links are not allowed here.');
    store.updateProfile(id, { [f]: t });
  }
  else if (f === 'dob') {
    const d = v || null;
    if (d) { const a = ageOf(d); if (isNaN(new Date(d)) || a === null || a < 13 || a > 120) return back('Enter a valid date. You must be 13 or older.'); }
    store.updateProfile(id, {}, d);
  } else return back('Something went wrong.');
  back('Saved');
});

app.post('/api/toggle', requireAuth, (req, res) => {
  if (req.get('x-csrf') !== req.user.c) return res.sendStatus(403);
  const f = String(req.body.field || '');
  if (['show_name', 'show_country', 'show_age', 'show_photo', 'show_example', 'listed'].indexOf(f) < 0) return res.sendStatus(400);
  store.updateProfile(req.user.id, { [f]: req.body.on === '1' });
  res.json({ ok: true });
});

['how-it-works', 'features', 'plans', 'faq'].forEach(n => app.get('/' + n, (req, res) => res.render(n === 'how-it-works' ? 'how' : n)));

app.get('/dashboard/qr', requireAuth, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  res.render('qr', { p });
});

app.get('/notifications', requireAuth, (req, res) => {
  const list = store.notifications(req.user.id);
  store.markRead(req.user.id);
  res.render('notifications', { list });
});

const PROMPTS = ['left', 'right', 'smile'];

app.get('/verify', requireAuth, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  res.render('verify', { p, prompt: PROMPTS[Math.floor(Math.random() * PROMPTS.length)] });
});

function dataJpeg(s) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(s || ''));
  if (!m) return null;
  const b = Buffer.from(m[1], 'base64');
  return b.length > 1000 && b.length < 700000 && sniffImage(b) === 'image/jpeg' ? b : null;
}

app.post('/verify/submit', requireAuth, express.json({ limit: '2mb' }), (req, res) => {
  if (req.get('x-csrf') !== req.user.c) return res.sendStatus(403);
  const p = myProfile(req.user.id);
  const a = dataJpeg(req.body.a), b = dataJpeg(req.body.b);
  if (!p || !p.has_photo || !a || !b || p.verify_status === 'verified') return res.status(400).json({ ok: false });
  store.saveSelfies(req.user.id, [a, b]);
  store.updateProfile(req.user.id, { verify_status: 'pending', verify_prompt: String(req.body.prompt || '').slice(0, 80), verify_note: '' });
  store.notify(req.user.id, 'verify', { title: 'Verification under review', body: 'We review each request by hand. You will get a message here when it is done.' });
  res.json({ ok: true });
});

function tally(list, f) {
  const m = {};
  list.forEach(p => { const k = f(p); if (k) m[k] = (m[k] || 0) + 1; });
  return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 6);
}

app.get('/admin', requireAdmin, (req, res) => {
  const users = store.allUsers();
  const ps = store.allProfiles();
  const sum = (k) => ps.reduce((t, p) => t + (p[k] || 0), 0);
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5);
    const key = d.toISOString().slice(0, 10);
    days.push({ l: d.toLocaleDateString('en-GB', { weekday: 'short' }), n: users.filter(u => String(u.created_at).slice(0, 10) === key).length });
  }
  const live = ps.filter(isLive);
  const s = {
    total: ps.length, live: live.length,
    verified: ps.filter(p => p.verify_status === 'verified').length,
    pending: ps.filter(p => p.verify_status === 'pending').length,
    views: sum('views'), shares: sum('shares'),
    gsc: gscOn(),
    tickets: store.allTickets().filter(t => t.status !== 'closed').length,
    requests: store.allRequests().filter(r => r.status === 'open').length,
    funnel: [['Registered', ps.length], ['Finished onboarding', ps.filter(p => p.onboarded).length], ['Published a page', ps.filter(p => p.status !== 'draft').length], ['Verified', ps.filter(p => p.verify_status === 'verified').length], ['Live right now', live.length]],
    days,
    sources: tally(ps, p => p.source), cats: tally(ps, p => p.category_label), countries: tally(ps, p => p.country),
    tiers: tally(live, p => 'Tier ' + (p.tier || 1)),
    top: ps.slice().sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 5).filter(p => p.views).map(p => ({ username: p.username, views: p.views }))
  };
  res.render('admin', { s });
});

app.get('/admin/users', requireAdmin, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 60);
  let list = store.allUsers();
  if (q) list = list.filter(u => (u.username + ' ' + u.email + ' ' + u.full_name).toLowerCase().includes(q));
  list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  res.render('admin-users', { list: list.slice(0, 100), q, ADMIN_EMAIL, live: isLive, msg: req.query.m || null });
});

app.post('/admin/users/:id', requireAdmin, checkCsrf, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const p = store.profileByUserId(id);
  const u = store.userById(id);
  const back = '/admin/users?q=' + encodeURIComponent(String(req.body.q || ''));
  if (!p || !u || u.email === ADMIN_EMAIL) return res.redirect(back);
  const a = req.body.action;
  if (a === 'suspend') { store.updateProfile(id, { suspended: true }); store.notify(id, 'admin', { title: 'Your page is hidden', body: 'An administrator hid your page. Contact us if you think this is a mistake.' }); }
  else if (a === 'unsuspend') { store.updateProfile(id, { suspended: false }); store.notify(id, 'admin', { title: 'Your page is visible again', body: 'An administrator restored your page.' }); }
  else if (a === 'feature') store.updateProfile(id, { featured: true });
  else if (a === 'unfeature') store.updateProfile(id, { featured: false });
  else if (a === 'verify') { store.updateProfile(id, { verify_status: 'verified', verified_at: new Date().toISOString(), photo_verified: true }); store.notify(id, 'verify', { title: 'You are verified', body: 'Your profile now carries the CP Global verified badge.', label: 'View my profile', url: '/' + p.username }); }
  else if (a === 'unverify') store.updateProfile(id, { verify_status: 'none', verified_at: null, photo_verified: false });
  else if (a === 'delete') store.deleteUser(id);
  audit(req, 'user.' + String(a || '').slice(0, 20), '@' + p.username);
  res.redirect(back);
});

app.get('/admin/settings', requireAdmin, (req, res) => res.render('admin-settings', { s: store.settings(), msg: req.query.m || null }));

app.post('/admin/settings', requireAdmin, checkCsrf, (req, res) => {
  const b = req.body;
  store.setSettings({
    announcement: String(b.announcement || '').trim().slice(0, 200),
    openTiers: b.openTiers === 'on', signupsOpen: b.signupsOpen === 'on',
    tier3USD: Math.max(1, parseFloat(b.tier3USD) || 5), tier3NGN: Math.max(100, parseInt(b.tier3NGN, 10) || 5000),
    tier3YearUSD: Math.max(1, parseFloat(b.tier3YearUSD) || 50), tier3YearNGN: Math.max(100, parseInt(b.tier3YearNGN, 10) || 50000),
    referralsNeeded: Math.min(50, Math.max(1, parseInt(b.referralsNeeded, 10) || 5))
  });
  audit(req, 'settings.save', '', 'USD ' + b.tier3USD + ', NGN ' + b.tier3NGN + ', open tiers ' + (b.openTiers === 'on' ? 'on' : 'off'));
  res.redirect('/admin/settings?m=Saved');
});

app.get('/admin/broadcast', requireAdmin, (req, res) => res.render('admin-broadcast', { msg: req.query.m || null }));

app.post('/admin/broadcast', requireAdmin, checkCsrf, (req, res) => {
  const title = String(req.body.title || '').trim().slice(0, 80);
  const body = String(req.body.body || '').trim().slice(0, 300);
  if (!title) return res.redirect('/admin/broadcast?m=' + encodeURIComponent('Add a title.'));
  let url = String(req.body.url || '').trim();
  if (!/^\/[A-Za-z0-9\/_\-?=&.]*$/.test(url)) url = '';
  const label = url ? (String(req.body.label || '').trim().slice(0, 30) || 'Open') : '';
  const key = 'bc' + Date.now();
  const all = store.allProfiles();
  all.forEach(p => store.notify(p.user_id, key, { title, body, label, url }));
  audit(req, 'broadcast.send', '', title);
  res.redirect('/admin/broadcast?m=' + encodeURIComponent('Sent to ' + all.length + ' people.'));
});

app.get('/admin/verify', requireAdmin, (req, res) => {
  res.render('admin-verify', { list: store.allProfiles().filter(p => p.verify_status === 'pending') });
});

app.get('/admin/verify/img/:id/:n', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const p = store.profileByUserId(id);
  const photo = req.params.n === 'photo';
  const buf = photo ? (p && p.has_photo ? store.photo(id) : null) : store.selfie(id, parseInt(req.params.n, 10));
  if (!buf) return res.sendStatus(404);
  res.set('Content-Type', photo ? p.photo_type : 'image/jpeg');
  res.set('Cache-Control', 'private, no-store');
  res.send(buf);
});

app.post('/admin/verify/:id', requireAdmin, checkCsrf, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const p = store.profileByUserId(id);
  if (!p || p.verify_status !== 'pending') return res.redirect('/admin/verify');
  const note = String(req.body.note || 'The photos did not match.').slice(0, 140);
  if (req.body.action === 'approve') {
    store.updateProfile(id, { verify_status: 'verified', verified_at: new Date().toISOString(), photo_verified: true, verify_note: '' });
    store.notify(id, 'verify', { title: 'You are verified', body: 'Your profile now carries the CP Global verified badge, and your photo can show on Google.', label: 'View my profile', url: '/' + p.username });
  } else {
    store.updateProfile(id, { verify_status: 'rejected', verify_note: note });
    store.notify(id, 'verify', { title: 'Verification did not pass', body: note + ' Try again with a clear, well-lit photo.', label: 'Try again', url: '/verify' });
  }
  store.clearSelfies(id);
  audit(req, 'verify.' + (req.body.action === 'approve' ? 'approve' : 'reject'), '@' + p.username);
  res.redirect('/admin/verify');
});

app.get('/welcome', requireAuth, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  if (p.onboarded) return res.redirect('/dashboard');
  const E = { dob: [3, 'Enter your date of birth to continue.'], country: [5, 'Enter your country to continue.'], other: [0, 'Tell us what you do.'] }[req.query.e];
  res.render('welcome', { p, CATS, GOALS, SOURCES, err: E ? E[1] : '', start: E ? E[0] : 0 });
});

app.post('/welcome', requireAuth, upload.single('photo'), checkCsrf, (req, res) => {
  const b = req.body;
  const redo = (code) => res.redirect('/welcome?e=' + code);
  const dob = String(b.dob || '').trim();
  const a = dob ? ageOf(dob) : null;
  if (!dob || isNaN(new Date(dob)) || a === null || a > 120 || new Date(dob) > new Date()) return redo('dob');
  if (a < 13) {
    store.deleteUser(req.user.id);
    res.clearCookie('cp');
    return res.render('message', { title: 'You must be 13 or older', text: 'CP Global is for people 13 and over, so this sign-up has been removed.' });
  }
  const country = String(b.country || '').trim().slice(0, 56);
  if (!country || !COUNTRIES.has(country)) return redo('country');
  const category = pick(b.category, CATS);
  const other = String(b.category_other || '').trim().slice(0, 40);
  if (category === 'Other' && !other) return redo('other');
  store.updateProfile(req.user.id, {
    country,
    city: String(b.city || '').trim().slice(0, 60) || null,
    show_age: b.show_age === 'on',
    category, category_other: category === 'Other' ? other : '',
    goal: pick(b.goal, GOALS), source: pick(b.source, SOURCES),
    onboarded: true
  }, dob);
  const type = req.file && sniffImage(req.file.buffer);
  if (type) store.setPhoto(req.user.id, req.file.buffer, type);
  store.notify(req.user.id, 'verify', { title: 'Verify your profile', body: 'Confirm it is really you to unlock your verified badge and show your photo on Google.', label: 'Verify now', url: '/verify' });
  res.redirect('/dashboard');
});

function pubProfile(req, res) {
  const p = myProfile(req.user.id);
  if (!p) { res.redirect('/login'); return null; }
  if (!p.onboarded) { res.redirect('/welcome'); return null; }
  return p;
}

app.get('/publish', requireAuth, (req, res) => {
  const p = pubProfile(req, res);
  if (p) res.render('publish', { p, live: isLive(p), open: tiersOpen(), unlocked: tier2Open(p), refs: counted(p.user_id), need: NEEDED(), plans: false, msg: req.query.m || null });
});

app.get('/publish/plans', requireAuth, (req, res) => {
  const p = pubProfile(req, res);
  if (p) res.render('publish', { p, live: isLive(p), open: tiersOpen(), unlocked: tier2Open(p), refs: counted(p.user_id), need: NEEDED(), plans: true, msg: req.query.m || null });
});

app.get('/publish/:tier', requireAuth, (req, res) => {
  const p = pubProfile(req, res);
  if (!p) return;
  const tier = parseInt(req.params.tier, 10);
  if ([1, 2, 3].indexOf(tier) < 0) return res.redirect('/publish/plans');
  res.render('publish-form', { p, tier, open: tier === 1 || tiersOpen() || (tier === 2 && tier2Open(p)) || (tier === 3 && p.paid_active), need: NEEDED(), refs: counted(p.user_id), CATS, msg: req.query.m || null, err: req.query.e || null });
});

app.post('/publish/:tier', requireAuth, checkCsrf, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  const b = req.body;
  const tier = Math.min(3, Math.max(1, parseInt(req.params.tier, 10) || 1));
  const goBack = (m, e) => res.redirect('/publish/' + tier + (e ? '?e=' : '?m=') + encodeURIComponent(m));
  const bio = String(b.bio || '').trim().slice(0, tier === 1 ? 20 : 150);
  if (hasLink(bio)) return goBack('Links are not allowed in your bio.', true);
  const category = pick(b.category, CATS) || p.category;
  const other = String(b.category_other || '').trim().slice(0, 40);
  if (category === 'Other' && !other) return goBack('Tell us what you do.', true);
  const f = {
    full_name: String(b.full_name || '').trim().slice(0, 60) || p.full_name,
    country: COUNTRIES.has(String(b.country || '').trim()) ? String(b.country).trim() : p.country,
    city: String(b.city || '').trim().slice(0, 60) || null,
    category, category_other: category === 'Other' ? other : '',
    show_name: b.show_name === 'on', show_country: b.show_country === 'on',
    show_photo: b.show_photo === 'on', show_age: b.show_age === 'on',
    bio
  };
  if (tier === 3) {
    f.bio_long = String(b.bio_long || '').trim().slice(0, 1000);
    f.achievements = String(b.achievements || '').split('\n').map(x => x.trim().slice(0, 100)).filter(Boolean).slice(0, 6).join('\n');
    f.links = [b.link1, b.link2, b.link3].map(cleanUrl).filter(Boolean);
    f.public_email = String(b.public_email || '').trim().slice(0, 120) || null;
    f.contact_address = String(b.contact_address || '').trim().slice(0, 200) || null;
    f.show_contact = b.show_contact === 'on';
    f.seo_title = String(b.seo_title || '').trim().slice(0, 60);
    f.seo_desc = String(b.seo_desc || '').trim().slice(0, 155);
    if (hasLink(f.seo_title + ' ' + f.seo_desc)) return goBack('Links are not allowed in the Google title or description.', true);
  }
  if (p.suspended) { store.updateProfile(req.user.id, f); return goBack('An administrator has hidden your page.', true); }
  if (tier === 2 && !tier2Open(p)) {
    store.updateProfile(req.user.id, f);
    return goBack('Saved. Invite ' + NEEDED() + ' friends who make their profiles live to unlock Tier 2.');
  }
  if (tier === 3 && !tiersOpen() && !p.paid_active) {
    store.updateProfile(req.user.id, f);
    return res.redirect('/pay');
  }
  const f2 = Object.assign({}, f, { unpublished: false, tier, status: p.paid_active ? 'active' : 'live' });
  store.updateProfile(req.user.id, f2);
  creditReferral(Object.assign({}, p, f2));
  store.notify(req.user.id, 'live', { title: 'You are live on Google', body: 'Your page is public. Google can take a few days to show it.', label: 'View my page', url: '/' + p.username });
  res.redirect('/dashboard?m=' + encodeURIComponent('You are live on Google.'));
});

app.post('/profile/offline', requireAuth, checkCsrf, (req, res) => {
  store.updateProfile(req.user.id, { unpublished: true });
  res.redirect('/dashboard?m=' + encodeURIComponent('Your profile is now hidden from Google.'));
});

app.post('/profile/online', requireAuth, checkCsrf, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  store.updateProfile(req.user.id, { unpublished: false });
  if (!isLive(Object.assign({}, p, { unpublished: false }))) return res.redirect('/publish');
  res.redirect('/dashboard?m=' + encodeURIComponent('You are live on Google again.'));
});

app.get('/photo/:username', async (req, res) => {
  const p = store.profileByUsername(req.params.username.toLowerCase());
  if (!p || !p.has_photo) return res.sendStatus(404);
  const owner = req.user && req.user.id === p.user_id;
  const pub = p.photo_verified && p.show_photo && isLive(p);
  if (!owner && !pub) return res.sendStatus(404);
  res.set('Content-Type', p.photo_type);
  res.set('Cache-Control', pub ? 'public, max-age=300' : 'private, no-store');
  res.send(store.photo(p.user_id));
});

app.get('/qr/:username', async (req, res) => {
  const u = req.params.username.toLowerCase();
  if (!store.profileByUsername(u)) return res.sendStatus(404);
  const svg = await QRCode.toString(BASE + '/' + u + '?s=qr', { type: 'svg', margin: 1, color: { dark: '#000000', light: '#ffffff' } });
  res.type('image/svg+xml').send(svg);
});

// ---------- Payments (Paystack) ----------
const PAYSTACK_KEY = () => String(process.env.PAYSTACK_SECRET_KEY || '').trim();
const payOn = () => !!PAYSTACK_KEY();
const payLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12 });
const settling = new Set();

function priceFor(country, period) {
  const S = store.settings(), ng = country === 'Nigeria';
  const major = period === 'year' ? (ng ? S.tier3YearNGN : S.tier3YearUSD) : (ng ? S.tier3NGN : S.tier3USD);
  return { currency: ng ? 'NGN' : 'USD', symbol: ng ? '₦' : '$', major, minor: Math.round(major * 100) };
}

async function paystack(method, pth, body) {
  const r = await fetch('https://api.paystack.co' + pth, {
    method,
    headers: { Authorization: 'Bearer ' + PAYSTACK_KEY(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.status) throw new Error(j.message || 'Paystack error ' + r.status);
  return j.data;
}

async function settlePayment(ref) {
  const rec = store.payment(ref);
  if (!rec) return { ok: false, msg: 'We could not find that payment.' };
  if (rec.status === 'success') return { ok: true, rec };
  if (settling.has(ref)) return { ok: true, rec };
  settling.add(ref);
  try {
    const d = await paystack('GET', '/transaction/verify/' + encodeURIComponent(ref));
    if (store.payment(ref).status === 'success') return { ok: true, rec };
    if (d.status !== 'success') {
      store.setPayment(ref, { status: d.status === 'abandoned' ? 'abandoned' : 'failed' });
      return { ok: false, msg: d.status === 'abandoned' ? 'The payment was not completed.' : 'The payment did not go through.' };
    }
    if (String(d.currency).toUpperCase() !== rec.currency || Number(d.amount) < rec.minor) {
      store.setPayment(ref, { status: 'mismatch' });
      return { ok: false, msg: 'The amount did not match. Contact support with reference ' + ref + '.' };
    }
    const p = store.profileByUserId(rec.user_id);
    if (!p) return { ok: false, msg: 'Account not found.' };
    const start = p.paid_active ? new Date(p.paid_until) : new Date();
    const end = new Date(start);
    if (rec.period === 'year') end.setFullYear(end.getFullYear() + 1); else end.setMonth(end.getMonth() + 1);
    store.setPayment(ref, { status: 'success', paid_at: new Date().toISOString(), channel: d.channel || '' });
    store.updateProfile(rec.user_id, { paid_until: end.toISOString(), status: 'active', tier: 3 });
    store.notify(rec.user_id, 'pay' + ref, { title: 'Payment received', body: 'Tier 3 is active until ' + end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + '. Reference ' + ref + '.', label: 'View my page', url: '/' + p.username });
    creditReferral(Object.assign({}, p, { status: 'active', tier: 3 }));
    return { ok: true, rec };
  } catch (e) {
    console.error('paystack', e.message);
    return { ok: false, msg: 'We could not confirm the payment yet. If you were charged, it will appear shortly.' };
  } finally { settling.delete(ref); }
}

app.get('/pay', requireAuth, (req, res) => {
  const p = pubProfile(req, res);
  if (!p) return;
  res.render('pay', { p, month: priceFor(p.country, 'month'), year: priceFor(p.country, 'year'), history: store.paymentsFor(p.user_id).filter(x => x.status === 'success').slice(0, 5), msg: req.query.m || null, err: req.query.e || null });
});

app.post('/pay/start', requireAuth, payLimit, checkCsrf, async (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  if (p.suspended) return res.redirect('/pay?e=' + encodeURIComponent('An administrator has hidden your page.'));
  if (!payOn()) return res.redirect('/pay?e=' + encodeURIComponent('Payments are not switched on yet.'));
  const period = req.body.period === 'year' ? 'year' : 'month';
  const pr = priceFor(p.country, period);
  const ref = 'cpg_' + p.user_id + '_' + crypto.randomBytes(6).toString('hex');
  try {
    const d = await paystack('POST', '/transaction/initialize', {
      email: store.userById(p.user_id).email, amount: pr.minor, currency: pr.currency, reference: ref,
      callback_url: BASE + '/pay/callback', metadata: { user_id: p.user_id, username: p.username, period }
    });
    store.addPayment({ ref, user_id: p.user_id, period, currency: pr.currency, minor: pr.minor, status: 'pending' });
    res.redirect(d.authorization_url);
  } catch (e) {
    console.error('paystack init', e.message);
    res.redirect('/pay?e=' + encodeURIComponent('Could not start the payment. Try again in a moment.'));
  }
});

app.get('/pay/callback', requireAuth, async (req, res) => {
  const ref = String(req.query.reference || req.query.trxref || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const rec = ref && store.payment(ref);
  if (!rec || rec.user_id !== req.user.id) return res.redirect('/pay?e=' + encodeURIComponent('We could not find that payment.'));
  const r = await settlePayment(ref);
  if (!r.ok) return res.redirect('/pay?e=' + encodeURIComponent(r.msg));
  res.redirect('/dashboard?m=' + encodeURIComponent('Payment received. Tier 3 is active.'));
});

app.post('/pay/webhook', express.raw({ type: '*/*', limit: '200kb' }), async (req, res) => {
  const key = PAYSTACK_KEY();
  if (!key || !Buffer.isBuffer(req.body)) return res.sendStatus(400);
  const sig = String(req.get('x-paystack-signature') || '');
  const h = crypto.createHmac('sha512', key).update(req.body).digest('hex');
  if (sig.length !== h.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(h))) return res.sendStatus(401);
  res.sendStatus(200);
  try {
    const ev = JSON.parse(req.body.toString('utf8'));
    if (ev.event === 'charge.success' && ev.data && ev.data.reference) await settlePayment(String(ev.data.reference));
  } catch (e) { console.error('webhook', e.message); }
});

app.get('/admin/payments', requireAdmin, (req, res) => {
  const all = store.allPayments();
  const totals = {};
  all.filter(x => x.status === 'success').forEach(x => { totals[x.currency] = (totals[x.currency] || 0) + x.minor / 100; });
  const list = all.slice(0, 100).map(x => { const pr = store.profileByUserId(x.user_id); return Object.assign({}, x, { username: pr ? pr.username : '(deleted)' }); });
  res.render('admin-payments', { list, totals, on: payOn() });
});

// ---------- Analytics ----------
app.get('/analytics', requireAuth, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  if (!p.onboarded) return res.redirect('/welcome');
  const days = store.statsFor(p.user_id, 30);
  const sum = (a, k) => a.reduce((t, x) => t + x[k], 0);
  const last7 = days.slice(-7);
  const max = Math.max(1, ...days.map(x => x.v));
  const best = days.reduce((b, x) => x.v > b.v ? x : b, days[0]);
  res.render('analytics', {
    p, days, max, best,
    t: { v30: sum(days, 'v'), u30: sum(days, 'u'), g30: sum(days, 'g'), q30: sum(days, 'q'), v7: sum(last7, 'v') },
    live: isLive(p), stories: store.storiesOf(p.user_id).length, ready: readiness(p), snip: snippet(p)
  });
});

// ---------- Stories ----------
const MAX_STORIES = 5;
function storyFields(b) {
  const title = String(b.title || '').trim().slice(0, 80);
  const body = String(b.body || '').replace(/\r/g, '').trim().slice(0, 3000);
  if (title.length < 3) return { title, body, error: 'Add a title of at least 3 characters.' };
  if (body.length < 50) return { title, body, error: 'Write at least 50 characters.' };
  if (hasLink(title + ' ' + body)) return { title, body, error: 'Links are not allowed in stories.' };
  return { title, body };
}

app.get('/stories', requireAuth, (req, res) => {
  const p = pubProfile(req, res);
  if (!p) return;
  res.render('stories', { p, list: store.storiesOf(p.user_id), can: p.tier === 3, max: MAX_STORIES, live: isLive(p), msg: req.query.m || null });
});

app.get('/stories/new', requireAuth, (req, res) => {
  const p = pubProfile(req, res);
  if (!p) return;
  if (p.tier !== 3) return res.redirect('/stories');
  if (store.storiesOf(p.user_id).length >= MAX_STORIES) return res.redirect('/stories?m=' + encodeURIComponent('You can have up to ' + MAX_STORIES + ' stories.'));
  res.render('story-edit', { p, s: null, v: { title: '', body: '' }, error: null });
});

app.get('/stories/:id/edit', requireAuth, (req, res) => {
  const p = pubProfile(req, res);
  if (!p) return;
  const s = store.storyById(p.user_id, parseInt(req.params.id, 10));
  if (!s) return res.redirect('/stories');
  res.render('story-edit', { p, s, v: s, error: null });
});

app.post('/stories', requireAuth, checkCsrf, (req, res) => {
  const p = myProfile(req.user.id);
  if (!p) return res.redirect('/login');
  if (p.tier !== 3) return res.redirect('/stories');
  const id = parseInt(req.body.id, 10) || 0;
  const existing = id ? store.storyById(p.user_id, id) : null;
  if (id && !existing) return res.redirect('/stories');
  if (!existing && store.storiesOf(p.user_id).length >= MAX_STORIES) return res.redirect('/stories?m=' + encodeURIComponent('You can have up to ' + MAX_STORIES + ' stories.'));
  const f = storyFields(req.body);
  if (f.error) return res.status(400).render('story-edit', { p, s: existing, v: f, error: f.error });
  store.saveStory(p.user_id, existing ? id : null, f);
  res.redirect('/stories?m=' + encodeURIComponent('Story saved.'));
});

app.post('/stories/:id/delete', requireAuth, checkCsrf, (req, res) => {
  store.deleteStory(req.user.id, parseInt(req.params.id, 10));
  res.redirect('/stories?m=' + encodeURIComponent('Story deleted.'));
});

app.get('/:username/stories/:slug', (req, res, next) => {
  const u = req.params.username.toLowerCase();
  if (!USERNAME_RE.test(u)) return next();
  const p = store.profileByUsername(u);
  const none = () => res.status(404).render('message', { title: 'Story not found', text: 'This story is not available.', noindex: true });
  if (!p || p.tier !== 3) return none();
  const owner = !!(req.user && req.user.id === p.user_id);
  if (!isLive(p) && !owner) return none();
  const s = store.storyBySlug(p.user_id, req.params.slug);
  if (!s) return none();
  const name = p.show_name && p.full_name ? p.full_name : '@' + p.username;
  const url = BASE + '/' + p.username + '/stories/' + s.slug;
  const ld = {
    '@context': 'https://schema.org', '@type': 'Article', headline: s.title,
    datePublished: s.created_at, dateModified: s.updated_at,
    author: { '@type': 'Person', name, url: BASE + '/' + p.username }, mainEntityOfPage: url
  };
  res.render('story', {
    p, s, name, owner, noindex: !isLive(p) || !listed(p),
    title: s.title + ' | ' + name + ' | CP Global',
    desc: s.body.replace(/\s+/g, ' ').slice(0, 155),
    canonical: url, ld: JSON.stringify(ld).replace(/</g, '\\u003c')
  });
});

// ---------- AI bio helper (Groq) ----------
const aiLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 12, keyGenerator: (req) => 'u' + req.user.id, message: { error: 'You have used the helper a lot. Try again in an hour.' } });
app.post('/api/ai/bio', requireAuth, aiLimit, async (req, res) => {
  if (req.get('x-csrf') !== req.user.c) return res.sendStatus(403);
  const key = process.env.GROQ_API_KEY;
  if (!key) return res.status(503).json({ error: 'The writing helper is not switched on yet.' });
  const p = myProfile(req.user.id);
  if (!p) return res.sendStatus(401);
  const field = req.body.field === 'bio_long' ? 'bio_long' : 'bio';
  if (field === 'bio_long' && p.tier !== 3) return res.status(403).json({ error: 'The long biography is part of Tier 3.' });
  const cap = field === 'bio_long' ? 1000 : (p.tier === 1 ? 20 : 150);
  const draft = String(req.body.draft || '').trim().slice(0, 700);
  if (draft.length < 5) return res.status(400).json({ error: 'Write a few words about yourself first.' });
  const tone = pick(req.body.tone, ['professional', 'friendly', 'bold']) || 'professional';
  const system = 'You write public profile bios. Use only the facts in the draft and the role given. Never invent achievements, numbers, employers or places. No links, emails, hashtags, emojis or quotation marks. Plain text, third person is not required. At most ' + cap + ' characters. Reply with the bio only.';
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile', temperature: 0.5, max_tokens: field === 'bio_long' ? 450 : 90,
        messages: [{ role: 'system', content: system }, { role: 'user', content: 'Role: ' + (p.category_label || 'not given') + '\nTone: ' + tone + '\nDraft: ' + draft }]
      })
    });
    const j = await r.json();
    let t = String(j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || '').replace(/["“”]/g, '').trim();
    if (field === 'bio') t = t.replace(/\s+/g, ' ');
    if (t.length > cap) { t = t.slice(0, cap); const k = t.lastIndexOf(' '); if (k > cap * 0.6) t = t.slice(0, k); t = t.replace(/[\s,;:-]+$/, ''); }
    if (!t || hasLink(t)) return res.status(502).json({ error: 'Try again. The helper gave an answer we cannot use.' });
    res.json({ text: t });
  } catch (e) {
    console.error('ai', e.message);
    res.status(502).json({ error: 'The helper is not available right now.' });
  }
});

app.get('/sitemap.xml', async (req, res) => {
  const liveP = store.allProfiles().filter(p => isLive(p) && listed(p));
  const byId = {};
  liveP.forEach(x => { byId[x.user_id] = x; });
  const urls = [BASE + '/', BASE + '/discover', BASE + '/how-it-works', BASE + '/features', BASE + '/plans', BASE + '/faq']
    .concat(liveP.map(x => BASE + '/' + x.username))
    .concat(store.allStories().filter(x => byId[x.user_id] && byId[x.user_id].tier === 3).map(x => BASE + '/' + byId[x.user_id].username + '/stories/' + x.slug));
  res.type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    urls.map(u => '<url><loc>' + u + '</loc></url>').join('') + '</urlset>');
});

app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send('User-agent: *\nDisallow: /dashboard\nDisallow: /api/\nDisallow: /pay\nDisallow: /analytics\nDisallow: /login\nDisallow: /register\nSitemap: ' + BASE + '/sitemap.xml\n');
});

app.get('/:username', async (req, res, next) => {
  const u = req.params.username.toLowerCase();
  if (!USERNAME_RE.test(u)) return next();
  const p = store.profileByUsername(u);
  if (!p) return next();
  const owner = !!(req.user && req.user.id === p.user_id);
  const preview = !isLive(p);
  if (preview && !owner) return res.render('message', { title: 'This page is paused', text: '@' + p.username + ' is not live right now.', noindex: true });
  if (!owner && !/bot|crawl|spider|slurp|preview|facebookexternalhit|curl|wget|monitor/i.test(req.get('user-agent') || '')) {
    let host = '';
    try { host = new URL(req.get('referer') || '').hostname; } catch (e) {}
    const src = req.query.s === 'qr' ? 'qr' : (/(^|\.)google\./.test(host) ? 'google' : 'other');
    const key = crypto.createHmac('sha256', SECRET).update(req.ip + '|' + (req.get('user-agent') || '')).digest('hex').slice(0, 16);
    store.incr(p.user_id, 'views');
    store.hit(p.user_id, src, key);
  }
  const stories = p.tier === 3 ? store.storiesOf(p.user_id) : [];
  const showName = p.show_name && p.full_name;
  const name = showName ? p.full_name : '@' + p.username;
  const photoPublic = p.photo_verified && p.show_photo && p.has_photo;
  const age = p.show_age ? ageOf(p.dob) : null;
  const country = p.show_country ? p.country : null;
  const bio = p.bio ? String(p.bio).slice(0, (p.tier || 1) === 1 ? 20 : 150) : '';
  const ach = p.tier === 3 ? String(p.achievements || '').split('\n').filter(Boolean) : [];
  const ld = { '@context': 'https://schema.org', '@type': 'Person', name, alternateName: '@' + p.username, url: BASE + '/' + p.username };
  if (photoPublic) ld.image = BASE + '/photo/' + p.username;
  if (country) ld.address = { '@type': 'PostalAddress', addressCountry: country };
  if (bio) ld.description = bio;
  if (p.tier >= 2 && p.category_label) ld.jobTitle = p.category_label;
  if (p.tier === 3 && p.links && p.links.length) ld.sameAs = p.links;
  if (ach.length) ld.award = ach;
  if (p.tier === 3 && p.show_contact && p.public_email) ld.email = p.public_email;
  const skills = p.tier >= 2 ? (p.skills || []) : [];
  const interests = p.tier >= 2 ? (p.interests || []) : [];
  const timeline = p.tier === 3 ? (p.timeline || []) : [];
  if (skills.length) ld.knowsAbout = skills;
  const theme = p.tier >= 2 && THEMES[p.theme] ? p.theme : 'default';
  const pageLd = { '@context': 'https://schema.org', '@type': 'ProfilePage', dateCreated: p.joined || undefined, mainEntity: Object.assign({}, ld, { '@context': undefined }) };
  res.render('profile', {
    p, name, country, age, photoPublic, ach, bio, owner, stories, preview, skills, interests, timeline, theme, listed: listed(p), noindex: preview || !listed(p), photoShown: photoPublic || (owner && p.has_photo), verified: p.verify_status === 'verified', vdate: p.verified_at,
    place: country ? [p.city, country].filter(Boolean).join(', ') : '',
    since: p.joined ? new Date(p.joined).getFullYear() : null,
    title: p.tier === 3 && p.seo_title ? p.seo_title : '@' + p.username + (showName ? ' | ' + p.full_name : '') + ' | CP Global',
    desc: p.tier === 3 && p.seo_desc ? p.seo_desc : bio ? bio : name + ' on CP Global' + (country ? ', ' + country : '') + '. Find @' + p.username + ' first.',
    canonical: BASE + '/' + p.username,
    image: photoPublic ? BASE + '/photo/' + p.username : null,
    ld: JSON.stringify(pageLd).replace(/</g, '\\u003c')
  });
});

app.use((req, res) => res.status(404).render('message', { title: 'Page not found', text: 'Check the address and try again.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('message', { title: 'Something went wrong', text: 'Try again in a moment.' });
});

store.ready()
  .then(async () => { if (ADMIN_EMAIL && process.env.ADMIN_PASSWORD) store.ensureAdmin(ADMIN_EMAIL, await bcrypt.hash(process.env.ADMIN_PASSWORD, 12)); })
  .then(() => app.listen(PORT, () => console.log('CP Global running on ' + BASE)))
  .catch(e => { console.error(e); process.exit(1); });
