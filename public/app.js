/* Pantheon Fitness single-page app (vanilla JS). */
(() => {
'use strict';
const $app = document.getElementById('app');
const state = { token: localStorage.getItem('pf_token'), user: null, config: { demoLogins: [] }, charts: [], features: {}, cleanups: [] };

// ---------- helpers ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtDate = (d) => d ? new Date(d + (d.length === 10 ? 'T12:00:00' : 'Z')).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const fmtTime = (d) => d ? new Date(d.replace(' ', 'T') + 'Z').toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const localDay = (ts) => { if (!ts) return ''; const t = String(ts).replace(' ', 'T'); const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : t + 'Z'); return isNaN(d) ? String(ts).slice(0, 10) : d.toLocaleDateString('en-CA'); };
const n = (v, dp = 0) => (v === null || v === undefined || v === '' ? '–' : Number(v).toFixed(dp).replace(/\.0+$/, ''));
const formData = (form) => Object.fromEntries(new FormData(form).entries());
// Keep in sync with referral-source.js parseRefParam: hash query wins, then ?ref= before the hash.
function parseRefParam(loc = location) {
  const hash = loc.hash || '';
  const search = loc.search || '';
  const hashQuery = hash.includes('?') ? hash.slice(hash.indexOf('?')) : '';
  const fromHash = new URLSearchParams(hashQuery).get('ref');
  const fromSearch = new URLSearchParams(search).get('ref');
  const raw = (fromHash || fromSearch || '').trim();
  return raw || null;
}
function partnerNameFor(code) {
  const list = (state.config && state.config.referral_partners) || [];
  const hit = list.find((p) => p.code.toLowerCase() === String(code || '').toLowerCase());
  return hit ? hit.name : null;
}
function sourceForRefCode(code) {
  if (!code) return '';
  const list = (state.config && state.config.referral_partners) || [];
  const hit = list.find((p) => p.code.toLowerCase() === String(code).toLowerCase());
  return (hit && hit.source) || 'Referral partner';
}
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
async function apiUpload(path, form) {
  const res = await fetch('/api' + path, {
    method: 'POST',
    headers: { ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}) },
    body: form,
  });
  if (res.status === 401) { signOut(true); throw new Error('Please sign in again'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function mediaUrl(path) {
  return '/api' + path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(state.token || '');
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
function destroyCharts() { state.cleanups.forEach((f) => { try { f(); } catch { /* ignore */ } }); state.cleanups = []; state.charts.forEach((c) => c.destroy()); state.charts = []; if (state.ticker) { clearInterval(state.ticker); state.ticker = null; } }
function chart(canvas, cfg) {
  if (!window.Chart || !canvas) return;
  Chart.defaults.color = '#bcb4a6'; Chart.defaults.borderColor = 'rgba(241,235,224,.08)';
  Chart.defaults.font.family = 'Montserrat, system-ui, sans-serif';
  Chart.defaults.plugins.tooltip.backgroundColor = 'rgba(37,37,39,.96)'; Chart.defaults.plugins.tooltip.borderColor = '#B68D4D';
  Chart.defaults.plugins.tooltip.borderWidth = 1; Chart.defaults.plugins.tooltip.titleColor = '#d8b77c';
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) Chart.defaults.animation = false;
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
// ---------- Olympian visuals: laurels, medals, colonnade, spinner, celebrations ----------
const GOLD_DEFS = (id) => `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e3c793"/><stop offset=".5" stop-color="#B68D4D"/><stop offset="1" stop-color="#8a6a3a"/></linearGradient>`;
let svgSeq = 0;
function laurelPaths({ cx = 50, cy = 50, r = 40, from = 22, to = 158, count = 8, leaf = 7, fill = 'currentColor' } = {}) {
  const out = []; const f = (v) => v.toFixed(2);
  for (const side of [-1, 1]) {
    const pts = [];
    for (let i = 0; i <= 20; i++) { const a = (from + (to - from) * i / 20) * Math.PI / 180; pts.push(`${f(cx + side * r * Math.sin(a))} ${f(cy + r * Math.cos(a))}`); }
    out.push(`<path d="M${pts.join(' L')}" fill="none" stroke="${fill}" stroke-width="${f(leaf * 0.16)}" stroke-linecap="round"/>`);
    for (let i = 0; i < count; i++) {
      const a = (from + (to - from) * (i + 0.5) / count) * Math.PI / 180;
      const x = cx + side * r * Math.sin(a), y = cy + r * Math.cos(a);
      const tan = Math.atan2(-Math.sin(a), side * Math.cos(a)) * 180 / Math.PI;
      const size = leaf * (1 - 0.35 * i / count);
      for (const k of [-1, 1]) {
        const ox = x + Math.cos((tan + k * 90) * Math.PI / 180) * size * 0.45, oy = y + Math.sin((tan + k * 90) * Math.PI / 180) * size * 0.45;
        out.push(`<ellipse cx="${f(ox)}" cy="${f(oy)}" rx="${f(size)}" ry="${f(size * 0.38)}" transform="rotate(${f(tan + k * 36)} ${f(ox)} ${f(oy)})" fill="${fill}"/>`);
      }
    }
  }
  return out.join('');
}
/** A number or label framed by a small gold laurel wreath (habit streaks, PR badges). */
function laurelBadge(content, { size = 44, cls = '' } = {}) {
  const id = 'lg' + (++svgSeq);
  return `<span class="laurel-badge ${cls}" style="--s:${size}px"><svg viewBox="0 0 100 100" aria-hidden="true"><defs>${GOLD_DEFS(id)}</defs>${laurelPaths({ r: 38, leaf: 10, count: 6, fill: `url(#${id})` })}</svg><b>${content}</b></span>`;
}
function colonnade(cols = 9) {
  const w = 600, step = w / cols; let c = '';
  for (let i = 0; i < cols; i++) {
    const x = step * i + step / 2;
    c += `<rect x="${x - 11}" y="10" width="22" height="4"/><rect x="${x - 8}" y="15" width="16" height="2" fill="#F1EBE0" opacity=".8"/>`;
    for (const k of [-6, -2, 2, 6]) c += `<rect x="${x + k - 1.1}" y="18" width="2.2" height="21" fill="#F1EBE0" opacity=".8"/>`;
    c += `<rect x="${x - 9}" y="40" width="18" height="2.5"/>`;
  }
  return `<div class="colonnade" role="presentation"><svg viewBox="0 0 ${w} 52" preserveAspectRatio="none" aria-hidden="true"><defs>${GOLD_DEFS('colG')}</defs><g fill="url(#colG)" opacity=".7"><rect x="0" y="4" width="${w}" height="4"/>${c}<rect x="0" y="44" width="${w}" height="4"/></g></svg></div>`;
}
const SPIN = '<div class="loading"><div class="spinner" role="status" aria-label="Loading"></div></div>';
const GLYPHS = {
  hermes: '<path d="M30 58c10-2 18-8 22-18-6 2-12 2-18 0 8-2 14-6 18-12-6 1-12 0-16-3 10 0 18-4 22-10 4 14-2 32-14 40-4 3-9 4-14 3z"/><path d="M58 30l14 34" stroke-width="5" stroke-linecap="round" fill="none"/>',
  poseidon: '<path d="M50 22v56M34 26v16c0 6 7 10 16 10s16-4 16-10V26" fill="none" stroke-width="5" stroke-linecap="round"/><path d="M34 20l-4 8h8zM50 16l-4 8h8zM66 20l-4 8h8z"/>',
  athena: '<circle cx="40" cy="46" r="9" fill="none" stroke-width="5"/><circle cx="60" cy="46" r="9" fill="none" stroke-width="5"/><path d="M28 32l10 6M72 32l-10 6M46 60l4 6 4-6z" stroke-width="3"/><path d="M30 64c6 10 34 10 40 0" fill="none" stroke-width="4" stroke-linecap="round"/>',
  apollo: '<circle cx="50" cy="50" r="12"/>' + Array.from({ length: 12 }, (_, i) => { const a = i * 30 * Math.PI / 180; return `<path d="M${(50 + Math.cos(a) * 18).toFixed(1)} ${(50 + Math.sin(a) * 18).toFixed(1)}L${(50 + Math.cos(a) * 27).toFixed(1)} ${(50 + Math.sin(a) * 27).toFixed(1)}" stroke-width="4" stroke-linecap="round"/>`; }).join(''),
  atlas: '<circle cx="50" cy="40" r="17" fill="none" stroke-width="4"/><ellipse cx="50" cy="40" rx="7" ry="17" fill="none" stroke-width="3"/><path d="M33 40h34" stroke-width="3"/><path d="M28 80c4-12 12-18 22-18s18 6 22 18" fill="none" stroke-width="5" stroke-linecap="round"/>',
  hercules: '<path d="M40 78l6-40c1-8 14-8 15 0l1 8c1 6-3 8-6 6l-4 26z"/>',
  zeus: '<path d="M56 16L30 54h16l-6 30 30-42H54z"/>',
  achilles: '<path d="M50 18l26 10v20c0 18-12 28-26 34-14-6-26-16-26-34V28z" fill="none" stroke-width="5"/><path d="M50 30v40M36 46h28" stroke-width="4" stroke-linecap="round"/>',
  artemis: '<path d="M62 18a32 32 0 1 0 0 64 26 26 0 1 1 0-64z"/><path d="M30 50h40M62 44l8 6-8 6" fill="none" stroke-width="4" stroke-linecap="round"/>',
  demeter: '<path d="M50 84V30" stroke-width="4" stroke-linecap="round"/>' + [26, 38, 50, 62].map((y) => `<ellipse cx="42" cy="${y}" rx="8" ry="4" transform="rotate(-35 42 ${y})"/><ellipse cx="58" cy="${y}" rx="8" ry="4" transform="rotate(35 58 ${y})"/>`).join('') + '<ellipse cx="50" cy="20" rx="4" ry="8"/>',
  hestia: '<path d="M50 16c6 14 20 22 20 40a20 20 0 0 1-40 0c0-10 6-16 10-22 2 8 6 10 8 10-2-10 0-20 2-28z"/><path d="M30 80h40" stroke-width="5" stroke-linecap="round"/>',
  aphrodite: '<path d="M50 80C26 64 20 50 20 40a14 14 0 0 1 30-6 14 14 0 0 1 30 6c0 10-6 24-30 40z"/>',
  nike: '<path d="M22 60c14 0 26-8 34-22 4 8 12 12 22 10-8 10-20 16-34 16-8 0-16-2-22-4z"/><path d="M46 34c4-6 10-10 18-12-2 6-6 10-12 12"/>',
  // program honors (calisthenics extras)
  hermes_sandals: '<path d="M18 74h60c7 0 9-8 4-12L66 50l-10 9-20-4z"/><path d="M40 52c-12 2-22-4-28-14 12-4 22 0 30 8zM48 42c-10-4-16-14-14-26 10 4 18 12 20 24z"/>',
  horkos: '<rect x="28" y="22" width="44" height="54" rx="5" fill="none" stroke-width="5"/><path d="M38 38h24M38 50h24" stroke-width="4" stroke-linecap="round"/><circle cx="62" cy="66" r="7"/>',
  week_olympus: '<path d="M16 78L50 22l34 56z" fill="none" stroke-width="5" stroke-linejoin="round"/><circle cx="36" cy="66" r="4"/><circle cx="50" cy="66" r="4"/><circle cx="64" cy="66" r="4"/><path d="M50 22v-9l9 4-9 4" stroke-width="3" stroke-linejoin="round"/>',
  halfway_olympus: '<path d="M16 78L50 20l34 58z" fill="none" stroke-width="5" stroke-linejoin="round"/><path d="M16 78l17-26h34l17 26z"/>',
  hephaestus: '<path d="M14 40h62l-10 10H60v10h12v14H28V60h12V50H26z"/><path d="M60 14l18 12-8 10-18-12z"/>',
  hades: '<path d="M30 56a22 22 0 1 0 6-24" fill="none" stroke-width="6" stroke-linecap="round"/><path d="M20 24l20 3-8 16z"/>',
  athena_ladder: '<path d="M34 24v56M66 24v56" stroke-width="5" stroke-linecap="round"/><path d="M34 36h32M34 50h32M34 64h32" stroke-width="4" stroke-linecap="round"/><path d="M50 8l-10 12h20z"/>',
  trident: '<path d="M50 16C36 36 30 46 30 58a20 20 0 0 0 40 0c0-12-6-22-20-42z"/>',
  demeter_table: '<circle cx="56" cy="50" r="22" fill="none" stroke-width="5"/><circle cx="56" cy="50" r="10"/><path d="M24 22v20M18 22v16M30 22v16M24 42v38" stroke-width="4" stroke-linecap="round" fill="none"/>',
  tidekeeper: '<path d="M14 40c9-10 15-10 24 0s15 10 24 0 15-10 24 0" fill="none" stroke-width="6" stroke-linecap="round"/><path d="M14 58c9-10 15-10 24 0s15 10 24 0 15-10 24 0" fill="none" stroke-width="6" stroke-linecap="round"/><path d="M14 76c9-10 15-10 24 0s15 10 24 0 15-10 24 0" fill="none" stroke-width="6" stroke-linecap="round"/>',
  deload_laurel: '<path d="M30 80C20 58 26 36 44 22M70 80c10-22 4-44-14-58" fill="none" stroke-width="4" stroke-linecap="round"/>' + [34, 48, 62].map((y) => `<ellipse cx="${26 + (y - 34) * 0.2}" cy="${y}" rx="8" ry="4" transform="rotate(-50 ${26 + (y - 34) * 0.2} ${y})"/><ellipse cx="${74 - (y - 34) * 0.2}" cy="${y}" rx="8" ry="4" transform="rotate(50 ${74 - (y - 34) * 0.2} ${y})"/>`).join(''),
  nike_program: '<path d="M50 14l9 20 22 2-17 14 5 22-19-12-19 12 5-22-17-14 22-2z"/>',
};
function medalSVG(key, tier, size = 88) {
  const id = 'md' + (++svgSeq);
  const pal = { gold: ['#f1e2bf', '#c9a263', '#7d5d2c'], silver: ['#ffffff', '#c9cdd2', '#6f747a'], bronze: ['#f2c6a0', '#c27a42', '#6b3a17'], locked: ['#66625c', '#45423e', '#2c2b2a'] }[tier || 'locked'];
  const ink = tier ? '#2a2117' : '#77726a';
  return `<svg class="medal ${tier || 'locked'}" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true"><defs>${GOLD_DEFS(id + 'g')}
    <radialGradient id="${id}" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="${pal[0]}"/><stop offset=".55" stop-color="${pal[1]}"/><stop offset="1" stop-color="${pal[2]}"/></radialGradient></defs>
    ${laurelPaths({ r: 44, leaf: 9, count: 7, fill: tier ? `url(#${id}g)` : '#57534d' })}
    <circle cx="50" cy="50" r="31" fill="url(#${id})" stroke="${tier ? '#F1EBE0' : '#66625c'}" stroke-opacity=".6" stroke-width="1.5"/>
    <circle cx="50" cy="50" r="26" fill="none" stroke="#000" stroke-opacity=".18" stroke-width="1.2"/>
    <g transform="translate(50 50) scale(.56) translate(-50 -50)" fill="${ink}" stroke="${ink}" fill-opacity=".85" stroke-opacity=".85">${GLYPHS[key] || ''}</g></svg>`;
}
const tierLabel = (t) => (t ? t[0].toUpperCase() + t.slice(1) : 'Locked');
function celebrate(items) {
  if (!items || !items.length) return Promise.resolve();
  return new Promise((resolve) => {
    let i = 0;
    const bg = document.createElement('div'); bg.className = 'celebrate'; bg.setAttribute('role', 'dialog'); bg.setAttribute('aria-modal', 'true'); bg.setAttribute('aria-live', 'assertive');
    const draw = () => {
      const t = items[i];
      bg.innerHTML = `<div class="celebrate-card"><div class="sparks" aria-hidden="true">${Array.from({ length: 14 }, (_, k) => `<i style="--k:${k}"></i>`).join('')}</div>
        <div class="small muted caps">A new honor from Olympus</div>${medalSVG(t.key, t.tier, 150)}
        <h2>${esc(t.name)} · ${tierLabel(t.tier)}</h2><div class="gold caps small">${esc(t.title)}</div><p class="muted">${esc(t.desc)}: <b>${n(t.value)}</b> ${esc(t.unit)}</p>
        <button class="big" id="celebOk">${i < items.length - 1 ? 'Next honor' : 'Glorious!'}</button></div>`;
      bg.querySelector('#celebOk').onclick = () => { i++; if (i < items.length) draw(); else { bg.remove(); resolve(); } };
      setTimeout(() => bg.querySelector('#celebOk')?.focus(), 50);
    };
    draw(); document.body.appendChild(bg);
    if (navigator.vibrate) { try { navigator.vibrate([30, 60, 30]); } catch { /* ignore */ } }
  });
}
let trophyCheck = null;
/** Client only: fetch trophies, celebrate newly earned tiers, then mark them seen. */
function checkTrophies() {
  if (!state.user || state.user.role !== 'client' || (state.user.status || 'active') !== 'active') return Promise.resolve();
  if (trophyCheck) return trophyCheck;
  trophyCheck = (async () => {
    try {
      const r = await api(`/clients/${state.user.id}/trophies`);
      if (r.new && r.new.length && !document.querySelector('.celebrate')) { await api(`/clients/${state.user.id}/trophies/seen`, { method: 'POST' }); await celebrate(r.new); }
    } catch { /* non-critical */ } finally { trophyCheck = null; }
  })();
  return trophyCheck;
}
function trophyGrid(r) {
  return `<div class="trophy-grid">${r.trophies.map((t) => `<div class="trophy ${t.tier ? 'earned ' + t.tier : 'locked'}">
    ${medalSVG(t.key, t.tier, 96)}
    <div class="tname">${esc(t.name)}</div><div class="ttitle">${esc(t.title)}</div>
    <div class="tier-pill ${t.tier || ''}">${tierLabel(t.tier)}</div>
    <div class="small muted tdesc">${esc(t.desc)}</div>
    <div class="tval"><b>${n(t.value)}</b> ${esc(t.unit)}${t.next ? ` <span class="muted">/ ${n(t.next.threshold)} for ${t.next.tier}</span>` : ' <span class="gold">· max tier</span>'}</div>
    ${t.next ? `<div class="bar thin"><i style="width:${t.progress}%"></i></div>` : ''}
    ${t.note ? `<div class="small muted">${esc(t.note)}</div>` : !t.applicable ? '<div class="small muted">Needs a matching habit from Professor</div>' : ''}
    <div class="tiers">${t.tiers.map((x) => `<span class="${x.tier} ${x.earned ? 'on' : ''}" title="${tierLabel(x.tier)}: ${x.threshold} ${esc(t.unit)}">${x.threshold}</span>`).join('')}</div>
  </div>`).join('')}</div>`;
}
async function viewTrophies(el, id, isCoach) {
  const r = await api(`/clients/${id}/trophies`);
  el.innerHTML = `${isCoach ? '' : '<h1>Hall of Olympus</h1><p class="muted">Earn the favor of the gods. Bronze, silver and gold honors unlock from your habits, journal and training.</p>'}
    <div class="olympus-head">${laurelBadge(String(r.earned), { size: 64 })}<div><b>${r.earned} of ${r.total}</b> honors earned</div></div>
    ${trophyGrid(r)}`;
  if (!isCoach && r.new && r.new.length) { await api(`/clients/${id}/trophies/seen`, { method: 'POST' }); celebrate(r.new); }
}
function heroPanel(title, sub) {
  return `<div class="hero" aria-hidden="true"><img src="/img/hero-apollo-560.webp" srcset="/img/hero-apollo-560.webp 560w, /img/hero-apollo.webp 1100w" sizes="(max-width: 820px) 100vw, 55vw" alt="" width="1100" height="796" decoding="async" fetchpriority="high">
    <div class="hero-glow"></div><div class="hero-copy"><div class="hero-title">${esc(title)}</div>${sub ? `<div class="hero-sub">${esc(sub)}</div>` : ''}</div></div>`;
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
function resizeImage(file, max = 1600) {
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
        let q = 0.85, data = c.toDataURL('image/jpeg', q);
        while (data.length * 0.75 > 5 * 1024 * 1024 && q > 0.5) {
          q -= 0.1; data = c.toDataURL('image/jpeg', q);
        }
        resolve(data);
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
  $app.innerHTML = `<div class="login-wrap hero-wrap">${heroPanel('Forge your legend', 'Coaching, training and habits with Professor.')}<div class="card login">
    <div class="brand"><img src="/logo.svg" alt=""><div><b>PANTHEON FITNESS</b><span>COACH · CLIENT PORTAL</span></div></div>
    <form id="loginForm">
      <label>Email or username<input name="email" type="text" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button style="width:100%">Sign in</button>
    </form>
    <p class="small" style="text-align:center;margin:16px 0 0">New to Pantheon? <a href="#/join"><b>Join Pantheon Fitness</b></a></p>
    ${demos.length ? `<div class="demo small muted">Development login:<br>${demos.map((d, i) => `<button class="ghost sm" data-demo="${i}">${esc(d.label)}</button>`).join('')}</div>` : ''}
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
const CLIENT_NAV = [['home', 'Today'], ['workout', 'Workout'], ['trophies', 'Olympus'], ['progress', 'Goals & Progress'], ['program', 'My Program'], ['nutrition', 'Nutrition'],
  ['checkins', 'Check-ins'], ['form-checks', 'Form checks'], ['journal', 'Daily Journal'], ['messages', 'Chat · Ask Apollo'], ['profile', 'My Profile']];
const COACH_TABS = [['overview', 'Overview'], ['profile', 'Profile'], ['progress', 'Goals & Progress'], ['program', 'Program'],
  ['daily', 'Daily Log'], ['habits', 'Habits'], ['workouts', 'Workouts'], ['nutrition', 'Nutrition'], ['checkins', 'Check-ins'], ['form-checks', 'Form checks'], ['journal', 'Journal'], ['messages', 'Messages']];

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
  if (!state.token || !state.user || state.user.role !== 'client') { document.querySelectorAll('.apollo-fab, .apollo-intro').forEach((x) => x.remove()); document.body.classList.remove('client-fab'); }
  const parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
  if (!state.token) return parts[0] === 'join' ? renderSignup() : renderLogin();
  if (!state.user) {
    try { const me = await api('/me'); state.user = me.user; } catch { return renderLogin(); }
  }
  if ((state.user.status || 'active') !== 'active') return renderPending();
  try {
    if (state.user.role === 'coach') await renderCoach(parts); else await renderClient(parts);
  } catch (e) {
    const m = document.getElementById('main'); if (m) m.innerHTML = `<div class="empty">${esc(e.message)}</div>`; else toast(e.message, true);
  }
}
window.addEventListener('hashchange', () => { document.querySelectorAll('.modal-bg:not(.apollo-intro), .lightbox').forEach((m) => m.remove()); window.scrollTo(0, 0); const mn = document.getElementById('main'); if (mn) mn.scrollTop = 0; render(); });

// ---------- client app ----------
async function renderClient(parts) {
  const tab = parts[0] || 'home';
  const me = await api('/me'); state.user = me.user;
  if (me.user.status !== 'active') return renderPending();
  const nav = CLIENT_NAV.map(([k, label]) => `<a href="#/${k}" class="${k === tab ? 'active' : ''}">${label}${k === 'messages' && me.unread ? `<span class="badge">${me.unread}</span>` : ''}</a>`).join('');
  const main = shell(nav, SPIN);
  const id = state.user.id;
  mountApolloChrome(tab);
  const views = { home: viewHome, progress: viewProgress, program: viewProgram, nutrition: viewNutrition, checkins: viewCheckins,
    'form-checks': viewFormChecks, journal: viewJournal, messages: viewMessages, profile: viewProfile };
  if (tab === 'workout') return viewWorkout(main, id, false, parts.slice(1));
  if (tab === 'trophies') return viewTrophies(main, id, false);
  await (views[tab] || viewHome)(main, id, false);
}

async function viewHome(el, id) {
  const o = await api(`/clients/${id}/overview`);
  const t = o.nutrition_today; const tg = t.targets && !t.targets.pending ? t.targets : null;
  const bf = o.goals.find((g) => g.metric === 'body_fat');
  el.innerHTML = `<h1>Welcome back, ${esc(o.client.name)}</h1>
    <p class="muted">Your coach: <span class="gold">${esc(o.coach?.display_name || '')}</span></p>
    ${askApolloCard(o.unread)}
    <div id="healthPrompt"></div>
    <div id="habitsCard" class="section"></div>
    <div id="dailyLogCard" class="section"></div>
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
        <a class="btn" href="#/workout" style="text-decoration:none;text-align:center">${loadActiveWorkout() ? 'Resume workout in progress' : 'Start a workout'}</a>
        <a class="btn" href="#/journal" style="text-decoration:none;text-align:center">${o.journal_today ? 'Update' : 'Write'} today's journal</a>
        <a class="btn" href="#/nutrition" style="text-decoration:none;text-align:center">Log food & water</a>
        <a class="btn" href="#/checkins" style="text-decoration:none;text-align:center">Send a check-in</a>
        <a class="btn" href="#/messages" style="text-decoration:none;text-align:center">Chat · Ask Apollo${o.unread ? ` (${o.unread} new)` : ''}</a></div>
        ${o.last_checkin ? `<p class="small muted">Last check-in ${fmtDate(o.last_checkin.date)}${o.last_checkin.coach_feedback ? ` · Feedback: “${esc(o.last_checkin.coach_feedback)}”` : ''}</p>` : ''}
      </div>
    </div>
    <div class="card section" style="margin-top:16px"><h2>Goals</h2>${goalsList(o.goals)}</div>`;
  await Promise.all([renderHabitChecklist(el.querySelector('#habitsCard'), id), renderDailyLog(el.querySelector('#dailyLogCard'), id), renderHealthPrompt(el.querySelector('#healthPrompt'), id)]);
  checkTrophies();
}
// ---------- weekly schedule (optional) ----------
// A program follows a weekly schedule when any of its days lists weekdays (0 = Sun ... 6 = Sat).
// Then "today" shows the day assigned to today's weekday; unassigned weekdays are non-strength days
// (Pilates when the program's weekly schedule line in its description puts Pilates on that weekday, otherwise a rest day).
// Programs without weekdays keep the original rotation: day index = days since the start date, modulo the number of days.
const WD_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WD_KEYS = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
const WD_TOKEN = /\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/gi;
const hasSchedule = (p) => !!p && (p.days || []).some((d) => Array.isArray(d.weekdays) && d.weekdays.length);
/** Off-day kinds from the description's "Weekly schedule:" line, e.g. "Tue Pilates, ... Sun full rest". { 2: 'pilates', 0: 'rest' } */
function offDayKinds(desc) {
  const text = String(desc || '');
  const m = /weekly schedule\s*:([^.\n]*)/i.exec(text);
  const line = m ? m[1] : text;
  const out = {};
  const hits = [...line.matchAll(WD_TOKEN)];
  hits.forEach((h, i) => {
    const seg = line.slice(h.index + h[0].length, i + 1 < hits.length ? hits[i + 1].index : line.length);
    const wd = WD_KEYS[h[1].toLowerCase()];
    if (/pilates/i.test(seg)) out[wd] = 'pilates';
    else if (/\brest\b/i.test(seg)) out[wd] = 'rest';
  });
  return out;
}
function offDayLabel(p, wd) {
  const kind = offDayKinds(p.description)[wd];
  if (kind === 'pilates') return 'Pilates day, no strength session today';
  if (kind === 'rest') return /check-in/i.test(String(p.description || '')) ? 'Rest / check-in day, no strength session today' : 'Rest day, no strength session today';
  return 'No strength session today';
}
/** What the program shows for a date: { day } for a session, { off: label } for a scheduled non-strength day, or null. */
function programToday(p, now = new Date()) {
  const days = (p && p.days) || []; if (!days.length) return null;
  if (hasSchedule(p)) {
    const wd = now.getDay();
    const day = days.find((d) => Array.isArray(d.weekdays) && d.weekdays.includes(wd));
    return day ? { day } : { off: offDayLabel(p, wd) };
  }
  const start = p.start_date ? new Date(p.start_date + 'T12:00:00') : new Date(now);
  return { day: days[((Math.floor((now - start) / 864e5) % days.length) + days.length) % days.length] };
}
const weekdayList = (d) => (Array.isArray(d.weekdays) && d.weekdays.length ? d.weekdays.map((n) => WD_SHORT[n]).join(', ') : '');

function programPreview(p) {
  const days = p.days || []; if (!days.length) return '';
  const t = programToday(p);
  if (t.off) return `<h3>${esc(t.off)}</h3><p class="muted small">You can still log a session from the Workout screen.</p>`;
  const d = t.day;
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
    if (goal) ds.push({ label: 'Target', data: pts.map(() => goal.target_value), borderColor: '#a39b8e', borderDash: [6, 6], pointRadius: 0 });
    return { type: 'line', data: { labels: pts.map((m) => fmtDate(m.date)), datasets: ds }, options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: false } } } };
  };
  chart(el.querySelector('#cw'), line('weight', '#B68D4D', goals.find((g) => g.metric === 'weight' && g.status === 'active')));
  chart(el.querySelector('#cb'), line('body_fat', '#d8b77c', goals.find((g) => g.metric === 'body_fat' && g.status === 'active')));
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


// ---------- Program-day workout sheets (2026-12-16) ----------
function pdsGrow(t) { t.style.height = '0px'; t.style.height = (t.scrollHeight + 2) + 'px'; }
function pdsGrowAll(root) {
  const run = () => root && root.querySelectorAll('textarea.pds-cell').forEach(pdsGrow);
  run();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(run);
}
// A simple two-column table (exercise | what I did) per program day, one sheet per date, like a notes-app table.
const nyToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const pdsLaurel = () => '<svg class="pds-laurel" viewBox="0 0 100 100" aria-hidden="true">' + laurelPaths({ r: 40, leaf: 9, count: 6, fill: 'currentColor' }) + '</svg>';
const pdsRx = (e) => [e.sets && e.reps ? e.sets + '\u00d7' + e.reps : (e.reps || (e.sets ? e.sets + ' sets' : '')), e.load].filter(Boolean).join(' @ ');
function pdsPrefill(d) {
  const rows = (d.exercises || []).map((e) => ({ exercise: e.name || '', done: '', hint: pdsRx(e) }));
  return rows.length ? rows : [{ exercise: '', done: '' }];
}
const pdsSheetsFor = (all, p, d) => all.filter((s) => s.program_id === p.id && s.day_order === d.day_order).sort((a, b) => (a.date < b.date ? 1 : -1));

const pdsNorm = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
/** "Last time" lookup. sheets: newest first. sameDay(sheet) limits the first pass; then any earlier sheet. */
function pdsLastFor(sheets, date, name, sameDay) {
  const key = pdsNorm(name);
  if (!key) return null;
  const earlier = sheets.filter((s) => s.date < date);
  const find = (list) => {
    for (const sh of list) {
      const hit = (sh.rows || []).find((r) => pdsNorm(r.exercise) === key && String(r.done || '').trim());
      if (hit) return { done: String(hit.done).trim(), date: sh.date };
    }
    return null;
  };
  return (sameDay ? find(earlier.filter(sameDay)) : null) || find(earlier);
}
function pdsLastHtml(last) {
  return last ? '<div class="pds-last" title="' + esc(fmtDate(last.date)) + '">Last: ' + esc(last.done) + '</div>' : '';
}
function pdsRowHtml(r, i, editable, last) {
  if (!editable) return '<tr><td>' + esc(r.exercise) + '</td><td class="pds-done">' + esc(r.done) + '</td></tr>';
  return '<tr data-row="' + i + '"><td><textarea class="pds-cell" rows="1" data-k="exercise" maxlength="300" placeholder="Exercise" aria-label="Exercise">' + esc(r.exercise) + '</textarea>' +
    '<div class="pds-last-slot" data-last-for="' + i + '">' + pdsLastHtml(last) + '</div></td>' +
    '<td><textarea class="pds-cell" rows="1" data-k="done" maxlength="300" placeholder="' + esc(r.hint || 'What I did') + '" aria-label="What I did">' + esc(r.done) + '</textarea></td>' +
    '<td class="pds-x"><button type="button" class="pds-del" data-delrow="' + i + '" title="Delete row" aria-label="Delete row">\u00d7</button></td></tr>';
}
/** Feedback from the coach shown under a sheet. */
function pdsFeedbackHtml(sh, coachName) {
  if (!sh || (!sh.coach_reaction && !sh.coach_comment)) return '';
  return '<div class="pds-fb"><div class="pds-fb-head">' + (sh.coach_reaction ? '<span class="pds-fb-emoji">' + esc(sh.coach_reaction) + '</span>' : '') +
    '<b>' + esc(coachName || 'Professor') + '</b></div>' + (sh.coach_comment ? '<div class="pds-fb-text">' + esc(sh.coach_comment) + '</div>' : '') + '</div>';
}
function pdsTableHtml(rows, editable, lastFn) {
  return '<div class="pds-wrap"><table class="pds-table' + (editable ? ' editable' : '') + '"><thead><tr><th>Exercise</th><th>What I did</th>' + (editable ? '<th class="pds-x"></th>' : '') + '</tr></thead><tbody>' +
    (rows.length ? rows.map((r, i) => pdsRowHtml(r, i, editable, lastFn ? lastFn(r) : null)).join('') : '<tr><td colspan="3" class="muted small">No rows yet.</td></tr>') + '</tbody></table></div>';
}

/** Client: editable sheet under each program day. */
const pdsChipMark = (x) => (x.coach_reaction || x.coach_comment ? '<span class="pds-chip-fb" title="Professor reacted">' + (x.coach_reaction ? esc(x.coach_reaction) : '\u270e') + '</span>' : '');
const pdsClientChips = (past, date) => past.map((x) => '<button type="button" class="pds-chip' + (x.date === date ? ' on' : '') + '" data-open="' + esc(x.date) + '">' + esc(fmtDate(x.date)) + pdsChipMark(x) + '</button>').join('');
/** Rows count as typed when any "What I did" is filled, or the exercise names differ from the untouched prefill. */
function pdsHasTyped(rows, prefill) {
  if ((rows || []).some((r) => String(r.done || '').trim())) return true;
  const a = (rows || []).map((r) => pdsNorm(r.exercise)).filter(Boolean).join('|');
  const b = (prefill || []).map((r) => pdsNorm(r.exercise)).filter(Boolean).join('|');
  return a !== b;
}

function mountClientSheets(el, id, p, data) {
  const today = data.today || nyToday();
  el.querySelectorAll('[data-pds]').forEach((box) => {
    const d = p.days.find((x) => x.id == box.dataset.pds);
    if (!d) return;
    const st = { date: today, rows: null, dirty: false, timer: null };
    const sheets = () => pdsSheetsFor(data.sheets, p, d);
    const saved = () => sheets().find((s) => s.date === st.date);
    const lastFn = (r) => pdsLastFor(data.sheets, st.date, r.exercise, (sh) => sh.program_id === p.id && sh.day_order === d.day_order);
    // Previous sheet for "Same as last time": the latest earlier sheet for this program day.
    const prevSheet = () => {
      const earlier = data.sheets.filter((x) => x.date < st.date && (x.rows || []).some((r) => String(r.exercise || '').trim() || String(r.done || '').trim()))
        .sort((a, b) => (a.date < b.date ? 1 : -1));
      return earlier.find((x) => x.program_id === p.id && x.day_order === d.day_order) || null;
    };
    const refreshLast = () => {
      box.querySelectorAll('tbody tr[data-row]').forEach((tr) => {
        const slot = tr.querySelector('.pds-last-slot');
        if (slot) slot.innerHTML = pdsLastHtml(lastFn({ exercise: tr.querySelector('[data-k="exercise"]').value }));
      });
    };
    const collect = () => {
      const rows = [];
      box.querySelectorAll('tbody tr[data-row]').forEach((tr) => rows.push({
        exercise: tr.querySelector('[data-k="exercise"]').value, done: tr.querySelector('[data-k="done"]').value,
        hint: (st.rows[+tr.dataset.row] || {}).hint,
      }));
      st.rows = rows;
    };
    const s0Prefill = () => pdsPrefill(d);
    const setStatus = (txt, cls) => { const s = box.querySelector('.pds-status'); if (s) { s.textContent = txt; s.className = 'pds-status small ' + (cls || 'muted'); } };
    const draw = () => {
      const s = saved();
      if (!st.dirty || !st.rows) st.rows = s ? s.rows.map((r) => ({ ...r })) : pdsPrefill(d);
      const past = sheets();
      box.innerHTML = '<div class="pds">' +
        '<div class="pds-head">' + pdsLaurel() + '<b>Workout sheet</b><span class="pds-date-lbl small">' + esc(fmtDate(st.date)) + (st.date === today ? ' \u00b7 today' : '') + '</span>' +
          '<input type="date" class="pds-date" value="' + esc(st.date) + '" max="' + esc(today) + '" aria-label="Sheet date"></div>' +
        pdsTableHtml(st.rows, true, lastFn) +
        (prevSheet() ? '<div class="pds-same"><button type="button" class="ghost sm" data-same>\u21bb Same as last time</button><span class="small muted">from ' + esc(fmtDate(prevSheet().date)) + '</span></div>' : '') +
        pdsFeedbackHtml(s, data.coach_name) +
        '<div class="pds-bar"><button type="button" class="ghost sm" data-addrow>+ Add row</button><span style="flex:1"></span>' +
          '<span class="pds-status small muted">' + (st.dirty ? 'Unsaved changes' : s ? 'Saved' : 'Not saved yet') + '</span>' +
          (s ? '<button type="button" class="danger sm" data-delsheet>Delete sheet</button>' : '') +
          '<button type="button" class="sm" data-save>Save sheet</button></div>' +
        '<div class="pds-hist"><div class="pds-hist-head small"><span>Saved sheets</span><span style="flex:1"></span><button type="button" class="ghost sm" data-newsheet>+ New day\u2019s sheet</button></div>' +
          (past.length ? '<div class="pds-chips">' + pdsClientChips(past, st.date) + '</div>'
            : '<div class="small muted">No sheets saved for this day yet.</div>') + '</div></div>';
      pdsGrowAll(box);
      bind();
    };
    const save = async (quiet) => {
      clearTimeout(st.timer);
      collect();
      const rows = st.rows.map((r) => ({ exercise: r.exercise, done: r.done }));
      setStatus('Saving\u2026');
      try {
        const r = await api('/program-days/' + d.id + '/sheets', { method: 'PUT', body: { date: st.date, rows } });
        const i = data.sheets.findIndex((x) => x.id === r.sheet.id);
        if (i >= 0) data.sheets[i] = r.sheet; else data.sheets.push(r.sheet);
        st.dirty = false;
        if (!quiet) toast('Workout sheet saved');
        if (quiet) {
          // Keep the client's place and cursor: refresh only the status, buttons and saved-sheet chips.
          const del = box.querySelector('[data-delsheet]');
          const bar = box.querySelector('.pds-bar');
          if (!del && bar) { const b = document.createElement('button'); b.type = 'button'; b.className = 'danger sm'; b.dataset.delsheet = ''; b.textContent = 'Delete sheet'; bar.insertBefore(b, box.querySelector('[data-save]')); bindDelete(b); }
          refreshChips();
        } else draw();
        setStatus('Saved \u2713', 'gold');
      } catch (e) { setStatus('Not saved: ' + e.message, 'pds-err'); if (!quiet) toast(e.message, true); }
    };
    const goTo = async (date) => {
      if (st.dirty) await save(true);
      st.date = date; st.rows = null; st.dirty = false; draw();
    };
    function refreshChips() {
      const host = box.querySelector('.pds-hist'); if (!host) return;
      const past = sheets();
      const old = host.querySelector('.pds-chips') || [...host.children].find((c) => c.classList.contains('muted'));
      const tmp = document.createElement('div');
      tmp.innerHTML = past.length ? '<div class="pds-chips">' + pdsClientChips(past, st.date) + '</div>'
        : '<div class="small muted">No sheets saved for this day yet.</div>';
      if (old) old.replaceWith(tmp.firstChild); else host.append(tmp.firstChild);
      host.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => goTo(b.dataset.open));
    }
    function bindDelete(b) {
      b.onclick = run(async () => {
        const s = saved(); if (!s) return;
        if (!confirm('Delete the sheet for ' + fmtDate(st.date) + '?')) return;
        clearTimeout(st.timer);
        await api('/program-sheets/' + s.id, { method: 'DELETE' });
        data.sheets = data.sheets.filter((x) => x.id !== s.id);
        st.rows = null; st.dirty = false; draw(); toast('Sheet deleted');
      });
    }
    function bind() {
      box.querySelectorAll('.pds-cell').forEach((inp) => {
        inp.addEventListener('input', () => { pdsGrow(inp); st.dirty = true; setStatus('Unsaved changes'); clearTimeout(st.timer); st.timer = setTimeout(() => save(true), 1500); });
        inp.addEventListener('focus', () => inp.closest('td').classList.add('sel'));
        inp.addEventListener('blur', () => { inp.closest('td').classList.remove('sel'); if (inp.dataset.k === 'exercise') refreshLast(); });
      });
      const same = box.querySelector('[data-same]');
      if (same) same.onclick = () => {
        const prev = prevSheet(); if (!prev) return;
        collect();
        if (pdsHasTyped(st.rows, s0Prefill()) && !confirm('Replace what is on this sheet with your ' + fmtDate(prev.date) + ' sheet?')) return;
        st.rows = prev.rows.map((r) => ({ exercise: r.exercise, done: r.done }));
        st.dirty = true;
        draw();
        clearTimeout(st.timer); st.timer = setTimeout(() => save(true), 800);
      };
      box.querySelector('[data-addrow]').onclick = () => { collect(); st.rows.push({ exercise: '', done: '' }); st.dirty = true; draw(); const ins = box.querySelectorAll('tbody tr:last-child input'); if (ins[0]) ins[0].focus(); };
      box.querySelectorAll('[data-delrow]').forEach((b) => b.onclick = () => { collect(); st.rows.splice(+b.dataset.delrow, 1); st.dirty = true; draw(); clearTimeout(st.timer); st.timer = setTimeout(() => save(true), 1500); });
      box.querySelector('[data-save]').onclick = () => save(false);
      const del = box.querySelector('[data-delsheet]');
      if (del) bindDelete(del);
      box.querySelector('.pds-date').onchange = (e) => { const v = e.target.value; if (v) goTo(v); };
      box.querySelector('[data-newsheet]').onclick = () => {
        const inp = box.querySelector('.pds-date');
        try { if (inp.showPicker) inp.showPicker(); else inp.focus(); } catch { inp.focus(); }
      };
      box.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => goTo(b.dataset.open));
    }
    draw();
  });
}

/** Coach: read-only sheets under each program day. */
function mountCoachSheets(el, p, data) {
  el.querySelectorAll('[data-pds]').forEach((box) => {
    const d = p.days.find((x) => x.id == box.dataset.pds);
    if (!d) return;
    const list = pdsSheetsFor(data.sheets, p, d);
    box.innerHTML = '<div class="pds coach"><div class="pds-head">' + pdsLaurel() + '<b>Workout sheets</b><span class="small pds-date-lbl">' + list.length + ' saved</span></div>' +
      (list.length ? list.map((s, i) => '<details class="pds-past"' + (i === 0 ? ' open' : '') + '><summary>' + esc(fmtDate(s.date)) + ' <span class="muted small">\u00b7 ' + s.rows.length + ' row' + (s.rows.length === 1 ? '' : 's') + '</span></summary>' + pdsTableHtml(s.rows, false) + '</details>').join('')
        : '<div class="small muted">No sheets from the client for this day yet.</div>') + '</div>';
  });
  // Sheets whose program day no longer exists (day removed by a later edit) are listed once, under the program.
  const orphans = data.sheets.filter((s) => s.program_id === p.id && s.day_removed);
  if (orphans.length) {
    const host = document.createElement('div');
    host.innerHTML = '<div class="pds coach"><div class="pds-head">' + pdsLaurel() + '<b>Sheets from removed program days</b></div>' +
      orphans.map((s) => '<details class="pds-past"><summary>' + esc(s.day_name || 'Day ' + s.day_order) + ' \u00b7 ' + esc(fmtDate(s.date)) + '</summary>' + pdsTableHtml(s.rows, false) + '</details>').join('') + '</div>';
    el.append(host);
  }
}


// ---------- Coach: client workout sheets summary at the top of the Program tab (2026-12-16) ----------
function coachSheetsSummaryHtml(programs, data) {
  const total = data.sheets.length;
  const blocks = programs.map((p) => {
    const dayBlocks = p.days.map((d) => {
      const list = pdsSheetsFor(data.sheets, p, d);
      return '<div class="css-day"><div class="css-day-head"><span class="type-' + esc(d.type) + '">\u25cf</span> <b>' + esc(d.name) + '</b> <span class="small muted">' + list.length + ' sheet' + (list.length === 1 ? '' : 's') + '</span>' +
        '<span style="flex:1"></span><a href="#" class="small" data-goto-day="' + d.id + '">Go to day \u2193</a></div>' +
        (list.length ? list.map((s, i) => '<details class="pds-past"' + (i === 0 ? ' open' : '') + '><summary>' + esc(fmtDate(s.date)) + ' <span class="muted small">\u00b7 ' + s.rows.length + ' row' + (s.rows.length === 1 ? '' : 's') + '</span>' + pdsChipMark(s) + '</summary>' + pdsTableHtml(s.rows, false) + pdsCoachFeedbackEditor(s) + '</details>').join('')
          : '<div class="pds-wrap"><table class="pds-table"><thead><tr><th>Exercise</th><th>What I did</th></tr></thead><tbody><tr><td colspan="2" class="muted small">No sheets from the client for this day yet.</td></tr></tbody></table></div>') + '</div>';
    }).join('');
    const orphans = data.sheets.filter((s) => s.program_id === p.id && s.day_removed);
    return '<div class="css-prog"><div class="css-prog-head"><b>' + esc(p.name) + '</b> <span class="pill ' + (p.status === 'active' ? 'ok' : p.status === 'draft' ? 'warn' : '') + '">' + esc(p.status) + '</span></div>' + dayBlocks +
      (orphans.length ? '<div class="css-day"><div class="css-day-head"><b>Sheets from removed program days</b></div>' + orphans.map((s) => '<details class="pds-past"><summary>' + esc(s.day_name || 'Day ' + s.day_order) + ' \u00b7 ' + esc(fmtDate(s.date)) + '</summary>' + pdsTableHtml(s.rows, false) + pdsCoachFeedbackEditor(s) + '</details>').join('') + '</div>' : '') + '</div>';
  }).join('');
  return '<div class="card section css-card" id="clientSheets"><div class="pds-head css-title">' + pdsLaurel() + '<b>Workout sheets</b><span class="small pds-date-lbl">' + total + ' saved</span></div>' +
    '<p class="small muted css-sub">What the client logged in My Program: one Exercise | What I did sheet per program day, per date. Newest first.</p>' +
    (programs.length ? blocks : '<div class="small muted">No programs yet.</div>') + '</div>';
}
/** Coach: reaction buttons + short comment for one client sheet. */
const PDS_REACTIONS = ['\u{1F525}', '\u{1F4AA}', '\u{1F451}'];
function pdsCoachFeedbackEditor(sh) {
  const has = !!(sh.coach_reaction || sh.coach_comment);
  return '<div class="pds-cfb" data-cfb="' + sh.id + '"><div class="pds-cfb-row"><span class="small muted">React:</span>' +
    PDS_REACTIONS.map((e) => '<button type="button" class="pds-react' + (sh.coach_reaction === e ? ' on' : '') + '" data-react="' + e + '" aria-label="React ' + e + '" aria-pressed="' + (sh.coach_reaction === e) + '">' + e + '</button>').join('') +
    '<span style="flex:1"></span><span class="small pds-cfb-status muted"></span></div>' +
    '<div class="pds-cfb-row"><input class="pds-cfb-input" maxlength="300" placeholder="Short comment for the client" value="' + esc(sh.coach_comment || '') + '" aria-label="Comment for the client">' +
    '<button type="button" class="sm" data-cfb-save>Save</button>' + (has ? '<button type="button" class="ghost sm" data-cfb-clear>Remove</button>' : '') + '</div></div>';
}
function bindCoachFeedback(root, data, redraw) {
  root.querySelectorAll('[data-cfb]').forEach((box) => {
    const id = +box.dataset.cfb;
    const sh = data.sheets.find((x) => x.id === id);
    if (!sh) return;
    const status = (t) => { const e = box.querySelector('.pds-cfb-status'); if (e) e.textContent = t; };
    const send = async (body, msg) => {
      status('Saving\u2026');
      try {
        const out = await api('/program-sheets/' + id + '/feedback', { method: 'PUT', body });
        const i = data.sheets.findIndex((x) => x.id === id);
        if (i >= 0) data.sheets[i] = out;
        redraw();
        toast(msg);
      } catch (e) { status(''); toast(e.message, true); }
    };
    box.querySelectorAll('[data-react]').forEach((b) => b.onclick = () => {
      const e = b.dataset.react;
      send({ reaction: sh.coach_reaction === e ? null : e }, sh.coach_reaction === e ? 'Reaction removed' : 'Reaction saved');
    });
    box.querySelector('[data-cfb-save]').onclick = () => send({ comment: box.querySelector('.pds-cfb-input').value }, 'Comment saved');
    const clr = box.querySelector('[data-cfb-clear]');
    if (clr) clr.onclick = () => { if (confirm('Remove your reaction and comment from this sheet?')) send({ reaction: null, comment: null }, 'Removed'); };
  });
}

function mountCoachSheetsSummary(el, programs, data) {
  const redraw = () => { const c = el.querySelector('#clientSheets'); if (c) c.remove(); mountCoachSheetsSummary(el, programs, data); };
  const host = document.createElement('div');
  host.innerHTML = coachSheetsSummaryHtml(programs, data);
  el.prepend(host.firstChild);
  bindCoachFeedback(el.querySelector('#clientSheets'), data, redraw);
  el.querySelectorAll('[data-goto-day]').forEach((a) => a.onclick = (e) => {
    e.preventDefault();
    const t = el.querySelector('[data-pds="' + a.dataset.gotoDay + '"]');
    if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

// ---------- Coach: My Training Log (2026-12-16) ----------
async function coachTrainingLog(el) {
  const data = await api('/coach/training-sheets');
  const today = data.today || nyToday();
  const st = { date: today, rows: null, dirty: false, timer: null, title: null };
  const saved = () => data.sheets.find((s) => s.date === st.date);
  const box = () => el.querySelector('#ctlBox');
  const lastFn = (r) => pdsLastFor(data.sheets, st.date, r.exercise, null);
  const prevSheet = () => data.sheets.filter((x) => x.date < st.date && (x.rows || []).some((r) => String(r.exercise || '').trim() || String(r.done || '').trim()))
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0] || null;
  const refreshLast = () => {
    box().querySelectorAll('tbody tr[data-row]').forEach((tr) => {
      const slot = tr.querySelector('.pds-last-slot');
      if (slot) slot.innerHTML = pdsLastHtml(lastFn({ exercise: tr.querySelector('[data-k="exercise"]').value }));
    });
  };
  const collect = () => {
    const rows = [];
    box().querySelectorAll('tbody tr[data-row]').forEach((tr) => rows.push({ exercise: tr.querySelector('[data-k="exercise"]').value, done: tr.querySelector('[data-k="done"]').value }));
    st.rows = rows;
    const t = box().querySelector('.ctl-title'); if (t) st.title = t.value;
  };
  const setStatus = (txt, cls) => { const s = el.querySelector('.pds-status'); if (s) { s.textContent = txt; s.className = 'pds-status small ' + (cls || 'muted'); } };
  const chipsHtml = () => data.sheets.length ? '<div class="pds-chips">' + data.sheets.map((x) => '<button type="button" class="pds-chip' + (x.date === st.date ? ' on' : '') + '" data-open="' + esc(x.date) + '">' + esc(fmtDate(x.date)) + (x.title ? ' \u00b7 ' + esc(x.title) : '') + '</button>').join('') + '</div>'
    : '<div class="small muted">No sheets saved yet.</div>';
  const draw = () => {
    const s = saved();
    if (!st.dirty || !st.rows) { st.rows = s ? s.rows.map((r) => ({ ...r })) : [{ exercise: '', done: '' }, { exercise: '', done: '' }, { exercise: '', done: '' }]; st.title = s ? (s.title || '') : ''; }
    if (!st.rows.length) st.rows = [{ exercise: '', done: '' }];
    box().innerHTML = '<div class="pds">' +
      '<div class="pds-head">' + pdsLaurel() + '<b>Workout sheet</b><span class="pds-date-lbl small">' + esc(fmtDate(st.date)) + (st.date === today ? ' \u00b7 today' : '') + '</span>' +
        '<input type="date" class="pds-date" value="' + esc(st.date) + '" max="' + esc(today) + '" aria-label="Sheet date"></div>' +
      '<div class="ctl-title-row"><input class="ctl-title" maxlength="80" placeholder="Label (optional), e.g. Day 25" value="' + esc(st.title || '') + '" aria-label="Sheet label"></div>' +
      pdsTableHtml(st.rows, true, lastFn) +
      (prevSheet() ? '<div class="pds-same"><button type="button" class="ghost sm" data-same>\u21bb Same as last time</button><span class="small muted">from ' + esc(fmtDate(prevSheet().date)) + '</span></div>' : '') +
      '<div class="pds-bar"><button type="button" class="ghost sm" data-addrow>+ Add row</button><span style="flex:1"></span>' +
        '<span class="pds-status small muted">' + (st.dirty ? 'Unsaved changes' : s ? 'Saved' : 'Not saved yet') + '</span>' +
        (s ? '<button type="button" class="danger sm" data-delsheet>Delete sheet</button>' : '') +
        '<button type="button" class="sm" data-save>Save sheet</button></div>' +
      '<div class="pds-hist"><div class="pds-hist-head small"><span>Saved sheets</span><span style="flex:1"></span><button type="button" class="ghost sm" data-newsheet>+ New day\u2019s sheet</button></div>' + chipsHtml() + '</div></div>';
    pdsGrowAll(box());
    bind();
  };
  const refreshChips = () => {
    const host = box().querySelector('.pds-hist'); if (!host) return;
    const old = host.querySelector('.pds-chips') || [...host.children].find((c) => c.classList.contains('muted'));
    const tmp = document.createElement('div'); tmp.innerHTML = chipsHtml();
    if (old) old.replaceWith(tmp.firstChild); else host.append(tmp.firstChild);
    host.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => goTo(b.dataset.open));
  };
  const save = async (quiet) => {
    clearTimeout(st.timer);
    collect();
    setStatus('Saving\u2026');
    try {
      const r = await api('/coach/training-sheets', { method: 'PUT', body: { date: st.date, title: st.title || '', rows: st.rows } });
      const i = data.sheets.findIndex((x) => x.id === r.sheet.id);
      if (i >= 0) data.sheets[i] = r.sheet; else data.sheets.push(r.sheet);
      data.sheets.sort((a, b) => (a.date < b.date ? 1 : -1));
      st.dirty = false;
      if (!quiet) toast('Training log saved');
      if (quiet) {
        const del = box().querySelector('[data-delsheet]');
        const bar = box().querySelector('.pds-bar');
        if (!del && bar) { const b = document.createElement('button'); b.type = 'button'; b.className = 'danger sm'; b.dataset.delsheet = ''; b.textContent = 'Delete sheet'; bar.insertBefore(b, box().querySelector('[data-save]')); bindDelete(b); }
        refreshChips();
      } else draw();
      setStatus('Saved \u2713', 'gold');
    } catch (e) { setStatus('Not saved: ' + e.message, 'pds-err'); if (!quiet) toast(e.message, true); }
  };
  const goTo = async (date) => {
    if (st.dirty) await save(true);
    st.date = date; st.rows = null; st.dirty = false; draw();
  };
  function bindDelete(b) {
    b.onclick = run(async () => {
      const s = saved(); if (!s) return;
      if (!confirm('Delete the sheet for ' + fmtDate(st.date) + '?')) return;
      clearTimeout(st.timer);
      await api('/coach/training-sheets/' + s.id, { method: 'DELETE' });
      data.sheets = data.sheets.filter((x) => x.id !== s.id);
      st.rows = null; st.dirty = false; draw(); toast('Sheet deleted');
    });
  }
  function bind() {
    box().querySelectorAll('.pds-cell').forEach((inp) => {
      inp.addEventListener('input', () => { pdsGrow(inp); st.dirty = true; setStatus('Unsaved changes'); clearTimeout(st.timer); st.timer = setTimeout(() => save(true), 1500); });
      inp.addEventListener('focus', () => inp.closest('td').classList.add('sel'));
      inp.addEventListener('blur', () => { inp.closest('td').classList.remove('sel'); if (inp.dataset.k === 'exercise') refreshLast(); });
    });
    const ti = box().querySelector('.ctl-title');
    ti.addEventListener('input', () => { st.dirty = true; setStatus('Unsaved changes'); clearTimeout(st.timer); st.timer = setTimeout(() => save(true), 1500); });
    const same = box().querySelector('[data-same]');
    if (same) same.onclick = () => {
      const prev = prevSheet(); if (!prev) return;
      collect();
      if (pdsHasTyped(st.rows, []) && !confirm('Replace what is on this sheet with your ' + fmtDate(prev.date) + ' sheet?')) return;
      st.rows = prev.rows.map((r) => ({ exercise: r.exercise, done: r.done }));
      st.dirty = true;
      draw();
      clearTimeout(st.timer); st.timer = setTimeout(() => save(true), 800);
    };
    box().querySelector('[data-addrow]').onclick = () => { collect(); st.rows.push({ exercise: '', done: '' }); st.dirty = true; draw(); const ins = box().querySelectorAll('tbody tr:last-child textarea'); if (ins[0]) ins[0].focus(); };
    box().querySelectorAll('[data-delrow]').forEach((b) => b.onclick = () => { collect(); st.rows.splice(+b.dataset.delrow, 1); st.dirty = true; draw(); clearTimeout(st.timer); st.timer = setTimeout(() => save(true), 1500); });
    box().querySelector('[data-save]').onclick = () => save(false);
    const del = box().querySelector('[data-delsheet]'); if (del) bindDelete(del);
    box().querySelector('.pds-date').onchange = (e) => { const v = e.target.value; if (v) goTo(v); };
    box().querySelector('[data-newsheet]').onclick = () => { const inp = box().querySelector('.pds-date'); try { if (inp.showPicker) inp.showPicker(); else inp.focus(); } catch { inp.focus(); } };
    box().querySelectorAll('[data-open]').forEach((b) => b.onclick = () => goTo(b.dataset.open));
  }
  el.innerHTML = '<h1>My Training Log</h1><p class="muted">Your own workout sheets, one per date. Only you can see this log.</p><div id="ctlBox"></div>';
  draw();
}

// ---------- Program ----------
function programView(p, dayExtra) {
  return `<div class="row spread"><div><h2 style="margin:0">${esc(p.name)}</h2><div class="small muted">${p.start_date ? 'Started ' + fmtDate(p.start_date) : ''}</div></div>
    <span class="pill ${p.status === 'active' ? 'ok' : p.status === 'draft' ? 'warn' : ''}">${esc(p.status)}</span></div>
    ${p.description ? `<p class="muted prog-desc">${esc(p.description)}</p>` : ''}
    ${p.days.map((d) => `<div class="day"><h3><span class="type-${esc(d.type)}">●</span>${esc(d.name)} <span class="pill">${esc(d.type)}</span>${weekdayList(d) ? ` <span class="pill gold">${esc(weekdayList(d))}</span>` : ''}</h3>
      ${d.notes ? `<p class="small muted">${esc(d.notes)}</p>` : ''}
      ${d.exercises.length ? `<table><tr><th>Exercise</th><th>Sets</th><th>Reps</th><th>Load</th><th>Rest</th><th>Notes</th></tr>
      ${d.exercises.map((e) => `<tr><td>${esc(e.name)}</td><td>${esc(e.sets)}</td><td>${esc(e.reps)}</td><td>${esc(e.load)}</td><td>${esc(e.rest)}</td><td class="small">${esc(e.notes)}</td></tr>`).join('')}</table>` : '<div class="muted small">Rest / recovery</div>'}${dayExtra ? dayExtra(d) : ''}</div>`).join('')}`;
}
async function viewProgram(el, id, isCoach) {
  const programs = await api(`/clients/${id}/programs`);
  if (!isCoach) {
    let sheets = null;
    if (programs.length) { try { sheets = await api('/clients/' + id + '/program-sheets'); } catch { sheets = null; } }
    el.innerHTML = `<h1>My Program</h1>${programs.length ? `<div class="card">${programView(programs[0], sheets ? (d) => '<div data-pds="' + d.id + '"></div>' : null)}</div>` : '<div class="empty">Your coach is finalizing your program. It will show up here once it is active.</div>'}`;
    if (sheets) mountClientSheets(el, id, programs[0], sheets);
    return;
  }
  let coachSheets = null;
  try { coachSheets = await api('/clients/' + id + '/program-sheets'); } catch { coachSheets = null; }
  el.innerHTML = `<div class="row spread section"><div class="muted">Clients only see the <b>active</b> program. Drafts stay private.</div>
      <div class="row"><button class="ghost" id="applyTpl">Apply starter program</button><button id="newProg">New program</button></div></div>
    ${programs.length ? programs.map((p) => `<div class="card section" data-prog="${p.id}">${programView(p, coachSheets ? (d) => '<div data-pds="' + d.id + '"></div>' : null)}<div class="row" style="margin-top:10px">
      <button class="sm" data-pedit="${p.id}">Edit</button>
      ${p.status !== 'active' ? `<button class="sm ghost" data-pact="${p.id}">Activate</button>` : `<button class="sm ghost" data-parch="${p.id}">Archive</button>`}
      <button class="sm danger" data-pdel="${p.id}">Delete</button></div></div>`).join('') : '<div class="empty">No programs yet.</div>'}`;
  if (coachSheets) programs.forEach((p) => { const card = el.querySelector('[data-prog="' + p.id + '"]'); if (card) mountCoachSheets(card, p, coachSheets); });
  if (coachSheets) mountCoachSheetsSummary(el, programs, coachSheets);
  const refresh = () => viewProgram(el, id, true);
  el.querySelector('#applyTpl').onclick = () => starterProgramPicker(el, id, refresh);
  el.querySelector('#newProg').onclick = () => programEditor(el, id, { name: '', description: '', status: 'draft', days: [{ name: 'Day 1', type: 'lift', exercises: [{}] }] }, refresh);
  el.querySelectorAll('[data-pedit]').forEach((b) => b.onclick = () => programEditor(el, id, structuredClone(programs.find((p) => p.id == b.dataset.pedit)), refresh));
  el.querySelectorAll('[data-pact]').forEach((b) => b.onclick = run(async () => { await api('/programs/' + b.dataset.pact, { method: 'PUT', body: { status: 'active', start_date: today() } }); toast('Program activated: client can see it now'); refresh(); }));
  el.querySelectorAll('[data-parch]').forEach((b) => b.onclick = run(async () => { await api('/programs/' + b.dataset.parch, { method: 'PUT', body: { status: 'archived' } }); refresh(); }));
  el.querySelectorAll('[data-pdel]').forEach((b) => b.onclick = run(async () => { if (!confirm('Delete this program?')) return; await api('/programs/' + b.dataset.pdel, { method: 'DELETE' }); refresh(); }));
}

function starterProgramPicker(_el, clientId, done) {
  const filters = { goal: '', level: '', days_per_week: '' };
  let templates = [];
  let selected = null;
  const labelGoal = (g) => ({ 'fat-loss': 'Fat loss', 'muscle-gain': 'Muscle gain', 'gen-strength': 'General strength',
    'bone-health': 'Bone health', 'athletic-performance': 'Athletic performance', 'speed-agility': 'Speed & agility', 'max-strength': 'Max strength',
    'return-to-training': 'Return to training', 'injury-prevention': 'Injury prevention', 'corrective': 'Corrective' }[g] || g);
  const labelLevel = (l) => (l ? l.charAt(0).toUpperCase() + l.slice(1) : l);
  const matches = () => templates.filter((t) =>
    (!filters.goal || t.goal === filters.goal) &&
    (!filters.level || t.level === filters.level) &&
    (!filters.days_per_week || String(t.days_per_week) === String(filters.days_per_week)));
  const previewHtml = (t) => {
    if (!t) return '<div class="empty">Choose a starter program to preview it.</div>';
    const plan = (t.weekly_plan || []).map((w) =>
      `<div class="tpl-week"><b>Week ${esc(w.week)}${w.focus ? ' — ' + esc(w.focus) : ''}</b>
        <div class="small">${esc(w.work || '')}</div>${w.effort ? `<div class="small muted">${esc(w.effort)}</div>` : ''}</div>`).join('');
    return `<div class="row spread" style="align-items:flex-start"><div>
        <h3 style="margin:0">${esc(t.name)}</h3>
        <div class="row" style="margin:8px 0">${[`<span class="pill gold">${esc(t.goal_label || labelGoal(t.goal))}</span>`,
          `<span class="pill">${esc(t.level_label || labelLevel(t.level))}</span>`,
          `<span class="pill">${esc(t.days_per_week)} days / week</span>`,
          t.weeks ? `<span class="pill">${esc(t.weeks)} weeks</span>` : ''].join('')}</div>
      </div></div>
      <p class="muted prog-desc">${esc(t.description)}</p>
      ${t.phase ? `<p class="small"><b>Phase:</b> ${esc(t.phase)}</p>` : ''}
      ${plan ? `<h3>Weekly plan</h3><div class="tpl-plan">${plan}</div>` : ''}
      ${(t.days || []).map((d) => `<div class="day"><h3><span class="type-${esc(d.type)}">●</span>${esc(d.name)} <span class="pill">${esc(d.type)}</span></h3>
        ${d.exercises && d.exercises.length ? `<table><tr><th>Exercise</th><th>Sets</th><th>Reps</th><th>Load</th><th>Rest</th></tr>
        ${d.exercises.map((e) => `<tr><td>${esc(e.name)}</td><td>${esc(e.sets)}</td><td>${esc(e.reps)}</td><td>${esc(e.load)}</td><td>${esc(e.rest)}</td></tr>`).join('')}</table>` : ''}</div>`).join('')}
      ${t.progression ? `<h3>Progression</h3><p class="muted small prog-desc">${esc(t.progression)}</p>` : ''}
      ${t.home_substitutions ? `<h3>Home substitutions</h3><p class="muted small prog-desc">${esc(t.home_substitutions)}</p>` : ''}`;
  };
  const drawList = (root) => {
    const list = matches();
    const box = root.querySelector('#tpl-list');
    box.innerHTML = list.length ? list.map((t) => `<button type="button" class="tpl-card ${selected && selected.slug === t.slug ? 'on' : ''}" data-slug="${esc(t.slug)}">
        <b>${esc(t.name)}</b>
        <div class="row" style="margin-top:8px">${[`<span class="pill gold">${esc(t.goal_label || labelGoal(t.goal))}</span>`,
          `<span class="pill">${esc(t.level_label || labelLevel(t.level))}</span>`,
          `<span class="pill">${esc(t.days_per_week)} days</span>`,
          t.weeks ? `<span class="pill">${esc(t.weeks)} wk</span>` : ''].join('')}</div>
        <div class="small muted" style="margin-top:8px">${esc(t.description)}</div>
      </button>`).join('') : '<div class="empty">No starter programs match those filters.</div>';
    box.querySelectorAll('[data-slug]').forEach((b) => b.onclick = async () => {
      selected = templates.find((t) => t.slug === b.dataset.slug);
      try { selected = await api('/program-templates/' + encodeURIComponent(b.dataset.slug)); } catch (e) { toast(e.message, true); }
      drawList(root);
      root.querySelector('#tpl-preview').innerHTML = previewHtml(selected);
      const apply = root.querySelector('#tpl-apply');
      apply.disabled = !selected;
    });
  };
  modal(`<h2>Apply starter program</h2>
    <p class="muted">Copies the template (4 to 6 weeks, shown on each program) in as a <b>draft</b>. You can edit it, then activate when it is ready. The client will not see it until then.</p>
    <div class="tpl-filters">
      <label>Goal<select id="tf-goal"><option value="">All goals</option>
        <option value="fat-loss">Fat loss</option><option value="muscle-gain">Muscle gain</option><option value="gen-strength">General strength</option><option value="bone-health">Bone health</option><option value="athletic-performance">Athletic performance</option><option value="speed-agility">Speed &amp; agility</option><option value="max-strength">Max strength</option><option value="return-to-training">Return to training</option><option value="injury-prevention">Injury prevention</option><option value="corrective">Corrective</option></select></label>
      <label>Level<select id="tf-level"><option value="">All levels</option>
        <option value="beginner">Beginner</option><option value="intermediate">Intermediate</option></select></label>
      <label>Days per week<select id="tf-days"><option value="">Any</option>
        <option value="2">2 days (add-on)</option><option value="3">3 days</option><option value="4">4 days</option></select></label>
    </div>
    <div id="tpl-list" class="tpl-grid"></div>
    <div id="tpl-preview" class="tpl-preview"><div class="empty">Choose a starter program to preview it.</div></div>
    <div class="tpl-actions"><span style="flex:1"></span>
      <button type="button" class="ghost" data-close>Cancel</button>
      <button type="button" id="tpl-apply" disabled>Apply as draft</button></div>`, async (m, close) => {
    m.classList.add('modal-wide');
    try { templates = await api('/program-templates'); } catch (e) { toast(e.message, true); templates = []; }
    const goalSel = m.querySelector('#tf-goal');
    const seen = new Set();
    const goalOpts = ['<option value="">All goals</option>'];
    for (const t of templates) {
      if (seen.has(t.goal)) continue;
      seen.add(t.goal);
      goalOpts.push(`<option value="${esc(t.goal)}">${esc(t.goal_label || labelGoal(t.goal))}</option>`);
    }
    goalSel.innerHTML = goalOpts.join('');
    const bind = () => {
      filters.goal = m.querySelector('#tf-goal').value;
      filters.level = m.querySelector('#tf-level').value;
      filters.days_per_week = m.querySelector('#tf-days').value;
      if (selected && !matches().some((t) => t.slug === selected.slug)) {
        selected = null;
        m.querySelector('#tpl-preview').innerHTML = previewHtml(null);
        m.querySelector('#tpl-apply').disabled = true;
      }
      drawList(m);
    };
    m.querySelectorAll('#tf-goal, #tf-level, #tf-days').forEach((s) => s.onchange = bind);
    bind();
    m.querySelector('#tpl-apply').onclick = run(async () => {
      if (!selected) return;
      await api(`/clients/${clientId}/programs/from-template`, { method: 'POST', body: { slug: selected.slug } });
      toast('Draft saved: ' + selected.name + '. Edit it, then activate when ready.');
      close(); done();
    });
  });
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
        <div class="row small wd-pick" style="margin-top:6px;gap:8px;flex-wrap:wrap"><span class="muted">Weekdays (optional):</span>${WD_SHORT.map((w, n) => `<label class="row" style="margin:0;gap:3px;color:var(--text)"><input type="checkbox" data-wd="${n}" ${Array.isArray(d.weekdays) && d.weekdays.includes(n) ? 'checked' : ''}>${w}</label>`).join('')}</div>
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
      d.weekdays = [...dEl.querySelectorAll('[data-wd]')].filter((c) => c.checked).map((c) => Number(c.dataset.wd));
      d.exercises = [...dEl.querySelectorAll('[data-ex]')].map((r) => Object.fromEntries([...r.querySelectorAll('[data-e]')].map((i) => [i.dataset.e, i.value])));
    });
  };
  draw();
}

