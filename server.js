'use strict';
// Pantheon Fitness: Express API + static single-page app.
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const S = require('./services');
const F = require('./features');
const R = require('./rewards');
const Referral = require('./referral-source');
const FC = require('./form-checks');
const FF = require('./form-forge');
const DL = require('./daily-log');
const A = require('./assistant');
const MT = require('./macro-tracker');
const PN = require('./program-notes');
const media = require('./media');
const { DB_PATH } = require('./db');
const { seedIfEmpty, removeRetiredDemoClients, migrateCoachEmail, COACH_EMAIL, DEV_PASSWORDS } = require('./seed');

const PROD = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '20mb' }));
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
function mediaToken(req) {
  return tokenFrom(req) || (typeof req.query.token === 'string' && req.query.token) || null;
}
function mediaAuth(req, res, next) {
  const token = mediaToken(req);
  const user = S.userForToken(token);
  if (!user) return res.status(401).json({ error: 'Please sign in' });
  req.user = user; req.token = token;
  if ((user.status || 'active') !== 'active' && !PENDING_ALLOWED.has(req.path)) {
    return res.status(403).json({ error: 'Your application is waiting for Professor to review it.', pending: true });
  }
  next();
}
const videoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, media.TMP_DIR),
    filename: (req, file, cb) => cb(null, 'up-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex')),
  }),
  limits: { fileSize: media.VIDEO_MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const t = String(file.mimetype || '').toLowerCase();
    if (!t || t === 'application/octet-stream' || /video\/(mp4|quicktime|webm|x-quicktime)/.test(t)) cb(null, true);
    else cb(new S.HttpError(400, 'Videos must be MP4, MOV or WebM'));
  },
});
function acceptVideo(req, res, next) {
  videoUpload.single('video')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Videos must be 50 MB or less' });
    }
    const status = err.status || 400;
    res.status(status).json({ error: err.message || 'Upload failed' });
  });
}
const PENDING_ALLOWED = new Set(['/me', '/auth/logout']);
function auth(req, res, next) {
  const user = S.userForToken(tokenFrom(req));
  if (!user) return res.status(401).json({ error: 'Please sign in' });
  req.user = user; req.token = tokenFrom(req);
  // Pending / declined members can only read their own status and sign out.
  if ((user.status || 'active') !== 'active' && !PENDING_ALLOWED.has(req.path)) {
    return res.status(403).json({ error: 'Your application is waiting for Professor to review it.', pending: true });
  }
  next();
}
const wrapAsync = (fn) => (req, res, next) => { Promise.resolve().then(() => fn(req, res)).then((out) => { if (out !== undefined && !res.headersSent) res.json(out); }).catch(next); };
const wrap = (fn) => (req, res, next) => {
  try { const out = fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); } catch (e) { next(e); }
};

// simple in-memory rate limits per IP
function rateLimit(max, windowMs, message) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip; const now = Date.now();
    const a = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (a.length >= max) return res.status(429).json({ error: message });
    a.push(now); hits.set(key, a);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    next();
  };
}
const loginLimiter = rateLimit(20, 15 * 60e3, 'Too many sign-in attempts. Try again in a few minutes.');
const signupLimiter = rateLimit(Number(process.env.SIGNUP_RATE_LIMIT) || 5, 60 * 60e3, 'Too many sign-ups from this network. Try again later.');

const api = express.Router();
api.get('/health', (req, res) => res.json({ ok: true, service: 'pantheon-fitness', time: new Date().toISOString() }));
api.get('/config', (req, res) => res.json({
  production: PROD,
  demoLogins: PROD ? [] : [
    { label: 'Coach (Professor)', email: COACH_EMAIL, password: DEV_PASSWORDS.coach },
  ],
  referral_sources: Referral.SOURCES,
  referral_partners: Referral.publicPartners(),
}));
api.post('/auth/login', loginLimiter, wrap((req) => S.login(req.body.email || req.body.username || req.body.login, req.body.password)));
api.post('/auth/logout', auth, wrap((req) => { S.logout(req.token); return { ok: true }; }));
api.post('/auth/password', auth, wrap((req) => { S.changePassword(req.user, req.body.current, req.body.next); return { ok: true }; }));
api.get('/me', auth, wrap((req) => ({ user: S.publicUser(req.user), unread: S.unreadCount(req.user),
  pending_members: req.user.role === 'coach' ? F.listApplications(req.user).length : 0,
  unreviewed_checkins: req.user.role === 'coach' ? S.unreviewedCheckinCount(req.user) : 0,
  unreviewed_form_checks: req.user.role === 'coach' ? FC.unreviewedFormCheckCount(req.user) : 0,
  pain_alerts: req.user.role === 'coach' ? DL.openPainCount(req.user) : 0,
  apollo_drafts: req.user.role === 'coach' ? A.pendingDraftCount(req.user) : 0,
  features: FF.featuresFor(req.user) })));
