const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pool = process.env.DATABASE_URL
  ? new (require('pg').Pool)({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;
const files = new Map();
const fileQueue = [];
let dbDirty = false;
let running = false;

const DIR = path.join(__dirname, 'data');
const PHOTOS = path.join(DIR, 'photos');
const FILE = path.join(DIR, 'db.json');
fs.mkdirSync(PHOTOS, { recursive: true });

let db = { seq: 0, users: [], profiles: [], notifications: [] };
if (fs.existsSync(FILE)) db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
db.notifications = db.notifications || [];
db.tickets = db.tickets || [];
db.requests = db.requests || [];
db.sessions = db.sessions || [];
db.stories = db.stories || [];
db.audit = db.audit || [];
db.payments = db.payments || [];
db.stats = db.stats || {};
const DEFAULTS = { announcement: '', openTiers: false, signupsOpen: true, tier3USD: 5, tier3NGN: 5000, tier3YearUSD: 50, tier3YearNGN: 50000, referralsNeeded: 5 };
db.settings = Object.assign({}, DEFAULTS, db.settings || {});
const VDIR = path.join(DIR, 'verify');
fs.mkdirSync(VDIR, { recursive: true });

async function kick() {
  if (!pool || running) return;
  running = true;
  try {
    while (fileQueue.length || dbDirty) {
      if (fileQueue.length) {
        const f = fileQueue.shift();
        if (f.del) await pool.query('delete from files where name=$1', [f.name]);
        else await pool.query('insert into files(name,data) values($1,$2) on conflict (name) do update set data=excluded.data', [f.name, f.data]);
      } else {
        dbDirty = false;
        await pool.query("insert into kv(k,v) values('db',$1) on conflict (k) do update set v=excluded.v", [JSON.stringify(db)]);
      }
    }
  } catch (e) { console.error('persist failed', e.message); }
  running = false;
}

async function load() {
  if (!pool) return;
  await pool.query('create table if not exists kv (k text primary key, v text not null)');
  await pool.query('create table if not exists files (name text primary key, data bytea not null)');
  const r = await pool.query("select v from kv where k='db'");
  if (r.rowCount) { db = JSON.parse(r.rows[0].v); db.notifications = db.notifications || []; db.tickets = db.tickets || []; db.requests = db.requests || []; db.sessions = db.sessions || []; db.stories = db.stories || []; db.audit = db.audit || []; db.payments = db.payments || []; db.stats = db.stats || {}; db.settings = Object.assign({}, DEFAULTS, db.settings || {}); }
  (await pool.query('select name, data from files')).rows.forEach(x => files.set(x.name, x.data));
}

function putFile(name, buf) {
  if (pool) { files.set(name, buf); fileQueue.push({ name, data: buf }); kick(); }
  else fs.writeFileSync(path.join(DIR, name), buf);
}
function getFile(name) {
  if (pool) return files.get(name) || null;
  const f = path.join(DIR, name);
  return fs.existsSync(f) ? fs.readFileSync(f) : null;
}
function delFile(name) {
  if (pool) { files.delete(name); fileQueue.push({ name, del: true }); kick(); }
  else { try { fs.unlinkSync(path.join(DIR, name)); } catch (e) {} }
}

let timer;
function saveSoon() { clearTimeout(timer); timer = setTimeout(save, 2000); }

function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, FILE);
  if (pool) { dbDirty = true; kick(); }
}

function secret() {
  const f = path.join(DIR, 'secret.txt');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'));
  return fs.readFileSync(f, 'utf8').trim();
}

function view(p) {
  if (!p) return null;
  const u = db.users.find(x => x.id === p.user_id);
  const paid = !!(p.paid_until && Date.parse(p.paid_until) > Date.now());
  const open = process.env.OPEN_TIERS === '1' || db.settings.openTiers;
  const tier = p.tier === 3 && !paid && !open ? 1 : (p.tier || 1);
  return Object.assign({}, p, { tier, tier_chosen: p.tier || 1, paid_active: paid, dob: u ? u.dob : null, joined: u ? u.created_at : null, category_label: p.category === 'Other' && p.category_other ? p.category_other : p.category, has_photo: !!p.photo_type });
}

function newRef() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = Array.from({ length: 6 }, () => A[crypto.randomInt(A.length)]).join(''); } while (db.profiles.some(p => p.ref_code === c));
  return c;
}

function createAccount(a) {
  if (db.users.some(u => u.email === a.email) || db.profiles.some(p => p.username === a.username)) {
    const e = new Error('duplicate');
    e.code = 'duplicate';
    throw e;
  }
  const id = ++db.seq;
  db.users.push({ id, email: a.email, password_hash: a.hash, google: !!a.google, dob: null, created_at: new Date().toISOString() });
  db.profiles.push({
    user_id: id, username: a.username, full_name: a.full_name, country: a.country || null,
    show_name: true, show_country: true, show_age: false, show_photo: true,
    photo_type: null, photo_verified: false, tier: 1, status: 'draft', onboarded: false, city: null, category: null, category_other: '', unpublished: false, goal: null, source: null,
    ref_code: newRef(), referred_by: a.referredBy || null, referral_counted: false, show_example: false,
    views: 0, shares: 0, verify_status: 'none', verified_at: null, verify_note: '', achievements: '', bio: '', bio_long: '', links: [], public_email: null, contact_address: null, show_contact: false,
    paid_until: null
  });
  save();
  notify(id, 'welcome', { title: 'Welcome to CP Global', body: 'Your account is ready. Finish your profile, then make it live on Google.', label: 'Go to dashboard', url: '/dashboard' });
  return id;
}