// ---------- Nutrition (macro tracker) ----------
const FOOD_MEAL_OPTS = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Pre-workout', 'Post-workout'];
const foodByLine = (f, isCoach) => {
  if (f.added_by_apollo) return '<div class="small food-by apollo">Added by Apollo</div>';
  if (f.logged_by === 'coach' && !isCoach) return '<div class="small muted food-by">Added by your coach</div>';
  if (f.logged_by === 'client' && isCoach) return '<div class="small muted food-by">Added by client</div>';
  return '';
};
function foodEditForm(f) {
  const meals = FOOD_MEAL_OPTS.includes(f.meal) || !f.meal ? FOOD_MEAL_OPTS : [f.meal, ...FOOD_MEAL_OPTS];
  return '<form class="food-edit grid g3" data-fedit-form="' + f.id + '" style="gap:0 10px">'
    + '<label>Date<input name="date" type="date" value="' + esc(f.date) + '" required></label>'
    + '<label>Meal<select name="meal">' + meals.map((m) => '<option ' + (m === (f.meal || 'Snack') ? 'selected' : '') + '>' + esc(m) + '</option>').join('') + '</select></label>'
    + '<label>Food<input name="food" value="' + esc(f.food) + '" required maxlength="200"></label>'
    + '<label>Calories<input name="calories" type="number" min="0" max="10000" step="any" value="' + esc(f.calories ?? 0) + '"></label>'
    + '<label>Protein (g)<input name="protein" type="number" min="0" max="2000" step="any" value="' + esc(f.protein ?? 0) + '"></label>'
    + '<label>Carbs (g)<input name="carbs" type="number" min="0" max="2000" step="any" value="' + esc(f.carbs ?? 0) + '"></label>'
    + '<label>Fat (g)<input name="fat" type="number" min="0" max="2000" step="any" value="' + esc(f.fat ?? 0) + '"></label>'
    + '<div class="row" style="grid-column:1/-1"><button class="sm">Save changes</button><button type="button" class="ghost sm" data-fedit-cancel>Cancel</button></div>'
    + '</form>';
}
async function viewNutrition(el, id, isCoach, date, editId) {
  date = date || today();
  const [d, hist] = await Promise.all([api('/clients/' + id + '/nutrition?date=' + date), api('/clients/' + id + '/nutrition/history')]);
  const t = d.targets; const showT = t && !t.pending;
  const macro = (label, val, target, unit) => {
    const pct = target ? Math.min(100, (val / target) * 100) : 0;
    const left = showT && target ? Math.round((target - val) * 10) / 10 : null;
    return '<div class="card"><div class="muted small">' + label + '</div><div class="stat">' + n(val) + ' <small>' + (showT && target ? '/ ' + n(target) : '') + ' ' + unit + '</small></div>'
      + '<div class="bar ' + (target && val > target * 1.05 ? 'over' : '') + '"><i style="width:' + pct + '%"></i></div>'
      + (left !== null ? '<div class="small muted">' + (left >= 0 ? n(left) + ' ' + unit + ' left' : n(-left) + ' ' + unit + ' over') + '</div>' : '') + '</div>';
  };
  const isToday = date === today();
  el.innerHTML = (isCoach ? '' : '<h1>Nutrition</h1><p class="muted" style="margin-top:-6px">Track your food and macros. Add each meal below, and see anything Apollo adds for you.</p>')
    + (t && t.status === 'draft' ? '<div class="banner">' + (isCoach ? 'These targets are a <b>draft</b>. The client cannot see them until you set the status to active.' : 'Your coach is finalizing your nutrition targets. Keep logging in the meantime.') + '</div>' : '')
    + '<div class="row section food-daynav"><button type="button" class="ghost sm" id="nprev" aria-label="Previous day">\u2039</button>'
    + '<label style="margin:0">Day <input type="date" id="nd" value="' + date + '"></label>'
    + '<button type="button" class="ghost sm" id="nnext" aria-label="Next day">\u203a</button>'
    + (isToday ? '' : '<button type="button" class="ghost sm" id="ntoday">Today</button>') + '</div>'
    + '<div class="grid g4 section">' + macro('Calories', d.totals.calories, showT && t.calories, 'kcal') + macro('Protein', d.totals.protein, showT && t.protein, 'g')
    + macro('Carbs', d.totals.carbs, showT && t.carbs, 'g') + macro('Fat', d.totals.fat, showT && t.fat, 'g') + macro('Water', d.water_oz, showT && t.water_oz, 'oz') + '</div>'
    + '<div class="grid g2 section">'
    + '<div class="card"><h2>Food log' + (isToday ? ' \u00b7 today' : ' \u00b7 ' + esc(fmtDate(date))) + '</h2>' + (d.foods.length ? '<div class="food-table-wrap"><table class="food-table"><tr><th>Meal</th><th>Food</th><th>kcal</th><th>P</th><th>C</th><th>F</th><th></th></tr>'
        + d.foods.map((f) => Number(editId) === f.id
          ? '<tr class="food-editing"><td colspan="7">' + foodEditForm(f) + '</td></tr>'
          : '<tr><td>' + esc(f.meal || '\u2013') + '</td><td>' + esc(f.food) + foodByLine(f, isCoach) + '</td><td>' + n(f.calories) + '</td><td>' + n(f.protein) + '</td><td>' + n(f.carbs) + '</td><td>' + n(f.fat) + '</td>'
            + '<td class="food-actions"><button class="ghost sm" data-fedit="' + f.id + '" aria-label="Edit ' + esc(f.food) + '" title="Edit">✎</button><button class="danger sm" data-fdel="' + f.id + '" aria-label="Delete ' + esc(f.food) + '">\u2715</button></td></tr>').join('')
        + '<tr class="food-total"><td></td><td><b>Total</b></td><td><b>' + n(d.totals.calories) + '</b></td><td><b>' + n(d.totals.protein) + '</b></td><td><b>' + n(d.totals.carbs) + '</b></td><td><b>' + n(d.totals.fat) + '</b></td><td></td></tr></table></div>' : '<div class="empty">Nothing logged for this day.</div>')
    + '<h3 style="margin-top:14px">Add food</h3>'
    + '<form id="ff" class="grid g3" style="gap:0 10px;margin-top:6px">'
    + '<label>Meal<select name="meal">' + FOOD_MEAL_OPTS.map((m) => '<option>' + m + '</option>').join('') + '</select></label>'
    + '<label style="grid-column:span 2">Food<input name="food" required maxlength="200" placeholder="e.g. Chicken, rice & broccoli"></label>'
    + '<label>Calories<input name="calories" type="number" min="0" max="10000" step="any"></label><label>Protein (g)<input name="protein" type="number" min="0" max="2000" step="any"></label>'
    + '<label>Carbs (g)<input name="carbs" type="number" min="0" max="2000" step="any"></label><label>Fat (g)<input name="fat" type="number" min="0" max="2000" step="any"></label>'
    + '<div style="align-self:end;margin-bottom:10px"><button>Add food</button></div></form>'
    + '<div class="small muted">Saved to ' + (isToday ? 'today' : esc(fmtDate(date))) + '. Pick another day above to log food for a different date.</div>'
    + '<form id="wf" class="row" style="margin-top:6px"><input name="oz" type="number" placeholder="Water (oz)" style="max-width:160px">'
    + '<button class="ghost">Add water</button>' + [8, 16, 24].map((o) => '<button type="button" class="ghost sm" data-w="' + o + '">+' + o + '</button>').join('') + '</form></div>'
    + '<div class="card"><h2>Last 14 days (kcal)</h2><canvas id="nh" height="220"></canvas>'
    + (isCoach ? '<h2 style="margin-top:18px">Targets</h2><form id="tf" class="grid g3" style="gap:0 10px">'
          + '<label>Calories<input name="calories" type="number" value="' + esc(t?.calories) + '"></label><label>Protein (g)<input name="protein" type="number" value="' + esc(t?.protein) + '"></label>'
          + '<label>Carbs (g)<input name="carbs" type="number" value="' + esc(t?.carbs) + '"></label><label>Fat (g)<input name="fat" type="number" value="' + esc(t?.fat) + '"></label>'
          + '<label>Water (oz)<input name="water_oz" type="number" value="' + esc(t?.water_oz) + '"></label>'
          + '<label>Status<select name="status"><option ' + (t?.status !== 'active' ? 'selected' : '') + '>draft</option><option ' + (t?.status === 'active' ? 'selected' : '') + '>active</option></select></label>'
          + '<label style="grid-column:1/-1">Notes<textarea name="notes">' + esc(t?.notes) + '</textarea></label><div><button>Save targets</button></div></form>'
          : (showT && t.notes ? '<p class="small muted">Coach notes: ' + esc(t.notes) + '</p>' : '')) + '</div></div>';
  const again = (dt) => viewNutrition(el, id, isCoach, dt || date);
  const shift = (k) => { const x = new Date(date + 'T12:00:00'); x.setDate(x.getDate() + k); return x.toLocaleDateString('en-CA'); };
  el.querySelector('#nd').onchange = (e) => { if (e.target.value) again(e.target.value); };
  el.querySelector('#nprev').onclick = () => again(shift(-1));
  el.querySelector('#nnext').onclick = () => again(shift(1));
  const tb = el.querySelector('#ntoday'); if (tb) tb.onclick = () => again(today());
  chart(el.querySelector('#nh'), { type: 'bar', data: { labels: hist.map((h) => fmtDate(h.date)), datasets: [{ data: hist.map((h) => h.calories), backgroundColor: 'rgba(182,141,77,.75)' },
    ...(showT && t.calories ? [{ type: 'line', data: hist.map(() => t.calories), borderColor: '#a39b8e', borderDash: [6, 6], pointRadius: 0 }] : [])] }, options: { plugins: { legend: { display: false } } } });
  el.querySelector('#ff').addEventListener('submit', run(async (e) => { e.preventDefault(); await api('/clients/' + id + '/nutrition/food', { method: 'POST', body: { ...formData(e.target), date } }); toast('Food added'); again(); }));
  el.querySelector('#wf').addEventListener('submit', run(async (e) => { e.preventDefault(); await api('/clients/' + id + '/nutrition/water', { method: 'POST', body: { oz: e.target.oz.value, date } }); again(); }));
  el.querySelectorAll('[data-w]').forEach((b) => b.onclick = run(async () => { await api('/clients/' + id + '/nutrition/water', { method: 'POST', body: { oz: b.dataset.w, date } }); again(); }));
  el.querySelectorAll('[data-fdel]').forEach((b) => b.onclick = run(async () => { if (!confirm('Delete this food entry?')) return; await api('/food/' + b.dataset.fdel, { method: 'DELETE' }); again(); }));
  el.querySelectorAll('[data-fedit]').forEach((b) => b.onclick = () => viewNutrition(el, id, isCoach, date, b.dataset.fedit));
  const cancel = el.querySelector('[data-fedit-cancel]'); if (cancel) cancel.onclick = () => again();
  const ef = el.querySelector('[data-fedit-form]'); if (ef) ef.addEventListener('submit', run(async (e) => {
    e.preventDefault();
    const body = formData(e.target);
    await api('/food/' + ef.dataset.feditForm, { method: 'PUT', body });
    toast('Food entry updated');
    viewNutrition(el, id, isCoach, body.date || date);
  }));
  const tf = el.querySelector('#tf'); if (tf) tf.addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/nutrition/targets`, { method: 'PUT', body: formData(e.target) }); toast('Targets saved'); again(); }));
}

// ---------- Check-ins ----------
function fmtAdherence(v) {
  if (v == null || v === '') return '–';
  return Number(v) > 5 ? n(v) + '%' : n(v) + '/5';
}
function fmtSleep(c) {
  const bits = [];
  if (c.sleep_hours != null && c.sleep_hours !== '') bits.push(n(c.sleep_hours, 1) + ' h');
  if (c.sleep != null && c.sleep !== '') bits.push('quality ' + n(c.sleep) + '/5');
  return bits.length ? bits.join(' · ') : '–';
}
function weightTrendSvg(list) {
  const pts = [...list].filter((c) => c.weight != null).sort((a, b) => String(a.date).localeCompare(b.date) || a.id - b.id);
  if (pts.length < 2) {
    return pts.length === 1
      ? `<p class="muted small">One weigh-in so far (${esc(n(pts[0].weight, 1))} lb). A trend line appears after the next check-in.</p>`
      : '<p class="muted small">Weight will chart here after a couple of check-ins.</p>';
  }
  const w = 640, h = 200, padL = 48, padR = 16, padT = 18, padB = 36;
  const ys = pts.map((p) => Number(p.weight));
  let min = Math.min(...ys), max = Math.max(...ys);
  if (min === max) { min -= 1; max += 1; }
  const xAt = (i) => padL + (i / (pts.length - 1)) * (w - padL - padR);
  const yAt = (v) => padT + (1 - (v - min) / (max - min)) * (h - padT - padB);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)} ${yAt(p.weight).toFixed(1)}`).join(' ');
  const grid = [min, (min + max) / 2, max].map((v) => {
    const y = yAt(v).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}"/><text class="tick" x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end">${esc(n(v, 1))}</text>`;
  }).join('');
  const show = (i) => i === 0 || i === pts.length - 1 || (pts.length > 2 && i === Math.floor((pts.length - 1) / 2));
  const labels = pts.map((p, i) => show(i)
    ? `<text x="${xAt(i).toFixed(1)}" y="${h - 10}" text-anchor="middle">${esc(fmtDate(p.date).replace(/, \d{4}$/, ''))}</text>` : '').join('');
  const dots = pts.map((p, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.weight).toFixed(1)}" r="4"><title>${esc(fmtDate(p.date) + ': ' + n(p.weight, 1) + ' lb')}</title></circle>`).join('');
  return `<svg class="trend" viewBox="0 0 ${w} ${h}" role="img" aria-label="Weight trend from ${esc(fmtDate(pts[0].date))} to ${esc(fmtDate(pts[pts.length - 1].date))}">
    <g class="grid">${grid}</g><path class="line" d="${d}"/>${dots}<g class="axis">${labels}</g></svg>
    <div class="row small muted"><span>Start ${esc(n(pts[0].weight, 1))} lb</span><span>Latest ${esc(n(pts[pts.length - 1].weight, 1))} lb</span>
    <span>${Number(pts[pts.length - 1].weight) - Number(pts[0].weight) >= 0 ? '+' : ''}${esc(n(pts[pts.length - 1].weight - pts[0].weight, 1))} lb</span></div>`;
}
function photoByPose(c, pose) { return (c.photos || []).find((p) => p.pose === pose) || (c.photos || [])[0]; }
function compareHtml(a, b) {
  if (!a || !b) return '<div class="empty">Pick two check-ins to compare.</div>';
  const poses = ['front', 'side', 'back'];
  const cell = (c, pose) => {
    const p = (c.photos || []).find((x) => x.pose === pose);
    return p ? `<figure><img data-photo="${p.id}" alt="${esc(pose)}"><figcaption>${esc(pose)} · ${esc(fmtDate(c.date))}</figcaption></figure>`
      : `<figure class="empty-pose"><div class="muted small">No ${esc(pose)} photo</div><figcaption>${esc(fmtDate(c.date))}</figcaption></figure>`;
  };
  return `<div class="compare-grid">${poses.map((pose) => `<div class="compare-row"><h3>${esc(pose)}</h3><div class="compare">${cell(a, pose)}${cell(b, pose)}</div></div>`).join('')}</div>`;
}
function checkinBodyHtml(c, isCoach, { showClient } = {}) {
  return `<div class="row spread"><h3 style="margin:0">${showClient ? esc(c.client_name) + ' · ' : ''}${fmtDate(c.date)}</h3>
      <span class="row">${c.reviewed ? '<span class="pill ok">Reviewed</span>' : '<span class="pill warn">Unreviewed</span>'}
      <span class="small muted">${c.weight != null ? n(c.weight, 1) + ' lb' : ''}${c.body_fat != null ? ' · ' + n(c.body_fat, 1) + '% BF' : ''}</span></span></div>
      <div class="small muted">Energy ${n(c.energy)}/5 · Sleep ${esc(fmtSleep(c))} · Week ${fmtAdherence(c.adherence)}</div>
      ${c.wins ? `<p><b>Wins:</b> ${esc(c.wins)}</p>` : ''}${c.struggles ? `<p><b>Struggles:</b> ${esc(c.struggles)}</p>` : ''}
      ${c.notes ? `<p><b>Notes:</b> ${esc(c.notes)}</p>` : ''}
      ${c.photos && c.photos.length ? `<div class="photos">${c.photos.map((p) => `<figure><img data-photo="${p.id}" alt="${esc(p.pose || 'Progress photo')}"><figcaption>${esc(p.pose || '')}</figcaption></figure>`).join('')}</div>` : ''}
      ${isCoach ? `<form data-fb="${c.id}" class="review-form">
          <label>Reply to ${esc(c.client_name || 'the client')}<textarea name="coach_feedback" placeholder="Feedback for the client">${esc(c.coach_feedback)}</textarea></label>
          <div class="row"><button class="sm">Save reply and mark reviewed</button>
            ${c.reviewed ? `<button type="button" class="ghost sm" data-unrev="${c.id}">Mark unreviewed</button>` : ''}</div></form>`
        : (c.coach_feedback ? `<div class="banner" style="margin-top:10px"><b>Professor:</b> ${esc(c.coach_feedback)}</div>` : '<div class="small muted">Awaiting coach feedback</div>')}`;
}
function bindCheckinReviews(el, onSaved) {
  bindPhotos(el); bindScales(el);
  el.querySelectorAll('[data-fb]').forEach((f) => f.addEventListener('submit', run(async (e) => {
    e.preventDefault();
    await api(`/checkins/${f.dataset.fb}/feedback`, { method: 'PUT', body: { ...formData(f), reviewed: true } });
    toast('Reply saved'); onSaved && onSaved();
  })));
  el.querySelectorAll('[data-unrev]').forEach((b) => b.onclick = run(async () => {
    await api(`/checkins/${b.dataset.unrev}/feedback`, { method: 'PUT', body: { reviewed: false } });
    toast('Marked unreviewed'); onSaved && onSaved();
  }));
}

