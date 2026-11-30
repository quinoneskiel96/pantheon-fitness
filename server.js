'use strict';
// Pantheon Fitness: Express API + static single-page app.
const path = require('node:path');
const express = require('express');
const S = require('./services');
const { DB_PATH } = require('./db');
const { seedIfEmpty, DEV_PASSWORDS } = require('./seed');

const PROD = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '40mb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'DENY');
  next();
});

// ---------- auth middleware ----------
function tokenFrom(req) {
  const h = req.get('authorization') || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  return null;
}
function auth(req, res, next) {
  const user = S.userForToken(tokenFrom(req));
  if (!user) return res.status(401).json({ error: 'Please sign in' });
  req.user = user; req.token = tokenFrom(req);
  next();
}
const wrap = (fn) => (req, res, next) => {
  try { const out = fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); } catch (e) { next(e); }
};

// simple login rate limit per IP
const attempts = new Map();
function loginLimiter(req, res, next) {
  const key = req.ip; const now = Date.now();
  const a = (attempts.get(key) || []).filter((t) => now - t < 15 * 60e3);
  if (a.length >= 20) return res.status(429).json({ error: 'Too many sign-in attempts. Try again in a few minutes.' });
  a.push(now); attempts.set(key, a); next();
}

const api = express.Router();
api.get('/health', (req, res) => res.json({ ok: true, service: 'pantheon-fitness', time: new Date().toISOString() }));
api.get('/config', (req, res) => res.json({
  production: PROD,
  demoLogins: PROD ? [] : [
    { label: 'Coach (Professor)', email: 'coach@pantheon.example', password: DEV_PASSWORDS.coach },
    { label: 'Maya (Example)', email: 'maya@pantheon.example', password: DEV_PASSWORDS.maya },
    { label: 'Marcus (Example)', email: 'marcus@pantheon.example', password: DEV_PASSWORDS.marcus },
    { label: 'Priya (Example)', email: 'priya@pantheon.example', password: DEV_PASSWORDS.priya },
  ],
}));
api.post('/auth/login', loginLimiter, wrap((req) => S.login(req.body.email, req.body.password)));
api.post('/auth/logout', auth, wrap((req) => { S.logout(req.token); return { ok: true }; }));
api.post('/auth/password', auth, wrap((req) => { S.changePassword(req.user, req.body.current, req.body.next); return { ok: true }; }));
api.get('/me', auth, wrap((req) => ({ user: S.publicUser(req.user), unread: S.unreadCount(req.user) })));

// coach: client roster
api.get('/clients', auth, wrap((req) => S.listClients(req.user)));
api.post('/clients', auth, wrap((req) => S.createClient(req.user, req.body)));
api.delete('/clients/:id', auth, wrap((req) => { S.deleteClient(req.user, req.params.id); return { ok: true }; }));
api.post('/clients/:id/login', auth, wrap((req) => S.setClientLogin(req.user, req.params.id, req.body)));

// client-scoped (coach for own clients, client for self)
api.get('/clients/:id/overview', auth, wrap((req) => S.getClientOverview(req.user, req.params.id)));
api.get('/clients/:id/profile', auth, wrap((req) => S.getProfile(req.user, req.params.id)));
api.put('/clients/:id/profile', auth, wrap((req) => S.updateProfile(req.user, req.params.id, req.body)));

api.get('/clients/:id/goals', auth, wrap((req) => S.listGoals(req.user, req.params.id)));
api.post('/clients/:id/goals', auth, wrap((req) => S.createGoal(req.user, req.params.id, req.body)));
api.put('/goals/:gid', auth, wrap((req) => S.updateGoal(req.user, req.params.gid, req.body)));
api.delete('/goals/:gid', auth, wrap((req) => { S.deleteGoal(req.user, req.params.gid); return { ok: true }; }));

api.get('/clients/:id/measurements', auth, wrap((req) => S.listMeasurements(req.user, req.params.id)));
api.post('/clients/:id/measurements', auth, wrap((req) => S.addMeasurement(req.user, req.params.id, req.body)));
api.delete('/measurements/:mid', auth, wrap((req) => { S.deleteMeasurement(req.user, req.params.mid); return { ok: true }; }));

api.get('/clients/:id/programs', auth, wrap((req) => S.listPrograms(req.user, req.params.id)));
api.post('/clients/:id/programs', auth, wrap((req) => S.createProgram(req.user, req.params.id, req.body)));
api.put('/programs/:pid', auth, wrap((req) => S.updateProgram(req.user, req.params.pid, req.body)));
api.delete('/programs/:pid', auth, wrap((req) => { S.deleteProgram(req.user, req.params.pid); return { ok: true }; }));

api.get('/clients/:id/nutrition', auth, wrap((req) => S.nutritionDay(req.user, req.params.id, req.query.date)));
api.get('/clients/:id/nutrition/history', auth, wrap((req) => S.nutritionHistory(req.user, req.params.id, 14)));
api.put('/clients/:id/nutrition/targets', auth, wrap((req) => S.setTargets(req.user, req.params.id, req.body)));
api.post('/clients/:id/nutrition/food', auth, wrap((req) => S.addFood(req.user, req.params.id, req.body)));
api.post('/clients/:id/nutrition/water', auth, wrap((req) => S.addWater(req.user, req.params.id, req.body)));
api.delete('/food/:fid', auth, wrap((req) => { S.deleteFood(req.user, req.params.fid); return { ok: true }; }));

api.get('/clients/:id/messages', auth, wrap((req) => S.conversation(req.user, req.params.id)));
api.post('/clients/:id/messages', auth, wrap((req) => S.sendMessage(req.user, req.params.id, req.body)));

api.get('/clients/:id/checkins', auth, wrap((req) => S.listCheckins(req.user, req.params.id)));
api.post('/clients/:id/checkins', auth, wrap((req) => S.createCheckin(req.user, req.params.id, req.body)));
api.put('/checkins/:cid/feedback', auth, wrap((req) => S.checkinFeedback(req.user, req.params.cid, req.body)));
api.get('/photos/:pid', auth, (req, res, next) => {
  try {
    const { file, mime } = S.photoFile(req.user, req.params.pid);
    res.set('Cache-Control', 'private, max-age=3600'); res.type(mime); res.sendFile(file);
  } catch (e) { next(e); }
});

api.get('/clients/:id/journal', auth, wrap((req) => S.listJournal(req.user, req.params.id)));
api.put('/clients/:id/journal/:date', auth, wrap((req) => S.saveJournal(req.user, req.params.id, req.params.date, req.body)));
api.put('/journal/:jid/comment', auth, wrap((req) => S.journalComment(req.user, req.params.jid, req.body)));

api.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/api', api);

app.use(express.static(path.join(__dirname, 'public'), { maxAge: PROD ? '1h' : 0, index: 'index.html' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// error handler
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
});

seedIfEmpty();
app.listen(PORT, () => console.log(`Pantheon Fitness running on port ${PORT} (${PROD ? 'production' : 'development'}), db ${DB_PATH}`));