api.post('/me/apollo-intro-seen', auth, wrap((req) => S.markApolloIntroSeen(req.user)));
api.post('/signup', signupLimiter, wrap((req) => F.signup(req.body || {})));

// coach: new member applications
api.get('/applications', auth, wrap((req) => F.listApplications(req.user)));
api.post('/applications/:id/approve', auth, wrap((req) => F.approveApplication(req.user, req.params.id)));
api.post('/applications/:id/decline', auth, wrap((req) => F.declineApplication(req.user, req.params.id)));
api.get('/referrals/tally', auth, wrap((req) => F.referralTally(req.user)));

// habits
api.get('/clients/:id/trophies', auth, wrap((req) => R.getTrophies(req.user, req.params.id)));
api.post('/clients/:id/trophies/seen', auth, wrap((req) => R.markSeen(req.user, req.params.id)));
api.get('/clients/:id/habits', auth, wrap((req) => F.listHabits(req.user, req.params.id, req.query.date)));
api.post('/clients/:id/habits', auth, wrap((req) => F.createHabit(req.user, req.params.id, req.body)));
api.put('/habits/:hid', auth, wrap((req) => F.updateHabit(req.user, req.params.hid, req.body)));
api.delete('/habits/:hid', auth, wrap((req) => { F.removeHabit(req.user, req.params.hid); return { ok: true }; }));
api.put('/habits/:hid/log/:date', auth, wrap((req) => F.logHabit(req.user, req.params.hid, req.params.date, req.body)));

// workouts
api.get('/exercise-library', auth, wrap(() => F.EXERCISE_LIBRARY));
api.get('/clients/:id/workouts', auth, wrap((req) => F.listWorkouts(req.user, req.params.id)));
api.post('/clients/:id/workouts', auth, wrap((req) => F.saveWorkout(req.user, req.params.id, req.body)));
api.get('/workouts/:wid', auth, wrap((req) => F.getWorkout(req.user, req.params.wid)));
api.delete('/workouts/:wid', auth, wrap((req) => { F.deleteWorkout(req.user, req.params.wid); return { ok: true }; }));
api.post('/clients/:id/exercises/last', auth, wrap((req) => F.lastPerformance(req.user, req.params.id, req.body.names)));
api.get('/clients/:id/exercises/history', auth, wrap((req) => F.exerciseHistory(req.user, req.params.id, req.query.name)));
api.get('/clients/:id/prs', auth, wrap((req) => F.personalRecords(req.user, req.params.id)));

// coach: client roster
api.get('/clients', auth, wrap((req) => S.listClients(req.user).map((c) => ({ ...c,
  habits: F.habitsFor(c.id, req.query.date && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : F.serverToday()).summary,
  ...F.workoutSummaryForClient(c.id), alerts: { ...DL.alertsFor(c.id), ...A.messageAlertsFor(c.id) } }))));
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

api.get('/program-templates', auth, wrap((req) => S.listProgramTemplates(req.user, req.query)));
api.get('/program-templates/:slug', auth, wrap((req) => S.getProgramTemplate(req.user, req.params.slug)));
api.get('/clients/:id/programs', auth, wrap((req) => S.listPrograms(req.user, req.params.id)));
api.post('/clients/:id/programs', auth, wrap((req) => S.createProgram(req.user, req.params.id, req.body)));
api.post('/clients/:id/programs/from-template', auth, wrap((req) => S.applyStarterProgram(req.user, req.params.id, (req.body || {}).slug)));
api.put('/programs/:pid', auth, wrap((req) => S.updateProgram(req.user, req.params.pid, req.body)));
api.delete('/programs/:pid', auth, wrap((req) => { S.deleteProgram(req.user, req.params.pid); return { ok: true }; }));