async function viewCheckins(el, id, isCoach) {
  const list = await api(`/clients/${id}/checkins`);
  const withPhotos = list.filter((c) => c.photos && c.photos.length);
  const thenId = withPhotos.length > 1 ? withPhotos[withPhotos.length - 1].id : (withPhotos[0] && withPhotos[0].id);
  const nowId = withPhotos[0] && withPhotos[0].id;
  const opt = (c) => `<option value="${c.id}">${esc(fmtDate(c.date))}${c.weight != null ? ' · ' + n(c.weight, 1) + ' lb' : ''}</option>`;
  el.innerHTML = `${isCoach ? '' : '<h1>Check-ins</h1>'}
    ${!isCoach ? `<div class="card section"><h2>This week's check-in</h2><form id="cf">
      <div class="grid g3" style="gap:0 12px"><label>Date<input name="date" type="date" value="${today()}"></label>
      <label>Weight (lb)<input name="weight" type="number" step="0.1" min="1" required></label>
      <label>Body fat (%) <span class="muted">optional</span><input name="body_fat" type="number" step="0.1" min="0" max="80"></label></div>
      <div class="grid g3" style="gap:0 12px"><label>Energy (1-5)${scale('energy')}</label>
      <label>Sleep quality (1-5)${scale('sleep')}</label>
      <label>How the week went (1-5)${scale('adherence')}</label></div>
      <label>Average sleep (hours)<input name="sleep_hours" type="number" step="0.5" min="0" max="24" placeholder="e.g. 7.5"></label>
      <label>Notes<textarea name="notes" placeholder="How did the week go?"></textarea></label>
      <details><summary class="small muted">Wins and struggles (optional)</summary>
        <label>Wins this week<textarea name="wins"></textarea></label><label>Struggles<textarea name="struggles"></textarea></label></details>
      <div class="grid g3" style="gap:0 12px">
        ${['front', 'side', 'back'].map((pose) => `<label>${pose[0].toUpperCase() + pose.slice(1)} photo
          <input type="file" accept="image/*" data-pose="${pose}" class="cph"></label>`).join('')}
      </div>
      <div class="photos" id="prev"></div>
      <p class="small muted">Up to 3 photos, resized on your phone to about 1600px. Each must be under 5 MB.</p>
      <button id="csub">Send check-in</button></form></div>` : ''}
    <div class="card section"><h2>Weight trend</h2>${weightTrendSvg(list)}</div>
    ${withPhotos.length ? `<div class="card section"><h2>Then vs now</h2>
      <div class="grid g2" style="gap:0 12px"><label>Then<select id="cmp-a">${withPhotos.map((c) => `<option value="${c.id}" ${c.id === thenId && c.id !== nowId ? 'selected' : ''}>${esc(fmtDate(c.date))}</option>`).join('')}</select></label>
      <label>Now<select id="cmp-b">${withPhotos.map((c) => `<option value="${c.id}" ${c.id === nowId ? 'selected' : ''}>${esc(fmtDate(c.date))}</option>`).join('')}</select></label></div>
      <div id="cmp"></div></div>` : ''}
    ${list.length ? list.map((c) => `<div class="card section">${checkinBodyHtml(c, isCoach)}</div>`).join('') : '<div class="empty">No check-ins yet.</div>'}`;
  const refresh = () => viewCheckins(el, id, isCoach);
  bindCheckinReviews(el, refresh);
  const drawCmp = () => {
    const box = el.querySelector('#cmp'); if (!box) return;
    const a = list.find((c) => String(c.id) === String(el.querySelector('#cmp-a').value));
    const b = list.find((c) => String(c.id) === String(el.querySelector('#cmp-b').value));
    box.innerHTML = compareHtml(a, b);
    bindPhotos(box);
  };
  if (el.querySelector('#cmp-a')) {
    el.querySelector('#cmp-a').onchange = drawCmp;
    el.querySelector('#cmp-b').onchange = drawCmp;
    drawCmp();
  }
  const cf = el.querySelector('#cf'); if (!cf) return;
  const photos = { front: null, side: null, back: null };
  const showPrev = () => {
    el.querySelector('#prev').innerHTML = ['front', 'side', 'back'].map((pose) => photos[pose]
      ? `<figure><img src="${photos[pose].data}" alt="${pose}"><figcaption>${pose}</figcaption></figure>` : '').join('');
  };
  el.querySelectorAll('.cph').forEach((inp) => inp.onchange = run(async (e) => {
    const f = e.target.files[0]; if (!f) { photos[inp.dataset.pose] = null; showPrev(); return; }
    if (f.size > 12 * 1024 * 1024) { toast('Choose a photo under 12 MB; it will be compressed before upload.', true); e.target.value = ''; return; }
    photos[inp.dataset.pose] = { data: await resizeImage(f), pose: inp.dataset.pose };
    showPrev();
  }));
  cf.addEventListener('submit', run(async (e) => {
    e.preventDefault();
    const body = formData(cf);
    if (!body.energy) { toast('Rate your energy (1-5).', true); return; }
    if (!body.adherence) { toast('Rate how the week went (1-5).', true); return; }
    if (!body.sleep && !body.sleep_hours) { toast('Add sleep quality or average hours.', true); return; }
    const btn = el.querySelector('#csub'); btn.disabled = true; btn.textContent = 'Sending…';
    try {
      await api(`/clients/${id}/checkins`, { method: 'POST', body: { ...body, photos: ['front', 'side', 'back'].map((p) => photos[p]).filter(Boolean) } });
      toast('Check-in sent to Professor'); refresh(); checkTrophies();
    } finally { btn.disabled = false; btn.textContent = 'Send check-in'; }
  }));
}

