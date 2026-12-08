/* Admiral House – application de site
   Présence sur site, réservations chauffeur, annuaire, historique, alertes.
   Utilise les outils de app.js (window.AMCARI) et la même base Supabase. */
(() => {
'use strict';

/* ---------- Réglages (à adapter si besoin) ---------- */
const SITE_NAME = 'Admiral House';
const BOOKING_MAIL = {
  to: 'info@pillarsandco.gi',
  cc: ['Rodolphe@prqmail.com', 'Ieva@prqmail.com'],
};
const PRESENCE_DAYS = 14;          // fenêtre de calcul de la présence (identique à l'application agent)
const REFRESH_MS = 30000;
const VEHICLES = ['Any', 'Saloon', 'SUV', 'Van / MPV'];

/* ---------- Outils (page autonome : ne dépend pas de la main courante) ---------- */
const cfg = window.AMCARI_CONFIG || {};
const db = cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && window.supabase
  ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const fmtTime = (d) => { if (!d) return ''; const x = new Date(d); return `${pad(x.getHours())}:${pad(x.getMinutes())}`; };
const fmtDate = (d) => new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
const showErr = (el, msg) => { el.textContent = msg || ''; el.hidden = !msg; };
const CAT = { staff: 'Staff', family: 'Family', visitor: 'Visitor', contractor: 'Contractor', other: 'Other' };

function openModal(title, html) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head"><h2 class="h-card">${esc(title)}</h2>
    <button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>${html}</div>`;
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  function close() { ov.remove(); document.removeEventListener('keydown', onKey); }
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  ov.querySelectorAll('[data-close]').forEach((b) => { b.onclick = close; });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(ov);
  return { el: ov.querySelector('.sheet'), close };
}

const A = {
  isoDate: (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; },
  timeInputValue: (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  // Heure « HH:MM » → date ; une heure dans le futur est comprise comme la veille
  fromTimeInput(v) {
    const [h, m] = v.split(':').map(Number);
    const d = new Date(); d.setHours(h, m, 0, 0);
    if (d.getTime() - Date.now() > 5 * 60e3) d.setDate(d.getDate() - 1);
    return d;
  },
  agentName: (s) => (s ? [s.agent_first_name, s.agent_last_name].filter(Boolean).join(' ') || '?' : '?'),
  t: (k) => CAT[String(k).replace('cat.', '')] || 'Other',
  uuid: () => (window.crypto && crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); })),
  // Qui est sur place : dernière entrée sans sortie ultérieure
  computePresence(moves) {
    const map = new Map();
    const key = (m) => m.person_id || `n:${(m.person_name || '').trim().toLowerCase()}`;
    const sorted = [...moves].sort((a, b) => (a.occurred_at === b.occurred_at
      ? String(a.created_at || '').localeCompare(String(b.created_at || ''))
      : a.occurred_at < b.occurred_at ? -1 : 1));
    for (const m of sorted) {
      const k = key(m);
      if (m.type === 'arrival') map.set(k, { key: k, person_id: m.person_id, name: m.person_name, category: m.person_category, since: m.occurred_at, by: m.entered_by || '', source: m.source || 'guard' });
      else map.delete(k);
    }
    return [...map.values()].sort((a, b) => (a.since < b.since ? -1 : 1));
  },
  // Réduit une photo avant l'envoi (4G)
  async compressImage(file, max = 1600, quality = 0.75) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((res) => c.toBlob(res, 'image/jpeg', quality));
    } finally { URL.revokeObjectURL(url); }
  },
  async signedUrls(paths) {
    const { data } = await db.storage.from('photos').createSignedUrls(paths, 3600);
    const map = Object.fromEntries((data || []).map((d) => [d.path, d.signedUrl]));
    return paths.map((p) => map[p] || null);
  },
};
const $root = document.getElementById('site');
const ME_KEY = 'ah-site-me';

const TEAMS = {
  house: 'House',
  driver: 'Drivers · Pillars & Co',
  security: 'Security · JTS',
};
const TEAM_SHORT = { house: 'House', driver: 'Driver', security: 'JTS' };
const OTHER_CATS = [['contractor', 'Contractor'], ['visitor', 'Visitor'], ['family', 'Family'], ['other', 'Other']];
const STATUS_LABEL = { requested: 'Requested', confirmed: 'Confirmed', done: 'Done', cancelled: 'Cancelled' };

let site = null;
let tab = 'onsite';
let me = store.get(ME_KEY) || '';
let timer = null;
let alertCount = 0;

/* ---------- Outils ---------- */
const todayIso = () => A.isoDate(new Date());
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return A.isoDate(d); };
const dayLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
const hhmm = (t) => (t ? String(t).slice(0, 5) : '');
const ref = (b) => `AH-${String(b.num || 0).padStart(4, '0')}`;
const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const nowTime = () => A.timeInputValue(new Date());
function ago(d) {
  const m = Math.round((Date.now() - new Date(d)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h ${pad(m % 60)} ago`;
  return fmtDate(d);
}
function docsState(p) {
  if (p.team !== 'security') return null;
  if (!p.docs_valid_until) return { cls: 'warn', text: 'Documents not checked' };
  const days = Math.round((new Date(`${p.docs_valid_until}T23:59:59`) - Date.now()) / 86400000);
  if (days < 0) return { cls: 'bad', text: `Documents expired ${dayLabel(p.docs_valid_until)}` };
  if (days <= 30) return { cls: 'warn', text: `Documents valid until ${dayLabel(p.docs_valid_until)}` };
  return { cls: 'ok', text: `Documents valid until ${dayLabel(p.docs_valid_until)}` };
}
function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.textContent; btn.textContent = 'One moment…'; btn.disabled = true; }
  else { btn.textContent = label || btn.dataset.label || btn.textContent; btn.disabled = false; }
}
const anyModalOpen = () => !!document.querySelector('.overlay');

/* ---------- Données ---------- */
async function loadPeople() {
  const { data, error } = await db.from('people').select('*').eq('site_id', site.id).eq('active', true).order('full_name');
  if (error) throw error;
  return data || [];
}
async function loadFeed(fromIso, toIso) {
  let q = db.from('presence_feed').select('*').eq('site_id', site.id).gte('occurred_at', fromIso);
  if (toIso) q = q.lt('occurred_at', toIso);
  const { data, error } = await q.order('occurred_at');
  if (error) throw error;
  return data || [];
}
const isDir = (p) => p.in_directory && !p.retired_at;