// Program-day workout sheets (My Program): a two-column table per program day per date. Clients edit their own; coach reads.
api.get('/clients/:id/program-sheets', auth, wrap((req) => PN.listSheets(req.user, req.params.id)));
api.put('/program-days/:dayId/sheets', auth, wrap((req) => PN.saveDaySheet(req.user, req.params.dayId, req.body || {})));
api.put('/program-sheets/:sid', auth, wrap((req) => PN.updateSheet(req.user, req.params.sid, req.body || {})));
api.delete('/program-sheets/:sid', auth, wrap((req) => PN.deleteSheet(req.user, req.params.sid)));
// Coach reaction/comment on a client's sheet (coach only; clients can only read them).
api.put('/program-sheets/:sid/feedback', auth, wrap((req) => PN.setSheetFeedback(req.user, req.params.sid, req.body || {})));

// Coach "My Training Log": the coach's own workout sheets, one per date. Coach only.
api.get('/coach/training-sheets', auth, wrap((req) => PN.listCoachSheets(req.user)));
api.put('/coach/training-sheets', auth, wrap((req) => PN.saveCoachSheet(req.user, req.body || {})));
api.put('/coach/training-sheets/:sid', auth, wrap((req) => PN.updateCoachSheet(req.user, req.params.sid, req.body || {})));
api.delete('/coach/training-sheets/:sid', auth, wrap((req) => PN.deleteCoachSheet(req.user, req.params.sid)));

api.get('/clients/:id/nutrition', auth, wrap((req) => S.nutritionDay(req.user, req.params.id, req.query.date)));
api.get('/clients/:id/nutrition/history', auth, wrap((req) => S.nutritionHistory(req.user, req.params.id, 14)));
api.put('/clients/:id/nutrition/targets', auth, wrap((req) => S.setTargets(req.user, req.params.id, req.body)));
api.post('/clients/:id/nutrition/food', auth, wrap((req) => S.addFood(req.user, req.params.id, req.body)));
api.post('/clients/:id/nutrition/water', auth, wrap((req) => S.addWater(req.user, req.params.id, req.body)));
api.put('/food/:fid', auth, wrap((req) => S.updateFood(req.user, req.params.fid, req.body || {})));
api.delete('/food/:fid', auth, wrap((req) => { S.deleteFood(req.user, req.params.fid); return { ok: true }; }));

api.get('/clients/:id/messages', auth, wrap((req) => S.conversation(req.user, req.params.id)));
api.post('/clients/:id/messages', auth, wrap((req) => {
  const msg = S.sendMessage(req.user, req.params.id, req.body);
  if (req.user.role === 'client') A.notifyClientMessage(req.user, msg); // fire-and-forget; never throws
  return msg;
}));

// Chat photo: the client in that chat or their coach (Bearer header, or ?token= for <img>). Never public.
api.get('/messages/:mid/image', mediaAuth, (req, res, next) => {
  try {
    const { file, mime } = S.messageImageFile(req.user, req.params.mid);
    media.sendFileRange(req, res, file, mime);
  } catch (e) { next(e); }
});

api.get('/checkins', auth, wrap((req) => S.listAllCheckins(req.user)));
api.get('/clients/:id/checkins', auth, wrap((req) => S.listCheckins(req.user, req.params.id)));
api.post('/clients/:id/checkins', auth, wrap((req) => S.createCheckin(req.user, req.params.id, req.body)));
api.get('/checkins/:cid', auth, wrap((req) => S.getCheckin(req.user, req.params.cid)));
api.put('/checkins/:cid/feedback', auth, wrap((req) => S.checkinFeedback(req.user, req.params.cid, req.body || {})));
api.get('/photos/:pid', mediaAuth, (req, res, next) => {
  try {
    const { file, mime } = S.photoFile(req.user, req.params.pid);
    media.sendFileRange(req, res, file, mime);
  } catch (e) { next(e); }
});