async function coachCheckinQueue(el, openId) {
  const list = await api('/checkins');
  const unreviewed = list.filter((c) => !c.reviewed).length;
  if (openId) {
    const c = list.find((x) => String(x.id) === String(openId)) || await api('/checkins/' + openId);
    el.innerHTML = `<a href="#/checkins" class="small">← All check-ins</a>
      <div class="card section" style="margin-top:12px">${checkinBodyHtml(c, true, { showClient: true })}
      <div class="row" style="margin-top:10px"><a class="small" href="#/client/${c.client_id}/checkins">Open ${esc(c.client_name)}'s history</a></div></div>`;
    bindCheckinReviews(el, () => coachCheckinQueue(el, c.id));
    return;
  }
  el.innerHTML = `<div class="row spread section"><div><h1>Check-ins</h1>
      <div class="muted">${unreviewed ? unreviewed + ' waiting for review' : 'All caught up'}</div></div></div>
    ${list.length ? list.map((c) => `<div class="card click section" data-open="${c.id}">
        <div class="row spread"><b>${esc(c.client_name)}</b>
          ${c.reviewed ? '<span class="pill ok">Reviewed</span>' : '<span class="pill warn">Unreviewed</span>'}</div>
        <div class="small muted">${fmtDate(c.date)} · ${c.weight != null ? n(c.weight, 1) + ' lb' : 'No weight'}
          ${c.body_fat != null ? ' · ' + n(c.body_fat, 1) + '% BF' : ''} · Energy ${n(c.energy)}/5
          · ${(c.photos || []).length} photo${(c.photos || []).length === 1 ? '' : 's'}</div>
        ${c.notes ? `<div class="small" style="margin-top:6px">${esc(c.notes).slice(0, 160)}</div>` : ''}
      </div>`).join('') : '<div class="empty">No check-ins yet.</div>'}`;
  el.querySelectorAll('[data-open]').forEach((c) => c.onclick = () => { location.hash = '#/checkins/' + c.dataset.open; });
}

// ---------- Form checks ----------
function fmtTs(sec) {
  sec = Math.max(0, Number(sec) || 0);
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
function formCheckTitle(fc) {
  return fc.exercise_name ? fc.exercise_name : 'Form check';
}
function bindSeekComments(root, video) {
  root.querySelectorAll('[data-seek]').forEach((b) => b.onclick = () => {
    if (!video) return;
    video.currentTime = Number(b.dataset.seek) || 0;
    video.play().catch(() => {});
  });
}
function commentsHtml(fc) {
  if (!(fc.comments || []).length) return '<div class="small muted">No timestamped comments yet.</div>';
  return `<ol class="ts-list">${fc.comments.map((c) => `<li>
      <button type="button" class="ghost sm" data-seek="${c.at_sec}">${fmtTs(c.at_sec)}</button>
      <span>${esc(c.body)}</span>
    </li>`).join('')}</ol>`;
}
function videoPlayer(fc) {
  return `<video id="fc-video" class="fc-video" controls playsinline preload="metadata" src="${mediaUrl('/form-checks/' + fc.id + '/video')}"></video>`;
}
async function bindExercisePicker(root) {
  const lib = await getLibrary();
  const list = root.querySelector('#fc-ex-list');
  if (list) list.innerHTML = lib.map((e) => `<option value="${esc(e.name)}"></option>`).join('');
  const input = root.querySelector('#fc-ex');
  const hidden = root.querySelector('#fc-ex-id');
  if (!input || !hidden) return;
  const sync = () => {
    const hit = lib.find((e) => e.name.toLowerCase() === input.value.trim().toLowerCase());
    hidden.value = hit ? hit.id : '';
  };
  input.addEventListener('input', sync);
  input.addEventListener('change', sync);
}

function formCheckDetailHtml(fc, isCoach, { showClient } = {}) {
  return `${showClient ? `<div class="muted small">${esc(fc.client_name)}</div>` : ''}<h2 style="margin-top:0">${esc(formCheckTitle(fc))}</h2>
    <div class="row small muted"><span>${fmtTime(fc.created_at)}</span>
      ${fc.duration_sec != null ? `<span>${fmtTs(fc.duration_sec)}</span>` : ''}
      ${fc.size_bytes != null ? `<span>${(fc.size_bytes / (1024 * 1024)).toFixed(1).replace(/\\.0$/, '')} MB</span>` : ''}
      ${fc.reviewed ? '<span class="pill ok">Reviewed</span>' : '<span class="pill warn">Unreviewed</span>'}</div>
    ${fc.notes ? `<p>${esc(fc.notes)}</p>` : ''}
    ${videoPlayer(fc)}
    <h3>Comments</h3>${commentsHtml(fc)}
    ${isCoach && state.features.form_tracker ? `<div class="ff-box card-inner" data-ffbox="${fc.id}"></div>` : ''}
    ${fc.coach_reply ? `<div class="banner"><b>Professor:</b> ${esc(fc.coach_reply)}</div>` : (!isCoach ? '<div class="small muted">Awaiting coach feedback</div>' : '')}
    ${isCoach ? `<div class="row" style="margin-top:10px">
        <button type="button" class="ghost" id="fc-at">Comment at current time</button>
      </div>
      <form id="fc-comment" class="row" style="margin-top:8px">
        <input type="hidden" name="at_sec" id="fc-at-sec">
        <input name="body" placeholder="Comment at that moment" style="flex:1" required>
        <button class="sm">Add comment</button></form>
      <form id="fc-reply" style="margin-top:12px">
        <label>Overall reply<textarea name="coach_reply" placeholder="Overall notes for the client">${esc(fc.coach_reply)}</textarea></label>
        <div class="row"><button class="sm">Save reply and mark reviewed</button>
          ${fc.reviewed ? `<button type="button" class="ghost sm" id="fc-unrev">Mark unreviewed</button>` : ''}
          <button type="button" class="danger sm" id="fc-del">Delete video</button></div>
      </form>` : ''}`;
}

function bindFormCheckDetail(el, fc, isCoach, onSaved) {
  const video = el.querySelector('#fc-video');
  bindSeekComments(el, video);
  const ffBox = el.querySelector('[data-ffbox]');
  if (ffBox && isCoach && state.features.form_tracker) bindFormForgeBox(ffBox, fc, video, onSaved);
  const atBtn = el.querySelector('#fc-at');
  if (atBtn) atBtn.onclick = () => {
    const t = video ? video.currentTime : 0;
    el.querySelector('#fc-at-sec').value = String(Math.round(t * 10) / 10);
    el.querySelector('#fc-comment [name=body]').focus();
    toast('Commenting at ' + fmtTs(t));
  };
  const cf = el.querySelector('#fc-comment');
  if (cf) cf.addEventListener('submit', run(async (e) => {
    e.preventDefault();
    let at = Number(el.querySelector('#fc-at-sec').value);
    if (!Number.isFinite(at) || at < 0) at = video ? video.currentTime : 0;
    await api('/form-checks/' + fc.id + '/comments', { method: 'POST', body: { at_sec: at, body: cf.elements.body.value } });
    toast('Comment added'); onSaved && onSaved();
  }));
  const rf = el.querySelector('#fc-reply');
  if (rf) rf.addEventListener('submit', run(async (e) => {
    e.preventDefault();
    await api('/form-checks/' + fc.id + '/reply', { method: 'PUT', body: { ...formData(rf), reviewed: true } });
    toast('Reply saved'); onSaved && onSaved();
  }));
  const un = el.querySelector('#fc-unrev');
  if (un) un.onclick = run(async () => {
    await api('/form-checks/' + fc.id + '/reply', { method: 'PUT', body: { reviewed: false } });
    toast('Marked unreviewed'); onSaved && onSaved();
  });
  const del = el.querySelector('#fc-del');
  if (del) del.onclick = run(async () => {
    if (!confirm('Delete this form-check video? This frees space on the data disk and cannot be undone.')) return;
    await api('/form-checks/' + fc.id, { method: 'DELETE' });
    toast('Video deleted');
    if (location.hash.startsWith('#/form-checks/')) location.hash = '#/form-checks';
    else onSaved && onSaved();
  });
}

function storagePanel(st) {
  if (!st) return '';
  const pct = Math.min(100, Math.round((st.used_bytes / st.budget_bytes) * 100));
  const warn = pct >= 80;
  return `<div class="card section ${warn ? 'storage-warn' : ''}"><h2>Storage</h2>
    <p class="small ${warn ? 'warn-text' : 'muted'}">${esc(st.used_label)} of ${esc(st.budget_label)} used on the 1 GB data disk
      (uploads ${esc(st.upload_label)}, database ${esc(st.db_label)}). ${esc(st.remaining_label)} free.</p>
    <div class="bar ${pct >= 90 ? 'over' : ''}"><i style="width:${pct}%"></i></div>
    <div class="small muted">Photos: ${st.photos.count} · ${esc(st.photos.label)} · Videos: ${st.videos.count} · ${esc(st.videos.label)}</div>
    <p class="small muted">The disk is 1 GB and also holds the client database. Delete old form-check videos if it fills up. Raising the disk size needs Professor's approval.</p>
    ${st.videos.items && st.videos.items.length ? `<table class="storage-table"><tr><th>Client</th><th>Video</th><th>Size</th><th></th></tr>
      ${st.videos.items.map((v) => `<tr>
        <td>${esc(v.client_name)}</td>
        <td><a href="#/form-checks/${v.id}">${esc(v.exercise_name || 'Form check')}</a><div class="small muted">${fmtTime(v.created_at)}</div></td>
        <td>${(v.size_bytes / (1024 * 1024)).toFixed(1).replace(/\\.0$/, '')} MB</td>
        <td><button type="button" class="danger sm" data-vdel="${v.id}">Delete</button></td>
      </tr>`).join('')}</table>` : ''}</div>`;
}

async function viewFormChecks(el, id, isCoach) {
  const list = await api(`/clients/${id}/form-checks`);
  el.innerHTML = `${isCoach ? '' : '<h1>Form checks</h1>'}
    ${!isCoach ? `<div class="card section"><h2>Send a form check</h2><form id="fcf">
      <label>Video of a set<input type="file" name="video" id="fc-vid" accept="video/*" required></label>
      <p class="small muted" id="fc-meta">MP4, MOV or WebM. 60 seconds and 50 MB or less.</p>
      <label>Exercise (optional)<input id="fc-ex" list="fc-ex-list" placeholder="Start typing an exercise" autocomplete="off">
        <datalist id="fc-ex-list"></datalist>
        <input type="hidden" name="exercise_id" id="fc-ex-id"></label>
      <label>Note (optional)<textarea name="notes" placeholder="What should Professor look at?"></textarea></label>
      <button id="fc-sub">Upload form check</button></form></div>` : ''}
    ${list.length ? list.map((fc) => `<div class="card section" id="fc-${fc.id}">${formCheckDetailHtml(fc, isCoach)}</div>`).join('')
      : '<div class="empty">No form checks yet.</div>'}`;
  const refresh = () => viewFormChecks(el, id, isCoach);
  if (!isCoach) {
    await bindExercisePicker(el);
    const input = el.querySelector('#fc-vid');
    input.onchange = run(async () => {
      const f = input.files[0]; const meta = el.querySelector('#fc-meta');
      if (!f) { meta.textContent = 'MP4, MOV or WebM. 60 seconds and 50 MB or less.'; return; }
      if (f.size > 50 * 1024 * 1024) { toast('Videos must be 50 MB or less.', true); input.value = ''; return; }
      const url = URL.createObjectURL(f);
      const dur = await new Promise((resolve, reject) => {
        const v = document.createElement('video'); v.preload = 'metadata';
        v.onloadedmetadata = () => { const d = v.duration; URL.revokeObjectURL(url); resolve(d); };
        v.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that video')); };
        v.src = url;
      });
      if (dur > 60.5) { toast('Videos must be 60 seconds or less.', true); input.value = ''; meta.textContent = 'That clip is too long.'; return; }
      meta.textContent = `${f.name} · ${fmtTs(dur)} · ${(f.size / (1024 * 1024)).toFixed(1)} MB`;
    });
    el.querySelector('#fcf').addEventListener('submit', run(async (e) => {
      e.preventDefault();
      const f = input.files[0]; if (!f) { toast('Choose a video first.', true); return; }
      if (f.size > 50 * 1024 * 1024) { toast('Videos must be 50 MB or less.', true); return; }
      const btn = el.querySelector('#fc-sub'); btn.disabled = true; btn.textContent = 'Uploading…';
      try {
        const fd = new FormData();
        fd.append('video', f);
        const exId = el.querySelector('#fc-ex-id').value;
        const exName = el.querySelector('#fc-ex').value.trim();
        if (exId) fd.append('exercise_id', exId);
        if (exName) fd.append('exercise_name', exName);
        const notes = el.querySelector('#fcf [name=notes]').value;
        if (notes) fd.append('notes', notes);
        await apiUpload(`/clients/${id}/form-checks`, fd);
        toast('Form check sent to Professor'); refresh();
      } finally { btn.disabled = false; btn.textContent = 'Upload form check'; }
    }));
  }
  list.forEach((fc) => {
    const card = el.querySelector('#fc-' + fc.id);
    if (card) bindFormCheckDetail(card, fc, isCoach, refresh);
  });
}

// ---------- Form Forge (beta, coach only) ----------
const FF_EXERCISE = (id) => (/goblet/.test(id || '') ? 'goblet_squat' : /split-squat/.test(id || '') ? 'split_squat' : /glute-bridge/.test(id || '') ? 'glute_bridge' : null);
const FF_ORIGIN = location.origin;
async function ffIframe(host, { height = '80vh' } = {}) {
  const sess = await api('/form-tracker/session', { method: 'POST' });
  const frame = document.createElement('iframe');
  frame.className = 'ff-frame'; frame.style.height = height;
  frame.setAttribute('allow', 'camera'); frame.setAttribute('title', 'Form Forge');
  frame.src = sess.url;
  host.appendChild(frame);
  return frame;
}
function ffListen(frame, handlers) {
  const fn = (e) => {
    if (e.origin !== FF_ORIGIN || e.source !== frame.contentWindow) return;
    const m = e.data || {};
    if (m.type === 'pantheon.formcheck.ready' && handlers.ready) handlers.ready();
    if (m.type === 'pantheon.formcheck.summary' && handlers.summary) handlers.summary(m.summary);
  };
  window.addEventListener('message', fn);
  state.cleanups.push(() => window.removeEventListener('message', fn));
  return () => window.removeEventListener('message', fn);
}
function ffAnalysisHtml(a, drafts) {
  const pending = drafts.filter((d) => d.status === 'draft');
  const done = drafts.filter((d) => d.status !== 'draft');
  const tot = a && a.totals;
  const repRows = a && a.reps && a.reps.length ? `<details><summary class="small muted">Rep table</summary><table class="ff-reps"><tr><th>Rep</th><th>Time</th><th>Flags</th></tr>
    ${a.reps.map((r) => `<tr><td>${esc(r.n)}</td><td><button type="button" class="ghost sm" data-seek="${esc(r.bottomSec ?? r.startSec)}">${fmtTs(r.startSec)}–${fmtTs(r.endSec)}</button></td>
      <td>${(r.faults || []).concat(r.tips || []).map((f) => `<span class="pill ${f.severity === 'info' || !f.severity ? '' : 'warn'}">${esc(f.cue)}</span>`).join(' ') || '<span class="pill ok">clean</span>'}</td></tr>`).join('')}</table></details>` : '';
  return `${a ? `<div class="small"><b>${esc(a.headline || 'Form Forge analysis')}</b></div>
      <div class="small muted">Auto-detected (2D pose estimate), coach to confirm. Tool v${esc(a.tool_version || '?')} · ${fmtTime(a.created_at)}${tot ? ` · ${esc(tot.partialAttempts || 0)} partial attempt${tot.partialAttempts === 1 ? '' : 's'}` : ''}</div>${repRows}` : '<div class="small muted">No Form Forge analysis for this clip yet.</div>'}
    ${pending.length ? `<h4>Draft comments <span class="small muted">(clients cannot see these until you accept them)</span></h4>
      <ul class="ff-drafts">${pending.map((d) => `<li data-draft="${d.id}">
        <button type="button" class="ghost sm" data-seek="${d.at_sec}">${fmtTs(d.at_sec)}</button>
        <input value="${esc(d.text)}" data-dtext maxlength="300" aria-label="Draft comment">
        <span class="pill ${d.severity === 'warn' ? 'warn' : ''}">${esc(d.severity)}</span>
        <button type="button" class="sm" data-daccept>Accept</button>
        <button type="button" class="ghost sm" data-ddismiss>Dismiss</button></li>`).join('')}</ul>` : (a ? '<div class="small muted">No pending drafts.</div>' : '')}
    ${done.length ? `<div class="small muted">${done.filter((d) => d.status === 'accepted').length} accepted · ${done.filter((d) => d.status === 'dismissed').length} dismissed</div>` : ''}`;
}
async function bindFormForgeBox(box, fc, video, onSaved) {
  const draw = async () => {
    const { analysis, drafts } = await api(`/form-checks/${fc.id}/analysis`);
    box.innerHTML = `<h3>Form Forge <span class="pill gold">beta</span></h3>
      <div id="ff-body-${fc.id}">${ffAnalysisHtml(analysis, drafts)}</div>
      <div class="row" style="margin:8px 0"><button type="button" class="ghost sm" data-ffrun>${analysis ? 'Re-analyze this clip' : 'Analyze this clip'}</button>
        <label class="ghost sm btn-like">Import summary JSON<input type="file" accept="application/json,.json" data-ffimport hidden></label></div>
      <div data-ffslot></div><div data-ffbar></div>`;
    bindSeekComments(box, video);
    box.querySelectorAll('[data-draft]').forEach((li) => {
      const id = li.dataset.draft;
      li.querySelector('[data-daccept]').onclick = run(async () => {
        await api(`/form-check-drafts/${id}/accept`, { method: 'POST', body: { text: li.querySelector('[data-dtext]').value } });
        toast('Comment added for the client'); onSaved && onSaved();
      });
      li.querySelector('[data-ddismiss]').onclick = run(async () => { await api(`/form-check-drafts/${id}/dismiss`, { method: 'POST' }); await draw(); });
    });
    const save = async (summary) => {
      const r = await api(`/form-checks/${fc.id}/analysis`, { method: 'POST', body: { summary } });
      toast(`${r.drafts.filter((d) => d.status === 'draft').length} draft comments ready to review`); await draw();
    };
    box.querySelector('[data-ffimport]').onchange = run(async (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (f.size > 300000) throw new Error('That file is too large to be a Form Forge summary.');
      await save(JSON.parse(await f.text()));
    });
    box.querySelector('[data-ffrun]').onclick = run(async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      const slot = box.querySelector('[data-ffslot]'); slot.innerHTML = '<p class="small muted">Loading Form Forge. The clip is analyzed on this device; nothing is uploaded.</p>';
      const frame = await ffIframe(slot, { height: '90vh' });
      const bar = box.querySelector('[data-ffbar]');
      ffListen(frame, {
        ready: run(async () => {
          const r = await fetch(`/api/form-checks/${fc.id}/video`, { headers: { Authorization: 'Bearer ' + state.token } });
          if (!r.ok) throw new Error('Could not load the clip');
          frame.contentWindow.postMessage({ type: 'pantheon.formcheck.loadClip', blob: await r.blob(), fileName: `form-check-${fc.id}`, clipId: 'fc-' + fc.id, exercise: FF_EXERCISE(fc.exercise_id) }, FF_ORIGIN);
        }),
        summary: (summary) => {
          bar.innerHTML = `<div class="banner">Analysis finished: ${esc(summary.totals ? summary.totals.reps : 0)} reps, ${esc(summary.totals ? summary.totals.faults : 0)} faults.
            <button type="button" class="sm" data-ffsave>Save as draft comments</button></div>`;
          bar.querySelector('[data-ffsave]').onclick = run(async () => { await save(summary); });
        },
      });
    });
  };
  await draw();
}