/* ---------- Structure ---------- */
function shell() {
  const tabs = [['onsite', 'On site'], ['drivers', 'Drivers'], ['directory', 'Directory'], ['history', 'History']];
  $root.innerHTML = `<div class="app">
    <header class="topbar"><span class="brand">Admiral House</span>
      <nav class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" ${tab === k ? 'aria-current="page"' : ''}>${l}${
        k === 'onsite' && alertCount ? `<span class="tab-badge" aria-label="${alertCount} alerts">${alertCount}</span>` : ''}</button>`).join('')}</nav>
      <div class="topbar-end"><button class="me-btn" id="meBtn" title="Change user or sign out">${esc(me)} ▾</button></div>
    </header>
    <main class="content" id="main"></main></div>`;
  $root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; go(); }; });
  $root.querySelector('#meBtn').onclick = () => whoAmI(true);
}

function go() {
  clearInterval(timer);
  if (!me) return whoAmI();
  shell();
  const main = document.getElementById('main');
  const views = { onsite: onSite, drivers: drivers, directory: directory, history: history };
  views[tab](main);
  if (tab === 'onsite') timer = setInterval(() => { if (!anyModalOpen() && tab === 'onsite') onSite(main, true); }, REFRESH_MS);
}

/* ---------- Qui utilise l'application ---------- */
async function whoAmI(change) {
  const people = await loadPeople().catch(() => []);
  const managers = people.filter((p) => isDir(p) && p.is_manager);
  const render = (el) => {
    el.innerHTML = `<form class="stack who-am-i" novalidate>
      <p class="muted">Your name is recorded with every entry, exit and booking you make.</p>
      ${managers.length ? `<div class="pick">${managers.map((m) =>
        `<button type="button" data-me="${esc(m.full_name)}" aria-pressed="${me === m.full_name}">${esc(m.full_name)}</button>`).join('')}</div>` : ''}
      <label>Someone else<input id="other" autocomplete="name" placeholder="First and last name" value="${esc(managers.some((m) => m.full_name === me) ? '' : me)}"></label>
      <p id="werr" class="error" role="alert" hidden></p>
      <button type="submit" class="btn primary big">Continue</button>
      ${change ? '<button type="button" class="btn big" id="signOut">Sign out</button>' : ''}</form>`;
    let pick = managers.some((m) => m.full_name === me) ? me : '';
    el.querySelectorAll('[data-me]').forEach((b) => {
      b.onclick = () => {
        pick = b.dataset.me;
        el.querySelector('#other').value = '';
        el.querySelectorAll('[data-me]').forEach((x) => x.setAttribute('aria-pressed', x === b));
      };
    });
    el.querySelector('#other').oninput = () => { pick = ''; el.querySelectorAll('[data-me]').forEach((x) => x.setAttribute('aria-pressed', 'false')); };
    return () => pick || el.querySelector('#other').value.trim();
  };
  if (change) {
    const { el, close } = openModal('Who is using this phone?', '<div id="w"></div>');
    const get = render(el.querySelector('#w'));
    el.querySelector('#signOut').onclick = () => { me = ''; store.set(ME_KEY, null); close(); clearInterval(timer); go(); };
    el.querySelector('form').onsubmit = (ev) => {
      ev.preventDefault();
      const v = get();
      if (!v) return showErr(el.querySelector('#werr'), 'Choose or type your name.');
      me = v; store.set(ME_KEY, me); close(); go();
    };
  } else {
    $root.innerHTML = `<div class="login"><div class="login-card"><p class="brand-big">Admiral House</p>
      <h1 class="h-card">Who is using this phone?</h1><div id="w"></div></div></div>`;
    const box = $root.querySelector('#w');
    const get = render(box);
    box.querySelector('form').onsubmit = (ev) => {
      ev.preventDefault();
      const v = get();
      if (!v) return showErr(box.querySelector('#werr'), 'Choose or type your name.');
      me = v; store.set(ME_KEY, me); go();
    };
  }
}

/* =====================================================================
   1. PRÉSENCE
   ===================================================================== */
async function onSite(main, quiet) {
  if (!quiet) main.innerHTML = '<p class="muted">Loading…</p>';
  let people; let feed; let shifts; let alerts;
  try {
    const since = new Date(Date.now() - PRESENCE_DAYS * 86400000).toISOString();
    const [p, f, s, a] = await Promise.all([
      loadPeople(),
      loadFeed(since),
      db.from('shifts').select('id, started_at, agent_first_name, agent_last_name').eq('site_id', site.id)
        .eq('status', 'open').is('deleted_at', null).order('started_at'),
      db.from('site_alerts').select('*').eq('site_id', site.id).is('seen_at', null).order('created_at', { ascending: false }).limit(30),
    ]);
    people = p; feed = f; shifts = s.data || []; alerts = a.data || [];
  } catch (err) {
    main.innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }
  alertCount = alerts.length;
  const badge = document.querySelector('[data-tab="onsite"]');
  if (badge) badge.innerHTML = `On site${alertCount ? `<span class="tab-badge">${alertCount}</span>` : ''}`;

  const presence = A.computePresence(feed);
  const presentIds = new Set(presence.map((x) => x.person_id).filter(Boolean));
  const byId = Object.fromEntries(people.map((p) => [p.id, p]));
  const dir = people.filter(isDir);
  const q = (main.querySelector('#q') || {}).value || '';
  const match = (n) => !q || n.toLowerCase().includes(q.toLowerCase());
  const guard = shifts[0];

  const presentRow = (x) => {
    const p = x.person_id ? byId[x.person_id] : null;
    const team = p && p.team ? TEAM_SHORT[p.team] : A.t(`cat.${x.category || 'other'}`);
    return `<li><span class="avatar">${esc(initials(x.name))}</span>
      <span class="who"><strong>${esc(x.name)}<span class="team-tag">${esc(team)}</span></strong>
        <small>In since ${fmtTime(x.since)}${new Date(x.since).toDateString() !== new Date().toDateString() ? ` (${esc(fmtDate(x.since))})` : ''} · by ${esc(x.by || '?')}</small></span>
      <button class="btn row-btn out" data-out="${esc(x.key)}">Left</button></li>`;
  };
  const absentRow = (p) => `<li><span class="avatar">${esc(initials(p.full_name))}</span>
      <span class="who"><strong>${esc(p.full_name)}</strong><small>${esc(p.role || '')}</small></span>
      <button class="btn row-btn in" data-in="${p.id}">Arrived</button></li>`;

  const present = presence.filter((x) => match(x.name || ''));
  const absentByTeam = Object.keys(TEAMS).map((tm) => [tm, dir.filter((p) => p.team === tm && !presentIds.has(p.id) && match(p.full_name))]);

  main.innerHTML = `
    ${alerts.length ? `<section class="banner alerts" role="alert"><h2 class="h-section">Alerts (${alerts.length})</h2>
      <ul class="alert-list">${alerts.map((a) => `<li><span><time>${fmtTime(a.created_at)}</time>${esc(a.message)}
        <small class="muted"> · ${esc(fmtDate(a.created_at))}</small></span>
        <button class="btn row-btn" data-seen="${a.id}">Seen</button></li>`).join('')}</ul></section>` : ''}
    ${guard ? `<div class="banner duty"><p><b>Guard on duty: ${esc(A.agentName(guard))}</b> since ${fmtTime(guard.started_at)}.
        The guard logs arrivals and departures. Anything you log here also appears in the guard’s app.</p></div>`
      : `<div class="banner noduty"><p><b>No guard on duty.</b> House managers log arrivals and departures.</p></div>`}
    <div class="headcount"><strong>${presence.length}</strong><span>in the house now</span></div>
    <div class="quick"><button class="btn in" id="logIn">Log arrivals</button><button class="btn out" id="logOut">Log departures</button></div>
    <input type="search" id="q" placeholder="Search a name" aria-label="Search a name" value="${esc(q)}" style="margin-bottom:1rem">
    <h2 class="h-section">In the house (${present.length})</h2>
    ${present.length ? `<ul class="people present">${present.map(presentRow).join('')}</ul>` : '<p class="muted">Nobody is logged in the house.</p>'}
    ${absentByTeam.map(([tm, list]) => (list.length ? `<div class="section-title"><h2 class="h-section">${esc(TEAMS[tm])}</h2>
        <span class="muted">not on site · ${list.length}</span></div><ul class="people">${list.map(absentRow).join('')}</ul>` : '')).join('')}
    <p class="muted small">Updated ${fmtTime(new Date())} · refreshes every 30 seconds.</p>`;

  const qi = main.querySelector('#q');
  qi.oninput = () => onSite(main, true).then(() => { const n = main.querySelector('#q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); });
  main.querySelector('#logIn').onclick = () => arrivalsSheet(people, presentIds, [], () => onSite(main, true));
  main.querySelector('#logOut').onclick = () => departuresSheet(presence, [], () => onSite(main, true));
  main.querySelectorAll('[data-in]').forEach((b) => { b.onclick = () => arrivalsSheet(people, presentIds, [b.dataset.in], () => onSite(main, true)); });
  main.querySelectorAll('[data-out]').forEach((b) => { b.onclick = () => departuresSheet(presence, [b.dataset.out], () => onSite(main, true)); });
  main.querySelectorAll('[data-seen]').forEach((b) => {
    b.onclick = async () => {
      busy(b, true);
      await db.from('site_alerts').update({ seen_at: new Date().toISOString(), seen_by: me }).eq('id', b.dataset.seen);
      onSite(main, true);
    };
  });
}

function arrivalsSheet(people, presentIds, preselect, done) {
  const groups = [['house', 'House'], ['driver', 'Drivers'], ['security', 'JTS'], ['contractor', 'Contractors']];
  const selected = new Set(preselect);
  const firstPre = people.find((p) => p.id === preselect[0]);
  let group = firstPre ? (firstPre.in_directory ? firstPre.team : 'contractor') : 'house';
  let search = '';
  const extras = [];
  const inGroup = (p) => (group === 'contractor'
    ? (!p.in_directory && p.category === 'contractor' && p.access_status !== 'refused')
    : (isDir(p) && p.team === group));

  const { el, close } = openModal('Log arrivals', `<form class="stack" novalidate>
    <div class="segmented">${groups.map(([k, l]) => `<button type="button" data-g="${k}" aria-pressed="${k === group}">${l}</button>`).join('')}</div>
    <input type="search" id="s" placeholder="Search a name" aria-label="Search a name">
    <div class="row-between"><span class="muted small" id="count"></span><button type="button" class="link small" id="all"></button></div>
    <ul class="checklist" id="list"></ul>
    <div id="extras" class="stack"></div>
    <button type="button" class="btn" id="addX">+ Someone not on the list</button>
    <div id="approval"></div>
    <label class="time-field">Time<input type="time" id="time" value="${nowTime()}"></label>
    <p id="err" class="error" role="alert" hidden></p>
    <div class="row-end"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary" id="save"></button></div>
  </form>`);
  const $ = (s) => el.querySelector(s);
  const visible = () => people.filter((p) => inGroup(p) && !presentIds.has(p.id) && (!search || p.full_name.toLowerCase().includes(search)));
  const chosen = () => people.filter((p) => selected.has(p.id));
  const needApproval = () => chosen().some((p) => !p.in_directory && p.access_status === 'pending') || extras.length > 0;

  function paint() {
    const list = visible();
    $('#list').innerHTML = list.length ? list.map((p) => `<li><label class="check person">
      <input type="checkbox" data-p="${p.id}" ${selected.has(p.id) ? 'checked' : ''}>
      <span><strong>${esc(p.full_name)}</strong><small>${esc([p.role, !p.in_directory && p.access_status === 'pending' ? 'to approve' : ''].filter(Boolean).join(' · '))}</small></span>
    </label></li>`).join('') : '<li class="muted small">Nobody to show (already on site, or nobody in this list).</li>';
    $('#list').querySelectorAll('[data-p]').forEach((cb) => {
      cb.onchange = () => { if (cb.checked) selected.add(cb.dataset.p); else selected.delete(cb.dataset.p); status(); };
    });
    el.querySelectorAll('[data-g]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.g === group));
    status();
  }
  function status() {
    const list = visible();
    const allOn = list.length && list.every((p) => selected.has(p.id));
    $('#all').textContent = allOn ? 'Clear all' : 'Select all';
    $('#all').hidden = !list.length;
    const n = selected.size + extras.length;
    $('#count').textContent = `${n} selected`;
    $('#save').textContent = `Save (${n})`;
    const box = $('#approval');
    if (needApproval() && !box.innerHTML) {
      box.innerHTML = `<div class="access access-pending"><p class="access-msg">Approval needed before entry (contractor to approve or person not on the list).</p>
        <label>Approved by<input id="appr" value="${esc(me)}"></label></div>`;
    } else if (!needApproval()) box.innerHTML = '';
  }
  el.querySelectorAll('[data-g]').forEach((b) => { b.onclick = () => { group = b.dataset.g; paint(); }; });
  $('#s').oninput = () => { search = $('#s').value.trim().toLowerCase(); paint(); };
  $('#all').onclick = () => {
    const list = visible();
    const allOn = list.every((p) => selected.has(p.id));
    list.forEach((p) => (allOn ? selected.delete(p.id) : selected.add(p.id)));
    paint();
  };
  $('#addX').onclick = () => {
    const x = { name: '', category: 'visitor' };
    extras.push(x);
    const row = document.createElement('div');
    row.className = 'extra stack-s';
    row.innerHTML = `<div class="row-between"><strong>Not on the list</strong><button type="button" class="link small" data-rm>Remove</button></div>
      <label>Full name<input data-n></label>
      <label>Category<select data-c>${OTHER_CATS.map(([k, l]) => `<option value="${k}" ${k === x.category ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <p class="muted small">This person is not in the directory: supervision will get an alert.</p>`;
    $('#extras').appendChild(row);
    row.querySelector('[data-n]').oninput = (e) => { x.name = e.target.value; };
    row.querySelector('[data-c]').onchange = (e) => { x.category = e.target.value; };
    row.querySelector('[data-rm]').onclick = () => { extras.splice(extras.indexOf(x), 1); row.remove(); status(); };
    row.querySelector('[data-n]').focus();
    status();
  };
  paint();

  el.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault();
    const err = $('#err');
    showErr(err, '');
    const n = selected.size + extras.length;
    if (!n) return showErr(err, 'Select at least one person.');
    if (extras.some((x) => !x.name.trim())) return showErr(err, 'Type the name of the person not on the list.');
    const appr = $('#appr') ? $('#appr').value.trim() : null;
    if (needApproval() && !appr) return showErr(err, 'Enter who approved the entry.');
    const at = A.fromTimeInput($('#time').value || nowTime()).toISOString();
    const rows = chosen().map((p) => ({
      site_id: site.id, person_id: p.id, person_name: p.full_name, person_category: p.category, direction: 'in',
      occurred_at: at, entered_by: me, approved_by: !p.in_directory && p.access_status === 'pending' ? appr : null,
    }));
    extras.forEach((x) => rows.push({
      site_id: site.id, person_id: null, person_name: x.name.trim(), person_category: x.category, direction: 'in',
      occurred_at: at, entered_by: me, approved_by: appr,
    }));
    busy($('#save'), true);
    const { error } = await db.from('presence_events').insert(rows);
    if (error) { busy($('#save'), false); return showErr(err, error.message); }
    close();
    done();
  };
}

