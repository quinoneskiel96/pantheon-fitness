/* Pantheon Fitness single-page app (vanilla JS). */
(() => {
'use strict';
const $app = document.getElementById('app');
const state = { token: localStorage.getItem('pf_token'), user: null, config: { demoLogins: [] }, charts: [] };

// ---------- helpers ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtDate = (d) => d ? new Date(d + (d.length === 10 ? 'T12:00:00' : 'Z')).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const fmtTime = (d) => d ? new Date(d.replace(' ', 'T') + 'Z').toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const n = (v, dp = 0) => (v === null || v === undefined || v === '' ? '–' : Number(v).toFixed(dp).replace(/\.0+$/, ''));
const formData = (form) => Object.fromEntries(new FormData(form).entries());
function toast(msg, err) {
  const t = document.getElementById('toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 2800);
}
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && path !== '/auth/login') { signOut(true); throw new Error('Please sign in again'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
function destroyCharts() { state.charts.forEach((c) => c.destroy()); state.charts = []; }
function chart(canvas, cfg) {
  if (!window.Chart || !canvas) return;
  Chart.defaults.color = '#9b978c'; Chart.defaults.borderColor = '#2c2c35';
  state.charts.push(new Chart(canvas, cfg));
}
function scale(name, value, max = 5) {
  return `<div class="scale" data-scale="${name}">${Array.from({ length: max }, (_, i) => i + 1)
    .map((i) => `<button type="button" class="${Number(value) === i ? 'on' : ''}" data-v="${i}">${i}</button>`).join('')}
    <input type="hidden" name="${name}" value="${esc(value ?? '')}"></div>`;
}
function bindScales(root) {
  root.querySelectorAll('.scale').forEach((s) => s.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    s.querySelector('input').value = b.dataset.v;
  }));
}
function modal(html, onMount) {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="card modal">${html}</div>`;
  bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-close]')) bg.remove(); });
  document.body.appendChild(bg); onMount && onMount(bg.firstElementChild, () => bg.remove());
}
async function loadPhoto(img) {
  try {
    const r = await fetch('/api/photos/' + img.dataset.photo, { headers: { Authorization: 'Bearer ' + state.token } });
    if (!r.ok) throw new Error(); img.src = URL.createObjectURL(await r.blob());
  } catch { img.alt = 'Photo unavailable'; }
}
function bindPhotos(root) {
  root.querySelectorAll('img[data-photo]').forEach((img) => {
    loadPhoto(img);
    img.addEventListener('click', () => { const lb = document.createElement('div'); lb.className = 'lightbox'; lb.innerHTML = `<img src="${img.src}">`; lb.onclick = () => lb.remove(); document.body.appendChild(lb); });
  });
}
function resizeImage(file, max = 1400) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not read ' + file.name));
      img.onload = () => {
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// ---------- auth ----------
function signOut(silent) {
  if (state.token && !silent) fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + state.token } }).catch(() => {});
  state.token = null; state.user = null; localStorage.removeItem('pf_token');
  location.hash = '#/'; render();
}
function renderLogin() {
  destroyCharts();
  const demos = state.config.demoLogins || [];
  $app.innerHTML = `<div class="login-wrap"><div class="card login">
    <div class="brand"><img src="/logo.svg" alt=""><div><b>PANTHEON FITNESS</b><span>COACH · CLIENT PORTAL</span></div></div>
    <form id="loginForm">
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button style="width:100%">Sign in</button>
    </form>
    ${demos.length ? `<div class="demo small muted">Example logins (development only):<br>${demos.map((d, i) => `<button class="ghost sm" data-demo="${i}">${esc(d.label)}</button>`).join('')}</div>` : ''}
  </div></div>`;
  const form = document.getElementById('loginForm');
  form.addEventListener('submit', run(async (e) => {
    e.preventDefault();
    const { token, user } = await api('/auth/login', { method: 'POST', body: formData(form) });
    state.token = token; state.user = user; localStorage.setItem('pf_token', token);
    location.hash = '#/'; render();
  }));
  $app.querySelectorAll('[data-demo]').forEach((b) => b.addEventListener('click', () => {
    const d = demos[b.dataset.demo]; form.email.value = d.email; form.password.value = d.password; form.requestSubmit();
  }));
}

// ---------- shell ----------
const CLIENT_NAV = [['home', 'Dashboard'], ['progress', 'Goals & Progress'], ['program', 'My Program'], ['nutrition', 'Nutrition'],
  ['checkins', 'Check-ins'], ['journal', 'Daily Journal'], ['messages', 'Messages'], ['profile', 'My Profile']];
const COACH_TABS = [['overview', 'Overview'], ['profile', 'Profile'], ['progress', 'Goals & Progress'], ['program', 'Program'],
  ['nutrition', 'Nutrition'], ['checkins', 'Check-ins'], ['journal', 'Journal'], ['messages', 'Messages']];

function shell(navHtml, mainHtml) {
  const u = state.user;
  $app.innerHTML = `<div class="shell"><aside class="side">
    <div class="brand"><img src="/logo.svg" alt=""><div><b>PANTHEON</b><span>FITNESS</span></div></div>
    <nav class="nav">${navHtml}</nav>
    <div class="who"><div>${esc(u.display_name)}</div><div class="muted small">${u.role === 'coach' ? 'Coach' : 'Client'} · ${esc(u.email)}</div>
      <div class="row" style="margin-top:8px"><button class="ghost sm" id="pwBtn">Password</button><button class="ghost sm" id="outBtn">Sign out</button></div></div>
  </aside><main class="main" id="main">${mainHtml}</main></div>`;
  document.getElementById('outBtn').onclick = () => signOut();
  document.getElementById('pwBtn').onclick = changePasswordModal;
  return document.getElementById('main');
}
function changePasswordModal() {
  modal(`<h2>Change password</h2><form id="pwf">
    <label>Current password<input name="current" type="password" required></label>
    <label>New password (8+ characters)<input name="next" type="password" minlength="8" required></label>
    <div class="row"><button>Save</button><button type="button" class="ghost" data-close>Cancel</button></div></form>`, (m, close) => {
    m.querySelector('form').addEventListener('submit', run(async (e) => {
      e.preventDefault(); await api('/auth/password', { method: 'POST', body: formData(e.target) }); close(); toast('Password updated');
    }));
  });
}

async function render() {
  destroyCharts();
  if (!state.token) return renderLogin();
  if (!state.user) {
    try { const me = await api('/me'); state.user = me.user; } catch { return renderLogin(); }
  }
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  try {
    if (state.user.role === 'coach') await renderCoach(parts); else await renderClient(parts);
  } catch (e) {
    const m = document.getElementById('main'); if (m) m.innerHTML = `<div class="empty">${esc(e.message)}</div>`; else toast(e.message, true);
  }
}
window.addEventListener('hashchange', render);

// ---------- client app ----------
async function renderClient(parts) {
  const tab = parts[0] || 'home';
  const me = await api('/me');
  const nav = CLIENT_NAV.map(([k, label]) => `<a href="#/${k}" class="${k === tab ? 'active' : ''}">${label}${k === 'messages' && me.unread ? `<span class="badge">${me.unread}</span>` : ''}</a>`).join('');
  const main = shell(nav, '<div class="muted">Loading…</div>');
  const id = state.user.id;
  const views = { home: viewHome, progress: viewProgress, program: viewProgram, nutrition: viewNutrition, checkins: viewCheckins,
    journal: viewJournal, messages: viewMessages, profile: viewProfile };
  await (views[tab] || viewHome)(main, id, false);
}

async function viewHome(el, id) {
  const o = await api(`/clients/${id}/overview`);
  const t = o.nutrition_today; const tg = t.targets && !t.targets.pending ? t.targets : null;
  const bf = o.goals.find((g) => g.metric === 'body_fat');
  el.innerHTML = `<h1>Welcome back, ${esc(o.client.name.replace(' (Example)', ''))}</h1>
    <p class="muted">Your coach: <span class="gold">${esc(o.coach?.display_name || '')}</span></p>
    <div class="grid g4 section">
      <div class="card"><div class="muted small">Current weight</div><div class="stat">${n(o.latest?.weight, 1)} <small>lb</small></div>
        <div class="small muted">Start ${n(o.first?.weight, 1)} lb</div></div>
      <div class="card"><div class="muted small">Body fat</div><div class="stat">${n(o.latest?.body_fat, 1)}<small>%</small></div>
        <div class="small muted">${bf ? `Goal ${bf.direction === 'decrease' ? 'under' : 'over'} ${n(bf.target_value, 1)}%` : ''}</div></div>
      <div class="card"><div class="muted small">Calories today</div><div class="stat">${n(t.totals.calories)} <small>/ ${tg ? n(tg.calories) : '–'}</small></div>
        <div class="small muted">Protein ${n(t.totals.protein)}${tg ? ' / ' + n(tg.protein) : ''} g</div></div>
      <div class="card"><div class="muted small">Water today</div><div class="stat">${n(t.water_oz)} <small>/ ${tg ? n(tg.water_oz) : '–'} oz</small></div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>Today's plan</h2>${o.program ? `<div class="muted small">${esc(o.program.name)}</div>${programPreview(o.program)}` : '<div class="empty">Your coach is building your program.</div>'}</div>
      <div class="card"><h2>Quick actions</h2><div class="grid" style="gap:8px">
        <a class="btn" href="#/journal" style="text-decoration:none;text-align:center">${o.journal_today ? 'Update' : 'Write'} today's journal</a>
        <a class="btn" href="#/nutrition" style="text-decoration:none;text-align:center">Log food & water</a>
        <a class="btn" href="#/checkins" style="text-decoration:none;text-align:center">Send a check-in</a>
        <a class="btn" href="#/messages" style="text-decoration:none;text-align:center">Message ${esc(o.coach?.display_name || 'coach')}${o.unread ? ` (${o.unread} new)` : ''}</a></div>
        ${o.last_checkin ? `<p class="small muted">Last check-in ${fmtDate(o.last_checkin.date)}${o.last_checkin.coach_feedback ? ` · Feedback: “${esc(o.last_checkin.coach_feedback)}”` : ''}</p>` : ''}
      </div>
    </div>
    <div class="card section" style="margin-top:16px"><h2>Goals</h2>${goalsList(o.goals)}</div>`;
}
function programPreview(p) {
  const days = p.days || []; if (!days.length) return '';
  const start = p.start_date ? new Date(p.start_date + 'T12:00:00') : new Date();
  const idx = ((Math.floor((Date.now() - start) / 864e5) % days.length) + days.length) % days.length;
  const d = days[idx];
  return `<h3 class="type-${esc(d.type)}">${esc(d.name)}</h3>${d.exercises.length ? `<ul>${d.exercises.map((e) => `<li>${esc(e.name)} <span class="muted">${esc([e.sets && e.sets + ' sets', e.reps].filter(Boolean).join(' × '))}</span></li>`).join('')}</ul>` : '<p class="muted">Recovery day.</p>'}`;
}
function goalProgress(g) {
  if (g.start_value == null || g.target_value == null || g.current_value == null || g.start_value === g.target_value) return 0;
  return Math.max(0, Math.min(100, ((g.current_value - g.start_value) / (g.target_value - g.start_value)) * 100));
}
function goalsList(goals, editable) {
  if (!goals.length) return '<div class="empty">No goals yet.</div>';
  return goals.map((g) => `<div style="margin-bottom:14px"><div class="row spread"><b>${esc(g.title)}</b>
    <span class="row"><span class="pill ${g.status === 'achieved' ? 'ok' : 'gold'}">${esc(g.status)}</span>
    ${editable ? `<button class="ghost sm" data-goal-edit="${g.id}">Edit</button>` : ''}</span></div>
    <div class="bar"><i style="width:${goalProgress(g)}%"></i></div>
    <div class="small muted">Start ${n(g.start_value, 1)}${esc(g.unit || '')} · Now ${n(g.current_value, 1)}${esc(g.unit || '')} · Target ${n(g.target_value, 1)}${esc(g.unit || '')}${g.due_date ? ' · by ' + fmtDate(g.due_date) : ''} · ${Math.round(goalProgress(g))}%</div></div>`).join('');
}

// ---------- Goals & progress ----------
async function viewProgress(el, id, isCoach) {
  const [goals, meas] = await Promise.all([api(`/clients/${id}/goals`), api(`/clients/${id}/measurements`)]);
  el.innerHTML = `${isCoach ? '' : '<h1>Goals & Progress</h1>'}
    <div class="grid g2 section">
      <div class="card"><h2>Weight (lb)</h2><canvas id="cw" height="200"></canvas></div>
      <div class="card"><h2>Body fat (%)</h2><canvas id="cb" height="200"></canvas></div>
    </div>
    <div class="grid g2">
      <div class="card"><div class="row spread"><h2>Goals</h2><button class="sm" id="addGoal">Add goal</button></div>${goalsList(goals, true)}</div>
      <div class="card"><h2>Log measurements</h2><form id="mf" class="grid g3" style="gap:0 12px">
        <label>Date<input name="date" type="date" value="${today()}"></label>
        <label>Weight (lb)<input name="weight" type="number" step="0.1"></label>
        <label>Body fat (%)<input name="body_fat" type="number" step="0.1"></label>
        <label>Waist (in)<input name="waist" type="number" step="0.1"></label>
        <label>Chest (in)<input name="chest" type="number" step="0.1"></label>
        <label>Hips (in)<input name="hips" type="number" step="0.1"></label>
        <label>Arms (in)<input name="arms" type="number" step="0.1"></label>
        <label>Thighs (in)<input name="thighs" type="number" step="0.1"></label>
        <label>Notes<input name="notes"></label>
        <div><button>Save</button></div></form></div>
    </div>
    <div class="card" style="margin-top:16px"><h2>History</h2>${meas.length ? `<table><tr><th>Date</th><th>Weight</th><th>BF%</th><th>Waist</th><th>Chest</th><th>Hips</th><th>Arms</th><th>Thighs</th><th>Notes</th><th></th></tr>
      ${meas.slice().reverse().map((m) => `<tr><td>${fmtDate(m.date)}</td><td>${n(m.weight, 1)}</td><td>${n(m.body_fat, 1)}</td><td>${n(m.waist, 1)}</td><td>${n(m.chest, 1)}</td><td>${n(m.hips, 1)}</td><td>${n(m.arms, 1)}</td><td>${n(m.thighs, 1)}</td><td class="small">${esc(m.notes)}</td>
      <td><button class="danger sm" data-mdel="${m.id}">✕</button></td></tr>`).join('')}</table>` : '<div class="empty">No measurements yet.</div>'}</div>`;
  const line = (key, color, goal) => {
    const pts = meas.filter((m) => m[key] != null);
    const ds = [{ label: key, data: pts.map((m) => m[key]), borderColor: color, backgroundColor: color + '33', fill: true, tension: .3, pointRadius: 3 }];
    if (goal) ds.push({ label: 'Target', data: pts.map(() => goal.target_value), borderColor: '#9b978c', borderDash: [6, 6], pointRadius: 0 });
    return { type: 'line', data: { labels: pts.map((m) => fmtDate(m.date)), datasets: ds }, options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: false } } } };
  };
  chart(el.querySelector('#cw'), line('weight', '#d4af37', goals.find((g) => g.metric === 'weight' && g.status === 'active')));
  chart(el.querySelector('#cb'), line('body_fat', '#f1d67a', goals.find((g) => g.metric === 'body_fat' && g.status === 'active')));
  el.querySelector('#mf').addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/measurements`, { method: 'POST', body: formData(e.target) }); toast('Saved'); viewProgress(el, id, isCoach); }));
  el.querySelectorAll('[data-mdel]').forEach((b) => b.addEventListener('click', run(async () => { if (!confirm('Delete this entry?')) return; await api('/measurements/' + b.dataset.mdel, { method: 'DELETE' }); viewProgress(el, id, isCoach); })));
  const refresh = () => viewProgress(el, id, isCoach);
  el.querySelector('#addGoal').onclick = () => goalModal(id, null, refresh);
  el.querySelectorAll('[data-goal-edit]').forEach((b) => b.addEventListener('click', () => goalModal(id, goals.find((g) => g.id == b.dataset.goalEdit), refresh)));
}
function goalModal(clientId, g, done) {
  g = g || { direction: 'decrease', status: 'active' };
  modal(`<h2>${g.id ? 'Edit goal' : 'New goal'}</h2><form class="grid g2" style="gap:0 12px">
    <label style="grid-column:1/-1">Title<input name="title" value="${esc(g.title)}" required></label>
    <label>Metric<select name="metric">${['body_fat', 'weight', 'waist', 'squat', 'bench', 'deadlift', 'hip_thrust', 'other'].map((m) => `<option ${g.metric === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
    <label>Unit<input name="unit" value="${esc(g.unit)}" placeholder="lb, %, in"></label>
    <label>Start<input name="start_value" type="number" step="0.1" value="${esc(g.start_value)}"></label>
    <label>Current<input name="current_value" type="number" step="0.1" value="${esc(g.current_value)}"></label>
    <label>Target<input name="target_value" type="number" step="0.1" value="${esc(g.target_value)}"></label>
    <label>Direction<select name="direction"><option ${g.direction === 'decrease' ? 'selected' : ''}>decrease</option><option ${g.direction === 'increase' ? 'selected' : ''}>increase</option></select></label>
    <label>Due date<input name="due_date" type="date" value="${esc(g.due_date)}"></label>
    <label>Status<select name="status">${['active', 'achieved', 'paused'].map((s) => `<option ${g.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
    <div class="row" style="grid-column:1/-1"><button>Save</button><button type="button" class="ghost" data-close>Cancel</button>
    ${g.id ? '<button type="button" class="danger" id="gdel">Delete</button>' : ''}</div></form>`, (m, close) => {
    m.querySelector('form').addEventListener('submit', run(async (e) => {
      e.preventDefault(); const body = formData(e.target);
      await api(g.id ? '/goals/' + g.id : `/clients/${clientId}/goals`, { method: g.id ? 'PUT' : 'POST', body }); close(); done();
    }));
    const del = m.querySelector('#gdel'); if (del) del.onclick = run(async () => { if (!confirm('Delete goal?')) return; await api('/goals/' + g.id, { method: 'DELETE' }); close(); done(); });
  });
}

// ---------- Program ----------
function programView(p) {
  return `<div class="row spread"><div><h2 style="margin:0">${esc(p.name)}</h2><div class="small muted">${p.start_date ? 'Started ' + fmtDate(p.start_date) : ''}</div></div>
    <span class="pill ${p.status === 'active' ? 'ok' : p.status === 'draft' ? 'warn' : ''}">${esc(p.status)}</span></div>
    ${p.description ? `<p class="muted">${esc(p.description)}</p>` : ''}
    ${p.days.map((d) => `<div class="day"><h3><span class="type-${esc(d.type)}">●</span>${esc(d.name)} <span class="pill">${esc(d.type)}</span></h3>
      ${d.notes ? `<p class="small muted">${esc(d.notes)}</p>` : ''}
      ${d.exercises.length ? `<table><tr><th>Exercise</th><th>Sets</th><th>Reps</th><th>Load</th><th>Rest</th><th>Notes</th></tr>
      ${d.exercises.map((e) => `<tr><td>${esc(e.name)}</td><td>${esc(e.sets)}</td><td>${esc(e.reps)}</td><td>${esc(e.load)}</td><td>${esc(e.rest)}</td><td class="small">${esc(e.notes)}</td></tr>`).join('')}</table>` : '<div class="muted small">Rest / recovery</div>'}</div>`).join('')}`;
}
async function viewProgram(el, id, isCoach) {
  const programs = await api(`/clients/${id}/programs`);
  if (!isCoach) {
    el.innerHTML = `<h1>My Program</h1>${programs.length ? `<div class="card">${programView(programs[0])}</div>` : '<div class="empty">Your coach is finalizing your program. It will show up here once it is active.</div>'}`;
    return;
  }
  el.innerHTML = `<div class="row spread section"><div class="muted">Clients only see the <b>active</b> program. Drafts stay private.</div><button id="newProg">New program</button></div>
    ${programs.length ? programs.map((p) => `<div class="card section">${programView(p)}<div class="row" style="margin-top:10px">
      <button class="sm" data-pedit="${p.id}">Edit</button>
      ${p.status !== 'active' ? `<button class="sm ghost" data-pact="${p.id}">Activate</button>` : `<button class="sm ghost" data-parch="${p.id}">Archive</button>`}
      <button class="sm danger" data-pdel="${p.id}">Delete</button></div></div>`).join('') : '<div class="empty">No programs yet.</div>'}`;
  const refresh = () => viewProgram(el, id, true);
  el.querySelector('#newProg').onclick = () => programEditor(el, id, { name: '', description: '', status: 'draft', days: [{ name: 'Day 1', type: 'lift', exercises: [{}] }] }, refresh);
  el.querySelectorAll('[data-pedit]').forEach((b) => b.onclick = () => programEditor(el, id, structuredClone(programs.find((p) => p.id == b.dataset.pedit)), refresh));
  el.querySelectorAll('[data-pact]').forEach((b) => b.onclick = run(async () => { await api('/programs/' + b.dataset.pact, { method: 'PUT', body: { status: 'active', start_date: today() } }); toast('Program activated: client can see it now'); refresh(); }));
  el.querySelectorAll('[data-parch]').forEach((b) => b.onclick = run(async () => { await api('/programs/' + b.dataset.parch, { method: 'PUT', body: { status: 'archived' } }); refresh(); }));
  el.querySelectorAll('[data-pdel]').forEach((b) => b.onclick = run(async () => { if (!confirm('Delete this program?')) return; await api('/programs/' + b.dataset.pdel, { method: 'DELETE' }); refresh(); }));
}
function programEditor(el, clientId, p, done) {
  const draw = () => {
    el.innerHTML = `<div class="card"><h2>${p.id ? 'Edit program' : 'New program'}</h2>
      <div class="grid g3" style="gap:0 12px"><label>Name<input id="pn" value="${esc(p.name)}"></label>
      <label>Status<select id="ps">${['draft', 'active', 'archived'].map((s) => `<option ${p.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label>Start date<input id="psd" type="date" value="${esc(p.start_date)}"></label></div>
      <label>Description<textarea id="pd">${esc(p.description)}</textarea></label>
      ${p.days.map((d, i) => `<div class="day" data-day="${i}"><div class="row">
        <input data-f="name" value="${esc(d.name)}" style="flex:2"><select data-f="type" style="flex:1">${['lift', 'cardio', 'rest'].map((t) => `<option ${d.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
        <button class="danger sm" data-rmday="${i}">Remove day</button></div>
        <input data-f="notes" placeholder="Day notes" value="${esc(d.notes)}" style="margin-top:6px">
        <table class="ex-edit" style="margin-top:6px"><tr><th>Exercise</th><th>Sets</th><th>Reps</th><th>Load</th><th>Rest</th><th>Notes</th><th></th></tr>
        ${(d.exercises || []).map((e, j) => `<tr data-ex="${j}">${['name', 'sets', 'reps', 'load', 'rest', 'notes'].map((f) => `<td><input data-e="${f}" value="${esc(e[f])}"></td>`).join('')}<td><button class="danger sm" data-rmex="${j}">✕</button></td></tr>`).join('')}</table>
        <button class="ghost sm" data-addex="${i}">+ Exercise</button></div>`).join('')}
      <div class="row"><button class="ghost" id="addDay">+ Day</button><span style="flex:1"></span><button class="ghost" id="cancel">Cancel</button><button id="save">Save program</button></div></div>`;
    el.querySelectorAll('[data-rmday]').forEach((b) => b.onclick = () => { collect(); p.days.splice(b.dataset.rmday, 1); draw(); });
    el.querySelectorAll('[data-addex]').forEach((b) => b.onclick = () => { collect(); (p.days[b.dataset.addex].exercises ||= []).push({}); draw(); });
    el.querySelectorAll('[data-rmex]').forEach((b) => b.onclick = () => { collect(); const di = b.closest('[data-day]').dataset.day; p.days[di].exercises.splice(b.dataset.rmex, 1); draw(); });
    el.querySelector('#addDay').onclick = () => { collect(); p.days.push({ name: `Day ${p.days.length + 1}`, type: 'lift', exercises: [{}] }); draw(); };
    el.querySelector('#cancel').onclick = done;
    el.querySelector('#save').onclick = run(async () => {
      collect(); if (!p.name.trim()) throw new Error('Give the program a name');
      await api(p.id ? '/programs/' + p.id : `/clients/${clientId}/programs`, { method: p.id ? 'PUT' : 'POST', body: p }); toast('Program saved'); done();
    });
  };
  const collect = () => {
    p.name = el.querySelector('#pn').value; p.status = el.querySelector('#ps').value; p.start_date = el.querySelector('#psd').value || null;
    p.description = el.querySelector('#pd').value;
    el.querySelectorAll('[data-day]').forEach((dEl) => {
      const d = p.days[dEl.dataset.day];
      dEl.querySelectorAll('[data-f]').forEach((i) => { d[i.dataset.f] = i.value; });
      d.exercises = [...dEl.querySelectorAll('[data-ex]')].map((r) => Object.fromEntries([...r.querySelectorAll('[data-e]')].map((i) => [i.dataset.e, i.value])));
    });
  };
  draw();
}

// ---------- Nutrition ----------
async function viewNutrition(el, id, isCoach, date) {
  date = date || today();
  const [d, hist] = await Promise.all([api(`/clients/${id}/nutrition?date=${date}`), api(`/clients/${id}/nutrition/history`)]);
  const t = d.targets; const showT = t && !t.pending;
  const macro = (label, val, target, unit) => {
    const pct = target ? Math.min(100, (val / target) * 100) : 0;
    return `<div class="card"><div class="muted small">${label}</div><div class="stat">${n(val)} <small>${showT && target ? '/ ' + n(target) : ''} ${unit}</small></div>
      <div class="bar ${target && val > target * 1.05 ? 'over' : ''}"><i style="width:${pct}%"></i></div></div>`;
  };
  el.innerHTML = `${isCoach ? '' : '<h1>Nutrition</h1>'}
    ${t && t.status === 'draft' ? `<div class="banner">${isCoach ? 'These targets are a <b>draft</b>. The client cannot see them until you set the status to active.' : 'Your coach is finalizing your nutrition targets. Keep logging in the meantime.'}</div>` : ''}
    <div class="row section"><label style="margin:0">Day <input type="date" id="nd" value="${date}"></label></div>
    <div class="grid g4 section">${macro('Calories', d.totals.calories, showT && t.calories, 'kcal')}${macro('Protein', d.totals.protein, showT && t.protein, 'g')}
      ${macro('Carbs', d.totals.carbs, showT && t.carbs, 'g')}${macro('Fat', d.totals.fat, showT && t.fat, 'g')}${macro('Water', d.water_oz, showT && t.water_oz, 'oz')}</div>
    <div class="grid g2 section">
      <div class="card"><h2>Food log</h2>${d.foods.length ? `<table><tr><th>Meal</th><th>Food</th><th>kcal</th><th>P</th><th>C</th><th>F</th><th></th></tr>
        ${d.foods.map((f) => `<tr><td>${esc(f.meal)}</td><td>${esc(f.food)}</td><td>${n(f.calories)}</td><td>${n(f.protein)}</td><td>${n(f.carbs)}</td><td>${n(f.fat)}</td><td><button class="danger sm" data-fdel="${f.id}">✕</button></td></tr>`).join('')}</table>` : '<div class="empty">Nothing logged for this day.</div>'}
        <form id="ff" class="grid g3" style="gap:0 10px;margin-top:12px">
          <label>Meal<select name="meal">${['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Pre-workout', 'Post-workout'].map((m) => `<option>${m}</option>`).join('')}</select></label>
          <label style="grid-column:span 2">Food<input name="food" required placeholder="e.g. Chicken, rice & broccoli"></label>
          <label>Calories<input name="calories" type="number"></label><label>Protein (g)<input name="protein" type="number"></label>
          <label>Carbs (g)<input name="carbs" type="number"></label><label>Fat (g)<input name="fat" type="number"></label>
          <div style="align-self:end;margin-bottom:10px"><button>Add food</button></div></form>
        <form id="wf" class="row" style="margin-top:6px"><input name="oz" type="number" placeholder="Water (oz)" style="max-width:160px">
          <button class="ghost">Add water</button>${[8, 16, 24].map((o) => `<button type="button" class="ghost sm" data-w="${o}">+${o}</button>`).join('')}</form></div>
      <div class="card"><h2>Last 14 days (kcal)</h2><canvas id="nh" height="220"></canvas>
        ${isCoach ? `<h2 style="margin-top:18px">Targets</h2><form id="tf" class="grid g3" style="gap:0 10px">
          <label>Calories<input name="calories" type="number" value="${esc(t?.calories)}"></label><label>Protein (g)<input name="protein" type="number" value="${esc(t?.protein)}"></label>
          <label>Carbs (g)<input name="carbs" type="number" value="${esc(t?.carbs)}"></label><label>Fat (g)<input name="fat" type="number" value="${esc(t?.fat)}"></label>
          <label>Water (oz)<input name="water_oz" type="number" value="${esc(t?.water_oz)}"></label>
          <label>Status<select name="status"><option ${t?.status !== 'active' ? 'selected' : ''}>draft</option><option ${t?.status === 'active' ? 'selected' : ''}>active</option></select></label>
          <label style="grid-column:1/-1">Notes<textarea name="notes">${esc(t?.notes)}</textarea></label><div><button>Save targets</button></div></form>`
          : (showT && t.notes ? `<p class="small muted">Coach notes: ${esc(t.notes)}</p>` : '')}</div></div>`;
  const again = (dt) => viewNutrition(el, id, isCoach, dt || date);
  el.querySelector('#nd').onchange = (e) => again(e.target.value);
  chart(el.querySelector('#nh'), { type: 'bar', data: { labels: hist.map((h) => fmtDate(h.date)), datasets: [{ data: hist.map((h) => h.calories), backgroundColor: '#d4af37aa' },
    ...(showT && t.calories ? [{ type: 'line', data: hist.map(() => t.calories), borderColor: '#9b978c', borderDash: [6, 6], pointRadius: 0 }] : [])] }, options: { plugins: { legend: { display: false } } } });
  el.querySelector('#ff').addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/nutrition/food`, { method: 'POST', body: { ...formData(e.target), date } }); again(); }));
  el.querySelector('#wf').addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/nutrition/water`, { method: 'POST', body: { oz: e.target.oz.value, date } }); again(); }));
  el.querySelectorAll('[data-w]').forEach((b) => b.onclick = run(async () => { await api(`/clients/${id}/nutrition/water`, { method: 'POST', body: { oz: b.dataset.w, date } }); again(); }));
  el.querySelectorAll('[data-fdel]').forEach((b) => b.onclick = run(async () => { await api('/food/' + b.dataset.fdel, { method: 'DELETE' }); again(); }));
  const tf = el.querySelector('#tf'); if (tf) tf.addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/nutrition/targets`, { method: 'PUT', body: formData(e.target) }); toast('Targets saved'); again(); }));
}

// ---------- Check-ins ----------
async function viewCheckins(el, id, isCoach) {
  const list = await api(`/clients/${id}/checkins`);
  el.innerHTML = `${isCoach ? '' : '<h1>Check-ins</h1>'}
    ${!isCoach ? `<div class="card section"><h2>New check-in</h2><form id="cf">
      <div class="grid g3" style="gap:0 12px"><label>Date<input name="date" type="date" value="${today()}"></label>
      <label>Weight (lb)<input name="weight" type="number" step="0.1"></label><label>Body fat (%)<input name="body_fat" type="number" step="0.1"></label></div>
      <div class="grid g3" style="gap:0 12px"><label>Energy (1-5)${scale('energy')}</label><label>Sleep quality (1-5)${scale('sleep')}</label>
      <label>Plan adherence (%)<input name="adherence" type="number" min="0" max="100"></label></div>
      <label>Wins this week<textarea name="wins"></textarea></label><label>Struggles<textarea name="struggles"></textarea></label>
      <label>Anything else for ${esc('Professor')}?<textarea name="notes"></textarea></label>
      <label>Progress photos (front, side, back: up to 6)<input type="file" id="cph" accept="image/*" multiple></label>
      <div class="photos" id="prev"></div><button id="csub">Send check-in</button></form></div>` : ''}
    ${list.length ? list.map((c) => `<div class="card section"><div class="row spread"><h3>${fmtDate(c.date)}</h3>
      <span class="small muted">${c.weight != null ? n(c.weight, 1) + ' lb' : ''}${c.body_fat != null ? ' · ' + n(c.body_fat, 1) + '% BF' : ''}</span></div>
      <div class="small muted">Energy ${n(c.energy)}/5 · Sleep ${n(c.sleep)}/5 · Adherence ${n(c.adherence)}%</div>
      ${c.wins ? `<p><b>Wins:</b> ${esc(c.wins)}</p>` : ''}${c.struggles ? `<p><b>Struggles:</b> ${esc(c.struggles)}</p>` : ''}${c.notes ? `<p><b>Notes:</b> ${esc(c.notes)}</p>` : ''}
      ${c.photos.length ? `<div class="photos">${c.photos.map((p) => `<img data-photo="${p.id}" alt="Progress photo">`).join('')}</div>` : ''}
      ${isCoach ? `<form data-fb="${c.id}" class="row" style="margin-top:10px"><textarea name="coach_feedback" placeholder="Feedback for the client" style="flex:1">${esc(c.coach_feedback)}</textarea><button class="sm">Save feedback</button></form>`
        : (c.coach_feedback ? `<div class="banner" style="margin-top:10px"><b>Professor:</b> ${esc(c.coach_feedback)}</div>` : '<div class="small muted">Awaiting coach feedback</div>')}
    </div>`).join('') : '<div class="empty">No check-ins yet.</div>'}`;
  bindPhotos(el); bindScales(el);
  el.querySelectorAll('[data-fb]').forEach((f) => f.addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/checkins/${f.dataset.fb}/feedback`, { method: 'PUT', body: formData(f) }); toast('Feedback saved'); })));
  const cf = el.querySelector('#cf'); if (!cf) return;
  let photos = [];
  el.querySelector('#cph').onchange = run(async (e) => {
    const files = [...e.target.files].slice(0, 6);
    photos = await Promise.all(files.map(async (f, i) => ({ data: await resizeImage(f), pose: ['front', 'side', 'back'][i] || 'other' })));
    el.querySelector('#prev').innerHTML = photos.map((p) => `<img src="${p.data}" alt="">`).join('');
  });
  cf.addEventListener('submit', run(async (e) => {
    e.preventDefault(); const btn = el.querySelector('#csub'); btn.disabled = true; btn.textContent = 'Sending…';
    try { await api(`/clients/${id}/checkins`, { method: 'POST', body: { ...formData(cf), photos } }); toast('Check-in sent to Professor'); viewCheckins(el, id, isCoach); }
    finally { btn.disabled = false; btn.textContent = 'Send check-in'; }
  }));
}