async function coachFormForge(el) {
  el.innerHTML = `<div class="row spread section"><div><h1>Form Forge <span class="pill gold">beta</span></h1>
    <div class="muted">On-device pose tracking. Video never leaves this phone or laptop. Coaching aid, not medical advice.</div></div></div>
    <div class="card section"><p class="small">Run a live set or analyze a clip here. To turn a clip&rsquo;s analysis into draft comments, open that clip under <a href="#/form-checks">Form checks</a> and use <b>Analyze this clip</b>, or attach a finished summary below.</p>
    <div id="ff-host"></div><div id="ff-bar"></div></div>`;
  const frame = await ffIframe(el.querySelector('#ff-host'), { height: '90vh' });
  const bar = el.querySelector('#ff-bar');
  const list = await api('/form-checks');
  ffListen(frame, {
    summary: (summary) => {
      const upload = summary.source && summary.source.mode === 'upload';
      bar.innerHTML = `<div class="banner"><b>Set finished:</b> ${esc(summary.totals ? summary.totals.reps : 0)} reps, ${esc(summary.totals ? summary.totals.faults : 0)} faults.
        ${upload && list.length ? `<div class="row" style="margin-top:8px"><label style="margin:0">Attach to form check
          <select id="ff-target">${list.map((f) => `<option value="${f.id}">${esc(f.client_name)} · ${esc(formCheckTitle(f))} · ${fmtTime(f.created_at)}</option>`).join('')}</select></label>
          <button type="button" class="sm" id="ff-attach">Save as draft comments</button></div>`
          : '<div class="small muted">Live-camera sets have no clip to attach to. Use <b>Download JSON</b> in the tool if you want to keep it.</div>'}</div>`;
      const btn = bar.querySelector('#ff-attach');
      if (btn) btn.onclick = run(async () => {
        const id = bar.querySelector('#ff-target').value;
        await api(`/form-checks/${id}/analysis`, { method: 'POST', body: { summary } });
        toast('Draft comments saved. Review them on that form check.'); location.hash = '#/form-checks/' + id;
      });
    },
  });
}

async function coachFormCheckQueue(el, openId) {
  const [list, storage] = await Promise.all([api('/form-checks'), api('/storage')]);
  const draftCounts = state.features.form_tracker ? await api('/form-tracker/draft-counts').catch(() => ({})) : {};
  const unreviewed = list.filter((c) => !c.reviewed).length;
  const bindStorage = () => {
    el.querySelectorAll('[data-vdel]').forEach((b) => b.onclick = run(async (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!confirm('Delete this form-check video? This cannot be undone.')) return;
      await api('/form-checks/' + b.dataset.vdel, { method: 'DELETE' });
      toast('Video deleted');
      coachFormCheckQueue(el, openId && String(openId) === String(b.dataset.vdel) ? undefined : openId);
    }));
  };
  if (openId) {
    const fc = list.find((x) => String(x.id) === String(openId)) || await api('/form-checks/' + openId);
    el.innerHTML = `<a href="#/form-checks" class="small">← All form checks</a>
      <div class="card section" style="margin-top:12px">${formCheckDetailHtml(fc, true, { showClient: true })}
      <div class="row" style="margin-top:10px"><a class="small" href="#/client/${fc.client_id}/form-checks">Open ${esc(fc.client_name)}'s form checks</a></div></div>
      ${storagePanel(storage)}`;
    bindFormCheckDetail(el, fc, true, () => coachFormCheckQueue(el, fc.id));
    bindStorage();
    return;
  }
  el.innerHTML = `<div class="row spread section"><div><h1>Form checks</h1>
      <div class="muted">${unreviewed ? unreviewed + ' waiting for review' : 'All caught up'}</div></div></div>
    ${list.length ? list.map((fc) => `<div class="card click section" data-open="${fc.id}">
        <div class="row spread"><b>${esc(fc.client_name)}</b>
          <span class="row">${draftCounts[fc.id] ? `<span class="pill gold">${draftCounts[fc.id]} draft${draftCounts[fc.id] === 1 ? '' : 's'}</span>` : ''}
          ${fc.reviewed ? '<span class="pill ok">Reviewed</span>' : '<span class="pill warn">Unreviewed</span>'}</span></div>
        <div class="small muted">${fmtTime(fc.created_at)} · ${esc(formCheckTitle(fc))}
          ${fc.duration_sec != null ? ' · ' + fmtTs(fc.duration_sec) : ''}
          · ${(fc.comments || []).length} comment${(fc.comments || []).length === 1 ? '' : 's'}</div>
        ${fc.notes ? `<div class="small" style="margin-top:6px">${esc(fc.notes).slice(0, 160)}</div>` : ''}
      </div>`).join('') : '<div class="empty">No form checks yet.</div>'}
    ${storagePanel(storage)}`;
  el.querySelectorAll('[data-open]').forEach((c) => c.onclick = () => { location.hash = '#/form-checks/' + c.dataset.open; });
  bindStorage();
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
    await api(`/clients/${id}/journal/${today()}`, { method: 'PUT', body: b }); toast('Journal saved'); viewJournal(el, id, isCoach); checkTrophies();
  }));
}

// ---------- Ask Apollo (client side only) ----------
const APOLLO_SUN = `<svg class="apollo-sun" viewBox="0 0 100 100" aria-hidden="true" fill="currentColor" stroke="currentColor">${GLYPHS.apollo}</svg>`;
const APOLLO_CHIP = '<div class="apollo-chip" role="note"><span class="apollo-chip-ico">' + APOLLO_SUN + '</span><div><b>Apollo · your Pantheon assistant.</b> Ask about your workouts, form or nutrition. Answers usually arrive within a minute. Professor sees every conversation, and anything about pain or health goes straight to him.</div></div>';
const APOLLO_QUICK = ["What's my workout today?", 'Am I hitting my macros?', 'How do I do this exercise?', 'How am I progressing?'];
const apolloLsKey = () => 'pf_apollo_intro_' + (state.user ? state.user.id : '');
function apolloIntroSeenLocal() { try { return localStorage.getItem(apolloLsKey()) === '1'; } catch { return false; } }
function askApolloCard(unread) {
  return `<a class="card click ask-apollo section" id="askApolloCard" href="#/messages">
    <span class="ask-apollo-ico">${APOLLO_SUN}</span>
    <span class="ask-apollo-copy"><b>Ask Apollo</b><span class="small muted">Questions about your training, form or nutrition? Ask in your chat with Professor.</span></span>
    <span class="ask-apollo-go">Open chat${unread ? ` <span class="badge">${unread}</span>` : ''} ›</span></a>`;
}
/** Floating "Ask Apollo" button on every client screen except the chat; never shown to the coach. */
function mountApolloChrome(tab) {
  document.querySelectorAll('.apollo-fab').forEach((x) => x.remove());
  const onChat = tab === 'messages';
  document.body.classList.toggle('client-fab', !onChat);
  if (!onChat) {
    const a = document.createElement('a'); a.className = 'apollo-fab'; a.href = '#/messages';
    a.setAttribute('aria-label', 'Ask Apollo: open your chat'); a.title = 'Ask Apollo';
    a.innerHTML = APOLLO_SUN + '<span>Ask Apollo</span>';
    document.body.appendChild(a);
  }
  maybeShowApolloIntro();
}
function markApolloIntroSeen() {
  if (state.user) state.user.apollo_intro_seen = true;
  try { localStorage.setItem(apolloLsKey(), '1'); } catch { /* ignore */ }
  api('/me/apollo-intro-seen', { method: 'POST' }).catch(() => { /* local flag still hides it on this device */ });
}
function maybeShowApolloIntro() {
  const u = state.user;
  if (!u || u.role !== 'client' || (u.status || 'active') !== 'active') return;
  if (u.apollo_intro_seen || apolloIntroSeenLocal() || document.querySelector('.apollo-intro')) return;
  const show = () => {
    if (document.querySelector('.apollo-intro') || document.querySelector('.celebrate') || !state.user || state.user.role !== 'client') return;
    if (state.user.apollo_intro_seen || apolloIntroSeenLocal()) return;
    const bg = document.createElement('div'); bg.className = 'modal-bg apollo-intro';
    bg.setAttribute('role', 'dialog'); bg.setAttribute('aria-modal', 'true'); bg.setAttribute('aria-labelledby', 'apolloIntroTitle');
    bg.innerHTML = `<div class="card modal apollo-intro-card">
      <button type="button" class="apollo-intro-x" data-apollo-dismiss aria-label="Close">×</button>
      <div class="apollo-intro-ico">${APOLLO_SUN}</div>
      <div class="small muted caps">New in your app</div>
      <h2 id="apolloIntroTitle">Meet Apollo, your Pantheon assistant</h2>
      <p>Ask Apollo anything about your workouts, form or nutrition, right in your chat. Look for <b>Ask Apollo</b> on Today, the gold <b>Ask Apollo</b> button, or <b>Chat · Ask Apollo</b> in the menu.</p>
      <p class="small muted">Answers usually arrive within a minute. Professor sees every conversation, and anything about pain or health goes straight to him.</p>
      <div class="row apollo-intro-actions"><button type="button" id="apolloTry">Try it</button><button type="button" class="ghost" data-apollo-dismiss>Got it</button></div></div>`;
    const dismiss = () => { markApolloIntroSeen(); bg.remove(); };
    bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-apollo-dismiss]')) dismiss(); });
    bg.querySelector('#apolloTry').onclick = () => { dismiss(); if (location.hash === '#/messages') return; location.hash = '#/messages'; };
    document.body.appendChild(bg);
    setTimeout(() => bg.querySelector('#apolloTry')?.focus(), 50);
  };
  // Let a trophy celebration finish first, if one is showing or about to show.
  const wait = () => { if (document.querySelector('.celebrate')) return setTimeout(wait, 400); show(); };
  setTimeout(wait, 300);
}

// ---------- Messages ----------
async function viewMessages(el, id, isCoach) {
  const c = await api(`/clients/${id}/messages`);
  const other = isCoach ? c.client?.name : c.coach?.display_name;
  el.innerHTML = `${isCoach ? '' : `<h1>Chat · Ask Apollo</h1>${APOLLO_CHIP}`}<div class="card"><h2>${esc(other || '')}</h2>
    <div class="chat" id="chat">${c.messages.length ? c.messages.map((m) => `<div class="msg ${m.sender_label ? 'assistant' : (m.sender_id === state.user.id ? 'mine' : '')}${m.image ? ' has-img' : ''}">${m.sender_label ? `<div class="meta assistant-label">${esc(m.sender_label)}</div>` : ''}${m.image ? `<img class="msg-img" data-msgimg="${m.id}" alt="${m.sender_id === state.user.id ? 'Your photo' : 'Photo'}">` : ''}${esc(m.body || '')}
      <div class="meta">${m.sender_label ? (isCoach ? (m.assistant_direct ? 'Sent by Apollo on its own' : 'Sent after your approval') : 'Assistant') : (m.sender_id === state.user.id ? 'You' : esc(other))} · ${fmtTime(m.created_at)}</div></div>`).join('') : '<div class="empty">No messages yet. Say hi!</div>'}</div>
    ${isCoach ? '' : `<div class="apollo-quick" aria-label="Quick questions for Apollo"><span class="apollo-quick-lbl small">Ask Apollo:</span>${APOLLO_QUICK.map((q) => `<button type="button" class="apollo-qchip" data-quick="${esc(q)}">${esc(q)}</button>`).join('')}</div>`}
    <div class="photo-attach">
      <label class="photo-btn" for="mimgCam">${CAMERA_ICON}<span>Take photo</span></label><input type="file" id="mimgCam" class="sr-only" accept="image/*" capture="environment">
      <label class="photo-btn" for="mimgLib">${GALLERY_ICON}<span>Upload photo</span></label><input type="file" id="mimgLib" class="sr-only" accept="image/*">
      ${isCoach ? '' : '<span class="photo-hint small muted">Send a meal photo and Apollo can estimate the macros. Estimates from a photo are approximate.</span>'}
    </div>
    <div class="photo-preview" id="mprev" hidden><img alt="Photo to send"><span class="small muted">Photo ready to send</span><button type="button" class="ghost sm" id="mprevX" aria-label="Remove photo">Remove</button></div>
    <form class="composer" id="mf"><textarea name="body" placeholder="${isCoach ? 'Write a message or add a photo…' : 'Ask Apollo or message Professor…'}"></textarea><button>Send</button></form></div>`;
  const f = el.querySelector('#mf');
  el.querySelectorAll('[data-quick]').forEach((b) => b.addEventListener('click', () => {
    const ta = f.elements.body; ta.value = b.dataset.quick; ta.focus();
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch { /* ignore */ }
  }));
  const chat = el.querySelector('#chat'); chat.scrollTop = chat.scrollHeight;
  chat.querySelectorAll('img[data-msgimg]').forEach((img) => {
    img.addEventListener('load', () => { chat.scrollTop = chat.scrollHeight; }, { once: true });
    loadChatImage(img);
    img.addEventListener('click', () => { if (!img.src) return; const lb = document.createElement('div'); lb.className = 'lightbox'; lb.innerHTML = `<img src="${img.src}" alt="Photo">`; lb.onclick = () => lb.remove(); document.body.appendChild(lb); });
  });
  // Photo attach: camera or library. iOS hands over JPEG (it converts HEIC); the app downsizes to a 1600 px JPEG before upload.
  let pendingImage = null;
  const prev = el.querySelector('#mprev');
  const clearPhoto = () => { pendingImage = null; prev.hidden = true; prev.querySelector('img').removeAttribute('src'); };
  el.querySelector('#mprevX').addEventListener('click', clearPhoto);
  const pick = run(async (input) => {
    const file = input.files && input.files[0]; input.value = '';
    if (!file) return;
    const heic = /\.hei[cf]$/i.test(file.name || '') || /hei[cf]/i.test(file.type || '');
    if (file.type && !file.type.startsWith('image/') && !heic) throw new Error('Please choose a photo (JPEG, PNG, WebP or HEIC).');
    if (file.size > CHAT_PHOTO_MAX_RAW) throw new Error('That photo is too large. Please choose one under 30 MB.');
    let data;
    try { data = await resizeImage(file, 1600); } catch {
      throw new Error(heic ? 'This HEIC photo could not be opened in this browser. Use Take photo, or save it as JPEG and try again.' : 'Could not read that photo. Please try another one.');
    }
    if (!/^data:image\/jpeg;base64,/.test(data) || data.length * 0.75 > 10 * 1024 * 1024) throw new Error('Could not prepare that photo. Please try another one.');
    pendingImage = data; prev.querySelector('img').src = data; prev.hidden = false;
  });
  el.querySelectorAll('#mimgCam, #mimgLib').forEach((inp) => inp.addEventListener('change', () => pick(inp)));
  f.elements.body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); f.requestSubmit(); } });
  f.addEventListener('submit', run(async (e) => {
    e.preventDefault();
    const text = f.elements.body.value.trim();
    if (!text && !pendingImage) throw new Error('Write a message or add a photo.');
    const btn = f.querySelector('button'); btn.disabled = true; btn.textContent = pendingImage ? 'Sending photo…' : 'Sending…';
    try {
      await api(`/clients/${id}/messages`, { method: 'POST', body: pendingImage ? { body: text, image: pendingImage } : { body: text } });
    } finally { btn.disabled = false; btn.textContent = 'Send'; }
    viewMessages(el, id, isCoach);
  }));
}
const CHAT_PHOTO_MAX_RAW = 30 * 1024 * 1024;
const CAMERA_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const GALLERY_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/></svg>';
async function loadChatImage(img) {
  try {
    const r = await fetch('/api/messages/' + img.dataset.msgimg + '/image', { headers: { Authorization: 'Bearer ' + state.token } });
    if (!r.ok) throw new Error(); img.src = URL.createObjectURL(await r.blob());
  } catch { img.alt = 'Photo unavailable'; img.classList.add('missing'); }
}

// ---------- Profile ----------
const PROFILE_FORM = [['age', 'Age', 'number'], ['sex', 'Sex'], ['height_in', 'Height (in)', 'number'], ['phone', 'Phone'],
  ['start_weight', 'Starting weight (lb)', 'number'], ['start_body_fat', 'Starting body fat (%)', 'number'], ['occupation', 'Occupation'],
  ['experience', 'Training experience'], ['training_schedule', 'Training schedule'], ['equipment', 'Equipment access'], ['sleep', 'Typical sleep'], ['stress', 'Stress level'],
  ['goal_summary', 'Goals in their words', 'area'], ['motivation', 'Motivation / why', 'area'], ['training_history', 'Training history', 'area'], ['injuries', 'Injuries & limitations', 'area'],
  ['medical', 'Medical notes', 'area'], ['preferences', 'Food preferences / restrictions', 'area']];