function notify(userId, key, n) {
  db.notifications = db.notifications.filter(x => !(x.user_id === userId && x.key === key));
  db.notifications.push({ id: ++db.seq, user_id: userId, key, title: n.title, body: n.body || '', label: n.label || '', url: n.url || '', read: false, at: new Date().toISOString() });
  save();
}

const seen = new Set();
let seenDay = '';
const today = () => new Date().toISOString().slice(0, 10);
function slugify(t) {
  return String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'story';
}

module.exports = {
  hit(userId, src, key) {
    const d = today();
    if (seenDay !== d) { seen.clear(); seenDay = d; }
    let isNew = false;
    if (key) {
      const k = userId + ':' + key;
      if (!seen.has(k)) { if (seen.size < 50000) seen.add(k); isNew = true; }
    }
    const all = db.stats[userId] = db.stats[userId] || {};
    const r = all[d] = all[d] || { v: 0, u: 0, g: 0, q: 0 };
    r.v++;
    if (isNew) r.u++;
    if (src === 'google') r.g++;
    if (src === 'qr') r.q++;
    const keys = Object.keys(all).sort();
    while (keys.length > 120) delete all[keys.shift()];
    saveSoon();
  },
  statsFor(userId, days) {
    const all = db.stats[userId] || {};
    const out = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
      const r = all[d] || {};
      out.push({ d, v: r.v || 0, u: r.u || 0, g: r.g || 0, q: r.q || 0 });
    }
    return out;
  },
  storiesOf: id => db.stories.filter(s => s.user_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at)).map(s => Object.assign({}, s)),
  storyById: (id, sid) => { const s = db.stories.find(x => x.user_id === id && x.id === sid); return s ? Object.assign({}, s) : null; },
  storyBySlug: (id, slug) => { const s = db.stories.find(x => x.user_id === id && x.slug === slug); return s ? Object.assign({}, s) : null; },
  saveStory(userId, sid, f) {
    const now = new Date().toISOString();
    let s = sid ? db.stories.find(x => x.user_id === userId && x.id === sid) : null;
    if (s) { s.title = f.title; s.body = f.body; s.updated_at = now; }
    else {
      const id = ++db.seq;
      s = { id, user_id: userId, title: f.title, body: f.body, slug: slugify(f.title) + '-' + id, created_at: now, updated_at: now };
      db.stories.push(s);
    }
    save();
    return Object.assign({}, s);
  },
  deleteStory(userId, sid) { db.stories = db.stories.filter(x => !(x.user_id === userId && x.id === sid)); save(); },
  audit(actor, action, target, details) {
    db.audit.push({ id: ++db.seq, at: new Date().toISOString(), actor: String(actor || ''), action: String(action || ''), target: String(target || ''), details: String(details || '').slice(0, 200) });
    if (db.audit.length > 500) db.audit = db.audit.slice(-500);
    save();
  },
  allAudit: () => db.audit.slice().reverse(),
  allStories: () => db.stories.map(s => Object.assign({}, s)),
  addPayment(r) { db.payments.push(Object.assign({ at: new Date().toISOString() }, r)); save(); },
  payment: ref => { const r = db.payments.find(x => x.ref === ref); return r ? Object.assign({}, r) : null; },
  setPayment(ref, f) { const r = db.payments.find(x => x.ref === ref); if (r) { Object.assign(r, f); save(); } },
  paymentsFor: id => db.payments.filter(x => x.user_id === id).sort((a, b) => b.at.localeCompare(a.at)).map(x => Object.assign({}, x)),
  allPayments: () => db.payments.slice().sort((a, b) => b.at.localeCompare(a.at)).map(x => Object.assign({}, x)),
  notify,
  profileByRefCode: c => view(db.profiles.find(p => p.ref_code === c)),
  referralsOf: id => db.profiles.filter(p => p.referred_by === id).map(view),
  ensureRef(id) { const p = db.profiles.find(x => x.user_id === id); if (p && !p.ref_code) { p.ref_code = newRef(); save(); } return p ? p.ref_code : null; },
  createSession(userId, device) {
    const id = crypto.randomBytes(12).toString('hex');
    db.sessions = db.sessions.filter(s => s.user_id !== userId || Date.now() - Date.parse(s.at) < 7 * 864e5);
    db.sessions.push({ id, user_id: userId, device, at: new Date().toISOString() });
    save();
    return id;
  },
  hasSession: (userId, sid) => db.sessions.some(s => s.user_id === userId && s.id === sid),
  sessionsFor: userId => db.sessions.filter(s => s.user_id === userId).map(s => Object.assign({}, s)).sort((a, b) => b.at.localeCompare(a.at)),
  revokeSession(userId, sid) { db.sessions = db.sessions.filter(s => !(s.user_id === userId && s.id === sid)); save(); },
  revokeOthers(userId, sid) { db.sessions = db.sessions.filter(s => s.user_id !== userId || s.id === sid); save(); },
  setPassword(userId, hash) { db.users.find(u => u.id === userId).password_hash = hash; save(); },
  addTicket(t) {
    const id = ++db.seq, now = new Date().toISOString();
    db.tickets.push({ id, user_id: t.user_id, name: t.name, email: t.email, topic: t.topic, subject: t.subject, status: 'open', created_at: now, updated_at: now, messages: [{ from: 'user', text: t.message, at: now }] });
    save();
    return id;
  },
  ticketsFor: userId => db.tickets.filter(t => t.user_id === userId).sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
  ticket: id => db.tickets.find(t => t.id === id) || null,
  allTickets: () => db.tickets.slice().sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
  replyTicket(id, from, text, status) {
    const t = db.tickets.find(x => x.id === id);
    if (!t) return;
    if (from && text) t.messages.push({ from, text, at: new Date().toISOString() });
    t.status = status;
    t.updated_at = new Date().toISOString();
    save();
  },
  addRequest(r) { db.requests.push(Object.assign({ id: ++db.seq, status: 'open', at: new Date().toISOString(), note: '' }, r)); save(); },
  allRequests: () => db.requests.slice().sort((a, b) => b.at.localeCompare(a.at)),
  resolveRequest(id, note) { const r = db.requests.find(x => x.id === id); if (r) { r.status = 'resolved'; r.note = note; save(); } },
  settings: () => db.settings,
  setSettings(o) { Object.assign(db.settings, o); save(); },
  allUsers: () => db.users.map(u => Object.assign({}, view(db.profiles.find(p => p.user_id === u.id)), { email: u.email, created_at: u.created_at })),
  deleteUser(id) {
    db.users = db.users.filter(u => u.id !== id);
    db.profiles = db.profiles.filter(p => p.user_id !== id);
    db.notifications = db.notifications.filter(n => n.user_id !== id);
    db.sessions = db.sessions.filter(s => s.user_id !== id);
    db.tickets = db.tickets.filter(t => t.user_id !== id);
    db.stories = db.stories.filter(x => x.user_id !== id);
    delete db.stats[id];
    delFile('photos/' + id);
    [1, 2].forEach(n => delFile('verify/' + id + '-' + n + '.jpg'));
    save();
  },
  ensureAdmin(email, hash) {
    const u = db.users.find(x => x.email === email);
    if (u) { u.password_hash = hash; save(); return u.id; }
    let name = 'cpadmin', k = 0;
    while (db.profiles.some(p => p.username === name)) name = 'cpadmin' + (++k);
    const id = createAccount({ email, hash, username: name, full_name: 'CP Global Admin', country: '' });
    db.profiles.find(x => x.user_id === id).onboarded = true;
    save();
    return id;
  },
  notifications: id => db.notifications.filter(x => x.user_id === id).map(x => Object.assign({}, x)).sort((a, b) => b.at.localeCompare(a.at)),
  unread: id => db.notifications.filter(x => x.user_id === id && !x.read).length,
  markRead(id) { db.notifications.forEach(x => { if (x.user_id === id) x.read = true; }); saveSoon(); },
  userById: id => db.users.find(u => u.id === id) || null,
  saveSelfies(id, bufs) { bufs.forEach((b, k) => putFile('verify/' + id + '-' + (k + 1) + '.jpg', b)); },
  selfie: (id, n) => getFile('verify/' + id + '-' + n + '.jpg'),
  clearSelfies(id) { [1, 2].forEach(n => delFile('verify/' + id + '-' + n + '.jpg')); },
  ready: load,
  secret,
  createAccount,
  setGoogle(id, hash) { const u = db.users.find(x => x.id === id); u.password_hash = hash; u.google = true; save(); },
  incr(userId, field) { const p = db.profiles.find(x => x.user_id === userId); if (p) { p[field] = (p[field] || 0) + 1; saveSoon(); } },
  userByEmail: email => db.users.find(u => u.email === email) || null,
  profileByUsername: u => view(db.profiles.find(p => p.username === u)),
  profileByUserId: id => view(db.profiles.find(p => p.user_id === id)),
  allProfiles: () => db.profiles.map(view),
  updateProfile(userId, fields, dob) {
    Object.assign(db.profiles.find(p => p.user_id === userId), fields);
    if (dob !== undefined) db.users.find(u => u.id === userId).dob = dob;
    save();
  },
  setPhoto(userId, buf, type) {
    putFile('photos/' + userId, buf);
    const p = db.profiles.find(x => x.user_id === userId);
    p.photo_type = type;
    p.photo_verified = false;
    p.verify_status = 'none';
    p.verified_at = null;
    save();
  },
  photo: userId => getFile('photos/' + userId)
};