// ---------- Journal ----------
async function viewJournal(el, id, isCoach) {
  const entries = await api(`/clients/${id}/journal`);
  const t = entries.find((e) => e.date === today()) || {};
  el.innerHTML = `${isCoach ? '' : '<h1>Daily Journal</h1>'}
    ${!isCoach ? `<div class="card section"><h2>${fmtDate(today())}</h2><form id="jf">
      <div class="grid g4" style="gap:0 12px"><label>Mood${scale('mood', t.mood)}</label><label>Energy${scale('energy', t.energy)}</label>
      <label>Soreness${scale('soreness', t.soreness)}</label><label>Sleep (hours)<input name="sleep_hours" type="number" step="0.5" value="${esc(t.sleep_hours)}"></label></div>
      <label class="row" style="color:var(--text)"><input type="checkbox" name="workout_done" ${t.workout_done ? 'checked' : ''}> Completed today's workout</label>
      <label>Workout notes<textarea name="workout_notes" placeholder="Lifts, weights, cardio time, how it felt">${esc(t.workout_notes)}</textarea></label>
      <label>Journal<textarea name="body" style="min-height:130px" placeholder="How did today go? Food, stress, wins, anything on your mind.">${esc(t.body)}</textarea></label>
      <button>${t.id ? 'Update entry' : 'Save entry'}</button></form></div>` : ''}
    ${entries.length ? entries.map((j) => `<div class="card section"><div class="row spread"><h3>${fmtDate(j.date)}</h3>
      <span class="row">${j.workout_done ? '<span class="pill ok">Workout ✓</span>' : '<span class="pill">No workout</span>'}</span></div>
      <div class="small muted">Mood ${n(j.mood)}/5 · Energy ${n(j.energy)}/5 · Soreness ${n(j.soreness)}/5 · Sleep ${n(j.sleep_hours, 1)} h</div>
      ${j.workout_notes ? `<p><b>Workout:</b> ${esc(j.workout_notes)}</p>` : ''}${j.body ? `<p style="white-space:pre-wrap">${esc(j.body)}</p>` : ''}
      ${isCoach ? `<form data-jc="${j.id}" class="row"><input name="coach_comment" placeholder="Comment for the client" value="${esc(j.coach_comment)}" style="flex:1"><button class="sm">Save</button></form>`
        : (j.coach_comment ? `<div class="banner"><b>Professor:</b> ${esc(j.coach_comment)}</div>` : '')}</div>`).join('') : '<div class="empty">No journal entries yet.</div>'}`;
  bindScales(el);
  el.querySelectorAll('[data-jc]').forEach((f) => f.addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/journal/${f.dataset.jc}/comment`, { method: 'PUT', body: formData(f) }); toast('Comment saved'); })));
  const jf = el.querySelector('#jf'); if (jf) jf.addEventListener('submit', run(async (e) => {
    e.preventDefault(); const b = formData(jf); b.workout_done = jf.workout_done.checked;
    await api(`/clients/${id}/journal/${today()}`, { method: 'PUT', body: b }); toast('Journal saved'); viewJournal(el, id, isCoach);
  }));
}

// ---------- Messages ----------
async function viewMessages(el, id, isCoach) {
  const c = await api(`/clients/${id}/messages`);
  const other = isCoach ? c.client?.name : c.coach?.display_name;
  el.innerHTML = `${isCoach ? '' : `<h1>Messages</h1>`}<div class="card"><h2>${esc(other || '')}</h2>
    <div class="chat" id="chat">${c.messages.length ? c.messages.map((m) => `<div class="msg ${m.sender_id === state.user.id ? 'mine' : ''}">${esc(m.body)}
      <div class="meta">${m.sender_id === state.user.id ? 'You' : esc(other)} · ${fmtTime(m.created_at)}</div></div>`).join('') : '<div class="empty">No messages yet. Say hi!</div>'}</div>
    <form class="composer" id="mf"><textarea name="body" placeholder="Write a message…" required></textarea><button>Send</button></form></div>`;
  const chat = el.querySelector('#chat'); chat.scrollTop = chat.scrollHeight;
  const f = el.querySelector('#mf');
  f.body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); f.requestSubmit(); } });
  f.addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/messages`, { method: 'POST', body: formData(f) }); viewMessages(el, id, isCoach); }));
}