async function viewProfile(el, id, isCoach) {
  const p = await api(`/clients/${id}/profile`);
  const heard = (p.source || p.ref_code) ? `<div class="card">${referralHeardHtml(p)}</div>` : '';
  el.innerHTML = `${isCoach ? '' : '<h1>My Profile</h1>'}<div id="healthForm"></div>${heard}<form id="pf" class="card"><div class="grid g3" style="gap:0 12px">
    ${isCoach ? `<label>Name<input name="name" value="${esc(p.name)}"></label>` : ''}
    ${PROFILE_FORM.map(([k, l, t]) => t === 'area' ? `<label style="grid-column:1/-1">${l}<textarea name="${k}">${esc(p[k])}</textarea></label>`
      : `<label>${l}<input name="${k}" ${t === 'number' ? 'type="number" step="0.1"' : ''} value="${esc(p[k])}"></label>`).join('')}
    ${isCoach ? `<label>Status<select name="status">${['active', 'paused', 'onboarding', 'former'].map((s) => `<option ${p.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label style="grid-column:1/-1">Private coach notes (client never sees these)<textarea name="coach_notes">${esc(p.coach_notes)}</textarea></label>` : ''}
    </div><button>Save profile</button></form>
    ${isCoach ? `<div class="card" style="margin-top:16px"><h2>Client login</h2><p class="muted small">${p.has_login ? 'This client can sign in.' : 'This client does not have a login yet.'} Setting a password signs them out everywhere.</p>
      <form id="lf" class="grid g3" style="gap:0 12px"><label>Login email<input name="email" type="email" value="${esc(p.email)}"></label>
      <label>Username (optional)<input name="username" type="text" minlength="3" maxlength="30" pattern="[A-Za-z0-9_]{3,30}" value="${esc(p.username)}" placeholder="Letters, numbers, underscore"></label>
      <label>New password (8+)<input name="password" type="text" minlength="8" required></label><div style="align-self:end;margin-bottom:10px"><button>${p.has_login ? 'Reset password' : 'Create login'}</button></div></form>
      <button class="danger sm" id="delc" style="margin-top:10px">Delete client</button></div>` : ''}`;
  renderHealthForm(el.querySelector('#healthForm'), id, isCoach);
  el.querySelector('#pf').addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/profile`, { method: 'PUT', body: formData(e.target) }); toast('Profile saved'); }));
  const lf = el.querySelector('#lf'); if (lf) lf.addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/login`, { method: 'POST', body: formData(lf) }); toast('Login saved. Share it with the client privately.'); viewProfile(el, id, isCoach); }));
  const dc = el.querySelector('#delc'); if (dc) dc.onclick = run(async () => { if (prompt(`Type DELETE to permanently remove ${p.name} and all their data.`) !== 'DELETE') return; await api('/clients/' + id, { method: 'DELETE' }); location.hash = '#/'; });
}

// ---------- coach app ----------
async function renderCoach(parts) {
  const me = await api('/me');
  const section = parts[0] || 'clients';
  const nav = `<a href="#/clients" class="${section === 'clients' ? 'active' : ''}">Clients${me.pain_alerts ? `<span class="badge bad" title="Clients who reported pain">${me.pain_alerts}</span>` : ''}</a>
    <a href="#/members" class="${section === 'members' ? 'active' : ''}">New members${me.pending_members ? `<span class="badge">${me.pending_members}</span>` : ''}</a>
    <a href="#/checkins" class="${section === 'checkins' ? 'active' : ''}">Check-ins${me.unreviewed_checkins ? `<span class="badge">${me.unreviewed_checkins}</span>` : ''}</a>
    <a href="#/form-checks" class="${section === 'form-checks' ? 'active' : ''}">Form checks${me.unreviewed_form_checks ? `<span class="badge">${me.unreviewed_form_checks}</span>` : ''}</a>
    <a href="#/apollo-drafts" class="${section === 'apollo-drafts' ? 'active' : ''}">Apollo drafts${me.apollo_drafts ? `<span class="badge" title="Apollo replies waiting for your approval">${me.apollo_drafts}</span>` : ''}</a>
    <a href="#/inbox" class="${section === 'inbox' ? 'active' : ''}">Inbox${me.unread ? `<span class="badge">${me.unread}</span>` : ''}</a>
    <a href="#/training-log" class="${section === 'training-log' ? 'active' : ''}">My Training Log</a>`;
  state.features = me.features || {};
  const navFF = state.features.form_tracker ? `<a href="#/form-forge" class="${section === 'form-forge' ? 'active' : ''}">Form Forge <span class="pill gold">beta</span></a>` : '';
  const main = shell(nav + navFF, SPIN);
  // Keep the current section visible in the horizontally scrolling coach menu (e.g. My Training Log on a phone).
  const an = document.querySelector('.nav a.active'); if (an && an.scrollIntoView) an.scrollIntoView({ block: 'nearest', inline: 'center' });
  if (section === 'form-forge' && state.features.form_tracker) return coachFormForge(main);
  if (section === 'client' && parts[1]) return coachClient(main, Number(parts[1]), parts[2] || 'overview');
  if (section === 'inbox') return coachInbox(main);
  if (section === 'training-log') return coachTrainingLog(main);
  if (section === 'apollo-drafts') return coachApolloDrafts(main);
  if (section === 'members') return coachMembers(main);
  if (section === 'checkins') return coachCheckinQueue(main, parts[1]);
  if (section === 'form-checks') return coachFormCheckQueue(main, parts[1]);
  return coachRoster(main);
}
async function coachRoster(el) {
  const clients = await api('/clients?date=' + today());
  const card = (c) => `<div class="card click" data-open="${c.id}"><div class="row spread"><h3 style="margin:0">${esc(c.name)}</h3>
    <span class="row"><span class="pill gold">Client</span>${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</span></div>
    <div class="small muted" style="margin:6px 0">${esc(c.goal_summary || '')}</div>
    <div class="row small"><span>${n(c.latest?.weight, 1)} lb</span><span>${n(c.latest?.body_fat, 1)}% BF</span>
    <span class="muted">${c.last_checkin ? 'Check-in ' + fmtDate(c.last_checkin) : 'No check-ins yet'}</span>${c.has_login ? '' : '<span class="pill warn">No login</span>'}</div>
    <div class="row small" style="margin-top:6px">${c.habits && c.habits.total ? `<span class="pill ${pctClass(c.habits.pct7)}">Habits 7d ${c.habits.pct7 ?? '–'}%</span><span class="muted">30d ${c.habits.pct30 ?? '–'}% · today ${c.habits.done_today}/${c.habits.total}</span>` : '<span class="muted">No habits assigned</span>'}
    ${alertPills(c.alerts)}<span class="muted">${c.last_workout ? 'Last workout ' + fmtDate(c.last_workout.slice(0, 10)) + ` · ${c.workouts_7d} this week` : 'No logged workouts'}</span></div></div>`;
  el.innerHTML = `<div class="row spread section"><div><h1>Clients</h1><div class="muted">Signed in as <span class="gold">${esc(state.user.display_name)}</span></div></div><span class="row">${state.features && state.features.form_tracker ? '<a class="btn ghost" href="#/form-forge" style="text-decoration:none">Form Forge (beta)</a>' : ''}<button id="addC">Add client</button></span></div>
    ${colonnade()}<div class="grid g3">${clients.map(card).join('') || '<div class="empty">No clients yet.</div>'}</div>`;
  el.querySelectorAll('[data-open]').forEach((c) => c.onclick = () => { location.hash = `#/client/${c.dataset.open}/overview`; });
  const feat = state.features || {};
  const betaCard = document.createElement('div'); betaCard.className = 'card section'; betaCard.style.marginTop = '24px';
  betaCard.innerHTML = `<h2>Beta features <span class="small muted">(only you can see this)</span></h2>
    <label class="row" style="color:var(--text)"><input type="checkbox" id="ffToggle" ${feat.form_tracker ? 'checked' : ''} ${feat.form_tracker_env ? 'disabled' : ''}>
      Form Forge, the on-device form tracker${feat.form_tracker_env ? ' (turned on by the server)' : ''}</label>
    <p class="small muted">Clients never see this. When on, it appears in your menu and on each form-check clip.</p>`;
  el.appendChild(betaCard);
  betaCard.querySelector('#ffToggle').onchange = run(async (e) => {
    await api('/form-tracker/setting', { method: 'PUT', body: { enabled: e.target.checked } });
    toast(e.target.checked ? 'Form Forge turned on for your account' : 'Form Forge turned off'); render();
  });
  el.querySelector('#addC').onclick = () => modal(`<h2>Add client</h2><form class="grid g2" style="gap:0 12px">
    <label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label>
    <label>Username (optional)<input name="username" type="text" minlength="3" maxlength="30" pattern="[A-Za-z0-9_]{3,30}" placeholder="Letters, numbers, underscore"></label><label>Temporary password (optional, 8+)<input name="password" type="text" minlength="8"></label>
    <label>Age<input name="age" type="number"></label>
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
    <span class="row"><span class="pill gold">${esc(o.profile.status || 'active')}</span></span></div>
    ${colonnade(12)}<div class="tabs">${COACH_TABS.map(([k, l]) => `<a href="#/client/${id}/${k}" class="${k === tab ? 'active' : ''}">${l}${k === 'messages' && o.unread ? ` <span class="badge">${o.unread}</span>` : ''}</a>`).join('')}</div>
    <div id="alerts"></div><div id="tab"></div>`;
  const t = el.querySelector('#tab');
  // Keep the current tab visible in the horizontally scrolling tab strip (e.g. Program on a phone).
  const at = el.querySelector('.tabs a.active'); if (at && at.scrollIntoView) at.scrollIntoView({ block: 'nearest', inline: 'center' });
  coachAlertBanner(el.querySelector('#alerts'), id);
  const views = { overview: coachOverview, profile: viewProfile, progress: viewProgress, program: viewProgram, nutrition: viewNutrition,
    checkins: viewCheckins, 'form-checks': viewFormChecks, journal: viewJournal, messages: viewMessages, habits: coachHabits, daily: coachDailyWeek,
    workouts: (e, cid) => viewWorkout(e, cid, true, []) };
  const view = views[tab] || coachOverview;
  await (view === coachOverview ? coachOverview(t, id, true, o) : view(t, id, true));
  if (tab === 'profile') {
    const box = document.createElement('div'); box.className = 'section'; t.prepend(box);
    await habitAdherenceCard(box, id);
    const tb = document.createElement('div'); tb.className = 'card section'; tb.innerHTML = `<h2>Hall of Olympus</h2>${SPIN}`; box.after(tb);
    const inner = document.createElement('div'); await viewTrophies(inner, id, true); tb.innerHTML = '<h2>Hall of Olympus</h2>'; tb.append(...inner.childNodes);
  }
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

// =====================================================================
// v2: member sign-up
// =====================================================================
const JOIN_EQUIPMENT = ['Full gym', 'Home dumbbells', 'Barbell and rack', 'Kettlebells', 'Bands', 'Bodyweight only'];
const JOIN_PARQ = [
  ['heart', 'Has a doctor ever said you have a heart condition or high blood pressure?'],
  ['chest_pain', 'Do you feel pain in your chest at rest, during daily activities, or when you exercise?'],
  ['dizzy', 'Do you lose balance from dizziness, or have you lost consciousness in the last 12 months?'],
  ['chronic', 'Have you been diagnosed with another chronic medical condition (other than heart disease or high blood pressure)?'],
  ['meds', 'Are you currently taking prescribed medication for a chronic medical condition?'],
  ['joint', 'Do you have a bone, joint, or soft tissue problem that could be made worse by becoming more active?'],
  ['supervised', 'Has a doctor ever said you should only do medically supervised physical activity?'],
];
// DRAFT waiver text. Professor should have it reviewed (ideally by an attorney) before real clients sign.
const JOIN_WAIVER = `I am voluntarily taking part in personal training and fitness coaching with Pantheon Fitness, in person and/or online. I understand that exercise involves risks, including muscle strains, joint injuries, cardiovascular events, and in rare cases serious injury or death.

I confirm that the health information I have given is true and complete, that I will tell my coach about any change in my health, and that I will stop exercising and seek help if I feel pain, dizziness, or shortness of breath. Where my answers or my health call for it, I will get clearance from a physician before starting.

I assume the risks of participating and release Pantheon Fitness and its coaches from liability for injuries arising from my participation, except where caused by gross negligence or willful misconduct. Coaching guidance is not medical advice.`;
function renderSignup() {
  destroyCharts();
  const sources = (state.config && state.config.referral_sources) || ['Referral partner', 'Friend or family', 'Instagram', 'TikTok', 'Facebook', 'X', 'Google', 'Reddit', 'Event or park workout', 'Other'];
  const refCode = parseRefParam();
  const partnerName = partnerNameFor(refCode);
  const sourcePrefill = sourceForRefCode(refCode);
  const isSocial = !!refCode && sourcePrefill !== 'Referral partner';
  const refNote = refCode
    ? `<div class="banner">${isSocial ? `Welcome from <b>${esc(partnerName || sourcePrefill)}</b>` : partnerName ? `Referred by <b>${esc(partnerName)}</b>` : `Referral code: <b>${esc(refCode)}</b>`}. Your source is set to ${esc(sourcePrefill)} — you can change it if that isn't right.</div>`
    : '';
  $app.innerHTML = `<div class="login-wrap hero-wrap">${heroPanel('Join the Pantheon', 'Apply for coaching with Professor.')}<div class="card login join">
    <div class="brand"><img src="/logo.svg" alt=""><div><b>JOIN PANTHEON FITNESS</b><span>NEW MEMBER APPLICATION</span></div></div>
    <p class="muted small" style="text-align:center">Tell Professor about you. Once your application is approved you'll get your own client portal.</p>
    ${refNote}
    <form id="joinForm" novalidate>
      <label>Full name<input name="name" autocomplete="name" required maxlength="80"></label>
      <label>Email<input name="email" type="email" autocomplete="email" required></label>
      <label>Password (8+ characters)<input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
      <div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
      <label>How did you hear about us?<select name="source" required>
        <option value="">Select one</option>
        ${sources.map((s) => `<option value="${esc(s)}" ${s === sourcePrefill ? 'selected' : ''}>${esc(s)}</option>`).join('')}
      </select></label>
      <label>Details (optional)<input name="source_detail" maxlength="500" placeholder="e.g. who referred you, which event"></label>
      <input type="hidden" name="ref_code" value="${esc(refCode || '')}">
      <div class="g2m">
        <label>Age<input name="age" type="number" inputmode="numeric" min="13" max="100" required></label>
        <label>Weight (lb)<input name="weight" type="number" inputmode="decimal" min="60" max="700" required></label>
        <label>Height (ft)<select name="ft">${[4, 5, 6, 7].map((f) => `<option value="${f}" ${f === 5 ? 'selected' : ''}>${f} ft</option>`).join('')}</select></label>
        <label>Height (in)<select name="in">${Array.from({ length: 12 }, (_, i) => `<option value="${i}" ${i === 9 ? 'selected' : ''}>${i} in</option>`).join('')}</select></label>
      </div>
      <label>Main goal<textarea name="goal" maxlength="500" required placeholder="e.g. Lose 20 lb and get my first pull-up"></textarea></label>
      <label>Training experience</label><div class="seg" data-seg="experience">${['Beginner', 'Intermediate', 'Advanced'].map((x) => `<button type="button" data-v="${x}">${x}</button>`).join('')}</div>
      <label style="margin-top:12px">Days per week you can train</label><div class="seg" data-seg="days_per_week">${[1, 2, 3, 4, 5, 6, 7].map((x) => `<button type="button" data-v="${x}">${x}</button>`).join('')}</div>
      <input type="hidden" name="experience"><input type="hidden" name="days_per_week">
      <h3 style="margin:20px 0 6px">Training background</h3>
      <label>Training history<textarea name="training_history" maxlength="1000" required placeholder="What have you done before? Sports, lifting, classes, how long, and any recent breaks"></textarea></label>
      <label>Equipment you can use (pick all that apply)</label><div class="seg multi" data-multi="equipment" style="flex-wrap:wrap">${JOIN_EQUIPMENT.map((x) => `<button type="button" data-v="${x}" style="flex:1 1 40%">${x}</button>`).join('')}</div>
      <h3 style="margin:20px 0 6px">Health screening</h3>
      <p class="muted small">Answer honestly. A "yes" doesn't rule you out; it tells Professor to check in with you (and possibly your doctor) before training starts.</p>
      ${JOIN_PARQ.map(([k, q]) => `<div style="margin:8px 0"><div class="small">${q}</div><div class="seg" data-seg="parq_${k}" style="max-width:220px;margin-top:4px"><button type="button" data-v="no">No</button><button type="button" data-v="yes">Yes</button></div><input type="hidden" name="parq_${k}"></div>`).join('')}
      <label>Injuries or limitations (optional)<textarea name="injuries" maxlength="1000" placeholder="Past or current injuries, surgeries, pain with certain movements"></textarea></label>
      <label>Medical notes (optional)<textarea name="medical" maxlength="1000" placeholder="Conditions, medications, pregnancy, anything Professor should know"></textarea></label>
      <h3 style="margin:20px 0 6px">Waiver</h3>
      <div class="card small" style="max-height:180px;overflow:auto;white-space:pre-wrap;margin:0 0 8px">${esc(JOIN_WAIVER)}</div>
      <label class="row" style="gap:8px;align-items:center"><input type="checkbox" name="waiver_accept" style="width:auto"> I have read and accept this waiver.</label>
      <label>Signature (type your full name)<input name="waiver_name" autocomplete="name" maxlength="80" required></label>
      <div id="joinErr" class="err-box" hidden></div>
      <button class="big" style="width:100%;margin-top:16px" id="joinBtn">Submit application</button>
    </form>
    <p class="small" style="text-align:center;margin:14px 0 0">Already a member? <a href="#/">Sign in</a></p>
  </div></div>`;
  const f = document.getElementById('joinForm');
  f.querySelectorAll('.seg:not(.multi)').forEach((seg) => seg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    f.elements[seg.dataset.seg].value = b.dataset.v;
  }));
  const picked = new Set();
  f.querySelectorAll('.seg.multi').forEach((seg) => seg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (picked.has(b.dataset.v)) picked.delete(b.dataset.v); else picked.add(b.dataset.v);
    b.classList.toggle('on', picked.has(b.dataset.v));
  }));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(f); const err = document.getElementById('joinErr'); const btn = document.getElementById('joinBtn');
    const problems = [];
    if (!d.name.trim()) problems.push('Enter your name.');
    if (!/^\S+@\S+\.\S+$/.test(d.email)) problems.push('Enter a valid email.');
    if (d.password.length < 8) problems.push('Password must be at least 8 characters.');
    if (!d.age) problems.push('Enter your age.'); if (!d.weight) problems.push('Enter your weight.');
    if (!d.goal.trim()) problems.push('Tell us your main goal.');
    if (!d.source) problems.push('Tell us how you heard about us.');
    if (!d.experience) problems.push('Pick your training experience.'); if (!d.days_per_week) problems.push('Pick days per week.');
    if (!(d.training_history || '').trim()) problems.push('Tell us about your training history.');
    if (!picked.size) problems.push('Pick the equipment you can use.');
    if (JOIN_PARQ.some(([k]) => !d['parq_' + k])) problems.push('Answer every health screening question.');
    const accepted = f.elements.waiver_accept.checked;
    if (!accepted) problems.push('Read and accept the waiver.');
    if ((d.waiver_name || '').trim().toLowerCase() !== d.name.trim().toLowerCase()) problems.push('Sign the waiver by typing your full name exactly as above.');
    if (problems.length) { err.hidden = false; err.textContent = problems.join(' '); return; }
    const parq = {}; JOIN_PARQ.forEach(([k]) => { parq[k] = d['parq_' + k] === 'yes'; delete d['parq_' + k]; });
    const body = { ...d, parq, equipment: [...picked], waiver_accept: accepted, height_in: Number(d.ft) * 12 + Number(d.in), age: Number(d.age), days_per_week: Number(d.days_per_week) };
    delete body.ft; delete body.in;
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const r = await api('/signup', { method: 'POST', body });
      if (r.token) { state.token = r.token; state.user = r.user; localStorage.setItem('pf_token', r.token); }
      location.hash = '#/'; renderPending(r.user);
    } catch (ex) { err.hidden = false; err.textContent = ex.message; btn.disabled = false; btn.textContent = 'Submit application'; }
  });
}
function renderPending(u) {
  destroyCharts();
  u = u || state.user || {};
  const declined = u.status === 'declined';
  $app.innerHTML = `<div class="login-wrap hero-wrap">${heroPanel('Your journey begins', '')}<div class="card login" style="text-align:center">
    <div class="brand"><img src="/logo.svg" alt=""><div><b>PANTHEON FITNESS</b></div></div>
    <h2>${declined ? 'Application closed' : `Thanks${u.name ? ', ' + esc(u.name.split(' ')[0]) : ''}!`}</h2>
    <p>${declined ? 'Your application was not approved. Contact Pantheon Fitness with any questions.' : 'Professor will review your application. You\'ll get full access to your client portal as soon as it is approved.'}</p>
    <div class="grid" style="gap:8px;margin-top:16px">${u.id && !declined ? '<button class="big" id="chk">Check status</button>' : ''}<button class="ghost" id="out">Sign out</button></div>
  </div></div>`;
  const chk = document.getElementById('chk');
  if (chk) chk.onclick = run(async () => { const me = await api('/me'); state.user = me.user; if (me.user.status === 'active') { location.hash = '#/'; render(); } else toast('Still under review'); });
  document.getElementById('out').onclick = () => signOut();
}
function referralHeardHtml(a) {
  if (!a || (!a.source && !a.ref_code)) return '';
  const partner = a.partner_name || partnerNameFor(a.ref_code);
  const who = partner ? `${esc(partner)} <span class="muted">(${esc(a.ref_code)})</span>` : (a.ref_code ? esc(a.ref_code) : '');
  return `<p class="small"><b>Heard about us:</b> ${esc(a.source || 'Unknown')}${who ? ` · ${who}` : ''}${a.source_detail ? ` — ${esc(a.source_detail)}` : ''}</p>`;
}
function sourceTallyHtml(tally) {
  const srcRows = (tally.by_source || []).map((r) => `<tr><td>${esc(r.source)}</td><td>${r.signups}</td><td>${r.approved}</td></tr>`).join('');
  const partRows = (tally.by_partner || []).map((r) => `<tr><td>${esc(r.partner_name || 'Unknown code')}</td><td><code>${esc(r.ref_code)}</code></td><td>${r.signups}</td><td>${r.approved}</td></tr>`).join('');
  return `<div class="card" id="sourceTally" style="margin:16px 0"><h2 style="margin-top:0">Where members come from</h2>
    <p class="muted small">${n(tally.total_signups)} sign-up${tally.total_signups === 1 ? '' : 's'} · ${n(tally.total_approved)} approved</p>
    ${(tally.by_source || []).length ? `<table><tr><th>Source</th><th>Sign-ups</th><th>Approved</th></tr>${srcRows}</table>` : '<div class="empty">No tagged sign-ups yet.</div>'}
    ${(tally.by_partner || []).length ? `<h3 style="margin:16px 0 8px">By partner code</h3><table><tr><th>Partner</th><th>Code</th><th>Sign-ups</th><th>Approved</th></tr>${partRows}</table>` : ''}</div>`;
}
async function coachMembers(el) {
  const [apps, tally] = await Promise.all([api('/applications'), api('/referrals/tally')]);
  const ft = (inch) => inch ? `${Math.floor(inch / 12)}'${Math.round(inch % 12)}"` : '–';
  el.innerHTML = `<h1>New members</h1><p class="muted">Applications from the Join Pantheon Fitness page. Approving makes them your client, with their answers prefilled into their profile.</p>
    ${sourceTallyHtml(tally)}
    ${apps.length ? `<div class="grid g2">${apps.map((a) => `<div class="card"><div class="row spread"><h3 style="margin:0">${esc(a.name)}</h3><span class="pill warn">Pending</span></div>
      <div class="small muted">${esc(a.email)} · applied ${fmtTime(a.applied_at)}</div>
      ${referralHeardHtml(a)}
      <div class="grid g3m small" style="margin:10px 0;gap:6px"><div><span class="muted">Age</span><br><b>${n(a.age)}</b></div><div><span class="muted">Height</span><br><b>${ft(a.height_in)}</b></div>
        <div><span class="muted">Weight</span><br><b>${n(a.start_weight, 1)} lb</b></div><div><span class="muted">Experience</span><br><b>${esc(a.experience)}</b></div>
        <div><span class="muted">Days / week</span><br><b>${n(a.days_available)}</b></div></div>
      <p><b>Goal:</b> ${esc(a.goal_summary)}</p>
      ${a.health_flagged ? `<div class="banner" style="border-color:#c0392b"><b>Health screening flag.</b> Answered yes to:<ul style="margin:6px 0 0 18px">${a.health_yes.map((q) => `<li>${esc(q)}</li>`).join('')}</ul>Consider asking for physician clearance before training.</div>` : (a.waiver_signed_at ? '<div class="small muted">Health screening: all no.</div>' : '')}
      ${a.training_history ? `<p class="small"><b>Training history:</b> ${esc(a.training_history)}</p>` : ''}
      ${a.equipment ? `<p class="small"><b>Equipment:</b> ${esc(a.equipment)}</p>` : ''}
      ${a.injuries ? `<p class="small"><b>Injuries:</b> ${esc(a.injuries)}</p>` : ''}
      ${a.medical ? `<p class="small"><b>Medical:</b> ${esc(a.medical)}</p>` : ''}
      ${a.waiver_signed_at ? `<div class="small muted">Waiver signed by ${esc(a.waiver_name)} · ${fmtTime(a.waiver_signed_at)}</div>` : '<div class="small muted">No waiver on file (applied before the intake form).</div>'}
      <div class="row"><button data-approve="${a.id}">Approve</button><button class="danger" data-decline="${a.id}">Decline</button></div></div>`).join('')}</div>`
      : '<div class="empty">No pending applications. Share the Join page: <b>' + esc(location.origin) + '/#/join</b></div>'}`;
  el.querySelectorAll('[data-approve]').forEach((b) => b.onclick = run(async () => {
    const u = await api(`/applications/${b.dataset.approve}/approve`, { method: 'POST' }); toast(`${u.name} is now your client`); location.hash = `#/client/${u.id}/overview`;
  }));
  el.querySelectorAll('[data-decline]').forEach((b) => b.onclick = run(async () => {
    if (!confirm('Decline this application? They will no longer be able to sign in.')) return;
    await api(`/applications/${b.dataset.decline}/decline`, { method: 'POST' }); toast('Application declined'); render();
  }));
}

// =====================================================================
// v2: daily habits
// =====================================================================
const pctClass = (p) => (p === null || p === undefined ? '' : p >= 80 ? 'ok' : p >= 50 ? 'gold' : 'warn');
const habitTarget = (h) => (h.target != null ? `${n(h.target, 1)}${h.unit ? ' ' + esc(h.unit) : ''}` : '');
async function renderHabitChecklist(box, id, data) {
  if (!box) return;
  const d = data || await api(`/clients/${id}/habits?date=${today()}`);
  if (!d.habits.length) { box.innerHTML = ''; return; }
  const s = d.summary;
  box.innerHTML = `<div class="card"><div class="row spread"><h2 style="margin:0">Today's habits</h2><span class="pill ${s.done_today === s.total ? 'ok' : 'gold'}">${s.done_today}/${s.total} done</span></div>
    <div class="small muted" style="margin:4px 0 10px">7-day ${s.pct7 ?? '–'}% · 30-day ${s.pct30 ?? '–'}%</div>
    <div class="habits">${d.habits.map((h) => `<button type="button" class="habit ${h.done_today ? 'done' : ''}" data-habit="${h.id}" aria-pressed="${h.done_today}">
      <span class="tick">${h.done_today ? '✓' : ''}</span><span class="hname">${esc(h.name)}${h.target != null ? `<small>Target ${habitTarget(h)}</small>` : ''}</span>
      <span class="streak">${h.streak ? laurelBadge(h.streak, { size: 40 }) : ''}<small>${h.d7.pct ?? '–'}% 7d</small></span></button>`).join('')}</div></div>`;
  box.querySelectorAll('[data-habit]').forEach((b) => b.addEventListener('click', run(async () => {
    const h = d.habits.find((x) => x.id == b.dataset.habit);
    b.classList.toggle('done'); b.disabled = true;
    const nd = await api(`/habits/${h.id}/log/${today()}`, { method: 'PUT', body: { done: !h.done_today } });
    if (!h.done_today && navigator.vibrate) navigator.vibrate(15);
    renderHabitChecklist(box, id, nd);
    checkTrophies();
  })));
}
function habitTable(d) {
  return `<table><tr><th>Habit</th><th>Today</th><th>Streak</th><th>7d</th><th>30d</th><th class="hide-sm">Last 14 days</th></tr>
    ${d.habits.map((h) => `<tr><td><b>${esc(h.name)}</b>${h.target != null ? `<div class="small muted">Target ${habitTarget(h)}</div>` : ''}</td>
    <td>${h.done_today ? '<span class="pill ok">✓</span>' : '<span class="pill">–</span>'}</td><td>${h.streak}</td>
    <td><span class="pill ${pctClass(h.d7.pct)}">${h.d7.pct ?? '–'}%</span></td><td><span class="pill ${pctClass(h.d30.pct)}">${h.d30.pct ?? '–'}%</span></td>
    <td class="hide-sm"><div class="dots">${h.recent.map((r) => `<i class="${!r.eligible ? 'na' : r.done ? 'on' : ''}" title="${r.date}"></i>`).join('')}</div></td></tr>`).join('')}</table>`;
}
async function habitAdherenceCard(box, id) {
  const d = await api(`/clients/${id}/habits?date=${today()}`);
  box.innerHTML = `<div class="card"><div class="row spread"><h2 style="margin:0">Habit adherence</h2>
    <span class="row"><span class="pill ${pctClass(d.summary.pct7)}">7d ${d.summary.pct7 ?? '–'}%</span><span class="pill ${pctClass(d.summary.pct30)}">30d ${d.summary.pct30 ?? '–'}%</span></span></div>
    ${d.habits.length ? habitTable(d) : '<div class="empty">No habits assigned yet. Add some on the Habits tab.</div>'}</div>`;
}
async function coachHabits(el, id) {
  const d = await api(`/clients/${id}/habits?date=${today()}`);
  const presets = [['8k steps', 8000, 'steps'], ['10k steps', 10000, 'steps'], ['Sleep 7+ hours', 7, 'hours'], ['Drink 100 oz water', 100, 'oz'],
    ['Hit protein target', null, 'g'], ['Log all meals', null, ''], ['Mobility 10 min', 10, 'min'], ['No alcohol', null, '']];
  el.innerHTML = `<div class="card section"><div class="row spread"><h2 style="margin:0">Habits & adherence</h2>
      <span class="row"><span class="pill ${pctClass(d.summary.pct7)}">7d ${d.summary.pct7 ?? '–'}%</span><span class="pill ${pctClass(d.summary.pct30)}">30d ${d.summary.pct30 ?? '–'}%</span></span></div>
      ${d.habits.length ? habitTable(d) : '<div class="empty">No habits yet.</div>'}</div>
    <div class="grid g2">
      <div class="card"><h2>Assign a habit</h2><div class="chips">${presets.map((p, i) => `<button type="button" class="ghost sm" data-preset="${i}">${esc(p[0])}</button>`).join('')}</div>
        <form id="hf" class="grid g3" style="gap:0 10px;margin-top:10px"><label style="grid-column:1/-1">Habit<input name="name" required maxlength="80"></label>
        <label>Target (optional)<input name="target" type="number" step="any"></label><label>Unit<input name="unit" placeholder="steps, oz, g"></label>
        <div style="align-self:end;margin-bottom:10px"><button>Add habit</button></div></form></div>
      <div class="card"><h2>Current habits</h2>${d.habits.length ? d.habits.map((h) => `<div class="row spread" style="border-bottom:1px solid var(--line);padding:8px 0">
        <span>${esc(h.name)} <span class="muted small">${habitTarget(h)}</span></span>
        <span class="row"><button class="ghost sm" data-hedit="${h.id}">Edit</button><button class="danger sm" data-hdel="${h.id}">Remove</button></span></div>`).join('') : '<div class="empty">None yet.</div>'}</div>
    </div>`;
  const f = el.querySelector('#hf'); const again = () => coachHabits(el, id);
  el.querySelectorAll('[data-preset]').forEach((b) => b.onclick = () => { const p = presets[b.dataset.preset]; f.name.value = p[0]; f.target.value = p[1] ?? ''; f.unit.value = p[2]; });
  f.addEventListener('submit', run(async (e) => { e.preventDefault(); await api(`/clients/${id}/habits`, { method: 'POST', body: formData(f) }); toast('Habit added'); again(); }));
  el.querySelectorAll('[data-hdel]').forEach((b) => b.onclick = run(async () => { if (!confirm('Remove this habit? Its history is kept.')) return; await api('/habits/' + b.dataset.hdel, { method: 'DELETE' }); again(); }));
  el.querySelectorAll('[data-hedit]').forEach((b) => b.onclick = () => {
    const h = d.habits.find((x) => x.id == b.dataset.hedit);
    modal(`<h2>Edit habit</h2><form class="grid g3" style="gap:0 10px"><label style="grid-column:1/-1">Habit<input name="name" value="${esc(h.name)}" required></label>
      <label>Target<input name="target" type="number" step="any" value="${esc(h.target)}"></label><label>Unit<input name="unit" value="${esc(h.unit)}"></label>
      <div class="row" style="grid-column:1/-1"><button>Save</button><button type="button" class="ghost" data-close>Cancel</button></div></form>`, (m, close) => {
      m.querySelector('form').addEventListener('submit', run(async (e) => { e.preventDefault(); await api('/habits/' + h.id, { method: 'PUT', body: formData(e.target) }); close(); again(); }));
    });
  });
}