function departuresSheet(presence, preselect, done) {
  const selected = new Set(preselect);
  const { el, close } = openModal('Log departures', `<form class="stack" novalidate>
    ${presence.length ? `<div class="row-between"><span class="muted small" id="count"></span><button type="button" class="link small" id="all"></button></div>
      <ul class="checklist">${presence.map((x) => `<li><label class="check person">
        <input type="checkbox" data-k="${esc(x.key)}" ${selected.has(x.key) ? 'checked' : ''}>
        <span><strong>${esc(x.name)}</strong><small>In since ${fmtTime(x.since)} · by ${esc(x.by || '?')}</small></span></label></li>`).join('')}</ul>`
      : '<p class="muted">Nobody is logged in the house.</p>'}
    <label class="time-field">Time<input type="time" id="time" value="${nowTime()}"></label>
    <p id="err" class="error" role="alert" hidden></p>
    <div class="row-end"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary" id="save"></button></div>
  </form>`);
  const $ = (s) => el.querySelector(s);
  const paint = () => {
    if ($('#count')) $('#count').textContent = `${selected.size} selected`;
    if ($('#all')) $('#all').textContent = selected.size === presence.length ? 'Clear all' : 'Select all';
    $('#save').textContent = `Save (${selected.size})`;
  };
  el.querySelectorAll('[data-k]').forEach((cb) => {
    cb.onchange = () => { if (cb.checked) selected.add(cb.dataset.k); else selected.delete(cb.dataset.k); paint(); };
  });
  if ($('#all')) {
    $('#all').onclick = () => {
      const allOn = selected.size === presence.length;
      el.querySelectorAll('[data-k]').forEach((cb) => { cb.checked = !allOn; if (allOn) selected.delete(cb.dataset.k); else selected.add(cb.dataset.k); });
      paint();
    };
  }
  paint();
  el.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault();
    if (!selected.size) return showErr($('#err'), 'Select at least one person.');
    const at = A.fromTimeInput($('#time').value || nowTime()).toISOString();
    const rows = presence.filter((x) => selected.has(x.key)).map((x) => ({
      site_id: site.id, person_id: x.person_id || null, person_name: x.name, person_category: x.category || null,
      direction: 'out', occurred_at: at, entered_by: me,
    }));
    busy($('#save'), true);
    const { error } = await db.from('presence_events').insert(rows);
    if (error) { busy($('#save'), false); return showErr($('#err'), error.message); }
    close();
    done();
  };
}