// ---------- Profile ----------
const PROFILE_FORM = [['age', 'Age', 'number'], ['sex', 'Sex'], ['height_in', 'Height (in)', 'number'], ['phone', 'Phone'],
  ['start_weight', 'Starting weight (lb)', 'number'], ['start_body_fat', 'Starting body fat (%)', 'number'], ['occupation', 'Occupation'],
  ['experience', 'Training experience'], ['training_schedule', 'Training schedule'], ['sleep', 'Typical sleep'], ['stress', 'Stress level'],
  ['goal_summary', 'Goals in their words', 'area'], ['motivation', 'Motivation / why', 'area'], ['injuries', 'Injuries & limitations', 'area'],
  ['medical', 'Medical notes', 'area'], ['preferences', 'Food preferences / restrictions', 'area']];
async function viewProfile(el, id, isCoach) {
  const p = await api(`/clients/${id}/profile`);
  el.innerHTML = `${isCoach ? '' : '<h1>My Profile</h1>'}<form id="pf" class="card"><div class="grid g3" style="gap:0 12px">
    ${isCoach ? `<label>Name<input name="name" value="${esc(p.name)}"></label>` : ''}
    ${PROFILE_FORM.map(([k, l, t]) => t === 'area' ? `<label style="grid-column:1/-1">${l}<textarea name="${k}">${esc(p[k])}</textarea></label>`
      : `<label>${l}<input name="${k}" ${t === 'number' ? 'type="number" step="0.1"' : ''} value="${esc(p[k])}"></label>`).join('')}
    ${isCoach ? `<label>Status<select name="status">${['active', 'paused', 'onboarding', 'former'].map((s) => `<option ${p.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label style="grid-column:1/-1">Private coach notes (client never sees these)<textarea name="coach_notes">${esc(p.coach_notes)}</textarea></label>` : ''}
    </div><button>Save profile</button></form>
    ${isCoach ? `<div class="card" style="margin-top:16px"><h2>Client login</h2><p class="muted small">${p.has_login ? 'This client can sign in.' : 'This client does not have a login yet.'} Setting a password signs them out everywhere.</p>
      <form id="lf" class="grid g3" style="gap:0 12px"><label>Login email<input name="email" type="email" value="${esc(p.email)}"></label>
      <label>New password (8+)<input name="password" type="text" minlength="8" required></label><div style="align-self:end;margin-bottom:10px"><button>${p.has_login ? 'Reset password' : 'Create login'}</button></div></form>
      <button class="danger sm" id="delc" style="margin-top:10px">Delete client</button></div>` : ''}`;
  el.querySelector('#pf').addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/profile`, { method: 'PUT', body: formData(e.target) }); toast('Profile saved'); }));
  const lf = el.querySelector('#lf'); if (lf) lf.addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/login`, { method: 'POST', body: formData(lf) }); toast('Login saved. Share it with the client privately.'); viewProfile(el, id, isCoach); }));
  const dc = el.querySelector('#delc'); if (dc) dc.onclick = run(async () => { if (prompt(`Type DELETE to permanently remove ${p.name} and all their data.`) !== 'DELETE') return; await api('/clients/' + id, { method: 'DELETE' }); location.hash = '#/'; });
}

// ---------- coach app ----------
async function renderCoach(parts) {
  const me = await api('/me');
  const section = parts[0] || 'clients';
  const nav = `<a href="#/clients" class="${section === 'clients' ? 'active' : ''}">Clients</a>
    <a href="#/inbox" class="${section === 'inbox' ? 'active' : ''}">Inbox${me.unread ? `<span class="badge">${me.unread}</span>` : ''}</a>`;
  const main = shell(nav, '<div class="muted">Loading…</div>');
  if (section === 'client' && parts[1]) return coachClient(main, Number(parts[1]), parts[2] || 'overview');
  if (section === 'inbox') return coachInbox(main);
  return coachRoster(main);
}
async function coachRoster(el) {
  const clients = await api('/clients');
  const card = (c) => `<div class="card click" data-open="${c.id}"><div class="row spread"><h3 style="margin:0">${esc(c.name)}</h3>
    <span class="row">${c.is_example ? '<span class="pill">Example</span>' : '<span class="pill gold">Client</span>'}${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</span></div>
    <div class="small muted" style="margin:6px 0">${esc(c.goal_summary || '')}</div>
    <div class="row small"><span>${n(c.latest?.weight, 1)} lb</span><span>${n(c.latest?.body_fat, 1)}% BF</span>
    <span class="muted">${c.last_checkin ? 'Check-in ' + fmtDate(c.last_checkin) : 'No check-ins yet'}</span>${c.has_login ? '' : '<span class="pill warn">No login</span>'}</div></div>`;
  el.innerHTML = `<div class="row spread section"><div><h1>Clients</h1><div class="muted">Signed in as <span class="gold">${esc(state.user.display_name)}</span></div></div><button id="addC">Add client</button></div>
    <div class="grid g3">${clients.map(card).join('') || '<div class="empty">No clients yet.</div>'}</div>`;
  el.querySelectorAll('[data-open]').forEach((c) => c.onclick = () => { location.hash = `#/client/${c.dataset.open}/overview`; });
  el.querySelector('#addC').onclick = () => modal(`<h2>Add client</h2><form class="grid g2" style="gap:0 12px">
    <label>Name<input name="name" required></label><label>Email (their login)<input name="email" type="email" required></label>
    <label>Temporary password (optional, 8+)<input name="password" type="text" minlength="8"></label><label>Age<input name="age" type="number"></label>
    <label>Starting weight (lb)<input name="start_weight" type="number" step="0.1"></label><label>Starting body fat (%)<input name="start_body_fat" type="number" step="0.1"></label>
    <label style="grid-column:1/-1">Goal<textarea name="goal_summary"></textarea></label>
    <label style="grid-column:1/-1">Training schedule<input name="training_schedule"></label>
    <div class="row"><button>Create</button><button type="button" class="ghost" data-close>Cancel</button></div></form>`, (m, close) => {
    m.querySelector('form').addEventListener('submit', run(async (e) => {
      e.preventDefault(); const o = await api('/clients', { method: 'POST', body: formData(e.target) }); close(); location.hash = `#/client/${o.client.id}/overview`;
    }));
  });
}
async function coachInbox(el) {
  const clients = await api('/clients');
  el.innerHTML = `<h1>Inbox</h1><div class="grid">${clients.map((c) => `<div class="card click row spread" data-open="${c.id}"><b>${esc(c.name)}</b>
    ${c.unread ? `<span class="badge">${c.unread} new</span>` : '<span class="muted small">Open conversation</span>'}</div>`).join('')}</div>`;
  el.querySelectorAll('[data-open]').forEach((c) => c.onclick = () => { location.hash = `#/client/${c.dataset.open}/messages`; });
}
async function coachClient(el, id, tab) {
  const o = await api(`/clients/${id}/overview`);
  el.innerHTML = `<a href="#/clients" class="small">← All clients</a>
    <div class="row spread" style="margin-top:8px"><h1 style="margin:0">${esc(o.client.name)}</h1>
    <span class="row">${o.client.is_example ? '<span class="pill">Example client</span>' : ''}<span class="pill gold">${esc(o.profile.status || 'active')}</span></span></div>
    <div class="tabs">${COACH_TABS.map(([k, l]) => `<a href="#/client/${id}/${k}" class="${k === tab ? 'active' : ''}">${l}${k === 'messages' && o.unread ? ` <span class="badge">${o.unread}</span>` : ''}</a>`).join('')}</div>
    <div id="tab"></div>`;
  const t = el.querySelector('#tab');
  const views = { overview: coachOverview, profile: viewProfile, progress: viewProgress, program: viewProgram, nutrition: viewNutrition,
    checkins: viewCheckins, journal: viewJournal, messages: viewMessages };
  const view = views[tab] || coachOverview;
  await (view === coachOverview ? coachOverview(t, id, true, o) : view(t, id, true));
}
async function coachOverview(el, id, _c, o) {
  const p = o.profile; const nt = o.nutrition_today; const tg = nt.targets;
  el.innerHTML = `<div class="grid g4 section">
      <div class="card"><div class="muted small">Age</div><div class="stat">${n(p.age)}</div></div>
      <div class="card"><div class="muted small">Weight</div><div class="stat">${n(o.latest?.weight, 1)} <small>lb</small></div><div class="small muted">Start ${n(p.start_weight ?? o.first?.weight, 1)} lb</div></div>
      <div class="card"><div class="muted small">Body fat</div><div class="stat">${n(o.latest?.body_fat, 1)}<small>%</small></div><div class="small muted">Start ${n(p.start_body_fat ?? o.first?.body_fat, 1)}%</div></div>
      <div class="card"><div class="muted small">Today</div><div class="stat">${n(nt.totals.calories)} <small>/ ${n(tg?.calories)} kcal</small></div><div class="small muted">${n(nt.totals.protein)} / ${n(tg?.protein)} g protein</div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>Profile snapshot</h2>
        <p><b>Goal:</b> ${esc(p.goal_summary || '–')}</p><p><b>Schedule:</b> ${esc(p.training_schedule || '–')}</p>
        <p><b>Injuries:</b> ${esc(p.injuries || '–')}</p>${p.coach_notes ? `<div class="banner small"><b>Private notes:</b> ${esc(p.coach_notes)}</div>` : ''}
        ${o.client.has_login ? '' : `<div class="banner small">No login yet. Create one on the <a href="#/client/${id}/profile">Profile</a> tab.</div>`}</div>
      <div class="card"><h2>Goals</h2>${goalsList(o.goals)}</div>
      <div class="card"><h2>Program</h2>${o.program ? `<b>${esc(o.program.name)}</b> <span class="pill ${o.program.status === 'active' ? 'ok' : 'warn'}">${esc(o.program.status)}</span>
        <div class="small muted">${o.program.days.length} days · ${o.program.days.filter((d) => d.type === 'lift').length} lift · ${o.program.days.filter((d) => d.type === 'cardio').length} cardio</div>` : '<div class="empty">No program yet.</div>'}</div>
      <div class="card"><h2>Nutrition targets</h2>${tg ? `<div>${n(tg.calories)} kcal · ${n(tg.protein)}P / ${n(tg.carbs)}C / ${n(tg.fat)}F · ${n(tg.water_oz)} oz water</div>
        <span class="pill ${tg.status === 'active' ? 'ok' : 'warn'}">${esc(tg.status)}</span>` : '<div class="empty">No targets set.</div>'}</div>
    </div>`;
}

// ---------- boot ----------
(async () => {
  try { state.config = await api('/config'); } catch { /* offline */ }
  render();
})();
})();