// =====================================================================
// v2: workout logger (Hevy / Strong style)
// =====================================================================
const WKEY = () => `pf_workout_${state.user.id}`;
const RKEY = () => `pf_rest_${state.user.id}`;
function loadActiveWorkout() { try { return state.user && JSON.parse(localStorage.getItem(WKEY()) || 'null'); } catch { return null; } }
function saveActiveWorkout(w) { if (w) localStorage.setItem(WKEY(), JSON.stringify(w)); else localStorage.removeItem(WKEY()); }
const restDefault = () => Number(localStorage.getItem('pf_rest_default')) || 90;
let exerciseLib = null;
async function getLibrary() { if (!exerciseLib) exerciseLib = await api('/exercise-library'); return exerciseLib; }
const libFind = (name) => { const k = String(name || '').trim().toLowerCase(); return (exerciseLib || []).find((e) => e.name.toLowerCase() === k || (e.aliases || []).some((a) => a.toLowerCase() === k)) || null; };
const libType = (name) => libFind(name)?.type || null;
const fmtDur = (sec) => { sec = Math.max(0, Math.round(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return h ? `${h}h ${m}m` : `${m}:${String(s).padStart(2, '0')}`; };
const fmtClock = (sec) => { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
const fmtHold = (sec) => {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  if (!sec) return '';
  if (sec < 60) return sec + ' sec';
  const m = Math.floor(sec / 60), s = sec % 60;
  return s ? `${m}:${String(s).padStart(2, '0')}` : m + ' min';
};
const setStr = (s, type) => {
  if (type === 'timed') return fmtHold(s.duration_sec ?? (s.duration_min != null && s.duration_min !== '' ? Number(s.duration_min) * 60 : 0)) || '–';
  if (type === 'cardio') return [s.duration_sec ? Math.round(s.duration_sec / 60) + ' min' : '', s.distance ? n(s.distance, 2) + ' mi' : ''].filter(Boolean).join(' / ');
  return `${n(s.weight, 1)}×${n(s.reps)}`;
};
const firstInt = (v) => { const m = /\d+/.exec(String(v || '')); return m ? Number(m[0]) : null; };

async function viewWorkout(el, id, isCoach, parts) {
  await getLibrary();
  const [sub, arg] = parts || [];
  if (!isCoach && sub === 'summary') return workoutSummary(el, id, arg);
  if (sub === 'view') return workoutDetailPage(el, id, arg, isCoach);
  if (sub === 'exercise') return exerciseHistoryView(el, id, decodeURIComponent(arg || ''), isCoach);
  if (!isCoach && loadActiveWorkout()) return workoutActive(el, id);
  return workoutHome(el, id, isCoach);
}

async function workoutHome(el, id, isCoach) {
  const [programs, workouts, prs] = await Promise.all([isCoach ? Promise.resolve([]) : api(`/clients/${id}/programs`), api(`/clients/${id}/workouts`), api(`/clients/${id}/prs`)]);
  const prog = programs[0];
  let todayDay = null; let todayOff = null;
  if (prog && prog.days.length) {
    const t = programToday(prog);
    todayDay = t.day || null; todayOff = t.off || null;
  }
  const base = isCoach ? `#/client/${id}/workouts` : '#/workout';
  el.innerHTML = `${isCoach ? '' : '<h1>Workout</h1>'}
    ${!isCoach ? `<div class="card section start-card">
      ${todayOff ? `<div class="muted small">${esc(prog.name)}</div><h2 style="margin:4px 0 10px">${esc(todayOff)}</h2>` : todayDay && todayDay.type !== 'rest' ? `<div class="muted small">Today's session · ${esc(prog.name)}</div><h2 style="margin:4px 0 10px">${esc(todayDay.name)}</h2>
        <button class="big" id="startToday" style="width:100%">Start today's session</button>` : todayDay ? `<div class="muted small">${esc(prog.name)}</div><h2>${esc(todayDay.name)}</h2><p class="muted">Recovery day. You can still log a session.</p>` : ''}
      ${prog ? `<details style="margin-top:10px"><summary class="small muted">Pick a different day</summary><div class="grid" style="gap:6px;margin-top:8px">
        ${prog.days.filter((d) => d.exercises.length).map((d) => `<button class="ghost" data-startday="${d.id}">${esc(d.name)}</button>`).join('')}</div></details>` : ''}
      <button class="${todayDay && !todayOff && todayDay.type !== 'rest' ? 'ghost' : ''} big" id="startEmpty" style="width:100%;margin-top:10px">Start empty workout</button></div>` : ''}
    <div class="grid g2">
      <div class="card"><h2>Recent workouts</h2>${workouts.length ? workouts.slice(0, 20).map((w) => `<a class="wrow" href="${base.startsWith('#/client') ? '#/client/' + id + '/workouts' : base}" data-wview="${w.id}">
        <div class="row spread"><b>${esc(w.name)}</b><span class="small muted">${fmtDate(localDay(w.finished_at))}</span></div>
        <div class="small muted">${fmtDur(w.duration_sec)} · ${n(w.total_volume)} lb volume · ${w.total_sets} sets${w.pr_count ? ` · <span class="gold">🏆 ${w.pr_count} PR${w.pr_count > 1 ? 's' : ''}</span>` : ''}</div>
        <div class="small">${w.exercises.map((e) => `${esc(e.exercise)} ×${e.sets}`).join(' · ')}</div></a>`).join('') : '<div class="empty">No workouts logged yet.</div>'}</div>
      <div class="card"><h2>Personal records</h2>${prList(prs, id, isCoach)}</div>
    </div>`;
  el.querySelectorAll('[data-wview]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); isCoach ? workoutModal(a.dataset.wview, isCoach, () => workoutHome(el, id, isCoach)) : (location.hash = '#/workout/view/' + a.dataset.wview); }));
  el.querySelectorAll('[data-exhist]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); isCoach ? exerciseHistoryView(el, id, a.dataset.exhist, true) : (location.hash = '#/workout/exercise/' + encodeURIComponent(a.dataset.exhist)); }));
  if (isCoach) return;
  const begin = async (day) => {
    const w = { name: day ? day.name : 'Workout', program_day_id: day ? day.id : null, started_at: new Date().toISOString(), exercises: [], prev: {} };
    if (day) for (const e of day.exercises) {
      const type = libType(e.name) || (day.type === 'cardio' ? 'cardio' : 'strength');
      const count = Math.min(10, Math.max(1, firstInt(e.sets) || 3));
      w.exercises.push({ name: e.name, type, target: [e.sets && e.sets + ' sets', e.reps, e.load].filter(Boolean).join(' · '), targetReps: firstInt(e.reps),
        sets: Array.from({ length: type === 'cardio' ? 1 : count }, () => ({ weight: '', reps: '', duration_min: '', duration_sec: '', distance: '', done: false })) });
    }
    await fetchPrev(id, w, w.exercises.map((e) => e.name));
    saveActiveWorkout(w);
    if (location.hash !== '#/workout') location.hash = '#/workout'; else render();
  };
  const st = el.querySelector('#startToday'); if (st) st.onclick = run(() => begin(todayDay));
  el.querySelector('#startEmpty').onclick = run(() => begin(null));
  el.querySelectorAll('[data-startday]').forEach((b) => b.onclick = run(() => begin(prog.days.find((d) => d.id == b.dataset.startday))));
}
function prList(prs, id, isCoach) {
  const strength = prs.filter((p) => p.best);
  const timed = prs.filter((p) => p.type === 'timed' && p.longest);
  const cardio = prs.filter((p) => p.type !== 'timed' && !p.best && p.longest);
  if (!prs.length) return '<div class="empty">PRs show up after your first logged workout.</div>';
  return `<table><tr><th>Exercise</th><th>Best set</th><th>e1RM</th><th></th></tr>
    ${strength.map((p) => `<tr><td>${esc(p.exercise)}</td><td>${n(p.best.weight, 1)}×${p.best.reps}<div class="small muted">${fmtDate(p.best.date.slice(0, 10))}</div></td><td><b class="gold">${n(p.best.e1rm, 1)}</b></td>
      <td><a href="#" data-exhist="${esc(p.exercise)}" class="small">History</a></td></tr>`).join('')}
    ${timed.map((p) => `<tr><td>${esc(p.exercise)}</td><td>${fmtHold(p.longest.duration_sec)}</td><td class="muted">–</td>
      <td><a href="#" data-exhist="${esc(p.exercise)}" class="small">History</a></td></tr>`).join('')}
    ${cardio.map((p) => `<tr><td>${esc(p.exercise)}</td><td>${n(p.longest.distance, 2)} mi${p.longest.duration_sec ? ' · ' + Math.round(p.longest.duration_sec / 60) + ' min' : ''}</td><td class="muted">–</td>
      <td><a href="#" data-exhist="${esc(p.exercise)}" class="small">History</a></td></tr>`).join('')}</table>
    <p class="small muted">e1RM = estimated one-rep max (Epley: weight × (1 + reps / 30)).</p>`;
}
async function fetchPrev(id, w, names) {
  const need = names.filter((nm) => !(nm in (w.prev ||= {})));
  if (!need.length) return;
  const r = await api(`/clients/${id}/exercises/last`, { method: 'POST', body: { names: need } }).catch(() => ({}));
  for (const nm of need) w.prev[nm] = r[nm] || null;
}

function workoutActive(el, id) {
  const w = loadActiveWorkout(); if (!w) return workoutHome(el, id, false);
  const restLen = restDefault();
  const rowHtml = (ex, ei, s, si) => {
    const p = w.prev[ex.name]?.sets?.[si];
    if (ex.type === 'timed') {
      return `<div class="set ${s.done ? 'done' : ''}" data-ei="${ei}" data-si="${si}"><span class="sn">${si + 1}</span><span class="prev">${p ? setStr(p, 'timed') : '–'}</span>
        <input data-f="duration_sec" inputmode="numeric" type="number" placeholder="${p?.duration_sec ?? 'sec'}" value="${esc(s.duration_sec)}" aria-label="seconds">
        <span class="muted small">sec</span>
        <button type="button" class="chk" data-done aria-label="Mark set done">✓</button></div>`;
    }
    if (ex.type === 'cardio') {
      return `<div class="set ${s.done ? 'done' : ''}" data-ei="${ei}" data-si="${si}"><span class="sn">${si + 1}</span><span class="prev">${p ? setStr(p, 'cardio') : '–'}</span>
        <input data-f="duration_min" inputmode="decimal" type="number" step="any" placeholder="${p?.duration_sec ? Math.round(p.duration_sec / 60) : 'min'}" value="${esc(s.duration_min)}" aria-label="minutes">
        <input data-f="distance" inputmode="decimal" type="number" step="any" placeholder="${p?.distance ?? 'mi'}" value="${esc(s.distance)}" aria-label="miles">
        <button type="button" class="chk" data-done aria-label="Mark set done">✓</button></div>`;
    }
    return `<div class="set ${s.done ? 'done' : ''}" data-ei="${ei}" data-si="${si}"><span class="sn">${si + 1}</span><span class="prev">${p ? setStr(p, 'strength') : '–'}</span>
      <input data-f="weight" inputmode="decimal" type="number" step="any" placeholder="${p?.weight ?? 'lb'}" value="${esc(s.weight)}" aria-label="weight">
      <input data-f="reps" inputmode="numeric" type="number" placeholder="${p?.reps ?? ex.targetReps ?? 'reps'}" value="${esc(s.reps)}" aria-label="reps">
      <button type="button" class="chk" data-done aria-label="Mark set done">✓</button></div>`;
  };
  const lastLine = (ex) => {
    const p = w.prev[ex.name];
    if (!p) return '<span class="muted">First time logging this</span>';
    return `Last time (${fmtDate(p.date.slice(0, 10))}): ${p.sets.map((s) => setStr(s, ex.type)).join(', ')}`;
  };
  el.innerHTML = `<div class="wk-head"><div class="row spread" style="flex-wrap:nowrap">
      <input id="wname" class="wname" value="${esc(w.name)}" aria-label="Workout name">
      <button id="finish" class="finish">Finish</button></div>
      <div class="row small muted spread"><span>⏱ <b id="wclock">0:00</b></span><span id="wstats"></span>
      <label class="row" style="margin:0;gap:6px">Rest <select id="restLen" class="mini">${[30, 45, 60, 90, 120, 150, 180, 240, 300].map((s) => `<option value="${s}" ${s === restLen ? 'selected' : ''}>${fmtClock(s)}</option>`).join('')}</select></label></div></div>
    <div id="wlist">${w.exercises.map((ex, ei) => `<div class="card wx" data-ex="${ei}">
      <div class="row spread" style="flex-wrap:nowrap"><h3 style="margin:0"><a href="#/workout/exercise/${encodeURIComponent(ex.name)}" class="exlink">${esc(ex.name)}</a></h3>
        <button type="button" class="danger sm" data-rmex="${ei}" aria-label="Remove exercise">Remove</button></div>
      ${ex.target ? `<div class="small gold">Plan: ${esc(ex.target)}</div>` : ''}
      <div class="small last">${lastLine(ex)}</div>
      <div class="set head"><span>Set</span><span>Previous</span><span>${ex.type === 'timed' ? 'Hold' : ex.type === 'cardio' ? 'Min' : 'lb'}</span><span>${ex.type === 'timed' ? '' : ex.type === 'cardio' ? 'Miles' : 'Reps'}</span><span>✓</span></div>
      ${ex.sets.map((s, si) => rowHtml(ex, ei, s, si)).join('')}
      <div class="row" style="margin-top:8px"><button type="button" class="ghost grow" data-addset="${ei}">+ Add set</button><button type="button" class="ghost" data-rmset="${ei}" ${ex.sets.length ? '' : 'disabled'}>− Set</button></div>
    </div>`).join('') || '<div class="empty">Add your first exercise.</div>'}</div>
    <button class="big" id="addEx" style="width:100%;margin:12px 0">+ Add exercise</button>
    <button class="danger" id="discard" style="width:100%">Discard workout</button>
    <div id="restBar" class="restbar" hidden><div class="restfill" id="restFill"></div><div class="row spread" style="flex-wrap:nowrap;position:relative">
      <button type="button" class="ghost sm" data-rest="-15">−15</button><div style="text-align:center"><div class="small muted">Rest</div><b id="restTime" class="restt">0:00</b></div>
      <button type="button" class="ghost sm" data-rest="15">+15</button><button type="button" class="sm" id="restSkip">Skip</button></div></div>`;

  const persist = () => saveActiveWorkout(w);
  const stats = () => {
    let vol = 0, done = 0;
    for (const ex of w.exercises) for (const s of ex.sets) if (s.done) { done++; if (ex.type !== 'cardio') vol += (Number(s.weight) || 0) * (Number(s.reps) || 0); }
    const st = el.querySelector('#wstats'); if (st) st.textContent = `${done} sets · ${n(vol)} lb`;
  };
  // rest timer (survives refresh)
  const rest = () => { try { return JSON.parse(localStorage.getItem(RKEY()) || 'null'); } catch { return null; } };
  const setRest = (r) => { if (r) localStorage.setItem(RKEY(), JSON.stringify(r)); else localStorage.removeItem(RKEY()); tick(); };
  let beeped = false;
  const tick = () => {
    const c = el.querySelector('#wclock'); if (!c) { clearInterval(state.ticker); return; }
    c.textContent = fmtDur((Date.now() - new Date(w.started_at)) / 1000);
    const r = rest(); const bar = el.querySelector('#restBar');
    if (!r) { bar.hidden = true; return; }
    const left = (r.endsAt - Date.now()) / 1000;
    if (left <= 0) {
      setRestDone();
      return;
    }
    beeped = false;
    bar.hidden = false; el.querySelector('#restTime').textContent = fmtClock(Math.ceil(left));
    el.querySelector('#restFill').style.width = `${Math.min(100, (left / r.total) * 100)}%`;
  };
  const setRestDone = () => {
    localStorage.removeItem(RKEY()); el.querySelector('#restBar').hidden = true;
    if (!beeped) { beeped = true; if (navigator.vibrate) navigator.vibrate([200, 100, 200]); beep(); toast('Rest over: next set!'); }
  };
  if (state.ticker) clearInterval(state.ticker);
  state.ticker = setInterval(tick, 500); tick(); stats();

  el.querySelector('#wname').addEventListener('input', (e) => { w.name = e.target.value; persist(); });
  el.querySelector('#restLen').onchange = (e) => { localStorage.setItem('pf_rest_default', e.target.value); };
  el.querySelectorAll('[data-rest]').forEach((b) => b.onclick = () => { const r = rest(); if (!r) return; r.endsAt += Number(b.dataset.rest) * 1000; r.total = Math.max(r.total, (r.endsAt - Date.now()) / 1000); setRest(r); });
  el.querySelector('#restSkip').onclick = () => setRest(null);
  el.querySelector('#wlist').addEventListener('input', (e) => {
    const row = e.target.closest('.set'); if (!row || !e.target.dataset.f) return;
    w.exercises[row.dataset.ei].sets[row.dataset.si][e.target.dataset.f] = e.target.value; persist(); stats();
  });
  el.querySelector('#wlist').addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('[data-done]')) {
      const row = t.closest('.set'); const ex = w.exercises[row.dataset.ei]; const s = ex.sets[row.dataset.si];
      if (!s.done) {
        const p = w.prev[ex.name]?.sets?.[row.dataset.si];
        if (ex.type === 'timed') {
          if (s.duration_sec === '' && p?.duration_sec) s.duration_sec = String(p.duration_sec);
          if (!(Number(s.duration_sec) > 0) && !(Number(s.duration_min) > 0)) return toast('Enter seconds first', true);
        } else if (ex.type === 'cardio') {
          if (s.duration_min === '' && p?.duration_sec) s.duration_min = String(Math.round(p.duration_sec / 60));
          if (s.distance === '' && p?.distance) s.distance = String(p.distance);
          if (!(Number(s.duration_min) > 0) && !(Number(s.distance) > 0)) return toast('Enter minutes or miles first', true);
        } else {
          if (s.weight === '' && p?.weight != null) s.weight = String(p.weight);
          if (s.reps === '') s.reps = String(p?.reps ?? ex.targetReps ?? '');
          if (!(Number(s.reps) > 0)) return toast('Enter reps first', true);
        }
        s.done = true;
        row.querySelectorAll('input').forEach((i) => { i.value = s[i.dataset.f] ?? ''; });
        if (navigator.vibrate) navigator.vibrate(20);
        setRest({ endsAt: Date.now() + restDefault() * 1000, total: restDefault() });
      } else s.done = false;
      row.classList.toggle('done', s.done); persist(); stats(); return;
    }
    if (t.dataset.addset !== undefined) {
      const ex = w.exercises[t.dataset.addset]; const last = ex.sets[ex.sets.length - 1] || {};
      ex.sets.push({ weight: last.weight || '', reps: last.reps || '', duration_min: last.duration_min || '', duration_sec: last.duration_sec || '', distance: last.distance || '', done: false });
      persist(); return workoutActive(el, id);
    }
    if (t.dataset.rmset !== undefined) { w.exercises[t.dataset.rmset].sets.pop(); persist(); return workoutActive(el, id); }
    if (t.dataset.rmex !== undefined) {
      if (!confirm(`Remove ${w.exercises[t.dataset.rmex].name} from this workout?`)) return;
      w.exercises.splice(t.dataset.rmex, 1); persist(); return workoutActive(el, id);
    }
  });
  el.querySelector('#addEx').onclick = () => exercisePicker(async (name, type) => {
    await fetchPrev(id, w, [name]);
    const p = w.prev[name];
    const count = type === 'cardio' ? 1 : Math.max(1, Math.min(6, p?.sets?.length || 3));
    w.exercises.push({ name, type, sets: Array.from({ length: count }, () => ({ weight: '', reps: '', duration_min: '', duration_sec: '', distance: '', done: false })) });
    persist(); workoutActive(el, id);
    setTimeout(() => { const cards = el.querySelectorAll('.wx'); cards[cards.length - 1]?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
  });
  el.querySelector('#discard').onclick = () => { if (!confirm('Discard this workout? Nothing will be saved.')) return; saveActiveWorkout(null); localStorage.removeItem(RKEY()); workoutHome(el, id, false); };
  el.querySelector('#finish').onclick = run(async () => {
    const doneSets = w.exercises.reduce((c, ex) => c + ex.sets.filter((s) => s.done).length, 0);
    if (!doneSets) return toast('Check off at least one set first', true);
    const open = w.exercises.reduce((c, ex) => c + ex.sets.filter((s) => !s.done).length, 0);
    if (open && !confirm(`${open} set${open > 1 ? 's are' : ' is'} not checked off and won't be saved. Finish anyway?`)) return;
    const btn = el.querySelector('#finish'); btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const r = await api(`/clients/${id}/workouts`, { method: 'POST', body: { name: w.name, program_day_id: w.program_day_id, started_at: w.started_at, exercises: w.exercises } });
      sessionStorage.setItem('pf_last_summary', JSON.stringify({ id: r.workout.id, prs: r.prs }));
      saveActiveWorkout(null); localStorage.removeItem(RKEY());
      location.hash = '#/workout/summary/' + r.workout.id;
    } finally { btn.disabled = false; btn.textContent = 'Finish'; }
  });
}
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)(); const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 880; o.connect(g); g.connect(ctx.destination); g.gain.setValueAtTime(0.2, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5); o.start(); o.stop(ctx.currentTime + 0.5);
  } catch { /* no audio */ }
}
function exercisePicker(onPick) {
  const lib = exerciseLib || [];
  const cats = ['All', ...new Set(lib.map((e) => e.category))];
  modal(`<div class="row spread"><h2 style="margin:0">Add exercise</h2><button type="button" class="ghost sm" data-close>Close</button></div>
    <input id="exq" placeholder="Search exercises" style="margin:10px 0" autocomplete="off">
    <div class="chips" id="excats">${cats.map((c, i) => `<button type="button" class="ghost sm ${i ? '' : 'on'}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div id="exres" class="exres"></div>`, (m, close) => {
    let cat = 'All';
    const q = m.querySelector('#exq');
    const draw = () => {
      const term = q.value.trim().toLowerCase();
      const list = lib.filter((e) => (cat === 'All' || e.category === cat) && (!term || e.name.toLowerCase().includes(term) || (e.aliases || []).some((a) => a.toLowerCase().includes(term))));
      const exact = !!libFind(term);
      m.querySelector('#exres').innerHTML = (term && !exact ? `<button type="button" class="exitem custom" data-custom="strength">+ Add "${esc(q.value.trim())}" (weight × reps)</button>
        <button type="button" class="exitem custom" data-custom="cardio">+ Add "${esc(q.value.trim())}" (time / distance)</button>` : '')
        + list.map((e) => `<button type="button" class="exitem" data-pick="${esc(e.name)}" data-type="${e.type}"><span>${esc(e.name)}</span><small>${esc(e.category)}${e.type === 'cardio' ? ' · time/distance' : e.type === 'timed' ? ' · hold' : ''}</small></button>`).join('')
        + (!list.length && !term ? '<div class="empty">No exercises</div>' : '');
    };
    m.querySelector('#excats').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; cat = b.dataset.cat; m.querySelectorAll('[data-cat]').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
    q.addEventListener('input', draw);
    m.querySelector('#exres').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.pick) { close(); onPick(b.dataset.pick, b.dataset.type); }
      else if (b.dataset.custom) { close(); onPick(q.value.trim().slice(0, 80), b.dataset.custom); }
    });
    draw(); setTimeout(() => q.focus(), 50);
  });
}
function workoutDetailHtml(w) {
  return `<div class="grid g3m section"><div class="card"><div class="muted small">Duration</div><div class="stat">${fmtDur(w.duration_sec)}</div></div>
    <div class="card"><div class="muted small">Volume</div><div class="stat">${n(w.total_volume)} <small>lb</small></div></div>
    <div class="card"><div class="muted small">Sets</div><div class="stat">${w.total_sets}</div></div></div>
    ${w.exercises.map((ex) => `<div class="card section"><h3>${esc(ex.name)}</h3>${ex.sets.map((s, i) => `<div class="row spread small" style="padding:4px 0;border-bottom:1px solid var(--line)">
      <span class="muted">Set ${i + 1}</span><span>${setStr(s, ex.type)}${s.is_pr ? ' ' + laurelBadge('PR', { size: 34, cls: 'pr' }) : ''}</span><span class="muted">${s.e1rm ? 'e1RM ' + n(s.e1rm, 1) : ''}</span></div>`).join('')}</div>`).join('')}`;
}
async function workoutSummary(el, id, wid) {
  const w = await api('/workouts/' + wid);
  let prs = w.prs.map((p) => ({ ...p, first: false }));
  try { const s = JSON.parse(sessionStorage.getItem('pf_last_summary') || 'null'); if (s && String(s.id) === String(wid)) prs = s.prs; } catch { /* ignore */ }
  const real = prs.filter((p) => !p.first); const firsts = prs.filter((p) => p.first);
  el.innerHTML = `<div class="summary-hero">${laurelBadge(real.length ? String(real.length) : '✓', { size: 120, cls: 'hero-laurel' })}<div class="small caps gold">${real.length ? `${real.length} new PR${real.length > 1 ? 's' : ''}` : 'Labor complete'}</div><h1>Workout complete</h1><div class="muted">${esc(w.name)} · ${fmtDate(localDay(w.finished_at))}</div></div>
    ${real.length ? `<div class="card section pr-card"><h2>New personal records</h2>${real.map((p) => `<div class="row spread" style="padding:6px 0"><b>${esc(p.exercise)}</b>
      <span>${n(p.weight, 1)}×${p.reps} · e1RM <b class="gold">${n(p.e1rm, 1)}</b>${p.previous ? ` <span class="muted small">(was ${n(p.previous, 1)})</span>` : ''}</span></div>`).join('')}</div>` : ''}
    ${firsts.length ? `<div class="card section"><h3>Baselines set</h3><div class="small muted">First time logging: ${firsts.map((p) => `${esc(p.exercise)} (e1RM ${n(p.e1rm, 1)})`).join(', ')}</div></div>` : ''}
    ${workoutDetailHtml(w)}
    <div class="grid" style="gap:8px"><a class="btn big" href="#/workout" style="text-align:center;text-decoration:none">Done</a></div>`;
  checkTrophies();
}
async function workoutDetailPage(el, id, wid, isCoach) {
  const w = await api('/workouts/' + wid);
  el.innerHTML = `<a href="${isCoach ? `#/client/${id}/workouts` : '#/workout'}" class="small">← Workouts</a><h1 style="margin-top:8px">${esc(w.name)}</h1>
    <div class="muted section">${fmtTime(w.finished_at.replace('T', ' ').slice(0, 19))}</div>${workoutDetailHtml(w)}
    ${!isCoach ? '<button class="danger" id="wdel">Delete workout</button>' : ''}`;
  const d = el.querySelector('#wdel'); if (d) d.onclick = run(async () => { if (!confirm('Delete this workout?')) return; await api('/workouts/' + wid, { method: 'DELETE' }); location.hash = '#/workout'; });
}
async function workoutModal(wid, isCoach) {
  const w = await api('/workouts/' + wid);
  modal(`<div class="row spread"><h2 style="margin:0">${esc(w.name)}</h2><button class="ghost sm" data-close>Close</button></div>
    <div class="muted small section">${fmtTime(w.finished_at.replace('T', ' ').slice(0, 19))}</div>${workoutDetailHtml(w)}`);
}
async function exerciseHistoryView(el, id, name, isCoach) {
  const [hist, prs] = await Promise.all([api(`/clients/${id}/exercises/history?name=${encodeURIComponent(name)}`), api(`/clients/${id}/prs`)]);
  const typ = libType(name) || (hist.some((h) => h.best_e1rm) ? 'strength' : hist.some((h) => h.distance) ? 'cardio' : hist.some((h) => h.duration_sec) ? 'timed' : 'strength');
  const cardio = typ === 'cardio';
  const timed = typ === 'timed';
  const back = isCoach ? '' : (loadActiveWorkout() ? '#/workout' : '#/workout');
  el.innerHTML = `${isCoach ? '<a href="#" id="backW" class="small">← Workouts</a>' : `<a href="${back}" class="small">← Workout</a>`}
    <div class="row spread" style="margin-top:8px"><h1 style="margin:0">${esc(name)}</h1>
      <select id="exsel" style="max-width:240px">${[...new Set([name, ...prs.map((p) => p.exercise)])].map((x) => `<option ${x === name ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
    ${hist.length ? `<div class="card section" style="margin-top:12px"><h2>${timed ? 'Hold time (sec)' : cardio ? 'Distance (mi)' : 'Estimated 1RM & top weight (lb)'}</h2><canvas id="exc" height="220"></canvas></div>
      <div class="card"><table><tr><th>Date</th>${timed ? '<th>Hold</th>' : cardio ? '<th>Time</th><th>Distance</th>' : '<th>Top weight</th><th>e1RM</th><th>Volume</th>'}<th>Sets</th></tr>
      ${hist.slice().reverse().map((h) => `<tr><td>${fmtDate(localDay(h.finished_at))}</td>${timed ? `<td>${fmtHold(h.duration_sec)}</td>` : cardio ? `<td>${Math.round(h.duration_sec / 60)} min</td><td>${n(h.distance, 2)} mi</td>`
        : `<td>${n(h.top_weight, 1)}</td><td class="gold">${n(h.best_e1rm, 1)}</td><td>${n(h.volume)}</td>`}<td>${h.sets}</td></tr>`).join('')}</table></div>`
      : '<div class="empty" style="margin-top:12px">No history for this exercise yet.</div>'}`;
  if (hist.length) {
    const labels = hist.map((h) => fmtDate(localDay(h.finished_at)));
    chart(el.querySelector('#exc'), { type: 'line', data: { labels, datasets: timed
      ? [{ label: 'Seconds', data: hist.map((h) => h.duration_sec), borderColor: '#B68D4D', backgroundColor: 'rgba(182,141,77,.18)', fill: true, tension: .3 }]
      : cardio
      ? [{ label: 'Distance', data: hist.map((h) => h.distance), borderColor: '#B68D4D', backgroundColor: 'rgba(182,141,77,.18)', fill: true, tension: .3 }]
      : [{ label: 'e1RM', data: hist.map((h) => h.best_e1rm), borderColor: '#B68D4D', backgroundColor: 'rgba(182,141,77,.18)', fill: true, tension: .3 },
        { label: 'Top weight', data: hist.map((h) => h.top_weight), borderColor: '#a39b8e', borderDash: [5, 5], tension: .3 }] },
      options: { plugins: { legend: { display: !cardio && !timed } }, scales: { y: { beginAtZero: false } } } });
  }
  el.querySelector('#exsel').onchange = (e) => { isCoach ? exerciseHistoryView(el, id, e.target.value, true) : (location.hash = '#/workout/exercise/' + encodeURIComponent(e.target.value)); };
  const bw = el.querySelector('#backW'); if (bw) bw.onclick = (e) => { e.preventDefault(); destroyCharts(); workoutHome(el, id, true); };
}

// ---------- boot ----------
(async () => {
  try { state.config = await api('/config'); } catch { /* offline */ }
  render();
})();

// =====================================================================
// v8: Daily Log, step-ups, profile health form, coach weekly view
// =====================================================================
const DL_ACTS = [['strength', 'Strength day'], ['pilates', 'Pilates'], ['other_class', 'Other class'], ['rest', 'Rest']];
const dlDay = (d) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
const dlFmtSleep = (v) => (v === null || v === undefined ? '–' : n(v, 1) + ' h');
function dlRating(field, value, label) {
  return '<div class="dl-row"><span class="dl-lbl">' + label + '</span><div class="dl-rate">' + [1, 2, 3, 4, 5].map((i) =>
    '<button type="button" class="' + (Number(value) === i ? 'on' : '') + '" data-set="' + field + '" data-v="' + i + '">' + i + '</button>').join('') + '</div></div>';
}
function dlYesNo(field, value, hint) {
  return '<div class="dl-row"><span class="dl-lbl">' + (field === 'water_hit' ? 'Water target' : 'Protein target') + (hint ? '<small>' + hint + '</small>' : '') + '</span>' +
    '<div class="seg dl-yn"><button type="button" class="' + (value === true ? 'on' : '') + '" data-set="' + field + '" data-v="true">Yes</button>' +
    '<button type="button" class="' + (value === false ? 'on' : '') + '" data-set="' + field + '" data-v="false">No</button></div></div>';
}
async function renderHealthPrompt(box, id) {
  if (!box) return;
  const h = await api('/clients/' + id + '/health-form');
  box.innerHTML = h.completed ? (h.flagged ? '<div class="banner small">Check with your doctor before starting and let Professor know.</div>' : '')
    : '<div class="banner row spread"><span><b>One quick step:</b> complete your health form and waiver.</span><a class="btn sm" href="#/profile" style="text-decoration:none">Open health form</a></div>';
}
async function renderDailyLog(box, id, date) {
  if (!box) return;
  const [d, recent] = await Promise.all([api('/clients/' + id + '/daily-log' + (date ? '?date=' + date : '')), api('/clients/' + id + '/daily-log/recent')]);
  const L = d.log || {}; const A = d.auto;
  const acts = new Set(DL_ACTS.map(([k]) => k).filter((k) => L[k]));
  if (A.strength) acts.add('strength');
  const m = {
    pilates_min: L.pilates_min ?? null, pilates_effort: L.pilates_effort ?? null, other_min: L.other_min ?? null, other_effort: L.other_effort ?? null,
    water_hit: d.log && L.water_hit !== null ? L.water_hit : (A.water_hit ? true : null),
    protein_hit: d.log && L.protein_hit !== null ? L.protein_hit : (A.protein_hit ? true : null),
    sleep_hours: L.sleep_hours ?? null, energy: L.energy ?? null, soreness: L.soreness ?? null,
    pain: !!L.pain, pain_where: L.pain_where || '', note: L.note || '',
  };
  let steps = d.step_ups.slice();
  const ro = !d.editable;
  const classRow = (act, k, label) => !acts.has(act) ? '' : '<div class="dl-sub"><span class="dl-lbl">' + label + ' minutes</span><div class="chips">' +
    [30, 45, 60, 75, 90].map((v) => '<button type="button" class="ghost sm ' + (m[k + '_min'] === v ? 'on' : '') + '" data-set="' + k + '_min" data-v="' + v + '">' + v + '</button>').join('') + '</div>' +
    dlRating(k + '_effort', m[k + '_effort'], 'How hard') + '</div>';
  const waterHint = A.water_target ? n(A.water_oz) + ' / ' + n(A.water_target) + ' oz logged' : '';
  const protHint = A.protein_target ? n(A.protein) + ' / ' + n(A.protein_target) + ' g logged' : '';
  function draw() {
    box.innerHTML = '<div class="card dl-card' + (ro ? ' ro' : '') + '"><div class="row spread"><h2 style="margin:0">Daily Log</h2>' +
      '<span class="pill ' + (d.log ? 'ok' : 'gold') + '">' + (d.log ? 'Logged ✓' : (ro ? 'Not logged' : 'About 20 seconds')) + '</span></div>' +
      '<div class="chips dl-days">' + recent.map((r) => '<button type="button" class="ghost sm ' + (r.date === d.date ? 'on' : '') + '" data-day="' + r.date + '">' +
        (r.date === d.today ? 'Today' : dlDay(r.date)) + (r.logged ? ' ✓' : '') + '</button>').join('') + '</div>' +
      '<div class="dl-sec">Training</div><div class="dl-acts">' + DL_ACTS.map(([k, label]) => '<button type="button" class="habit dl-act ' + (acts.has(k) ? 'done' : '') + '" data-act="' + k + '" aria-pressed="' + acts.has(k) + '">' +
        '<span class="tick">' + (acts.has(k) ? '✓' : '') + '</span><span class="hname">' + label + (k === 'strength' && A.strength ? '<small>Logged in Workout</small>' : '') + '</span></button>').join('') + '</div>' +
      classRow('pilates', 'pilates', 'Pilates') + classRow('other_class', 'other', 'Class') +
      '<div class="dl-sec">Fuel</div>' + dlYesNo('water_hit', m.water_hit, waterHint) + dlYesNo('protein_hit', m.protein_hit, protHint) +
      '<div class="dl-sec">Recovery</div><div class="dl-row"><span class="dl-lbl">Sleep</span><div class="dl-step"><button type="button" class="ghost sm" data-sleep="-0.5" aria-label="Less sleep">−</button><b>' + dlFmtSleep(m.sleep_hours) +
        '</b><button type="button" class="ghost sm" data-sleep="0.5" aria-label="More sleep">+</button></div></div>' +
      dlRating('energy', m.energy, 'Energy') + dlRating('soreness', m.soreness, 'Soreness') +
      '<button type="button" class="habit dl-pain ' + (m.pain ? 'done' : '') + '" data-pain aria-pressed="' + m.pain + '"><span class="tick">' + (m.pain ? '!' : '') + '</span><span class="hname">Something hurts</span></button>' +
      (m.pain ? '<div class="dl-sub"><input id="dlWhere" maxlength="120" placeholder="Where? (optional)" value="' + esc(m.pain_where) + '"><div class="small muted" style="margin-top:6px">Professor will reach out.</div></div>' : '') +
      '<div class="dl-sec">Progress</div><div class="row" style="flex-wrap:wrap;gap:6px">' + steps.map((s) => '<span class="pill gold">' + esc(s.exercise) + (s.to_version ? ' → ' + esc(s.to_version) : '') +
        (ro ? '' : ' <a href="#" data-delstep="' + s.id + '" aria-label="Remove">×</a>') + '</span>').join('') +
        (ro ? (steps.length ? '' : '<span class="small muted">No steps up</span>') : '<button type="button" class="ghost sm" id="dlStep">⬆ Moved up a step</button>') + '</div>' +
      '<input id="dlNote" maxlength="200" placeholder="Win of the day (optional)" value="' + esc(m.note) + '" style="margin-top:12px">' +
      (ro ? '<div class="small muted" style="margin-top:8px">Past days older than a week are read-only.</div>' : '<button type="button" class="big" id="dlSave" style="width:100%;margin-top:12px">' + (d.log ? 'Update log' : 'Save today’s log') + '</button>') +
      '</div>';
    if (ro) box.querySelectorAll('.dl-card button:not([data-day])').forEach((b) => { if (!b.dataset.day) b.disabled = true; });
  }
  draw();
  const keep = () => { const w = box.querySelector('#dlWhere'); if (w) m.pain_where = w.value; const nt = box.querySelector('#dlNote'); if (nt) m.note = nt.value; };
  box.onclick = run(async (e) => {
    const t = e.target.closest('button, a[data-delstep]'); if (!t || !box.contains(t)) return;
    if (t.dataset.day) return renderDailyLog(box, id, t.dataset.day);
    if (ro) return;
    keep();
    if (t.dataset.act) {
      const k = t.dataset.act;
      if (acts.has(k)) { if (!(k === 'strength' && A.strength)) acts.delete(k); } else { acts.add(k); if (k === 'rest') ['strength', 'pilates', 'other_class'].forEach((x) => !(x === 'strength' && A.strength) && acts.delete(x)); else acts.delete('rest'); }
    } else if (t.dataset.set) {
      const v = t.dataset.v === 'true' ? true : t.dataset.v === 'false' ? false : Number(t.dataset.v);
      m[t.dataset.set] = m[t.dataset.set] === v ? null : v;
    } else if (t.dataset.sleep) {
      m.sleep_hours = m.sleep_hours === null ? 7 : Math.max(0, Math.min(14, m.sleep_hours + Number(t.dataset.sleep)));
    } else if (t.hasAttribute('data-pain')) {
      m.pain = !m.pain;
    } else if (t.dataset.delstep) {
      e.preventDefault(); await api('/step-ups/' + t.dataset.delstep, { method: 'DELETE' }); steps = steps.filter((s) => String(s.id) !== t.dataset.delstep);
    } else if (t.id === 'dlStep') {
      return stepUpModal(id, d, (s) => { keep(); steps.push(s); draw(); });
    } else if (t.id === 'dlSave') {
      const body = { ...m, activities: [...acts], other_min: m.other_min, other_effort: m.other_effort };
      const nd = await api('/clients/' + id + '/daily-log?date=' + d.date, { method: 'PUT', body });
      toast(nd.log && nd.log.pain ? 'Log saved. Professor will reach out.' : 'Log saved');
      if (navigator.vibrate) navigator.vibrate(15);
      return renderDailyLog(box, id, d.date);
    } else return;
    draw();
  });
}
function stepUpModal(id, d, done) {
  const opts = d.exercises.map((x) => '<option>' + esc(x) + '</option>').join('');
  modal('<h2>Moved up a step</h2><form id="suf"><label>Exercise<select name="pick">' + opts + '<option value="__other">Other (type it)</option></select></label>' +
    '<label id="suOther" style="' + (d.exercises.length ? 'display:none' : '') + '">Exercise name<input name="other" maxlength="80"></label>' +
    '<label>New version (optional)<input name="to_version" maxlength="80" placeholder="e.g. Push-Up"></label>' +
    '<label>Moved up from (optional)<input name="from_version" maxlength="80" placeholder="e.g. Incline Push-Up"></label>' +
    '<div class="row"><button>Save step</button><button type="button" class="ghost" data-close>Cancel</button></div></form>', (mm, close) => {
    const f = mm.querySelector('form');
    if (!d.exercises.length) f.elements.pick.value = '__other';
    f.elements.pick.onchange = () => { mm.querySelector('#suOther').style.display = f.elements.pick.value === '__other' ? '' : 'none'; };
    f.addEventListener('submit', run(async (e) => {
      e.preventDefault(); const v = formData(f);
      const exercise = v.pick === '__other' ? v.other : v.pick;
      const s = await api('/clients/' + id + '/step-ups', { method: 'POST', body: { exercise, to_version: v.to_version, from_version: v.from_version, date: d.date } });
      close(); toast('Step up recorded'); done(s);
    }));
  });
}

// ---------- health form (PAR-Q + waiver) on the profile ----------
async function renderHealthForm(box, id, isCoach) {
  if (!box) return;
  const h = await api('/clients/' + id + '/health-form');
  const answersHtml = () => '<ul class="small" style="margin:6px 0 0 18px;padding:0">' + h.questions.map((q) => {
    const yes = h.answers && h.answers[q.key];
    return '<li style="margin:3px 0">' + esc(q.text) + ' <b class="' + (yes ? 'bad' : 'muted') + '">' + (h.answers ? (yes ? 'Yes' : 'No') : '–') + '</b></li>';
  }).join('') + '</ul>';
  if (h.completed) {
    box.innerHTML = '<div class="card section"><div class="row spread"><h2 style="margin:0">Health form & waiver</h2><span class="pill ' + (h.flagged ? 'warn' : 'ok') + '">' + (h.flagged ? 'On file · flagged' : 'On file ✓') + '</span></div>' +
      (h.flagged ? '<div class="banner small" style="margin:10px 0">' + (isCoach ? '<b>Health screening flag.</b> Answered yes to:<ul style="margin:6px 0 0 18px">' + h.yes.map((q) => '<li>' + esc(q) + '</li>').join('') + '</ul>'
        : 'Check with your doctor before starting and let Professor know.') + '</div>' : '') +
      '<div class="small muted">Signed by ' + esc(h.waiver_name) + ' · ' + fmtTime(h.signed_at) + ' · waiver ' + esc(h.waiver_version) + (isCoach ? ' · from ' + esc(h.source === 'profile' ? 'profile' : 'sign-up') : '') + '</div>' +
      (isCoach ? '<details style="margin-top:8px"><summary class="small">All answers</summary>' + answersHtml() + '</details>' : '') + '</div>';
    return;
  }
  if (isCoach) { box.innerHTML = '<div class="card section"><div class="row spread"><h2 style="margin:0">Health form & waiver</h2><span class="pill warn">Not completed</span></div><div class="small muted">The client sees a prompt on Today and can complete it from My Profile.</div></div>'; return; }
  box.innerHTML = '<form class="card section" id="hff"><h2>Health form & waiver</h2><p class="muted small">One time only. Answer honestly. A "yes" doesn\'t rule you out; it tells Professor to check in with you (and possibly your doctor) before training.</p>' +
    h.questions.map((q) => '<div style="margin:8px 0"><div class="small">' + esc(q.text) + '</div><div class="seg" data-seg="' + q.key + '" style="max-width:220px;margin-top:4px"><button type="button" data-v="no">No</button><button type="button" data-v="yes">Yes</button></div></div>').join('') +
    '<h3 style="margin:16px 0 6px">Waiver</h3><div class="card small" style="max-height:180px;overflow:auto;white-space:pre-wrap;margin:0 0 8px">' + esc(JOIN_WAIVER) + '</div>' +
    '<label class="row" style="gap:8px;align-items:center"><input type="checkbox" name="waiver_accept" style="width:auto"> I have read and accept this waiver.</label>' +
    '<label>Signature (type your full name: ' + esc(h.client_name) + ')<input name="waiver_name" autocomplete="name" maxlength="80" required></label>' +
    '<button>Submit health form</button></form>';
  const f = box.querySelector('#hff'); const parq = {};
  f.querySelectorAll('.seg').forEach((seg) => seg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); parq[seg.dataset.seg] = b.dataset.v;
  }));
  f.addEventListener('submit', run(async (e) => {
    e.preventDefault();
    if (h.questions.some((q) => !parq[q.key])) throw new Error('Answer every health screening question.');
    const r = await api('/clients/' + id + '/health-form', { method: 'POST', body: { parq, waiver_accept: f.elements.waiver_accept.checked, waiver_name: f.elements.waiver_name.value } });
    toast(r.flagged ? 'Saved. Check with your doctor before starting and let Professor know.' : 'Health form saved. Thank you!');
    renderHealthForm(box, id, false);
  }));
}