/* =====================================================================
   2. RÉSERVATIONS CHAUFFEUR
   ===================================================================== */
let driverView = 'upcoming';

async function drivers(main) {
  const q = (main.querySelector('#bq') || {}).value || '';
  if (!main.querySelector('#bq')) main.innerHTML = '<p class="muted">Loading…</p>';
  const from = addDays(todayIso(), -120);
  const { data, error } = await db.from('driver_bookings').select('*').eq('site_id', site.id)
    .gte('service_date', from).order('service_date').order('pickup_time');
  if (error) { main.innerHTML = `<p class="error">${esc(error.message)}</p>`; return; }
  const all = data || [];
  const today = todayIso();
  const weekEnd = addDays(today, 7);
  const matches = (b) => !q || [ref(b), b.passenger, b.invoice_no, b.driver_name, b.destination, b.pickup_place]
    .some((v) => v && String(v).toLowerCase().includes(q.toLowerCase()));
  const active = (b) => b.status === 'requested' || b.status === 'confirmed';
  const upcoming = all.filter((b) => active(b) && b.service_date >= today && matches(b));
  const past = all.filter((b) => (!active(b) || b.service_date < today) && matches(b)).reverse();
  const toReconcile = all.filter((b) => b.status === 'done' && !b.invoice_no && matches(b)).reverse();
  const overdue = all.filter((b) => active(b) && b.service_date < today);

  const card = (b) => `<li><button class="booking ${b.status}" data-b="${b.id}">
      <span class="when">${hhmm(b.pickup_time)}<small>${esc(dayLabel(b.service_date).replace(/ \d{4}$/, ''))}</small></span>
      <span class="what"><strong>${esc(b.passenger)}${b.pax > 1 ? ` +${b.pax - 1}` : ''}</strong>
        <p>${esc(b.pickup_place)} → ${esc(b.destination)}${b.flight_no ? ` · ✈ ${esc(b.flight_no)}` : ''}${b.spain ? ' · Spain' : ''}</p>
        <p>${b.driver_name ? `Driver: ${esc(b.driver_name)}` : 'Driver not confirmed yet'}${b.invoice_no ? ` · Invoice ${esc(b.invoice_no)}` : ''}</p></span>
      <span class="stack-s" style="justify-items:end"><span class="pill ${b.status}">${STATUS_LABEL[b.status]}</span><span class="ref">${ref(b)}</span></span>
    </button></li>`;
  const list = (arr, empty) => (arr.length ? `<ul class="bookings">${arr.map(card).join('')}</ul>` : `<p class="muted">${empty}</p>`);

  let body = '';
  if (driverView === 'upcoming') {
    const t = upcoming.filter((b) => b.service_date === today);
    const w = upcoming.filter((b) => b.service_date > today && b.service_date <= weekEnd);
    const l = upcoming.filter((b) => b.service_date > weekEnd);
    body = `${overdue.length ? `<div class="banner noduty"><p><b>${overdue.length} past booking(s) still open.</b> Mark them as done or cancelled in “Past”.</p></div>` : ''}
      <h2 class="h-section">Today · ${esc(dayLabel(today))}</h2>${list(t, 'No driver booked today.')}
      <h2 class="h-section">Next 7 days</h2>${list(w, 'Nothing booked for the next 7 days.')}
      ${l.length ? `<h2 class="h-section">Later</h2>${list(l, '')}` : ''}`;
  } else if (driverView === 'past') {
    body = list(past, 'No past bookings.');
  } else {
    const hours = toReconcile.length;
    body = `<p class="muted">Done bookings without a Pillars invoice number (${hours}). Open one to enter the invoice details.</p>${list(toReconcile, 'Everything is reconciled.')}`;
  }

  main.innerHTML = `<div class="section-title"><h1 class="h-page">Drivers</h1></div>
    <button class="btn primary big" id="book" style="margin:.8rem 0 1rem">Book a driver</button>
    <div class="segmented" style="margin-bottom:.8rem">${[['upcoming', 'Upcoming'], ['past', 'Past'], ['reconcile', `To reconcile${toReconcile.length ? ` (${toReconcile.length})` : ''}`]]
      .map(([k, l]) => `<button type="button" data-v="${k}" aria-pressed="${k === driverView}">${l}</button>`).join('')}</div>
    <input type="search" id="bq" placeholder="Search: AH-0001, passenger, driver, invoice no." aria-label="Search bookings" value="${esc(q)}" style="margin-bottom:1rem">
    ${body}`;
  main.querySelector('#book').onclick = () => bookingForm(null, () => drivers(main));
  main.querySelectorAll('[data-v]').forEach((b) => { b.onclick = () => { driverView = b.dataset.v; drivers(main); }; });
  main.querySelector('#bq').oninput = () => drivers(main).then(() => { const n = main.querySelector('#bq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); });
  main.querySelectorAll('[data-b]').forEach((b) => { b.onclick = () => bookingDetail(all.find((x) => x.id === b.dataset.b), () => drivers(main)); });
}

function bookingForm(b, done) {
  const v = (k, d = '') => esc(b && b[k] != null ? b[k] : d);
  const { el, close } = openModal(b ? `Edit booking ${ref(b)}` : 'Book a driver', `<form class="stack" novalidate>
    <div class="three-cols">
      <label>Date<input type="date" id="d" value="${v('service_date', addDays(todayIso(), 0))}" required></label>
      <label class="time-field">Pick-up<input type="time" id="t1" value="${esc(hhmm(b && b.pickup_time))}" required></label>
      <label class="time-field">Planned end<input type="time" id="t2" value="${esc(hhmm(b && b.end_time))}"></label>
    </div>
    <div class="two-cols">
      <label>Passenger<input id="pa" value="${v('passenger')}" autocomplete="off" required></label>
      <label>Passenger phone<input id="ph" type="tel" value="${v('passenger_phone')}"></label>
    </div>
    <label>Pick-up place<input id="from" value="${v('pickup_place', 'Admiral House')}" list="places" required></label>
    <label>Destination<input id="to" value="${v('destination')}" list="places" required></label>
    <datalist id="places"><option value="Admiral House"><option value="Gibraltar Airport (GIB)"><option value="Málaga Airport (AGP)"><option value="Marbella"><option value="Sotogrande"></datalist>
    <label>Flight number (if airport)<input id="fl" value="${v('flight_no')}" autocomplete="off" placeholder="e.g. BA490"></label>
    <label class="check"><input type="checkbox" id="es" ${b && b.spain ? 'checked' : ''}>Trip into Spain</label>
    <div class="three-cols">
      <label>Passengers<input type="number" id="pax" min="1" max="20" value="${v('pax', 1)}"></label>
      <label>Luggage<input type="number" id="bags" min="0" max="30" value="${v('bags', 0)}"></label>
      <label>Vehicle<input id="veh" list="vehicles" value="${v('vehicle', 'Any')}"></label>
    </div>
    <datalist id="vehicles">${VEHICLES.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
    <label>Remarks<textarea id="rm" rows="3">${v('remarks')}</textarea></label>
    <p id="err" class="error" role="alert" hidden></p>
    <div class="row-end"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary" id="save">${b ? 'Save changes' : 'Save booking'}</button></div>
  </form>`);
  const $ = (s) => el.querySelector(s);
  el.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault();
    const row = {
      service_date: $('#d').value, pickup_time: $('#t1').value, end_time: $('#t2').value || null,
      passenger: $('#pa').value.trim(), passenger_phone: $('#ph').value.trim() || null,
      pickup_place: $('#from').value.trim(), destination: $('#to').value.trim(),
      flight_no: $('#fl').value.trim().toUpperCase() || null, spain: $('#es').checked,
      pax: Math.max(1, parseInt($('#pax').value, 10) || 1), bags: Math.max(0, parseInt($('#bags').value, 10) || 0),
      vehicle: $('#veh').value.trim() || null, remarks: $('#rm').value.trim() || null,
    };
    if (!row.service_date || !row.pickup_time || !row.passenger || !row.pickup_place || !row.destination) {
      return showErr($('#err'), 'Fill in the date, pick-up time, passenger, pick-up place and destination.');
    }
    if (!b && row.service_date < todayIso()) return showErr($('#err'), 'The date is in the past.');
    busy($('#save'), true);
    const res = b
      ? await db.from('driver_bookings').update({ ...row, status_by: me }).eq('id', b.id).select().single()
      : await db.from('driver_bookings').insert({ ...row, site_id: site.id, requested_by: me }).select().single();
    if (res.error) { busy($('#save'), false); return showErr($('#err'), res.error.message); }
    close();
    done();
    mailSheet(res.data, b ? 'update' : 'request', done);
  };
}

function mailtoFor(b, kind) {
  const subjects = { request: 'New driver booking', update: 'UPDATED driver booking', cancel: 'CANCELLED driver booking' };
  const subject = `${subjects[kind]} ${ref(b)} – ${dayLabel(b.service_date)} ${hhmm(b.pickup_time)} – ${b.passenger}`;
  const lines = kind === 'cancel'
    ? ['Hello Pillars & Co,', '', `Please CANCEL booking ${ref(b)} (${dayLabel(b.service_date)} at ${hhmm(b.pickup_time)}, ${b.passenger}).`,
      b.cancel_reason ? `Reason: ${b.cancel_reason}` : '', '', 'Thank you,', me, 'Admiral House']
    : ['Hello Pillars & Co,', '', kind === 'update' ? `Booking ${ref(b)} has been CHANGED. Updated details:` : 'Please find below a new driver booking for Admiral House.', '',
      `Booking: ${ref(b)}`,
      `Date: ${dayLabel(b.service_date)}`,
      `Pick-up time: ${hhmm(b.pickup_time)}${b.end_time ? `   Planned end: ${hhmm(b.end_time)}` : ''}`,
      `Passenger: ${b.passenger}${b.passenger_phone ? `   Phone: ${b.passenger_phone}` : ''}`,
      `From: ${b.pickup_place}`,
      `To: ${b.destination}`,
      b.flight_no ? `Flight: ${b.flight_no}` : '',
      `Trip into Spain: ${b.spain ? 'YES' : 'No'}`,
      `Passengers: ${b.pax}   Luggage: ${b.bags}`,
      b.vehicle ? `Vehicle: ${b.vehicle}` : '',
      b.remarks ? `Remarks: ${b.remarks}` : '',
      '', `Please confirm by return email with the driver's name, quoting ${ref(b)}.`, '', 'Thank you,', me, 'Admiral House'];
  const body = lines.filter((l, i, arr) => l !== '' || arr[i - 1] !== '').join('\n');
  return `mailto:${BOOKING_MAIL.to}?cc=${encodeURIComponent(BOOKING_MAIL.cc.join(','))}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function mailSheet(b, kind, done) {
  const titles = { request: `Booking ${ref(b)} saved`, update: `Booking ${ref(b)} updated`, cancel: `Booking ${ref(b)} cancelled` };
  const { el, close } = openModal(titles[kind], `<div class="stack">
    <p>Last step: send it to Pillars & Co. Your email app opens with everything filled in — just press <b>Send</b>.</p>
    <p class="muted small">To: ${esc(BOOKING_MAIL.to)} · Copy: ${esc(BOOKING_MAIL.cc.join(', '))}</p>
    <a class="btn primary big mail-btn" id="mail" href="${esc(mailtoFor(b, kind))}">Email Pillars & Co</a>
    <button class="btn" data-close>Later</button></div>`);
  el.querySelector('#mail').addEventListener('click', async () => {
    await db.from('driver_bookings').update({ email_sent_at: new Date().toISOString() }).eq('id', b.id);
    setTimeout(() => { close(); done(); }, 400);
  });
}

function bookingDetail(b, done) {
  const field = (k, l) => (b[k] != null && b[k] !== '' ? `<dt>${l}</dt><dd>${esc(b[k])}</dd>` : '');
  const money = (n) => (n != null ? Number(n).toFixed(2) : '');
  const { el, close } = openModal(`${ref(b)} · ${STATUS_LABEL[b.status]}`, `<div class="stack">
    <dl class="kv">
      <dt>Date</dt><dd>${esc(dayLabel(b.service_date))}</dd>
      <dt>Time</dt><dd>${hhmm(b.pickup_time)}${b.end_time ? ` – ${hhmm(b.end_time)}` : ''}</dd>
      <dt>Passenger</dt><dd>${esc(b.passenger)}${b.passenger_phone ? ` · <a href="tel:${esc(b.passenger_phone.replace(/\s/g, ''))}">${esc(b.passenger_phone)}</a>` : ''}</dd>
      <dt>Route</dt><dd>${esc(b.pickup_place)} → ${esc(b.destination)}</dd>
      ${field('flight_no', 'Flight')}
      <dt>Spain</dt><dd>${b.spain ? 'Yes' : 'No'}</dd>
      <dt>Passengers / bags</dt><dd>${b.pax} / ${b.bags}</dd>
      ${field('vehicle', 'Vehicle')}${field('remarks', 'Remarks')}
      ${field('driver_name', 'Driver')}
      <dt>Requested by</dt><dd>${esc(b.requested_by)} · ${esc(fmtDate(b.created_at))} ${fmtTime(b.created_at)}</dd>
      <dt>Email to Pillars</dt><dd>${b.email_sent_at ? `${esc(fmtDate(b.email_sent_at))} ${fmtTime(b.email_sent_at)}` : '<span class="pill warn">Not sent yet</span>'}</dd>
      ${b.status === 'cancelled' ? `<dt>Cancelled</dt><dd>${esc(b.cancel_reason || '')} (${esc(b.status_by || '')})</dd>` : ''}
      ${b.invoice_no ? `<dt>Invoice</dt><dd>${esc(b.invoice_no)}${b.billed_hours != null ? ` · ${b.billed_hours} h` : ''}${b.spain_allowance != null ? ` · Spain ${money(b.spain_allowance)}` : ''}${b.tolls != null ? ` · Tolls ${money(b.tolls)}` : ''}</dd>` : ''}
    </dl>
    <div id="act" class="stack"></div></div>`);
  const act = el.querySelector('#act');
  const reopen = async () => {
    const { data } = await db.from('driver_bookings').select('*').eq('id', b.id).single();
    close(); done(); if (data) bookingDetail(data, done);
  };
  const update = async (patch, btn) => {
    busy(btn, true);
    const { error } = await db.from('driver_bookings').update({ ...patch, status_by: me }).eq('id', b.id);
    if (error) { busy(btn, false); alert(error.message); return false; }
    return true;
  };

  if (b.status === 'requested' || b.status === 'confirmed') {
    act.innerHTML = `
      ${b.status === 'requested' ? `<div class="stack-s"><label>Driver confirmed by Pillars<input id="drv" list="drivers" placeholder="Driver's name"></label>
        <datalist id="drivers"></datalist><button class="btn primary" id="confirm">Mark as confirmed</button></div>`
        : `<button class="btn primary" id="doneB">Mark as done</button>`}
      <div class="actions-row"><a class="btn" href="${esc(mailtoFor(b, 'request'))}" id="mailAgain">Email Pillars again</a>
        <button class="btn" id="edit">Edit</button><button class="btn danger" id="cancel">Cancel booking</button></div>`;
    if (b.status === 'requested') {
      db.from('people').select('full_name').eq('site_id', site.id).eq('team', 'driver').is('retired_at', null).order('full_name')
        .then(({ data }) => { const dl = act.querySelector('#drivers'); if (dl) dl.innerHTML = (data || []).map((p) => `<option value="${esc(p.full_name)}">`).join(''); });
      act.querySelector('#confirm').onclick = async (ev) => {
        const d = act.querySelector('#drv').value.trim();
        if (!d) { act.querySelector('#drv').focus(); return; }
        if (await update({ status: 'confirmed', driver_name: d, confirmed_at: new Date().toISOString() }, ev.currentTarget)) reopen();
      };
    } else {
      act.querySelector('#doneB').onclick = async (ev) => {
        if (await update({ status: 'done', done_at: new Date().toISOString() }, ev.currentTarget)) reopen();
      };
    }
    act.querySelector('#mailAgain').addEventListener('click', () => db.from('driver_bookings').update({ email_sent_at: new Date().toISOString() }).eq('id', b.id));
    act.querySelector('#edit').onclick = () => { close(); bookingForm(b, done); };
    act.querySelector('#cancel').onclick = () => {
      act.innerHTML = `<label>Reason for cancelling<input id="why" placeholder="e.g. Flight changed"></label>
        <div class="row-end"><button class="btn" id="back">Back</button><button class="btn danger" id="doCancel">Cancel booking</button></div>`;
      act.querySelector('#back').onclick = reopen;
      act.querySelector('#doCancel').onclick = async (ev) => {
        const reason = act.querySelector('#why').value.trim() || null;
        if (await update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancel_reason: reason }, ev.currentTarget)) {
          close(); done(); mailSheet({ ...b, status: 'cancelled', cancel_reason: reason }, 'cancel', done);
        }
      };
    };
  } else if (b.status === 'done') {
    act.innerHTML = `<h3 class="h-small">Pillars invoice (to reconcile)</h3>
      <div class="two-cols"><label>Invoice no.<input id="inv" value="${esc(b.invoice_no || '')}" placeholder="e.g. 1506"></label>
        <label>Hours billed<input id="hrs" type="number" step="0.25" min="0" value="${esc(b.billed_hours ?? '')}"></label></div>
      <div class="two-cols"><label>Spain allowance<input id="spa" type="number" step="0.01" min="0" value="${esc(b.spain_allowance ?? '')}"></label>
        <label>Tolls<input id="tol" type="number" step="0.01" min="0" value="${esc(b.tolls ?? '')}"></label></div>
      <label>Note<input id="inote" value="${esc(b.invoice_note || '')}"></label>
      <button class="btn primary" id="saveInv">Save invoice details</button>`;
    act.querySelector('#saveInv').onclick = async (ev) => {
      const num = (id) => { const x = act.querySelector(id).value; return x === '' ? null : Number(x); };
      if (await update({
        invoice_no: act.querySelector('#inv').value.trim() || null, billed_hours: num('#hrs'),
        spain_allowance: num('#spa'), tolls: num('#tol'), invoice_note: act.querySelector('#inote').value.trim() || null,
      }, ev.currentTarget)) reopen();
    };
  }
}

/* =====================================================================
   3. ANNUAIRE
   ===================================================================== */
async function directory(main) {
  main.innerHTML = '<p class="muted">Loading…</p>';
  let people;
  try { people = await loadPeople(); } catch (err) { main.innerHTML = `<p class="error">${esc(err.message)}</p>`; return; }
  const dir = people.filter((p) => p.in_directory);
  const current = dir.filter((p) => !p.retired_at);
  const former = dir.filter((p) => p.retired_at);
  const photos = current.filter((p) => p.photo_path).map((p) => p.photo_path);
  const urls = photos.length ? await A.signedUrls(photos).catch(() => []) : [];
  const photoOf = Object.fromEntries(photos.map((p, i) => [p, urls[i]]));

  const cardHtml = (p) => {
    const d = docsState(p);
    const img = p.photo_path && photoOf[p.photo_path];
    return `<li><span class="avatar">${img ? `<img src="${esc(img)}" alt="">` : esc(initials(p.full_name))}</span>
      <span class="who"><strong>${esc(p.full_name)}</strong>
        <small>${esc([p.role, p.phone].filter(Boolean).join(' · '))}</small>
        <span class="badges">${p.is_manager ? '<span class="pill ok">Manager</span>' : ''}
          ${p.driver_type ? `<span class="pill">${p.driver_type === 'permanent' ? 'Permanent' : 'Occasional'}</span>` : ''}
          ${d ? `<span class="pill ${d.cls}">${esc(d.text)}</span>` : ''}
          ${p.team === 'security' && !p.photo_path ? '<span class="pill warn">No photo</span>' : ''}</span></span>
      <button class="btn row-btn" data-edit="${p.id}">Edit</button></li>`;
  };
  const section = (tm) => {
    const list = current.filter((p) => p.team === tm);
    return `<div class="section-title"><h2 class="h-section">${esc(TEAMS[tm])}</h2><span class="muted">${list.length}</span></div>
      ${tm === 'house' ? '<p class="muted rule">No ID documents are stored for house staff.</p>' : ''}
      ${tm === 'security' ? '<p class="muted rule">A withdrawn guard can no longer start a shift in the Security Log.</p>' : ''}
      ${list.length ? `<ul class="people">${list.map(cardHtml).join('')}</ul>` : '<p class="muted">Nobody yet.</p>'}`;
  };

  main.innerHTML = `<div class="section-title"><h1 class="h-page">Directory</h1></div>
    <p class="muted">Authorised people only. Contractors and construction workers stay in the Security Log register.</p>
    <button class="btn primary big" id="add" style="margin:.4rem 0 1.2rem">Add a person</button>
    ${section('house')}${section('driver')}${section('security')}
    ${former.length ? `<details class="more"><summary>Removed from the directory (${former.length})</summary>
      <ul class="people">${former.map((p) => `<li><span class="avatar">${esc(initials(p.full_name))}</span>
        <span class="who"><strong>${esc(p.full_name)}</strong><small>${esc(TEAMS[p.team] || '')} · removed ${esc(fmtDate(p.retired_at))}</small></span>
        <button class="btn row-btn" data-edit="${p.id}">Edit</button></li>`).join('')}</ul></details>` : ''}`;
  main.querySelector('#add').onclick = () => personForm(null, () => directory(main));
  main.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => personForm(people.find((p) => p.id === b.dataset.edit), () => directory(main)); });
}

function personForm(p, done) {
  let team = (p && p.team) || 'house';
  const { el, close } = openModal(p ? p.full_name : 'Add a person', `<form class="stack" novalidate>
    <fieldset><legend>Team</legend><div class="segmented">${Object.entries(TEAM_SHORT).map(([k, l]) =>
      `<button type="button" data-team="${k}" aria-pressed="${k === team}">${l}</button>`).join('')}</div></fieldset>
    <label>Full name<input id="n" value="${esc(p ? p.full_name : '')}" autocomplete="off"></label>
    <label>Role<input id="r" value="${esc(p ? p.role || '' : '')}" placeholder="e.g. Housekeeper, Chef, Security driver"></label>
    <label>Phone (optional)<input id="ph" type="tel" value="${esc(p ? p.phone || '' : '')}"></label>
    <div data-only="house"><label class="check"><input type="checkbox" id="mgr" ${p && p.is_manager ? 'checked' : ''}>House manager (logs arrivals, books drivers)</label></div>
    <div data-only="driver"><fieldset><legend>Driver</legend><div class="segmented">
      <button type="button" data-dt="permanent">Permanent</button><button type="button" data-dt="occasional">Occasional</button></div></fieldset></div>
    <div data-only="security" class="stack">
      <div class="row-between" style="align-items:center"><span class="avatar big" id="ph-prev">${esc(initials(p && p.full_name))}</span>
        <label class="btn photo-btn">Take / choose photo<input type="file" accept="image/*" id="photo" hidden></label></div>
      <div class="two-cols"><label>Documents checked on<input type="date" id="dc" value="${esc(p ? p.docs_checked_on || '' : '')}"></label>
        <label>Documents valid until<input type="date" id="dv" value="${esc(p ? p.docs_valid_until || '' : '')}"></label></div>
      <p class="muted small">Record the check only — do not photograph or upload ID documents.</p>
    </div>
    <p id="err" class="error" role="alert" hidden></p>
    <div class="row-between">
      ${p ? (p.retired_at ? '<button type="button" class="btn" id="restore">Put back in the directory</button>'
        : `<button type="button" class="btn danger" id="retire">${team === 'security' ? 'Withdraw guard' : 'Remove'}</button>`) : '<span></span>'}
      <div class="row-end"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary" id="save">Save</button></div>
    </div></form>`);
  const $ = (s) => el.querySelector(s);
  let driverType = (p && p.driver_type) || 'permanent';
  let photoBlob = null;
  const paint = () => {
    el.querySelectorAll('[data-team]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.team === team));
    el.querySelectorAll('[data-only]').forEach((d) => { d.hidden = d.dataset.only !== team; });
    el.querySelectorAll('[data-dt]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.dt === driverType));
  };
  el.querySelectorAll('[data-team]').forEach((b) => { b.onclick = () => { team = b.dataset.team; paint(); }; });
  el.querySelectorAll('[data-dt]').forEach((b) => { b.onclick = () => { driverType = b.dataset.dt; paint(); }; });
  paint();
  if (p && p.photo_path) A.signedUrls([p.photo_path]).then(([u]) => { if (u) $('#ph-prev').innerHTML = `<img src="${esc(u)}" alt="">`; }).catch(() => {});
  $('#photo').onchange = async () => {
    const f = $('#photo').files[0];
    if (!f) return;
    photoBlob = await A.compressImage(f, 800, 0.8);
    $('#ph-prev').innerHTML = `<img src="${URL.createObjectURL(photoBlob)}" alt="">`;
  };
  const setRetired = async (val, btn) => {
    busy(btn, true);
    const { error } = await db.from('people').update({ retired_at: val }).eq('id', p.id);
    if (error) { busy(btn, false); return showErr($('#err'), error.message); }
    close(); done();
  };
  if ($('#retire')) $('#retire').onclick = (ev) => setRetired(new Date().toISOString(), ev.currentTarget);
  if ($('#restore')) $('#restore').onclick = (ev) => setRetired(null, ev.currentTarget);

  el.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault();
    const name = $('#n').value.trim();
    if (!name) return showErr($('#err'), 'Type the full name.');
    busy($('#save'), true);
    try {
      let photoPath = p ? p.photo_path : null;
      if (photoBlob && team === 'security') {
        photoPath = `directory/${A.uuid()}.jpg`;
        const up = await db.storage.from('photos').upload(photoPath, photoBlob, { contentType: 'image/jpeg' });
        if (up.error) throw new Error('The photo could not be uploaded. Check the connection and try again.');
      }
      const row = {
        full_name: name, role: $('#r').value.trim() || null, phone: $('#ph').value.trim() || null,
        team, in_directory: true,
        is_manager: team === 'house' && $('#mgr').checked,
        driver_type: team === 'driver' ? driverType : null,
        company: team === 'driver' ? 'Pillars & Co' : team === 'security' ? 'JTS' : null,
        photo_path: team === 'security' ? photoPath : null,
        docs_checked_on: team === 'security' ? ($('#dc').value || null) : null,
        docs_valid_until: team === 'security' ? ($('#dv').value || null) : null,
      };
      const res = p
        ? await db.from('people').update(row).eq('id', p.id)
        : await db.from('people').insert({ ...row, site_id: site.id, category: 'staff', access_status: 'authorised' });
      if (res.error) throw res.error;
      close(); done();
    } catch (err) {
      busy($('#save'), false);
      showErr($('#err'), err.message);
    }
  };
}

/* =====================================================================
   4. HISTORIQUE
   ===================================================================== */
let histDay = null;
async function history(main) {
  histDay = histDay || todayIso();
  main.innerHTML = `<div class="section-title"><h1 class="h-page">History</h1></div>
    <p class="muted">Every arrival and departure, by the guards and the house managers.</p>
    <div class="filters" style="display:flex;gap:.8rem;flex-wrap:wrap;align-items:flex-end;margin-bottom:1rem">
      <label>Day<input type="date" id="day" value="${histDay}"></label>
      <label style="flex:1;min-width:180px">Name<input type="search" id="who" placeholder="Search a name"></label>
    </div><div id="hl"><p class="muted">Loading…</p></div>`;
  const load = async () => {
    histDay = main.querySelector('#day').value || todayIso();
    const from = new Date(`${histDay}T00:00:00`);
    const to = new Date(from); to.setDate(to.getDate() + 1);
    let rows;
    try { rows = await loadFeed(from.toISOString(), to.toISOString()); } catch (err) { main.querySelector('#hl').innerHTML = `<p class="error">${esc(err.message)}</p>`; return; }
    const q = main.querySelector('#who').value.trim().toLowerCase();
    rows = rows.filter((r) => !q || (r.person_name || '').toLowerCase().includes(q)).reverse();
    const ins = rows.filter((r) => r.type === 'arrival').length;
    main.querySelector('#hl').innerHTML = rows.length ? `<p class="muted small">${rows.length} movements · ${ins} in · ${rows.length - ins} out</p>
      <ul class="hist">${rows.map((r) => `<li><time>${fmtTime(r.occurred_at)}</time>
        <span class="pill ${r.type === 'arrival' ? 'in' : 'out'}">${r.type === 'arrival' ? 'In' : 'Out'}</span>
        <span><strong>${esc(r.person_name)}</strong><small>by ${esc(r.entered_by || '?')} (${r.source === 'guard' ? 'guard' : 'house'})${
          new Date(r.created_at) - new Date(r.occurred_at) > 10 * 60000 ? ` · entered at ${fmtTime(r.created_at)}` : ''}</small></span></li>`).join('')}</ul>`
      : '<p class="muted">No movement logged on this day.</p>';
  };
  main.querySelector('#day').onchange = load;
  main.querySelector('#who').oninput = load;
  load();
}

/* ---------- Lancement ---------- */
(async () => {
  if (!db) {
    $root.innerHTML = '<div class="login"><div class="login-card"><h1 class="h-card">Configuration missing</h1><p class="muted">Fill in config.js.</p></div></div>';
    return;
  }
  const { data } = await db.from('sites').select('*').eq('active', true).order('name');
  site = (data || []).find((s) => s.name === SITE_NAME) || (data || [])[0];
  if (!site) { $root.innerHTML = '<p class="error" style="padding:1rem">No site found.</p>'; return; }
  go();
})();
})();