api.get('/form-checks', auth, wrap((req) => FC.listAllFormChecks(req.user)));
api.get('/clients/:id/form-checks', auth, wrap((req) => FC.listFormChecks(req.user, req.params.id)));
api.post('/clients/:id/form-checks', auth, acceptVideo, wrap((req) => FC.createFormCheck(req.user, req.params.id, {
  file: req.file, exercise_id: (req.body || {}).exercise_id, exercise_name: (req.body || {}).exercise_name, notes: (req.body || {}).notes,
})));
api.get('/form-checks/:id/video', mediaAuth, (req, res, next) => {
  try {
    const { file, mime } = FC.formCheckFile(req.user, req.params.id);
    media.sendFileRange(req, res, file, mime);
  } catch (e) { next(e); }
});
api.get('/form-checks/:id', auth, wrap((req) => FC.getFormCheck(req.user, req.params.id)));
api.post('/form-checks/:id/comments', auth, wrap((req) => FC.addFormCheckComment(req.user, req.params.id, req.body || {})));
api.put('/form-checks/:id/reply', auth, wrap((req) => FC.formCheckReply(req.user, req.params.id, req.body || {})));
api.delete('/form-checks/:id', auth, wrap((req) => FC.deleteFormCheck(req.user, req.params.id)));
api.get('/storage', auth, wrap((req) => FC.coachStorage(req.user)));

// Form Forge (beta): coach-only and behind a feature flag. Anyone else gets 404.
api.get('/form-tracker/status', auth, wrap((req) => FF.status(req.user)));
api.put('/form-tracker/setting', auth, wrap((req) => FF.setEnabled(req.user, !!(req.body || {}).enabled)));
api.post('/form-tracker/session', auth, (req, res, next) => { try { res.json(FF.startSession(req.user, req.token, req, res)); } catch (e) { next(e); } });
api.get('/form-tracker/draft-counts', auth, wrap((req) => FF.draftCounts(req.user)));
api.get('/form-checks/:id/analysis', auth, wrap((req) => FF.getAnalysis(req.user, req.params.id)));
api.post('/form-checks/:id/analysis', auth, wrapAsync((req) => FF.saveAnalysis(req.user, req.params.id, req.body || {})));
api.post('/form-check-drafts/:did/accept', auth, wrap((req) => FF.acceptDraft(req.user, req.params.did, req.body || {})));
api.post('/form-check-drafts/:did/dismiss', auth, wrap((req) => FF.dismissDraft(req.user, req.params.did)));

api.get('/clients/:id/journal', auth, wrap((req) => S.listJournal(req.user, req.params.id)));
api.put('/clients/:id/journal/:date', auth, wrap((req) => S.saveJournal(req.user, req.params.id, req.params.date, req.body)));
api.put('/journal/:jid/comment', auth, wrap((req) => S.journalComment(req.user, req.params.jid, req.body)));

// daily log, step-ups and the profile health form (client fills in; coach reads)
api.get('/clients/:id/daily-log', auth, wrap((req) => DL.getDay(req.user, req.params.id, req.query.date)));
api.put('/clients/:id/daily-log', auth, wrap((req) => DL.saveDay(req.user, req.params.id, req.query.date || (req.body || {}).date, req.body || {})));
api.get('/clients/:id/daily-log/week', auth, wrap((req) => DL.getWeek(req.user, req.params.id, req.query.start)));
api.get('/clients/:id/daily-log/recent', auth, wrap((req) => DL.recentDays(req.user, req.params.id)));
api.post('/clients/:id/daily-log/:date/pain-ack', auth, wrap((req) => DL.ackPain(req.user, req.params.id, req.params.date)));
api.get('/clients/:id/alerts', auth, wrap((req) => { S.assertClientAccess(req.user, req.params.id); return { ...DL.alertsFor(Number(req.params.id)), ...A.messageAlertsFor(Number(req.params.id)) }; }));
api.get('/clients/:id/step-ups', auth, wrap((req) => DL.listStepUps(req.user, req.params.id)));
api.post('/clients/:id/step-ups', auth, wrap((req) => DL.addStepUp(req.user, req.params.id, req.body || {})));
api.delete('/step-ups/:sid', auth, wrap((req) => DL.deleteStepUp(req.user, req.params.sid)));
api.get('/clients/:id/health-form', auth, wrap((req) => DL.getHealthForm(req.user, req.params.id)));
api.post('/clients/:id/health-form', auth, wrap((req) => DL.submitHealthForm(req.user, req.params.id, req.body || {})));