// ---------- coach: Apollo drafts queue ----------
function apolloFlagPill(f) {
  if (f === 'pain') return '<span class="pill bad">Pain</span>';
  if (f === 'health') return '<span class="pill bad">Health</span>';
  if (f === 'needs_professor') return '<span class="pill bad">Needs Professor</span>';
  return '';
}
const sentCard = (d) => `<div class="card section apollo-sent"><div class="row spread"><h3 style="margin:0"><a href="#/client/${d.client_id}/messages">${esc(d.client_name || 'Client')}</a>${d.is_test ? ' <span class="pill">Test</span>' : ''}</h3>
      <span class="muted small">${fmtTime(d.created_at)} · ${d.read ? 'Read' : 'Unread'}</span></div>
    ${d.in_reply_to_message ? `<div class="banner small" style="margin-top:8px"><b>Client wrote:</b> <span style="white-space:pre-wrap">${esc(d.in_reply_to_message.body)}</span></div>` : ''}
    <div style="white-space:pre-wrap;margin-top:8px">${esc(d.body)}</div><div class="small muted">${esc(d.sender_label || '')}</div></div>`;
async function coachApolloDrafts(el) {
  const [drafts, sent] = await Promise.all([api('/apollo-drafts?status=pending'), api('/apollo-drafts?status=sent')]);
  const card = (d) => `<div class="card section apollo-draft${d.flag === 'pain' || d.flag === 'health' ? ' pinned' : ''}" data-draft="${d.id}">
    <div class="row spread"><h3 style="margin:0"><a href="#/client/${d.client_id}/messages">${esc(d.client_name || 'Client')}</a></h3>
      <span class="row">${apolloFlagPill(d.flag)}<span class="muted small">${fmtTime(d.created_at)}</span></span></div>
    ${d.in_reply_to_message ? `<div class="banner small" style="margin-top:8px"><b>Client wrote:</b> <span style="white-space:pre-wrap">${esc(d.in_reply_to_message.body)}</span></div>` : '<div class="small muted">No client message found.</div>'}
    <label style="margin-top:8px">Apollo's draft (edit before approving)<textarea data-body rows="4">${esc(d.body)}</textarea></label>
    ${d.note ? `<div class="small muted">Apollo's note: ${esc(d.note)}</div>` : ''}
    <div class="small muted">Approving sends this to the client labeled "Apollo · Pantheon assistant". Nothing is sent until you approve.</div>
    <div class="row" style="margin-top:8px"><button class="sm" data-approve="${d.id}">Approve &amp; send</button><button class="sm ghost" data-discard="${d.id}">Discard</button></div></div>`;
  el.innerHTML = `<div class="row spread section"><div><h1>Apollo drafts</h1><div class="muted">Replies drafted by Apollo · Pantheon assistant for your approval. Replies Apollo sent on its own are listed under "Apollo sent" below.</div></div></div>
    ${drafts.length ? drafts.map(card).join('') : '<div class="empty">No drafts waiting for review.</div>'}
    <div class="section"><h2>Apollo sent</h2><div class="muted small">Replies Apollo · Pantheon assistant sent to clients on its own, newest first. Open a client's chat to review or follow up.</div></div>
    ${sent.length ? sent.map(sentCard).join('') : '<div class="empty">Apollo has not sent any replies on its own yet.</div>'}`;
  el.querySelectorAll('[data-approve]').forEach((b) => b.onclick = run(async () => {
    const box = b.closest('[data-draft]'); const body = box.querySelector('[data-body]').value;
    if (!body.trim()) return toast('The reply is empty', true);
    b.disabled = true;
    await api('/apollo-drafts/' + b.dataset.approve + '/approve', { method: 'POST', body: { body } });
    toast('Approved and sent as Apollo · Pantheon assistant'); render();
  }));
  el.querySelectorAll('[data-discard]').forEach((b) => b.onclick = run(async () => {
    if (!confirm('Discard this draft? Nothing will be sent to the client.')) return;
    await api('/apollo-drafts/' + b.dataset.discard + '/discard', { method: 'POST' });
    toast('Draft discarded'); render();
  }));
}

// ---------- coach: alerts and weekly Daily Log ----------
function alertPills(a) {
  if (!a) return '';
  const mf = a.message_flags || [];
  return (mf.includes('pain') ? '<span class="pill bad">⚠ Pain mentioned in message</span>' : '') + (mf.includes('health') ? '<span class="pill warn">Health flag · message</span>' : '') +
    (a.pain_open ? '<span class="pill bad">⚠ Pain reported ' + fmtDate(a.pain_latest.date) + '</span>' : '') +
    (a.health_flagged ? '<span class="pill warn">Health flag</span>' : '') + (!a.health_form_done ? '<span class="pill">Health form pending</span>' : '');
}
async function coachAlertBanner(box, id) {
  const a = await api('/clients/' + id + '/alerts');
  const parts = [];
  if (a.pain_open) parts.push('<b>⚠ Pain reported</b> on ' + fmtDate(a.pain_latest.date) + (a.pain_latest.pain_where ? ' (' + esc(a.pain_latest.pain_where) + ')' : '') + (a.pain_open > 1 ? ' and ' + (a.pain_open - 1) + ' more day(s)' : '') +
    '. <a href="#/client/' + id + '/daily">Open Daily Log</a>');
  if (a.health_flagged) parts.push('<b>Health screening flag</b> on the PAR-Q. <a href="#/client/' + id + '/profile">See answers</a>');
  else if (!a.health_form_done) parts.push('Health form and waiver not completed yet.');
  box.innerHTML = parts.length ? '<div class="banner dl-alert' + (a.pain_open ? ' bad' : '') + '">' + parts.join('<br>') + '</div>' : '';
}
async function coachDailyWeek(el, id, start) {
  const w = await api('/clients/' + id + '/daily-log/week' + (start ? '?start=' + start : ''));
  const T = w.totals;
  const yn = (v) => (v ? '<span class="pill ok">✓</span>' : '<span class="muted">–</span>');
  const actLabel = (x) => {
    const e = x.effective; const L = x.log || {}; const out = [];
    if (e.strength) out.push('<span class="pill gold">Strength' + (x.auto.strength ? ' ✓' : '') + '</span>');
    if (e.pilates) out.push('<span class="pill gold">Pilates' + (L.pilates_min ? ' ' + L.pilates_min + 'm' : '') + (L.pilates_effort ? ' · ' + L.pilates_effort + '/5' : '') + '</span>');
    if (e.other_class) out.push('<span class="pill gold">Class' + (L.other_min ? ' ' + L.other_min + 'm' : '') + (L.other_effort ? ' · ' + L.other_effort + '/5' : '') + '</span>');
    if (e.rest) out.push('<span class="pill">Rest</span>');
    return out.join(' ') || '<span class="muted">–</span>';
  };
  const rows = [
    ['Activity', actLabel],
    ['Water', (x) => yn(x.effective.water_hit)], ['Protein', (x) => yn(x.effective.protein_hit)],
    ['Sleep', (x) => (x.log && x.log.sleep_hours != null ? n(x.log.sleep_hours, 1) + ' h' : '<span class="muted">–</span>')],
    ['Energy', (x) => (x.log && x.log.energy ? x.log.energy + '/5' : '<span class="muted">–</span>')],
    ['Soreness', (x) => (x.log && x.log.soreness ? x.log.soreness + '/5' : '<span class="muted">–</span>')],
    ['Pain', (x) => (x.log && x.log.pain ? '<div class="dl-paincell"><b>⚠ ' + esc(x.log.pain_where || 'Reported') + '</b>' +
      (x.log.pain_ack_at ? '<div class="small muted">Handled</div>' : '<button class="sm danger" data-ack="' + x.date + '">Mark handled</button>') + '</div>' : '<span class="muted">–</span>')],
    ['Step-ups', (x) => x.step_ups.map((s) => '<div class="small">' + esc(s.exercise) + (s.to_version ? ' → ' + esc(s.to_version) : '') + '</div>').join('') || '<span class="muted">–</span>'],
    ['Win', (x) => (x.log && x.log.note ? '<span class="small">' + esc(x.log.note) + '</span>' : '<span class="muted">–</span>')],
  ];
  el.innerHTML = '<div class="card"><div class="row spread"><h2 style="margin:0">Daily Log · ' + fmtDate(w.start) + ' – ' + fmtDate(w.end) + '</h2>' +
    '<span class="row"><button class="ghost sm" data-wk="' + w.prev + '">← Prev</button>' + (w.start > w.today ? '' : '<button class="ghost sm" data-wk="' + w.next + '"' + (w.next > w.today ? ' disabled' : '') + '>Next →</button>') + '</span></div>' +
    '<div class="row small" style="margin:8px 0 12px;flex-wrap:wrap"><span class="pill gold">Strength ' + T.strength + '</span><span class="pill gold">Pilates ' + T.pilates + '</span><span class="pill">Classes ' + T.other_class + '</span>' +
    '<span class="pill ' + (T.water_hit >= 5 ? 'ok' : '') + '">Water ' + T.water_hit + '/7</span><span class="pill ' + (T.protein_hit >= 5 ? 'ok' : '') + '">Protein ' + T.protein_hit + '/7</span>' +
    '<span class="pill">Step-ups ' + T.step_ups + '</span><span class="muted">' + T.logged + ' of 7 days logged</span>' + (T.pain_days ? '<span class="pill bad">⚠ Pain ' + T.pain_days + ' day(s)</span>' : '') + '</div>' +
    '<div class="dl-week"><table><tr><th></th>' + w.days.map((x) => '<th class="' + (x.date === w.today ? 'gold' : '') + '">' + dlDay(x.date) + (x.log ? '' : '<div class="small muted">not logged</div>') + '</th>').join('') + '</tr>' +
    rows.map(([label, f]) => '<tr><th>' + label + '</th>' + w.days.map((x) => '<td class="' + (label === 'Pain' && x.log && x.log.pain ? 'dl-pain-td' + (x.log.pain_ack_at ? ' acked' : '') : '') + '">' + f(x) + '</td>').join('') + '</tr>').join('') +
    '</table></div><p class="small muted">Strength ✓ = logged in the workout logger. Water and protein count the client\'s answer, or the nutrition log when they didn\'t answer.</p></div>';
  el.querySelectorAll('[data-wk]').forEach((b) => b.onclick = run(() => coachDailyWeek(el, id, b.dataset.wk)));
  el.querySelectorAll('[data-ack]').forEach((b) => b.onclick = run(async () => {
    await api('/clients/' + id + '/daily-log/' + b.dataset.ack + '/pain-ack', { method: 'POST' }); toast('Marked handled');
    coachDailyWeek(el, id, w.start); const al = document.getElementById('alerts'); if (al) coachAlertBanner(al, id);
  }));
}
})();