// ---------- Apollo assistant ----------
// Scoped assistant token: only the routes below. It is not a session and grants nothing else.
function assistantAuth(req, res, next) {
  if (!A.verifyAssistantToken(tokenFrom(req))) return res.status(401).json({ error: 'Invalid assistant token' });
  next();
}
const assistantLimiter = rateLimit(240, 60e3, 'Too many assistant requests. Slow down.');
const asst = [assistantLimiter, assistantAuth];
api.get('/assistant/clients', ...asst, wrap(() => A.listClientsForAssistant()));
api.get('/assistant/clients/:id/context', ...asst, wrap((req) => A.contextForAssistant(req.params.id)));
api.get('/assistant/clients/:id/messages', ...asst, wrap((req) => A.messagesForAssistant(req.params.id, req.query.limit)));
// Chat photo bytes for Apollo (e.g. meal photos to estimate macros). Only images attached to an active client's chat.
api.get('/assistant/messages/:id/image', ...asst, (req, res, next) => {
  try {
    const { file, mime } = A.assistantImageFile(req.params.id);
    media.sendFileRange(req, res, file, mime);
  } catch (e) { next(e); }
});
api.post('/assistant/drafts', ...asst, wrap((req) => A.createDraft(req.body || {})));
api.get('/assistant/drafts', ...asst, wrap((req) => A.listDrafts(req.query.status)));
// Direct reply: posts immediately as "Apollo · Pantheon assistant" unless the kill switch, pain/health guard or rate limit says use drafts.
api.post('/assistant/messages', ...asst, (req, res, next) => {
  try { res.status(201).json(A.sendDirect(req.body || {})); } catch (e) {
    if (e.use) return res.status(e.status).json({ error: e.message, use: e.use });
    next(e);
  }
});
// Macro tracker (2026-12-16): Apollo reads a client's food log and totals, and adds food entries (marked "Added by Apollo").
api.get('/assistant/clients/:id/food-logs', ...asst, wrap((req) => MT.foodLogsForAssistant(req.params.id, req.query)));
api.post('/assistant/clients/:id/food-logs', ...asst, wrap((req, res) => { res.status(201); return MT.addFoodForAssistant(req.params.id, req.body || {}); }));
api.all('/assistant/*', assistantLimiter, (req, res) => {
  if (!A.verifyAssistantToken(tokenFrom(req))) return res.status(401).json({ error: 'Invalid assistant token' });
  res.status(403).json({ error: 'The assistant token cannot use this endpoint' });
});

// coach: Apollo drafts queue (approve / discard). Nothing reaches a client until the coach approves.
const coachOnly = (req, res, next) => (req.user.role === 'coach' ? next() : res.status(403).json({ error: 'Not allowed' }));
api.get('/apollo-drafts', auth, coachOnly, wrap((req) => (req.query.status === 'sent' ? A.coachListDirect(req.user, req.query.limit) : A.coachListDrafts(req.user, req.query.status))));
api.post('/apollo-drafts/:id/approve', auth, coachOnly, wrap((req) => A.approveDraft(req.user, req.params.id, req.body || {})));
api.post('/apollo-drafts/:id/discard', auth, coachOnly, wrap((req) => A.discardDraft(req.user, req.params.id)));

api.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/api', api);

// Form Forge assets: never in public/. Served only to a signed-in coach with the flag on; test clips are not part of this folder.
app.use('/form-tracker', FF.assetGate, express.static(FF.DIR, { index: 'index.html', dotfiles: 'deny', setHeaders: FF.assetHeaders }));
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: PROD ? '1h' : 0, index: 'index.html',
  setHeaders: (res, file) => { if (/\.(html|webmanifest)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); },
}));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// error handler
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
});

module.exports = { app };

if (require.main === module) {
  removeRetiredDemoClients();
  migrateCoachEmail();
  seedIfEmpty();
  F.seedAmariHabits();
  app.listen(PORT, () => console.log(`Pantheon Fitness running on port ${PORT} (${PROD ? 'production' : 'development'}), db ${DB_PATH}`));
}
