// The iPad app: storage on this device, screens, and forms. Collection logic lives in core.js.
'use strict';
const C = Core;
const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const each = (a, f) => a.map(f).join('');
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isApple = /iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const device = /iPhone/.test(navigator.userAgent) ? 'iPhone' : isApple ? 'iPad' : 'web app';

let S = null;                 // the collection
let prefs = { sort: 'longest', mode: 'list', period: 'year', currency: 'USD', changedAt: null, backedUpAt: null };
const ui = { filter: 'all', band: null, search: '', withEmpty: false, smokeOrder: 'new', scroll: new Map(), depth: 0, picking: false, picked: new Set() };

// MARK: Storage (IndexedDB)

let dbPromise;
function db() {
  return dbPromise ||= new Promise((ok, no) => {
    const r = indexedDB.open('cigar-humidor', 1);
    r.onupgradeneeded = () => { for (const s of ['kv', 'photos', 'copies']) r.result.createObjectStore(s); };
    r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); };
    r.onerror = () => no(r.error);
  });
}
/** Runs f on the named stores in one transaction; resolves once it is safely stored. */
async function tx(stores, mode, f) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(stores, mode);
    const req = f(...stores.map(s => t.objectStore(s)));
    t.oncomplete = () => ok(req && req.result);
    t.onerror = t.onabort = () => no(t.error || new Error('Storage was interrupted'));
  });
}
const get = (store, key) => tx([store], 'readonly', s => s.get(key));
const keys = store => tx([store], 'readonly', s => s.getAllKeys());
const channel = 'BroadcastChannel' in self ? new BroadcastChannel('cigar-humidor') : null;
if (channel) channel.onmessage = async () => { if (!$('dialog[open]')) { S = C.readFile(await get('kv', 'data')); render(); } };

async function save() {
  prefs.changedAt = C.iso(new Date());
  try {
    await tx(['kv'], 'readwrite', s => { s.put(S, 'data'); s.put(prefs, 'prefs'); });
    channel?.postMessage('changed');
  } catch (e) { tell('Your last change could not be saved', `${e.message || e}. Free up some space on this ${device}, then make the change again.`); }
}
const savePrefs = () => tx(['kv'], 'readwrite', s => s.put(prefs, 'prefs')).catch(() => {});

const copyName = (d, why) => `${C.dayKey(d)} ${new Date(d).toTimeString().slice(0, 8)} · ${why}`;
/** Keeps a copy of the collection on this device (the newest 10 are kept). */
async function keepCopy(why) {
  await tx(['copies'], 'readwrite', s => s.put(S, copyName(new Date(), why)));
  const old = (await keys('copies')).sort().slice(0, -10);
  if (old.length) await tx(['copies'], 'readwrite', s => { old.forEach(k => s.delete(k)); });
}

// Photos are stored once, as the bytes of a JPEG (Safari can refuse to store file objects), and shown through temporary links.
const photoURLs = new Map();
const getPhoto = async name => { const b = await get('photos', name); return b ? new Blob([b], { type: 'image/jpeg' }) : null; };
async function photoURL(name) {
  if (!photoURLs.has(name)) { const b = await getPhoto(name); photoURLs.set(name, b ? URL.createObjectURL(b) : null); }
  return photoURLs.get(name);
}
function fillPhotos(el) {
  for (const box of el.querySelectorAll('[data-photo]')) photoURL(box.dataset.photo).then(u => { if (u) box.innerHTML = `<img src="${u}" alt="">`; }).catch(() => {});
}
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement('canvas');
    cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
    return await new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(new Error('Photo could not be read')), 'image/jpeg', .85));
  } finally { URL.revokeObjectURL(url); }
}
/** Deletes photos that neither the collection nor a kept copy uses any more. */
async function tidyPhotos() {
  const used = new Set(S.cigars.flatMap(c => c.photos));
  for (const k of await keys('copies')) for (const c of (await get('copies', k)).cigars || []) (c.photos || []).forEach(p => used.add(p));
  const gone = (await keys('photos')).filter(p => !used.has(p));
  if (gone.length) await tx(['photos'], 'readwrite', s => { gone.forEach(p => s.delete(p)); });
}

// MARK: Changes, undo and messages

let toastTimer;
function toast(text, undo) {
  $('#toast').innerHTML = `<span>${esc(text)}</span>${undo ? '<button data-act="undo">Undo</button>' : ''}`;
  toast.undo = undo;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').innerHTML = ''; toast.undo = null; }, 8000);
}
function change(f) { f(); save(); render(); }
function undoable(message, f) {
  const before = structuredClone(S);
  f(); save(); render(); toast(message, before);
}

// MARK: Small pieces

const ICONS = {
  box: 'M3 8h18v12H3zM3 8l2-4h14l2 4M12 12v3', stack: 'M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5', chart: 'M4 20V10M10 20V4M16 20v-8M21 20H3', star: 'M12 3l2.7 5.7 6.3.8-4.6 4.3 1.2 6.2L12 17l-5.6 3 1.2-6.2L3 9.5l6.3-.8z',
  bag: 'M4 8h16v12H4zM9 8V5h6v3', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', plus: 'M12 5v14M5 12h14', flame: 'M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-2 1-3 2-4 0 2 1 3 2 3 1-3-1-6 2-10z',
  review: 'M4 5h16v11h-8l-4 4v-4H4zM8 9h8M8 12.5h5',
  gear: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 5v4M18 5v4M14 5h4v4h-4zM6 15h4v4H6z', more: 'M5 12h.01M12 12h.01M19 12h.01', back: 'M15 5l-7 7 7 7', menu: 'M4 6h16M4 12h16M4 18h16', pen: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', photo: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 4M15 9h.01',
};
const icon = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"${n === 'more' ? ' style="stroke-width:3.4"' : ''}><path d="${ICONS[n]}"/></svg>`;
const iconBtn = (n, label, act, data = '') => `<button class="icon" data-act="${act}" ${data} aria-label="${esc(label)}" title="${esc(label)}">${icon(n)}</button>`;
const btn = (label, act, cls = '', data = '') => `<button class="btn ${cls}" data-act="${act}" ${data}>${esc(label)}</button>`;
const pill = (t, cls = '') => `<span class="pill ${cls}">${esc(t)}</span>`;
const money = v => v.toLocaleString(undefined, { style: 'currency', currency: prefs.currency });
const tier = n => n >= 95 ? 's95' : n >= 90 ? 's90' : n >= 85 ? 's85' : n >= 80 ? 's80' : 's0';
const score = n => n == null ? '<span class="score none" aria-label="Not rated yet">—</span>' : `<span class="score num ${tier(n)}" aria-label="Rating ${n} of 100">${n}</span>`;
const readyPills = e => (e.ready ? pill(`${e.ready} ready`, 'ready') + ' ' : '') + (e.resting ? pill(`${e.resting} resting`, 'rest') : '');
const favBtn = (c, cls = 'icon') => `<button class="${cls} fav" data-act="favorite" data-id="${c.id}" aria-label="${c.favorite ? 'Remove from favorites' : 'Add to favorites'}" aria-pressed="${c.favorite}">${c.favorite ? '★' : '☆'}</button>`;
const thumb = p => `<span class="thumb" ${p ? `data-photo="${esc(p)}"` : ''}>${icon('photo')}</span>`;
const tile = (v, label, sub) => `<div class="card"><b class="num">${esc(v)}</b><span class="dim small">${esc(label)}${sub ? `<br>${esc(sub)}` : ''}</span></div>`;
const seg = (opts, val, act) => `<div class="seg">${each(opts, ([v, t]) => `<button data-act="${act}" data-v="${esc(v)}" aria-pressed="${v === val}">${esc(t)}</button>`)}</div>`;
const chips = (opts, val, act) => `<div class="row wrap tight">${each(opts, ([v, t]) => `<button class="chip" data-act="${act}" data-v="${esc(v)}" aria-pressed="${Array.isArray(val) ? val.includes(v) : v === val}">${esc(t)}</button>`)}</div>`;
const sticks = n => C.plural(n, 'stick');
const join = (...a) => a.filter(Boolean).join(' · ');

// MARK: Navigation. The address after # is the screen, so swiping back works.

const route = () => location.hash.slice(2).split('/').map(decodeURIComponent);
const link = (...p) => '#/' + p.map(encodeURIComponent).join('/');
let shown = '';
addEventListener('hashchange', () => {
  ui.scroll.set(shown, $('#view').scrollTop);
  const [a, b] = route(), [x, y] = shown.slice(2).split('/');
  if (['inventory', 'all', 'h'].includes(a) && ui.home !== location.hash) { ui.home = location.hash; ui.filter = 'all'; ui.band = null; ui.search = ''; ui.withEmpty = false; }
  document.body.classList.remove('side');
  stopPicking();
  render();
  $('#view').scrollTop = ui.scroll.get(location.hash) || 0;
  if (a !== x || b !== y) $('#view').focus({ preventScroll: true });
});
const goHome = () => { location.hash = ui.home || '#/inventory'; };

const SCREENS = {
  inventory: () => collection('inventory', 'Inventory'), all: () => collection('all', 'All Cigars'),
  h: id => id && !S.humidors.some(h => h.id === id) ? missing() : collection('h:' + (id || ''), C.humidorName(S, id)),
  brand: brandPage, c: cigarPage, log: smokeLog, review: reviewPage, trash: trashPage, settings: settingsPage,
};
const missing = () => ({ title: 'Not found', html: '<p class="empty">This is no longer in your collection.</p>', sub: true });

function render() {
  if (!S) return;
  if (!SCREENS[route()[0]]) { history.replaceState(null, '', '#/inventory'); ui.home = '#/inventory'; }
  shown = location.hash;
  document.body.classList.toggle('picking', ui.picking);
  const [name, ...args] = route(), page = SCREENS[name](...args), view = $('#view'), top = view.scrollTop;
  document.title = `${page.title} · Cigar Humidor`;
  $('#bar').innerHTML = `${page.sub ? iconBtn('back', 'Back', 'back') : `<button class="icon" id="menuBtn" data-act="openSide" aria-label="Show sidebar">${icon('menu')}</button>`}
    <h2 class="clip">${esc(page.title)}</h2>${page.tools || ''}${iconBtn('plus', 'Add cigars', 'addCigars')}${iconBtn('flame', 'Log a smoke', 'smokeNow')}${iconBtn('review', 'Review a cigar', 'reviewNow')}`;
  view.innerHTML = page.html;
  view.scrollTop = top;
  page.after?.();
  fillPhotos(view);
  renderSide();
}
function renderSide() {
  const at = location.hash, a = (href, ic, label, n) => `<a href="${href}" ${at === href ? 'aria-current="page"' : ''}>${icon(ic)}<span class="grow clip">${esc(label)}</span>${n ? `<span class="dim small num">${n}</span>` : ''}</a>`;
  const travel = C.sticksIn(S, 'h:'), review = C.toReview(S).length;
  $('#side').innerHTML = `<h2>Collection</h2>${a('#/inventory', 'box', 'Inventory', C.sticksIn(S, 'inventory'))}${a('#/all', 'stack', 'All Cigars', C.active(S).length)}
    <h2>Smoking</h2>${a('#/log', 'chart', 'Smoke Log')}${a('#/review', 'review', 'To Review', review)}
    <h2>Humidors</h2>${each(S.humidors, h => a(link('h', h.id), 'box', h.name, C.sticksIn(S, 'h:' + h.id)))}${travel ? a('#/h/', 'bag', C.UNASSIGNED, travel) : ''}
    <button data-act="newHumidor">${icon('plus')}New Humidor</button>
    <h2>App</h2>${a('#/trash', 'trash', 'Trash', C.trashed(S).length)}${a('#/settings', 'gear', 'Backup & Settings', backupDue() ? '!' : '')}`;
}
const backupDue = () => C.active(S).length > 0 && prefs.changedAt && (!prefs.backedUpAt || (prefs.changedAt > prefs.backedUpAt && C.daysBetween(prefs.backedUpAt, new Date()) >= 7));

// MARK: Collection

const FILTERS = [['all', 'All'], ['favorites', '★ Favorites'], ['ready', 'Ready to smoke'], ['resting', 'Resting'], ['multi', '2+ lots']];
const SORTS = [['longest', 'Longest in humidor'], ['name', 'Name'], ['recent', 'Recently added'], ['rating', 'Rating'], ['quantity', 'Quantity']];

function collection(scope, title) {
  const now = new Date(), base = C.entries(S, scope, ui.withEmpty, now), next = C.nextUp(base, now), humidor = C.scopeHumidor(scope);
  const counts = Object.fromEntries(C.BANDS.map(([b]) => [b, base.filter(e => e.qty && e.band === b).length]));
  const notes = humidor && S.humidors.find(h => h.id === humidor).notes;
  const html = `<div class="stack">${banners()}
    ${notes ? `<p class="dim">${esc(notes)}</p>` : ''}
    <div class="tiles">${tile(C.sum(base, e => e.qty), 'Sticks')}${tile(base.filter(e => e.qty).length, 'Cigars')}${tile(C.sum(base, e => e.ready), 'Ready')}${tile(base.filter(e => e.c.favorite).length, 'Favorites')}</div>
    ${next ? `<p class="card"><span class="dim">Next up:</span> <a class="strong" href="${link('c', next.c.id)}">${esc(C.displayName(next.c))}</a> <span class="dim">${sticks(next.l.quantity)} ready ${C.shortDate(C.readyDate(next.l))} (${C.restLeft(next.l) ? C.plural(C.restLeft(next.l), 'day') : 'today'})</span></p>` : ''}
    <div class="bands" role="group" aria-label="Filter by age of oldest lot">${each(C.BANDS, ([b, t, sub]) => `<button class="${b}" data-act="band" data-v="${b}" aria-pressed="${ui.band === b}"><span class="strong small">${t}</span><br><span class="dim small">${C.plural(counts[b], 'cigar')} · ${sub}</span></button>`)}</div>
    <input type="search" id="search" placeholder="Search brand, line, wrapper, seller…" aria-label="Search" autocomplete="off" autocorrect="off" value="${esc(ui.search)}">
    <div class="row wrap">${chips(FILTERS, ui.filter, 'filter')}<span class="grow"></span><button class="chip" data-act="pickMode" aria-pressed="${ui.picking}">Select</button>
      ${humidor !== undefined ? `<label class="row tight"><input type="checkbox" id="withEmpty" ${ui.withEmpty ? 'checked' : ''}>Show smoked-out</label>` : ''}
      <select id="sort" aria-label="Sort" style="width:auto">${each(SORTS, ([v, t]) => `<option value="${v}" ${v === prefs.sort ? 'selected' : ''}>${t}</option>`)}</select>
      ${seg([['list', 'List'], ['brands', 'Brands']], prefs.mode, 'mode')}</div>
    <div id="results"></div></div>`;
  const results = () => {
    const items = C.query(S, base, { filter: ui.filter, band: ui.band, search: ui.search, sort: prefs.sort, scope }), r = C.averageRatings(S);
    Object.assign(collection, { items, scope });
    $('#results').innerHTML = (!items.length ? `<p class="empty">${ui.search ? 'No cigars match that search.' : 'Nothing here. Try another filter, or add cigars with +.'}</p>`
      : `<div class="stack tight">${prefs.mode === 'brands' && !ui.picking ? brandCards(items, scope) : each(items, e => cigarRow(e, scope, r))}
        <p class="row dim small"><span class="grow">${sticks(C.sum(items, e => e.qty))} · ${C.plural(items.length, 'cigar')}</span>Value ${money(C.sum(items, e => e.value))}</p></div>`) + (ui.picking ? pickBar() : '');
    fillPhotos($('#results'));
  };
  collection.results = results;
  return { title, html, after: results, tools: humidor ? iconBtn('more', 'Humidor options', 'humidorMenu', `data-id="${humidor}"`) : '' };
}
function banners() {
  if (!C.active(S).length && !S.smokes.length) return `<div class="note stack"><h2>Bring your collection over from the Mac</h2>
    <p>On the Mac, choose File, then Save Backup for iPad, and save it to iCloud Drive. Then open that file here.</p>
    ${isApple && !standalone ? `<p class="strong">First add this app to your Home Screen: tap Share, then Add to Home Screen, and open it from there. A collection opened in Safari doesn't carry over to the Home Screen app.</p>` : ''}
    <div class="row wrap"><label class="btn main filebtn">Open a Backup File<input type="file" id="restoreFile" accept=".json,application/json"></label>${btn('Add Cigars by Hand', 'addCigars')}</div></div>`;
  if (isApple && !standalone) return `<p class="note"><b>You're using this in Safari.</b> Use the Home Screen icon instead: its collection is separate from this one, and Safari can erase sites you don't visit.</p>`;
  return backupDue() ? `<p class="note row wrap"><span class="grow">${prefs.backedUpAt ? `Your last backup was ${C.shortDate(prefs.backedUpAt)}, and you've made changes since.` : "This collection hasn't been backed up from here yet."}</span>${btn('Back Up', 'backup')}</p>` : '';
}
function places(e) {
  const m = new Map(), order = new Map(S.humidors.map((h, i) => [h.id, i]));
  for (const l of e.stock) m.set(l.humidorID, (m.get(l.humidorID) || 0) + l.quantity);
  return [...m].sort((a, b) => (order.get(a[0]) ?? 1e9) - (order.get(b[0]) ?? 1e9)).map(([h, n], _, all) => C.humidorName(S, h) + (all.length > 1 ? ` ×${n}` : '')).join(' · ');
}
const cigarRow = (e, scope, r) => ui.picking ? `<button class="item pickable ${e.band}" data-act="pickRow" data-id="${e.c.id}" aria-pressed="${ui.picked.has(e.c.id)}"><span class="check"></span>${rowBody(e, scope, r)}</button>`
  : `<div class="item ${e.band}"><a href="${link('c', e.c.id)}">${rowBody(e, scope, r)}</a>${favBtn(e.c)}
    ${iconBtn('more', `Options for ${C.displayName(e.c)}`, 'cigarMenu', `data-id="${e.c.id}"`)}</div>`;
const rowBody = (e, scope, r) => `${thumb(e.c.photos[0])}<span class="grow">
    <span class="strong clip" style="display:block">${esc(C.displayName(e.c))}</span>
    <span class="dim small clip" style="display:block">${esc(join(C.sizeText(e.c), `aged ${C.shortAge(e.oldest)}`, e.stock.length > 1 && `${e.stock.length} lots`))}</span>
    ${!scope.startsWith('h:') && e.stock.length ? `<span class="dim small clip" style="display:block">${esc(places(e))}</span>` : ''}</span>
    <span class="ready-pills">${readyPills(e)}</span><span class="num" aria-label="${sticks(e.qty)} in stock">×${e.qty}</span>${score(r.get(e.c.id))}`;

// Selecting several cigars. The selection is kept while searching or filtering, and dropped when leaving the list.
const picks = () => C.active(S).filter(c => ui.picked.has(c.id));
const stopPicking = () => { ui.picking = false; ui.picked.clear(); };
function pickBar() {
  const cs = picks(), n = C.sum(cs, c => C.sum(C.takeable(c, collection.scope), l => l.quantity)), all = collection.items.length && collection.items.every(e => ui.picked.has(e.c.id));
  const b = (label, act, on, v = '') => `<button class="btn" data-act="${act}" data-v="${v}" ${on ? '' : 'disabled'}>${label}</button>`;
  return `<div id="pickbar" class="row wrap"><b class="grow num" role="status">${cs.length ? `${cs.length} selected<span class="extra"> · ${sticks(n)}</span>` : 'Tap the cigars you want'}</b>${btn(all ? 'Select None' : 'Select All', 'pickAll', 'plain')}
    ${b('Smoke', 'batch', n, 'smoke')}${b('Move', 'batch', n, 'move')}${b('Take Out', 'batch', n, 'takeOut')}${b(cs.length && cs.every(c => c.favorite) ? 'Unfavorite' : 'Favorite', 'pickFavorite', cs.length)}${btn('Done', 'pickMode', 'plain')}</div>`;
}
/** Shows a changed selection without redrawing the list, so the scroll position and VoiceOver stay put. */
function showPicks() {
  for (const el of document.querySelectorAll('[data-act=pickRow]')) el.setAttribute('aria-pressed', ui.picked.has(el.dataset.id));
  $('#pickbar').outerHTML = pickBar();
}
const readyBar = e => `<span class="bar" ${e.qty ? '' : 'style="background:var(--line)"'}><i style="width:${e.qty ? e.ready / e.qty * 100 : 0}%"></i></span>`;
function brandCards(items, scope) {
  const m = new Map();
  for (const e of items) { const k = C.brandKey(e.c); m.has(k) ? m.get(k).push(e) : m.set(k, [e]); }
  const g = [...m].map(([brand, es]) => ({ brand, es, qty: C.sum(es, e => e.qty), ready: C.sum(es, e => e.ready), resting: C.sum(es, e => e.resting), oldest: Math.max(...es.map(e => e.oldest)) }));
  g.sort(prefs.sort === 'name' ? (a, b) => C.ci(a.brand, b.brand) : prefs.sort === 'quantity' ? (a, b) => b.qty - a.qty : (a, b) => b.oldest - a.oldest);
  return `<div class="grid">${each(g, b => `<a class="${C.band(b.oldest)}" href="${link('brand', scope, b.brand)}"><h3>${esc(b.brand)}</h3><span class="dim small">${C.plural(b.es.length, 'cigar')} · ${sticks(b.qty)} · aged ${C.shortAge(b.oldest)}</span><span>${readyPills(b)}</span>${readyBar(b)}</a>`)}</div>`;
}
function brandPage(scope, brand) {
  const es = C.entries(S, scope, false).filter(e => C.brandKey(e.c) === brand).sort((a, b) => b.oldest - a.oldest), r = C.averageRatings(S);
  const part = (t, list) => list.length ? `<section class="stack tight"><h2>${t} <span class="dim small">${C.plural(list.length, 'cigar')} · ${sticks(C.sum(list, e => e.qty))}</span></h2><div class="grid wide">${each(list, e => card(e, r))}</div></section>` : '';
  return { title: brand, sub: true, html: `<div class="stack"><div><h1>${esc(brand)}</h1><p class="dim">${C.plural(es.length, 'cigar')} · ${sticks(C.sum(es, e => e.qty))}</p></div>
    ${part('Ready to smoke', es.filter(e => e.ready))}${part('Resting', es.filter(e => !e.ready && e.resting))}${part('Smoked out', es.filter(e => !e.qty))}</div>` };
}
const card = (e, r) => `<div class="${e.band}"><div class="row" style="align-items:start;gap:4px"><a class="row grow" style="color:inherit;text-decoration:none;align-items:start" href="${link('c', e.c.id)}">${thumb(e.c.photos[0])}<span class="grow"><b>${esc(C.title(e.c))}</b><br><span class="dim small">${esc(join(C.sizeText(e.c), e.c.wrapper))}</span></span></a>${favBtn(e.c)}</div>
    <span>${readyPills(e)} ${pill(`Aged ${C.shortAge(e.oldest)}`)} ${r.has(e.c.id) ? pill(`★ ${r.get(e.c.id)}`) : ''}</span>
    ${each([...e.lots].sort((a, b) => Date.parse(a.dateReceived) - Date.parse(b.dateReceived)), l => `<span class="row small"><span class="grow clip">${C.shortDate(l.dateReceived)} <span class="dim">${esc(join(`${l.quantity} of ${l.originalQuantity}`, l.seller, l.pricePaid > 0 && money(l.pricePaid)))}</span></span>${lotState(l, true)}</span>`)}
    <span class="row" style="margin-top:auto"><b class="grow">${sticks(e.qty)}</b>${smokeBtns(e.c)}</span></div>`;
/** Smoke only takes one out and logs it. Review also rates it. */
const smokeBtns = c => `<button class="btn main" data-act="smokeOne" data-id="${c.id}" ${C.quantity(c) ? '' : 'disabled'}>Smoke</button><button class="btn" data-act="reviewOne" data-id="${c.id}" ${C.canReview(S, c) ? '' : 'disabled'}>Review</button>`;
const lotState = (l, short) => !l.quantity ? pill('Empty') : C.isReady(l) ? pill('Ready', 'ready') : pill(short ? `${C.restLeft(l)}d left` : `Resting · ${C.plural(C.restLeft(l), 'day')} left`, 'rest');

// MARK: Cigar page

function cigarPage(id) {
  const c = C.cigar(S, id);
  if (!c) return missing();
  const smokes = C.smokesOf(S, id), rating = C.average(S, id, s => s.rating), felt = C.average(S, id, s => s.strength), cx = C.average(S, id, s => s.scores.Complexity), q = C.quantity(c), e = C.entry(c, 'all');
  const feltText = felt && `felt ${C.STRENGTHS[felt.value]}` + (felt.count === 1 ? ' (1 smoke)' : ` on average (${felt.count} smokes)`);
  const fact = (k, v) => v ? `<dt>${k}</dt><dd>${v}</dd>` : '', dash = v => esc(v || '—');
  const priced = c.lots.filter(l => l.pricePaid > 0).sort((a, b) => Date.parse(b.dateReceived) - Date.parse(a.dateReceived)), prices = priced.map(l => l.pricePaid);
  const search = 'https://www.google.com/search?q=' + encodeURIComponent([c.brand, c.name, c.vitola, 'cigar wrapper binder filler'].filter(Boolean).join(' '));
  const lots = [...c.lots].sort((a, b) => !a.quantity - !b.quantity || Date.parse(a.dateReceived) - Date.parse(b.dateReceived));
  const data = `data-id="${id}"`;
  return { title: C.displayName(c), sub: true,
    tools: c.deletedAt ? '' : `${iconBtn('pen', 'Edit', 'editCigar', data)}${iconBtn('more', 'More', 'cigarMenu', data)}`,
    html: `<div class="stack page">
    ${c.deletedAt ? `<div class="note row wrap"><span class="grow">In Trash since ${C.shortDate(c.deletedAt)}</span>${btn('Restore', 'restoreCigar', 'main', data)}${btn('Delete Permanently', 'eraseCigar', 'red', data)}</div>` : ''}
    <div class="row" style="align-items:start"><div class="grow stack tight"><p class="dim small strong">${esc(c.brand)}</p>
      <h1>${esc(C.title(c))} ${favBtn(c, '')}</h1>
      <p class="dim">${esc(join(C.sizeText(c), c.strength))}</p><p>${readyPills(e)} ${pill(`${q} in stock`)} ${smokes.length ? pill(`${smokes.length} smoked`) : ''}</p>${c.deletedAt ? '' : `<div class="row wrap" style="margin-top:8px">${smokeBtns(c)}</div>`}</div>
      ${rating ? `<div style="text-align:center"><span class="score num ${tier(rating.value)}" style="font-size:2rem;padding:6px 14px">${rating.value}</span><br><span class="dim small">${rating.count === 1 ? '1 rating' : `avg of ${rating.count}`}</span></div>` : ''}</div>
    <div class="photos">${each(c.photos, p => `<button data-act="openPhoto" ${data} data-v="${esc(p)}" aria-label="Open photo">${thumb(p)}</button>`)}<label class="thumb add filebtn">${icon('photo')}Add photos<input type="file" id="photoFiles" ${data} accept="image/*" multiple></label></div>
    <section class="stack tight"><h2>Lots <span class="dim small">each purchase keeps its own humidor, dates and rest</span></h2>${each(lots, l => lotCard(c, l))}${btn('Add a Lot', 'addLot', 'plain', data)}</section>
    <section class="stack tight"><h2>Details</h2><dl class="facts">${fact('Wrapper', dash(c.wrapper))}${fact('Binder', dash(c.binder))}${fact('Filler', dash(c.filler))}${fact('Origin', dash(c.origin))}${fact('Factory', esc(c.factory))}
      ${fact('Strength', dash(join(c.strength && `${c.strength} (listed)`, c.strength ? feltText : feltText && feltText[0].toUpperCase() + feltText.slice(1))))}${cx ? fact('Flavor complexity', `${score(cx.value)} <span class="dim small">${cx.count === 1 ? '1 smoke' : `avg of ${cx.count} smokes`}</span>`) : ''}
      ${fact('Smoke time', esc(c.smokeTime))}${fact('Magazine rating', esc(c.magazineRating))}</dl><p><a href="${esc(search)}" target="_blank" rel="noopener noreferrer">Look up this blend online</a> <span class="dim small">(needs internet)</span></p></section>
    ${c.notes ? `<section class="stack tight"><h2>Notes</h2><pre class="notes">${esc(c.notes)}</pre></section>` : ''}
    <section class="stack tight"><h2>Smokes ${smokes.length ? `<span class="dim small">${smokes.length} logged</span>` : ''}</h2>${smokes.length ? each(smokes, s => smokeRow(s)) : '<p class="dim">Not smoked yet. Tap Smoke when you light one up, or Review to rate it too.</p>'}</section>
    ${priced.length ? `<section class="stack tight"><h2>Price history</h2><table class="num">${each(priced, l => `<tr><td class="dim">${C.shortDate(l.dateReceived)}<td>${dash(l.seller)}<td class="dim">×${l.originalQuantity}<td class="strong">${money(l.pricePaid)}</tr>`)}</table>${priced.length > 1 ? `<p class="dim small">Range ${money(Math.min(...prices))} to ${money(Math.max(...prices))} per stick</p>` : ''}</section>` : ''}
    ${c.history.length ? `<details><summary class="strong">Activity (${C.plural(c.history.length, 'event')})</summary><table class="num small">${each([...c.history].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)), h => `<tr><td class="dim">${C.shortDate(h.date)}<td>${esc(h.type)}<td>${h.quantity > 0 ? '+' : ''}${h.quantity}<td>${h.price > 0 ? money(h.price) : ''}<td class="dim">${esc(h.humidor)}</tr>`)}</table></details>` : ''}</div>` };
}
function lotCard(c, l) {
  const f = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`, or = v => v > 0 ? money(v) : '—';
  return `<div class="lot ${C.band(C.agingDays(l))}"><div class="row"><b class="grow">${esc(C.humidorName(S, l.humidorID))} <span class="dim small num">${l.quantity} of ${l.originalQuantity}</span></b>${lotState(l)}${c.deletedAt ? '' : iconBtn('more', 'Lot options', 'lotMenu', `data-id="${c.id}" data-lot="${l.id}"`)}</div>
    <dl class="facts two small">${f('Received', C.shortDate(l.dateReceived))}${f('Aging', `${C.agingText(C.agingStart(l))} since ${l.boxDate ? 'box date' : 'received'}`)}${f('Paid each', or(l.pricePaid))}${f('Rest', !l.restDays ? 'None' : `${C.plural(l.restDays, 'day')} (${C.isReady(l) ? 'done' : 'ready ' + C.shortDate(C.readyDate(l))})`)}
    ${l.boxDate || l.retailPrice > 0 ? f('Box date', l.boxDate ? C.shortDate(l.boxDate) : '—') + f('Retail', or(l.retailPrice)) : ''}${l.seller || l.orderNumber ? f('Seller', esc(l.seller || '—')) + f('Order #', esc(l.orderNumber || '—')) : ''}</dl>
    ${l.quantity && !C.isReady(l) ? `<progress value="${C.restDone(l)}" max="${Math.max(1, l.restDays)}" aria-label="Rest so far"></progress>` : ''}${l.notes ? `<pre class="notes small dim">${esc(l.notes)}</pre>` : ''}</div>`;
}
const smokeRow = (s, named) => `<button class="item fresh" data-act="editSmoke" data-id="${s.id}" style="padding:10px 14px"><span class="grow"><span class="strong">${named ? `${esc(C.displayName(s, 'Unknown cigar'))} <span class="dim small">${C.shortDate(s.date)}</span>` : C.shortDate(s.date)}</span>
    <span class="dim small" style="display:block">${esc(join(s.vitola, s.agedDays != null && `aged ${C.shortAge(s.agedDays)}`, s.smokedEarly && 'smoked early', s.strength && `felt ${C.STRENGTHS[s.strength].toLowerCase()}`, s.scores.Complexity != null && `complexity ${s.scores.Complexity}`, s.pairing && `with ${s.pairing}`, s.imported && 'imported'))}</span>
    ${s.flavors.length ? `<span class="small" style="display:block">${esc(s.flavors.join(', '))}</span>` : ''}${s.notes ? `<span class="small" style="display:block">${esc(s.notes)}</span>` : ''}</span>${s.needsReview ? pill('To review', 'rest') : score(s.rating)}</button>`;

// MARK: To Review, Trash

function reviewPage() {
  const l = C.toReview(S);
  return { title: 'To Review', tools: l.length ? btn('Clear All', 'clearReviews', 'plain') : '', html: `<div class="stack tight">${l.length ? `<p class="dim">Smokes you put aside to review later. Tap one to review it. Clear only takes it off this list: it stays in your Smoke Log, and the cigar stays smoked.</p>${each(l, s => `<div class="row">${smokeRow(s, true)}${btn('Clear', 'clearReview', '', `data-id="${s.id}"`)}</div>`)}` : '<p class="empty">Nothing to review. To put a smoke here, choose Smoke, Review Later when you log it.</p>'}</div>` };
}
function trashPage() {
  const l = C.trashed(S).sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
  return { title: 'Trash', tools: l.length ? btn('Empty Trash', 'emptyTrash', 'plain red') : '', html: `<div class="stack tight">${l.length ? each(l, c => `<div class="item fresh"><a href="${link('c', c.id)}">${thumb(c.photos[0])}<span class="grow"><b>${esc(C.displayName(c))}</b><br><span class="dim small">Deleted ${C.shortDate(c.deletedAt)} · ${sticks(C.quantity(c))}</span></span></a>${btn('Restore', 'restoreCigar', '', `data-id="${c.id}"`)}</div>`) : '<p class="empty">Trash is empty. Deleted cigars land here so you can restore them.</p>'}</div>` };
}

// MARK: Smoke log

const PERIODS = [['30', '30 days'], ['90', '90 days'], ['year', '12 months'], ['all', 'All time']];
function smokeLog() {
  const now = new Date(), from = { 30: new Date(now - 30 * 864e5), 90: new Date(now - 90 * 864e5), year: new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()), all: new Date(0) }[prefs.period];
  const list = S.smokes.filter(s => new Date(s.date) >= from), rated = list.filter(s => s.rating != null), ages = list.map(s => s.agedDays).filter(x => x != null), label = PERIODS.find(p => p[0] === prefs.period)[1];
  const top = C.groups(rated, s => s.cigarID || C.displayName(s)).sort((a, b) => b.avg - a.avg), r = C.avg(rated.map(s => s.rating));
  const wd = d => (new Date(d).getDay() + 6) % 7, week = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n, i) => [n, list.filter(s => wd(s.date) === i).length]);
  const months = [...Array(12)].map((_, i) => { const m = new Date(now.getFullYear(), now.getMonth() - 11 + i, 1); return [m.toLocaleDateString(undefined, { month: 'short' }), S.smokes.filter(s => { const d = new Date(s.date); return d.getMonth() === m.getMonth() && d.getFullYear() === m.getFullYear(); }).length]; });
  const trend = C.agingTrend(rated), perYear = trend && trend.slope * 365;
  const flav = new Map(), withF = list.filter(s => s.flavors.length);
  for (const s of withF) for (const f of new Set(s.flavors)) flav.has(f) ? flav.get(f).push(s.rating) : flav.set(f, [s.rating]);
  const box = (t, sub, body) => `<section class="card stack"><h2>${t} <span class="dim small" style="font-weight:400">${esc(sub)}</span></h2>${body}</section>`;
  const groupList = g => `<div class="stack tight">${each(g.slice(0, 10), x => `<div class="row"><span class="dim small num" style="width:30px">${x.count}×</span><span class="grow clip">${esc(x.key)}</span>${score(x.avg == null ? null : Math.round(x.avg))}</div>`)}</div>`;
  const sorted = [...list].sort(ui.smokeOrder === 'new' ? (a, b) => Date.parse(b.date) - Date.parse(a.date) : (a, b) => (b.rating ?? -1) - (a.rating ?? -1));
  const x = v => Math.min(100, Math.max(0, (v - 75) * 4));
  return { title: 'Smoke Log', html: `<div class="stack"><div class="row wrap">${seg(PERIODS, prefs.period, 'period')}<span class="grow"></span><span class="dim small">${C.plural(S.smokes.length, 'smoke')} logged in total</span></div>
    <div class="tiles">${tile(list.length, 'Smokes', label)}${tile(r == null ? '—' : r.toFixed(1), 'Average rating', `${rated.length} rated`)}${tile(ages.length ? C.shortAge(Math.trunc(C.avg(ages))) : '—', 'Average age smoked', 'from received or box date')}${tile(months[11][1], 'This month', now.toLocaleDateString(undefined, { month: 'long' }))}${tile(money(C.sum(list, s => s.price)), 'Cigars smoked', 'at what you paid')}${tile(top.length ? C.displayName(top[0].smokes[0]) : '—', 'Top rated', top.length ? `${Math.round(top[0].avg)} avg · ${C.plural(top[0].count, 'smoke')}` : '')}</div>
    ${!S.smokes.length ? '<p class="empty">No smokes yet. Tap the flame to log one, and your stats build up from there.</p>' : `
    ${box('When you smoke', 'last 26 weeks, one square a day', heatmap(now))}
    <div class="cols">${box('Smokes per month', 'last 12 months', barChart(months, 'Smokes per month'))}${box('By day of week', list.length ? label : '', barChart(week, 'Smokes by day of week'))}</div>
    <div class="cols">${box('Top rated', 'average, with your lowest to highest', top.length ? `<div class="stack tight">${each(top.slice(0, 10), g => { const s = g.smokes[0], own = s.cigarID && C.cigar(S, s.cigarID), lo = x(Math.min(...g.ratings)), hi = x(Math.max(...g.ratings)); return `<div class="row"><span class="grow"><span class="clip" style="display:block">${own ? `<a href="${link('c', own.id)}">${esc(C.displayName(s))}</a>` : esc(C.displayName(s))}</span><span class="dim small">${C.plural(g.count, 'smoke')}</span> ${own && C.quantity(own) ? '' : pill('out of stock', 'rest')}</span><span class="range" aria-hidden="true"><i style="left:${lo}%;width:${Math.max(3, hi - lo)}%"></i><b style="left:${x(g.avg)}%"></b></span>${score(Math.round(g.avg))}</div>`; })}</div>` : '<p class="dim">Rate a few smokes to see your favorites here.</p>')}
    ${box('Does aging help?', !trend ? 'needs a few rated smokes of different ages' : Math.abs(perYear) < .5 ? "your ratings don't change much with age" : `your ratings ${perYear > 0 ? 'rise' : 'drop'} about ${Math.abs(perYear).toFixed(1)} points per extra year of rest`, scatter(rated, trend))}</div>
    <div class="cols">${box('By brand', 'most smoked, average rating', groupList(C.groups(list, s => s.brand || 'Other')))}${box('By wrapper', 'most smoked, average rating', groupList(C.groups(list, s => C.wrapperFamily(s.wrapper))))}</div>
    ${box('Flavors you notice', 'how often, and your average rating', flav.size ? `<div class="cols" style="gap:8px 24px">${each([...flav].sort((a, b) => b[1].length - a[1].length), ([f, a]) => { const v = C.avg(a.filter(n => n != null)); return `<div class="row"><span class="grow">${esc(f)} <span class="dim small">${C.plural(a.length, 'smoke')} · ${Math.round(a.length / withF.length * 100)}%</span></span>${score(v == null ? null : Math.round(v))}</div>`; })}</div>` : '<p class="dim">Tag flavors when you log a smoke to see them here.</p>')}
    <section class="stack tight"><div class="row wrap"><h2 class="grow">Every smoke <span class="dim small">${list.length} in this period</span></h2>${seg([['new', 'Newest first'], ['top', 'Highest rated']], ui.smokeOrder, 'smokeOrder')}</div>${each(sorted, s => smokeRow(s, true))}</section>`}</div>` };
}
function barChart(data, label) {
  const max = Math.max(1, ...data.map(d => d[1])), w = 400 / data.length;
  return `<svg class="chart" viewBox="0 0 400 160" role="img" aria-label="${label}: ${data.map(d => `${d[0]} ${d[1]}`).join(', ')}"><path class="g" d="M0 136.5H400"/>${each(data, ([n, v], i) => { const h = v / max * 112, cx = i * w + w / 2; return `${v ? `<rect class="m" x="${i * w + w * .18}" y="${136 - h}" width="${w * .64}" height="${h}" rx="3"/><text x="${cx}" y="${131 - h}" text-anchor="middle">${v}</text>` : ''}<text x="${cx}" y="153" text-anchor="middle">${esc(n)}</text>`; })}</svg>`;
}
function heatmap(now) {
  const start = C.midnight(now); start.setDate(start.getDate() - (start.getDay() + 6) % 7 - 175);
  const n = new Map(); for (const s of S.smokes) { const k = C.dayKey(s.date); n.set(k, (n.get(k) || 0) + 1); }
  let cells = '', max = 1, total = 0; const days = [];
  for (let i = 0; i < 182; i++) { const d = new Date(start); d.setDate(d.getDate() + i); if (d > now) break; const v = n.get(C.dayKey(d)) || 0; max = Math.max(max, v); total += v; days.push(v); }
  days.forEach((v, i) => { cells += `<rect ${v ? `class="m" opacity="${.3 + .7 * v / max}"` : 'fill="var(--line)"'} x="${34 + Math.trunc(i / 7) * 15}" y="${i % 7 * 15}" width="12" height="12" rx="3"/>`; });
  return `<svg class="chart" style="max-width:700px" viewBox="0 0 424 104" role="img" aria-label="${C.plural(total, 'smoke')} in the last 26 weeks">${each([['Mon', 0], ['Wed', 2], ['Fri', 4], ['Sun', 6]], ([t, i]) => `<text x="0" y="${i * 15 + 10}">${t}</text>`)}${cells}</svg>`;
}
function scatter(rated, trend) {
  const p = rated.filter(s => s.agedDays != null).map(s => [s.agedDays / 30.44, s.rating]);
  if (!p.length) return '<p class="dim">Rated smokes show up here by how long they aged.</p>';
  const mx = Math.max(1, ...p.map(a => a[0])), lo = Math.max(0, Math.min(...p.map(a => a[1])) - 5), X = v => 30 + v / mx * 360, Y = v => 10 + (100 - v) / (100 - lo) * 130, at = m => Y(Math.min(100, Math.max(lo, trend.my + trend.slope * (m * 30.44 - trend.mx))));
  return `<svg class="chart" viewBox="0 0 400 172" role="img" aria-label="Rating by months aged"><path class="g" d="M30 140H392M30 10H392" fill="none"/><text x="0" y="14">100</text><text x="0" y="143">${Math.round(lo)}</text><text x="30" y="155">0</text><text x="390" y="155" text-anchor="end">${mx.toFixed(0)}</text><text x="210" y="169" text-anchor="middle">months aged when smoked</text>
    ${trend ? `<path d="M${X(0)} ${at(0)}L${X(mx)} ${at(mx)}" stroke="var(--dim)" stroke-dasharray="4"/>` : ''}${each(p, ([a, b]) => `<circle class="m" opacity=".75" cx="${X(a)}" cy="${Y(b)}" r="4"/>`)}</svg>`;
}

// MARK: Backup & Settings

function settingsPage() {
  const resting = C.restingLots(S).length;
  return { title: 'Backup & Settings', html: `<div class="stack page">
    <section class="card stack"><h2>Back up, or move to the Mac</h2><p>Saves everything, including photos, as one file. Put it in iCloud Drive and the Mac app can restore it.</p>
      <p class="dim small">${prefs.backedUpAt ? `Last backed up from here ${C.shortDate(prefs.backedUpAt)}.` : 'Not backed up from here yet.'}</p><div>${btn('Back Up…', 'backup', 'main')}</div></section>
    <section class="card stack"><h2>Restore a backup</h2><p>Replaces the collection on this ${device} with the one in the file. It doesn't combine them, so restore the backup from whichever device you used last.</p>
      <div class="row wrap"><label class="btn filebtn">Choose a File…<input type="file" id="restoreFile" accept=".json,application/json"></label>${btn('Earlier Copies…', 'copies')}</div><p class="dim small">A copy of the current collection is kept here first, so you can go back.</p></section>
    <section class="card stack"><h2>Humidor Journal</h2><p>Adds the cigars in a Humidor Journal export. Choose the inventory file, and the purchase history file too if you have it.</p><div><label class="btn filebtn">Import CSV Files…<input type="file" id="journalFiles" accept=".csv,text/csv" multiple></label></div></section>
    <section class="card stack"><h2>Resting</h2><p>${C.plural(resting, 'lot')} resting right now.</p><div><button class="btn" data-act="allReady" ${resting ? '' : 'disabled'}>Mark All as Ready</button></div></section>
    <section class="card stack"><h2>Export a spreadsheet</h2><div class="row wrap">${btn('Inventory (CSV)…', 'csvInventory')}${btn('Smoke Log (CSV)…', 'csvSmokes')}</div></section>
    <section class="card stack"><h2>Where your collection is</h2><p>Only on this ${device}, and in the backup files you save. Deleting the app's icon from the Home Screen deletes the collection too, so back up first.</p>
      <p class="dim small" id="offline">Checking offline use…</p></section></div>`,
    after: async () => {
      const ok = 'caches' in self && navigator.serviceWorker?.controller && (await caches.keys()).some(k => k.startsWith('humidor-')), el = $('#offline');
      if (el) el.textContent = ok ? 'Ready to use offline.' : 'Not ready for offline use yet. Stay online and open the app again.';
    } };
}

const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
async function backupBlob() {
  const photoData = {};
  for (const p of new Set(S.cigars.flatMap(c => c.photos))) { const b = await getPhoto(p); if (b) photoData[p] = await b64(b); }
  return new Blob([JSON.stringify({ ...S, exportedAt: C.iso(new Date()), exportedFrom: device, currency: prefs.currency, photoData })], { type: 'application/json' });
}
/** Shows a Save button once the file is ready: iPadOS only opens its share panel straight from a tap. */
async function offerFile(title, text, name, make, done) {
  const sh = sheet({ title, save: null, draft: {}, body: (_, me) => `<p>${esc(text)}</p>${me.file ? '<button class="btn main" data-act="saveFile">Save File…</button>' : '<p class="dim">Getting the file ready…</p>'}`, on: {
    async saveFile() {
      const f = sh.file;
      let shared = false;
      if (isApple && navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f] }); shared = true; } catch (e) { if (e.name === 'AbortError') return; } }
      if (!shared) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
      sh.close(); done?.();
    } } });
  try { const b = await make(); sh.file = new File([b], name, { type: b.type }); sh.refresh(); } catch (e) { sh.close(); tell('The file could not be made', e.message || String(e)); }
}
async function replaceCollection(file, photos, message) {
  await keepCopy('before restore');
  await tx(['kv', 'photos'], 'readwrite', (kv, ph) => { for (const [k, b] of photos) ph.put(b, k); prefs.changedAt = null; kv.put(file, 'data'); kv.put(prefs, 'prefs'); });
  S = file; photoURLs.clear(); channel?.postMessage('changed');
  ui.home = '#/inventory'; location.hash = ui.home; render(); toast(message);
}
const describe = f => `${C.plural(f.cigars.filter(c => !c.deletedAt).length, 'cigar')}, ${sticks(C.sum(f.cigars.filter(c => !c.deletedAt), C.quantity))}, ${C.plural(f.smokes.length, 'smoke')}`;
async function restoreFile(file) {
  let raw, data; const photos = [];
  try {
    try { raw = JSON.parse(await file.text()); } catch { throw new Error("This doesn't look like a Cigar Humidor backup."); }
    data = C.readFile(raw);
    for (const [k, v] of Object.entries(raw.photoData || {})) if (/^[\w-]+\.\w+$/.test(k) && typeof v === 'string') { const s = atob(v), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); photos.push([k, u.buffer]); }
  } catch (e) { return tell("That file can't be restored", e.message); }
  const saved = !isNaN(Date.parse(raw.exportedAt)) && raw.exportedAt, has = S.cigars.length || S.smokes.length;
  const newer = has && saved && prefs.changedAt > saved && (!prefs.backedUpAt || prefs.changedAt > prefs.backedUpAt);
  const ok = !has || await ask('Replace this collection?', `<p>The backup${saved ? `, saved ${/^[\w ]{1,20}$/.test(raw.exportedFrom) ? `from the ${esc(raw.exportedFrom)} ` : ''}on ${esc(new Date(saved).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))},` : ''} has ${describe(data)}.</p><p>This ${device} has ${describe(S)}.</p>${newer ? `<p class="note"><b>This ${device} was changed after that backup was saved.</b> Those changes won't be in the restored collection.</p>` : ''}<p class="dim">The current collection is kept under Earlier Copies.</p>`, 'Replace');
  if (!ok) return;
  try {
    if (/^[A-Z]{3}$/.test(raw.currency)) prefs.currency = raw.currency;
    await replaceCollection(data, photos, 'Backup restored');
  } catch (e) { tell('The backup was not restored', `Your collection hasn't changed. ${e.message || e}`); }
}
async function importFiles(files) {
  const decode = b => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); } };
  const got = { inventory: [], history: [] };
  for (const f of files) { const j = C.readJournal(decode(await f.arrayBuffer())); if (!j) return tell('That file was not imported', `${f.name} doesn't look like a Humidor Journal inventory or purchase history export.`); got[j.kind].push(...j.rows); }
  if (!got.inventory.length) return tell('Inventory file needed', 'Choose the inventory export as well. The purchase history only adds detail to it.');
  const next = structuredClone(S), r = C.importJournal(next, got.inventory, got.history);
  if (!await ask('Import from Humidor Journal?', `<p>Adds ${C.plural(r.newCigars, 'new cigar')}, ${C.plural(r.lotsAdded, 'lot')} (${sticks(r.sticksAdded)}) and ${C.plural(r.smokesAdded, 'smoke')}.</p><p class="dim">${C.plural(r.lotsSkipped, 'lot')} already here will be left as is.${r.newHumidors.length ? ` New humidors: ${esc(r.newHumidors.join(', '))}.` : ''}</p>`, 'Import')) return;
  undoable('Import finished', () => { S = next; });
}

// MARK: Sheets. A sheet edits a draft; inputs with data-bind write straight into it.

const sheets = [];
function sheet(o) {
  const el = document.createElement('dialog'), sh = { ...o, el };
  el.className = o.cls || '';
  sh.refresh = () => { const b = $('.body', el), top = b.scrollTop, det = $('details', b); if (det) sh.draft.open = det.open; b.innerHTML = o.body(sh.draft, sh); b.scrollTop = top; live(sh); fillPhotos(b); };
  sh.close = () => el.close();
  el.innerHTML = `<header>${o.menu ? `<h2 class="clip">${esc(o.title)}</h2>` : `<button class="btn plain" data-act="cancel">${o.save ? 'Cancel' : 'Close'}</button><h2 class="clip">${esc(o.title)}</h2>${o.save ? `<button class="btn main" data-act="save">${esc(o.save)}</button>` : '<span style="width:70px"></span>'}`}</header><div class="body"></div>`;
  el.addEventListener('close', () => { sheets.splice(sheets.indexOf(sh), 1); el.remove(); o.closed?.(); });
  if (o.menu) el.addEventListener('click', e => { if (e.target === el) el.close(); });
  sheets.push(sh); document.body.append(el); el.showModal(); sh.refresh();
  if (!o.menu) (document.activeElement)?.blur();
  return sh;
}
function live(sh) {
  for (const [k, f] of Object.entries(sh.live || {})) for (const e of sh.el.querySelectorAll(`[data-live="${k}"]`)) { const v = f(sh.draft); if (typeof v === 'boolean') e.style.visibility = v ? '' : 'hidden'; else e.textContent = v; }
  const save = $('[data-act=save]', sh.el);
  if (save) { if (sh.valid) save.disabled = !sh.valid(sh.draft); if (sh.saveText) save.textContent = sh.saveText(sh.draft); }
}
const READ = {
  text: v => v, int: v => Math.max(0, Math.round(Number(v) || 0)), num: v => Math.max(0, Number(String(v).replace(',', '.')) || 0), id: v => v || null,
  opt: v => v === '' || isNaN(v) ? null : Math.min(100, Math.max(1, Math.round(v))), optint: v => v === '' || isNaN(v) ? null : Math.max(0, Math.round(v)), range: v => Number(v),
};
function bind(e) {
  const t = e.target, sh = sheets.at(-1);
  if (!sh || !t.dataset?.bind || !sh.el.contains(t)) return;
  const path = t.dataset.bind.split('.'), last = path.pop(), o = path.reduce((x, k) => x[k], sh.draft), type = t.dataset.type || 'text';
  o[last] = type === 'bool' ? t.checked : type === 'day' ? C.setDay(o[last], t.value) : READ[type](t.value);
  if (type === 'range') t.classList.remove('unset');
  sh.changed?.(t.dataset.bind, o[last]);
  live(sh);
  if (e.type === 'change' && (t.tagName === 'SELECT' || type === 'bool')) sh.refresh();
}
document.addEventListener('input', bind); document.addEventListener('change', bind);
document.addEventListener('focusin', e => {
  const dl = e.target.getAttribute?.('list'); if (!dl) return;
  const brand = e.target.closest('[data-brand]')?.querySelector('[data-bind$=brand]')?.value || '', k = dl.slice(3);
  $('#' + dl).innerHTML = each(C.suggestions[k](S, brand), v => `<option value="${esc(v)}">`);
});

const field = (label, input, cls = '') => `<label class="f ${cls}"><span>${label}</span>${input}</label>`;
const text = (b, v, more = '') => `<input data-bind="${b}" value="${esc(v)}" autocomplete="off" ${more}>`;
const numberIn = (b, v, type = 'int', more = '') => `<input data-bind="${b}" data-type="${type}" inputmode="${type === 'num' ? 'decimal' : 'numeric'}" value="${esc(v ?? '')}" autocomplete="off" ${more}>`;
const area = (b, v, ph = '') => `<textarea data-bind="${b}" placeholder="${esc(ph)}">${esc(v)}</textarea>`;
const dayIn = (b, v) => `<input type="date" data-bind="${b}" data-type="day" value="${C.dayKey(v)}">`;
const pickIn = (b, v, opts, type = 'text') => `<select data-bind="${b}" data-type="${type}">${each(opts, ([k, t]) => `<option value="${esc(k ?? '')}" ${k === v ? 'selected' : ''}>${esc(t)}</option>`)}</select>`;
const humidorOpts = () => [[null, C.UNASSIGNED], ...S.humidors.map(h => [h.id, h.name])];
const stepper = (b, v, max) => `<span class="step"><button data-act="step" data-b="${b}" data-n="-1" aria-label="One fewer">−</button>${numberIn(b, v)}<button data-act="step" data-b="${b}" data-n="1" ${max ? `data-max="${max}"` : ''} aria-label="One more">+</button></span>`;
const restIn = v => `${chips(C.REST_PRESETS.map(([t, d]) => [String(d), t]), String(v), 'rest')}${field('Rest days', numberIn('restDays', v))}`;

const ask = (title, html, ok, danger) => new Promise(done => { let yes = false; const sh = sheet({ title, menu: true, closed: () => done(yes), draft: {}, body: () => `<div class="stack" style="padding:8px">${html}<div class="row"><button class="btn grow" data-act="cancel">Cancel</button><button class="btn grow ${danger ? 'red' : 'main'}" data-act="yes">${esc(ok)}</button></div></div>`, on: { yes() { yes = true; sh.close(); } } }); });
const tell = (title, message) => { sheet({ title, menu: true, draft: {}, body: () => `<div class="stack" style="padding:8px"><p>${esc(message)}</p><button class="btn main" data-act="cancel">OK</button></div>` }); };
/** A list of choices: [label, function, 'red' for destructive]. */
function menu(title, items) {
  items = items.filter(Boolean);
  const sh = sheet({ title, menu: true, cls: 'menu', draft: {}, body: () => each(items, ([t, , cls], i) => `<button class="${cls || ''}" data-act="choose" data-v="${i}">${esc(t)}</button>`) + '<button class="dim" data-act="cancel">Cancel</button>', on: { choose(el) { sh.close(); items[el.dataset.v][1](); } } });
}

// MARK: Forms

function ratingFields(d) {
  const slider = (b, v) => `<input type="range" min="1" max="100" data-bind="${b}" data-type="range" value="${v ?? 85}" class="${v == null ? 'unset' : ''}" aria-label="${b.replace('scores.', '')}">`;
  return `<fieldset><div class="row"><b class="grow">Rating (1–100)</b><button class="btn plain" data-live="hasRating" data-act="clearRating">Clear</button><input data-bind="rating" data-type="opt" inputmode="numeric" placeholder="optional" value="${d.rating ?? ''}" aria-label="Rating, 1 to 100" style="width:100px;text-align:center"></div>${slider('rating', d.rating)}
    <details ${d.open ? 'open' : ''}><summary class="strong">Detailed scores</summary><div class="stack tight" style="padding-top:10px">${each(C.SCORES, ([n, hint]) => `<div><div class="row"><span class="grow">${n} <span class="dim small">${hint}</span></span><b class="num" data-live="s${n}"></b></div>${slider('scores.' + n, d.scores[n])}</div>`)}
      <div class="row wrap"><span class="grow dim" data-live="average"></span><button class="btn" data-live="hasScores" data-act="useAverage">Use as Rating</button><button class="btn plain" data-live="hasScores" data-act="clearScores">Clear Scores</button></div></div></details></fieldset>
    <fieldset><div class="row"><b class="grow">Strength <span class="dim small" style="font-weight:400">how strong it felt</span></b><button class="btn plain" data-act="strength" data-v="" ${d.strength ? '' : 'style="visibility:hidden"'}>Clear</button></div>${seg([['1', 'Mild'], ['2', 'Mild–Med'], ['3', 'Medium'], ['4', 'Med–Full'], ['5', 'Full']], String(d.strength), 'strength')}
      <p class="dim small">${d.listed ? `Listed by the maker as ${esc(d.listed)}. ` : ''}Doesn't count toward the rating.</p></fieldset>
    <fieldset><b>Flavors you noticed</b>${chips([...new Set([...C.FLAVORS, ...d.flavors])].map(f => [f, f]), d.flavors, 'flavor')}<div class="row"><input id="otherFlavor" placeholder="Other flavor…" aria-label="Other flavor" class="grow"><button class="btn" data-act="addFlavor">Add</button></div></fieldset>
    <fieldset><b>Notes</b>${area('notes', d.notes, 'Draw, burn, how it changed by thirds…')}${field('Pairing', text('pairing', d.pairing, 'placeholder="Coffee, bourbon, rum…"'))}${field('Smoke time (minutes)', numberIn('smokeMinutes', d.smokeMinutes || ''))}</fieldset>`;
}
const scoreAvg = d => { const v = C.avg(Object.values(d.scores)); return v == null ? null : Math.round(v); };
const ratingLive = { hasRating: d => d.rating != null, hasScores: d => scoreAvg(d) != null, average: d => scoreAvg(d) == null ? '' : `Category average: ${scoreAvg(d)}`, ...Object.fromEntries(C.SCORES.map(([n]) => ['s' + n, d => String(d.scores[n] ?? '—')])) };
function ratingSheet(o) {
  const d = o.draft, keep = () => sh.refresh();
  const sh = sheet({ ...o, live: ratingLive,
    changed: (path, v) => { if (path === 'rating') for (const i of sh.el.querySelectorAll('[data-bind=rating]')) if (i !== document.activeElement) { i.value = v ?? (i.type === 'range' ? 85 : ''); i.classList.toggle('unset', v == null); } },
    on: { clearRating() { d.rating = null; keep(); }, clearScores() { d.scores = {}; keep(); }, useAverage() { d.rating = scoreAvg(d); keep(); },
      strength(el) { d.strength = Number(el.dataset.v) || null; keep(); },
      flavor(el) { const f = el.dataset.v; d.flavors = d.flavors.includes(f) ? d.flavors.filter(x => x !== f) : [...d.flavors, f]; keep(); },
      addFlavor() { const f = $('#otherFlavor', sh.el).value.trim().toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()); if (f && !d.flavors.includes(f)) d.flavors.push(f); keep(); }, ...o.on } });
  return sh;
}
const cleanSmoke = ({ open, listed, logged, ...s }) => s;

/** Smoke: takes a stick out and logs it, nothing more. Review: also rates it. A review counts as a smoke too, unless it's for one already in the log. */
function smokeSheet(cid, { lid, review } = {}) {
  const c = cid && C.cigar(S, cid), lots = c ? C.takeable(c, 'inventory') : [];
  const logged = c && review ? C.unreviewedSmokes(S, cid).filter(s => !lid || s.lotID === lid).slice(0, 5) : [];
  if (c && !lots.length && !logged.length) return;
  // A review right after smoking is about that smoke, so it doesn't take out a second stick.
  const justSmoked = logged.find(s => C.dayKey(s.date) === C.dayKey(new Date()) || Math.abs(Date.now() - Date.parse(s.date)) < 6 * 36e5) || (!lots.length && logged[0]);
  const d = { ...C.makeSmoke({ cigarID: cid }), lotID: lid || lots[0]?.id || null, listed: c?.strength, open: false, logged: justSmoked ? justSmoked.id : null }, lot = () => lots.find(l => l.id === d.lotID);
  const log = later => {
    sh.close();
    if (d.logged) return change(() => C.updateSmoke(S, C.withReview(S.smokes.find(s => s.id === d.logged), cleanSmoke(d))));
    undoable(review ? 'Smoke and review logged' : later ? 'Smoke logged. It\'s waiting in To Review' : 'Smoke logged', () => C.logSmoke(S, { ...cleanSmoke(d), needsReview: later }));
  };
  const which = () => logged.length ? field('Review of', pickIn('logged', d.logged, [...(lots.length ? [[null, 'A new smoke']] : []), ...logged.map(s => [s.id, `The one you logged ${C.shortDate(s.date)}`])], 'id')) : '';
  const sh = ratingSheet({ title: c ? C.displayName(c) : `${review ? 'Review' : 'Smoke'} a cigar you don't own`, save: review ? 'Save Review' : 'Smoke', draft: d, valid: () => !!c || !!(d.brand.trim() || d.name.trim()), onSave: () => log(false), on: { later: () => log(true) },
    body: () => `<fieldset>${which()}${d.logged ? '' : `${field('Date', dayIn('date', d.date))}${!c ? `<div data-brand class="stack tight">${field('Brand', text('brand', d.brand, 'list="dl-brands"'))}${field('Line / Name', text('name', d.name, 'list="dl-names"'))}${field('Vitola', text('vitola', d.vitola, 'list="dl-vitolas"'))}${field('Wrapper', text('wrapper', d.wrapper))}${field('Where', text('humidor', d.humidor, 'placeholder="Lounge, friend, gift…"'))}</div>`
      : lots.length > 1 ? field('From lot', pickIn('lotID', d.lotID, lots.map(l => [l.id, join(C.humidorName(S, l.humidorID), C.shortDate(l.dateReceived), `aged ${C.shortAge(C.agingDays(l))}`, C.isReady(l) ? 'ready' : `${C.restLeft(l)}d rest left`)]), 'id')) : `<p><span class="dim">From</span> ${esc(C.humidorName(S, lots[0].humidorID))}, aged ${C.shortAge(C.agingDays(lots[0]))}</p>`}
      ${c && !C.isReady(lot()) ? `<p class="note">This lot is still resting: ${C.restDone(lot())} of ${C.plural(lot().restDays, 'day')}, ready ${C.shortDate(C.readyDate(lot()))}. You can still smoke one, and it'll be marked as smoked early.</p>` : ''}`}
      ${c ? `<p class="dim small">${d.logged ? "It's already in your Smoke Log, so no other stick is taken out." : review ? 'Saving the review also logs the smoke and takes one stick out.' : 'Takes one stick out and adds it to your Smoke Log.'}</p>` : ''}</fieldset>
      ${review ? ratingFields(d) : '<button class="btn" data-act="later">Smoke, Review Later</button>'}` });
}
function reviewSheet(id) {
  const s = S.smokes.find(x => x.id === id); if (!s) return;
  const d = { ...structuredClone(s), listed: s.cigarID && C.cigar(S, s.cigarID)?.strength, open: Object.keys(s.scores).length > 0 };
  const sh = ratingSheet({ title: C.displayName(s, 'Unknown cigar'), save: 'Save', draft: d,
    onSave: () => change(() => C.updateSmoke(S, cleanSmoke(d))),
    on: { remove() { sh.close(); undoable('Smoke removed from the log', () => C.deleteSmoke(S, id)); }, putBack() { sh.close(); undoable('Smoke removed. Cigar back in inventory', () => C.deleteSmoke(S, id, true)); } },
    body: () => `<fieldset>${field('Date', dayIn('date', d.date))}<p class="dim small">${esc(join(d.vitola, d.agedDays != null && `aged ${C.shortAge(d.agedDays)}`, d.smokedEarly && 'smoked early'))}</p></fieldset>${ratingFields(d)}<button class="btn red" data-act="remove">Remove from Log</button>${C.sourceLot(S, s) ? '<button class="btn red" data-act="putBack">Remove and Put Back in Inventory</button>' : ''}` });
}
/** Searchable list of cigars; calls done(id) with the one picked. */
function cigarPicker(title, intro, list, search, done, extra = '', on = {}) {
  const rows = d => each(list.filter(c => (C.displayName(c) + ' ' + c.vitola).toLowerCase().includes(d.q.trim().toLowerCase())).sort((a, b) => C.ci(C.displayName(a), C.displayName(b))), c => `<button class="pick" data-act="pick" data-v="${c.id}"><span class="grow"><b>${esc(C.displayName(c))}</b><br><span class="dim small">${esc(join(C.sizeText(c), sticks(C.quantity(c))))}</span></span>${readyPills(C.entry(c, 'all'))}</button>`) || '<p class="dim">No cigars match.</p>';
  const sh = sheet({ title, save: null, draft: { q: search }, changed: () => { $('#picks', sh.el).innerHTML = rows(sh.draft); },
    body: d => `${intro}${extra}<input type="search" data-bind="q" value="${esc(d.q)}" placeholder="Search your cigars" aria-label="Search your cigars" autocomplete="off"><div id="picks">${rows(d)}</div>`,
    on: { pick(el) { sh.close(); done(el.dataset.v); }, ...Object.fromEntries(Object.entries(on).map(([k, f]) => [k, () => { sh.close(); f(); }])) } });
}
function cigarSheet(id) {
  const d = structuredClone(C.cigar(S, id)), levels = C.STRENGTHS.includes(d.strength) ? C.STRENGTHS : [...C.STRENGTHS, d.strength];
  sheet({ title: 'Edit Cigar', save: 'Save', draft: d, valid: () => !!(d.brand.trim() || d.name.trim()), onSave: () => change(() => { S.cigars[S.cigars.findIndex(c => c.id === id)] = d; }),
    body: () => `<fieldset data-brand>${field('Brand', text('brand', d.brand, 'list="dl-brands"'))}${field('Line / Name', text('name', d.name, 'list="dl-names"'))}${field('Vitola', text('vitola', d.vitola, 'list="dl-vitolas"'))}${field('Length (inches)', text('length', d.length, 'placeholder="e.g. 5 1/2"'))}${field('Ring gauge', numberIn('ringGauge', d.ringGauge || ''))}</fieldset>
      <fieldset>${field('Wrapper', text('wrapper', d.wrapper))}${field('Binder', text('binder', d.binder))}${field('Filler', text('filler', d.filler))}${field('Country of origin', text('origin', d.origin))}${field('Factory', text('factory', d.factory))}${field('Listed strength', pickIn('strength', d.strength, levels.map(s => [s, s || '—'])))}${field('Typical smoke time', text('smokeTime', d.smokeTime))}${field('Magazine rating', text('magazineRating', d.magazineRating))}</fieldset>
      <fieldset>${field('Notes', area('notes', d.notes), 'top')}</fieldset><p class="dim small">Quantity, price, dates, rest and humidor are set on each lot.</p>` });
}
function lotSheet(cid, lid) {
  const c = C.cigar(S, cid), last = c.lots.at(-1), isNew = !lid;
  const d = isNew ? C.makeLot({ quantity: 1, restDays: 30, humidorID: last ? last.humidorID : S.humidors[0]?.id, pricePaid: last?.pricePaid, seller: last?.seller }) : structuredClone(c.lots.find(l => l.id === lid));
  let before = d.quantity; d.hasBox = !!d.boxDate;
  const sh = sheet({ title: isNew ? 'New Lot' : 'Edit Lot', save: isNew ? 'Add Lot' : 'Save', draft: d,
    live: { status: () => C.isReady(d) ? 'Ready' : `Resting, ready ${C.shortDate(C.readyDate(d))}`, aging: () => C.agingText(C.agingStart(d)) },
    changed: (p, v) => { if (p === 'hasBox') d.boxDate = v ? d.boxDate || d.dateReceived : null; if (p === 'quantity') { if (isNew && d.originalQuantity === before) { d.originalQuantity = v; $('[data-bind=originalQuantity]', sh.el).value = v; } before = v; } },
    onSave: () => change(() => { const { hasBox, ...l } = d; if (isNew) { l.originalQuantity = Math.max(l.originalQuantity, l.quantity); c.lots.push(l); } else c.lots[c.lots.findIndex(x => x.id === lid)] = l; }),
    body: () => `<fieldset>${field('Humidor', pickIn('humidorID', d.humidorID, humidorOpts(), 'id'))}${field('In stock', stepper('quantity', d.quantity))}${field('Bought', stepper('originalQuantity', d.originalQuantity))}</fieldset>
      <fieldset>${field('Date received', dayIn('dateReceived', d.dateReceived))}${field('Box date known', `<input type="checkbox" data-bind="hasBox" data-type="bool" ${d.hasBox ? 'checked' : ''}>`)}${d.boxDate ? field('Box date', dayIn('boxDate', d.boxDate)) : ''}<p class="dim">Aged <span data-live="aging"></span></p></fieldset>
      <fieldset><b>Rest before smoking</b>${restIn(d.restDays)}<p class="dim small"><span data-live="status"></span>. Counted from the date received.</p></fieldset>
      <fieldset>${field('Price paid (each)', numberIn('pricePaid', d.pricePaid || '', 'num'))}${field('Retail price (each)', numberIn('retailPrice', d.retailPrice || '', 'num'))}${field('Seller', text('seller', d.seller, 'list="dl-sellers"'))}${field('Order #', text('orderNumber', d.orderNumber))}${field('Notes', area('notes', d.notes), 'top')}</fieldset>` });
}
function moveSheet(cid, lid) {
  const c = C.cigar(S, cid), lots = C.stockLots(c); if (!lots.length) return;
  const d = {}, lot = () => lots.find(l => l.id === d.lot), pick = id => { d.lot = id; d.count = lot().quantity; if (d.dest === undefined || d.dest === lot().humidorID) d.dest = humidorOpts().slice(1).concat([[null]]).find(([h]) => h !== lot().humidorID)?.[0] ?? null; };
  pick(lid || [...lots].sort((a, b) => Date.parse(a.dateReceived) - Date.parse(b.dateReceived))[0].id);
  sheet({ title: 'Move Cigars', save: 'Move', draft: d, changed: (p, v) => { if (p === 'lot') pick(v); }, valid: () => d.count > 0 && d.dest !== lot().humidorID,
    onSave: () => { const n = Math.min(d.count, lot().quantity); undoable(`Moved ${n} to ${C.humidorName(S, d.dest)}`, () => C.moveLot(S, cid, d.lot, d.dest, n)); },
    body: () => `<h3>${esc(C.displayName(c))}</h3><fieldset>${lots.length > 1 ? field('Lot', pickIn('lot', d.lot, lots.map(l => [l.id, join(C.humidorName(S, l.humidorID), C.shortDate(l.dateReceived), sticks(l.quantity))]))) : ''}${field('From', `<span>${esc(C.humidorName(S, lot().humidorID))}</span>`)}${field('To', pickIn('dest', d.dest, humidorOpts().filter(([h]) => h !== lot().humidorID), 'id'))}${lot().quantity > 1 ? field(`How many of ${lot().quantity}`, stepper('count', d.count, lot().quantity)) : ''}</fieldset><p class="dim small">Moved sticks keep their dates, so aging and rest carry over.</p>` });
}
/** Smoke, move or take out sticks of one or more cigars in one go. */
function batchSheet(action, ids, { scope = 'inventory', lid = null, done } = {}) {
  const cs = ids.map(id => C.cigar(S, id)).sort((a, b) => C.ci(C.displayName(a), C.displayName(b))), one = cs.length === 1 && cs[0], moving = action === 'move';
  const verb = { smoke: 'Smoke', move: 'Move', takeOut: 'Take Out' }[action], dests = humidorOpts().filter(([h]) => h !== C.scopeHumidor(scope));
  const d = { date: C.iso(new Date()), reason: C.REASONS[0], dest: (dests.find(([h]) => h) || [null])[0], lot: lid }, own = new Set();   // own: counts the person changed
  const lots = c => C.takeable(c, scope, d.lot).filter(l => !moving || l.humidorID !== d.dest), max = c => C.sum(lots(c), l => l.quantity);
  const fill = all => cs.forEach((c, i) => { if (!own.has('n' + i)) d['n' + i] = all ? max(c) : 1; });
  const lines = () => cs.map((c, i) => ({ c, k: 'n' + i, max: max(c) })).filter(x => x.max).map(x => ({ ...x, n: Math.min(d[x.k], x.max) })), total = () => C.sum(lines(), x => x.n);
  fill(moving);
  const note = { smoke: "Each stick becomes a smoke in your log, without a review. Ones that are still resting are marked as smoked early.", move: 'Moved sticks keep their dates, so aging and rest carry over.',
    takeOut: "Leaves your inventory without counting as a smoke. You'll find it under Activity on the cigar's page." }[action];
  const sh = sheet({ title: `${verb} ${one ? C.displayName(one) : `${cs.length} Cigars`}`, save: verb, draft: d, valid: () => total() > 0, saveText: () => `${verb} ${total()}`,
    changed: p => { if (/^n\d/.test(p)) own.add(p); else if (p === 'dest' || p === 'lot') fill(moving); },
    on: { fill(el) { own.clear(); fill(el.dataset.v === 'all'); sh.refresh(); } },
    onSave: () => {
      const n = total(), takes = lines().flatMap(x => C.split(x.n, lots(x.c)).map(([l, k]) => ({ cid: x.c.id, lid: l.id, n: k })));
      done?.();
      if (moving) undoable(`Moved ${n} to ${C.humidorName(S, d.dest)}`, () => takes.forEach(t => C.moveLot(S, t.cid, t.lid, d.dest, t.n)));
      else if (action === 'smoke') undoable(`Smoked ${C.plural(n, 'cigar')}`, () => C.smokeSeveral(S, takes, d.date));
      else undoable(`Took out ${n} (${d.reason.toLowerCase()})`, () => C.takeOut(S, takes, d.reason, d.date));
    },
    body: () => { const ls = lines(), left = cs.length - ls.length, choice = one ? C.takeable(one, scope) : []; return `<fieldset>${moving ? field('To', pickIn('dest', d.dest, dests, 'id')) : `${action === 'takeOut' ? field('Why', pickIn('reason', d.reason, C.REASONS.map(r => [r, r]))) : ''}${field('Date', dayIn('date', d.date))}`}
      ${choice.length > 1 ? field('From lot', pickIn('lot', d.lot, [[null, 'Any, longest aged first'], ...choice.map(l => [l.id, join(C.humidorName(S, l.humidorID), C.shortDate(l.dateReceived), `${l.quantity} left`)])], 'id')) : ''}<p class="dim small">${note}</p></fieldset>
      <fieldset><div class="row"><b class="grow">How many</b><button class="btn" data-act="fill" data-v="one">1 Each</button><button class="btn" data-act="fill" data-v="all">All</button></div>
      ${each(ls, x => `<div class="row"><span class="grow"><b class="clip" style="display:block">${esc(C.displayName(x.c))}</b><span class="dim small clip" style="display:block">${esc(join(x.c.vitola, [...new Set(lots(x.c).map(l => C.humidorName(S, l.humidorID)))].join(', '), `${x.max} there`))}</span></span>${stepper(x.k, x.n, x.max)}</div>`)}
      ${left ? `<p class="dim small">${left} of the ${cs.length} you picked ${left === 1 ? 'is' : 'are'} left out: none in stock${moving ? ', or already there' : ''}.</p>` : ''}</fieldset>`; } });
}
function humidorSheet(id) {
  const d = id ? structuredClone(S.humidors.find(h => h.id === id)) : C.makeHumidor();
  sheet({ title: id ? 'Edit Humidor' : 'New Humidor', save: 'Save', draft: d, valid: () => !!d.name.trim(), body: () => `<fieldset>${field('Name', text('name', d.name, 'placeholder="e.g. Desktop Humidor"'))}${field('Notes', area('notes', d.notes, 'Capacity, humidity pack, location…'), 'top')}</fieldset>`,
    onSave: () => change(() => { const i = S.humidors.findIndex(h => h.id === id); if (i >= 0) S.humidors[i] = d; else S.humidors.push(d); }) });
}
function addSheet() {
  const blank = brand => ({ brand: brand || '', name: '', vitola: '', quantity: 1, price: 0, restDays: null });
  const d = { seller: '', orderNumber: '', date: C.iso(new Date()), humidorID: C.scopeHumidor(route()[0] === 'h' ? 'h:' + (route()[1] || '') : '') ?? S.humidors[0]?.id ?? null, restDays: 30, lines: [blank()] };
  const state = i => () => { const l = d.lines[i]; return !l || !C.validLines([l]).length ? '' : C.matching(S, l) ? 'Adds a lot' : 'New cigar'; };
  const sh = sheet({ title: 'Add Cigars', cls: 'wide', save: 'Add', draft: d, live: new Proxy({}, { ownKeys: () => d.lines.map((_, i) => 'l' + i), getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }), get: (_, k) => state(k.slice(1)) }),
    valid: () => C.validLines(d.lines).length > 0, saveText: () => { const n = C.sum(C.validLines(d.lines), l => l.quantity); return n ? `Add ${sticks(n)}` : 'Add'; },
    onSave: () => undoable(`Added ${sticks(C.sum(C.validLines(d.lines), l => l.quantity))}`, () => C.addBatch(S, d.lines, d)),
    on: { addLine() { d.lines.push(blank(d.lines.at(-1)?.brand)); sh.refresh(); $('.body', sh.el).scrollTop = 1e6; }, dropLine(el) { d.lines.splice(el.dataset.v, 1); if (!d.lines.length) d.lines.push(blank()); sh.refresh(); } },
    body: () => `<fieldset>${field('Seller', text('seller', d.seller, 'list="dl-sellers" placeholder="Shop, lounge, website…"'))}${field('Order #', text('orderNumber', d.orderNumber, 'placeholder="optional"'))}${field('Date bought', dayIn('date', d.date))}${field('Humidor', pickIn('humidorID', d.humidorID, humidorOpts(), 'id'))}${restIn(d.restDays)}</fieldset>
      ${each(d.lines, (l, i) => `<fieldset class="line" data-brand><label>Brand${text(`lines.${i}.brand`, l.brand, 'list="dl-brands"')}</label><label>Line / Name${text(`lines.${i}.name`, l.name, 'list="dl-names"')}</label><label>Vitola${text(`lines.${i}.vitola`, l.vitola, 'list="dl-vitolas"')}</label>${iconBtn('trash', 'Remove this line', 'dropLine', `data-v="${i}"`)}
        <div class="nums"><label>Sticks${numberIn(`lines.${i}.quantity`, l.quantity)}</label><label>Price per stick${numberIn(`lines.${i}.price`, l.price || '', 'num')}</label><label>Rest days${numberIn(`lines.${i}.restDays`, l.restDays, 'optint', 'placeholder="same"')}</label><span class="pill" data-live="l${i}" style="align-self:center"></span></div></fieldset>`)}
      <button class="btn" data-act="addLine">Add Another Cigar</button>` });
}

// MARK: What each button does

const pickToSmoke = review => cigarPicker(review ? 'Review a Cigar' : 'Log a Smoke', review ? '<p class="dim">A review also logs the smoke and takes the cigar out of your humidor.</p>' : '', C.active(S).filter(c => review ? C.canReview(S, c) : C.quantity(c)), '',
  id => smokeSheet(id, { review }), '<button class="btn" data-act="other">A Cigar Not in My Humidor</button>', { other: () => smokeSheet(null, { review }) });
const acts = {
  back: () => ui.depth > 0 ? history.back() : goHome(), openSide: () => document.body.classList.add('side'), closeSide: () => document.body.classList.remove('side'),
  undo() { const s = toast.undo; if (s) { change(() => { S = s; }); toast('Undone'); } },
  update: () => navigator.serviceWorker.getRegistration().then(r => r?.waiting?.postMessage('update')),
  filter: el => { ui.filter = el.dataset.v; render(); }, band: el => { ui.band = ui.band === el.dataset.v ? null : el.dataset.v; render(); },
  mode: el => { prefs.mode = el.dataset.v; savePrefs(); render(); }, period: el => { prefs.period = el.dataset.v; savePrefs(); render(); }, smokeOrder: el => { ui.smokeOrder = el.dataset.v; render(); },
  addCigars: addSheet, newHumidor: () => humidorSheet(),
  pickMode() { const on = !ui.picking; stopPicking(); ui.picking = on; render(); },
  pickRow(el) { ui.picked.delete(el.dataset.id) || ui.picked.add(el.dataset.id); showPicks(); },
  pickAll() { const ids = collection.items.map(e => e.c.id), all = ids.every(id => ui.picked.has(id)); for (const id of ids) all ? ui.picked.delete(id) : ui.picked.add(id); showPicks(); },
  pickFavorite() { const cs = picks(), on = !cs.every(c => c.favorite); stopPicking(); undoable(`${on ? 'Added' : 'Removed'} ${cs.length} ${on ? 'to' : 'from'} favorites`, () => { for (const c of cs) c.favorite = on; }); },
  batch: el => batchSheet(el.dataset.v, picks().map(c => c.id), { scope: collection.scope, done: stopPicking }),
  smokeNow: () => pickToSmoke(false), reviewNow: () => pickToSmoke(true),
  smokeOne: el => smokeSheet(el.dataset.id), reviewOne: el => smokeSheet(el.dataset.id, { review: true }), editSmoke: el => reviewSheet(el.dataset.id), editCigar: el => cigarSheet(el.dataset.id), addLot: el => lotSheet(el.dataset.id),
  favorite: el => change(() => { const c = C.cigar(S, el.dataset.id); c.favorite = !c.favorite; }),
  cigarMenu(el) {
    const id = el.dataset.id, c = C.cigar(S, id), q = C.quantity(c), name = C.displayName(c);
    menu(name, [q && ['Smoke One…', () => smokeSheet(id)], C.canReview(S, c) && ['Review…', () => smokeSheet(id, { review: true })], q && ['Take Out…', () => batchSheet('takeOut', [id])], q && ['Move to Another Humidor…', () => moveSheet(id)], [c.favorite ? 'Remove from Favorites' : 'Add to Favorites', () => change(() => { c.favorite = !c.favorite; })], ['Edit…', () => cigarSheet(id)], ['Add a Lot…', () => lotSheet(id)],
      ['Merge Into Another Cigar…', () => cigarPicker('Merge', `<p>Pick the cigar that <b>${esc(name)}</b> is a duplicate of. Its lots, photos and smokes move there, and this entry is removed.</p>`, C.active(S).filter(x => x !== c), c.brand, into => { undoable(`Merged ${name}`, () => C.merge(S, id, into)); if (route()[0] === 'c') location.replace(link('c', into)); })],
      ['Move to Trash', () => { const here = route()[0] === 'c'; undoable(`Moved ${name} to Trash`, () => { c.deletedAt = C.iso(new Date()); }); if (here) acts.back(); }, 'red']]);
  },
  lotMenu(el) {
    const { id, lot } = el.dataset, l = C.cigar(S, id).lots.find(x => x.id === lot);
    menu(`${C.humidorName(S, l.humidorID)}, ${C.shortDate(l.dateReceived)}`, [l.quantity && ['Smoke One From This Lot…', () => smokeSheet(id, { lid: lot })], l.quantity && ['Review One From This Lot…', () => smokeSheet(id, { lid: lot, review: true })], l.quantity && ['Take Out From This Lot…', () => batchSheet('takeOut', [id], { lid: lot })], l.quantity && ['Move…', () => moveSheet(id, lot)], ['Edit Lot…', () => lotSheet(id, lot)], ['Delete Lot', () => undoable('Lot deleted', () => { const c = C.cigar(S, id); c.lots = c.lots.filter(x => x.id !== lot); }), 'red']]);
  },
  humidorMenu(el) {
    const id = el.dataset.id, i = S.humidors.findIndex(h => h.id === id);
    menu(S.humidors[i].name, [['Edit Name and Notes…', () => humidorSheet(id)], i > 0 && ['Move Up in List', () => change(() => C.moveHumidor(S, id, -1))], i < S.humidors.length - 1 && ['Move Down in List', () => change(() => C.moveHumidor(S, id, 1))],
      ['Delete Humidor…', async () => { if (await ask(`Delete ${S.humidors[i].name}?`, `<p>Cigars inside are kept and moved to ${C.UNASSIGNED}.</p>`, 'Delete', true)) { undoable('Humidor deleted', () => { location.hash = '#/inventory'; C.deleteHumidor(S, id); }); } }, 'red']]);
  },
  clearReview: el => undoable('Cleared from To Review', () => C.clearToReview(S, [el.dataset.id])),
  clearReviews() { const ids = C.toReview(S).map(s => s.id); undoable(`Cleared ${C.plural(ids.length, 'smoke')} from To Review`, () => C.clearToReview(S, ids)); },
  restoreCigar: el => change(() => C.restoreCigar(S, el.dataset.id)),
  async eraseCigar(el) { if (await ask('Delete permanently?', "<p>This can't be undone. Its smokes stay in your Smoke Log.</p>", 'Delete', true)) { change(() => { S.cigars = S.cigars.filter(c => c.id !== el.dataset.id); }); acts.back(); } },
  async emptyTrash() { if (await ask('Empty the Trash?', `<p>${C.plural(C.trashed(S).length, 'cigar')} will be gone for good. Their smokes stay in your Smoke Log.</p>`, 'Empty Trash', true)) change(() => { S.cigars = C.active(S); }); },
  openPhoto(el) {
    const { id, v } = el.dataset;
    photoURL(v).then(u => { const sh = sheet({ title: 'Photo', cls: 'wide', save: null, draft: {}, body: () => `${u ? `<img class="full" src="${u}" alt="Cigar photo">` : '<p class="dim">This photo is only on the Mac. Save a new backup there to bring it over.</p>'}<button class="btn red" data-act="remove">Remove Photo</button>`, on: { remove() { sh.close(); undoable('Photo removed', () => { const c = C.cigar(S, id); c.photos = c.photos.filter(p => p !== v); }); } } }); });
  },
  allReady: () => undoable(`Marked ${C.plural(C.restingLots(S).length, 'lot')} ready`, () => { for (const l of C.restingLots(S)) l.restDays = 0; }),
  backup: () => offerFile('Back Up', 'Choose Save to Files, then iCloud Drive. On the Mac, choose File, then Restore from File.', `Cigar Humidor ${C.dayKey(new Date())} ${new Date().toTimeString().slice(0, 5).replace(':', '-')} ${device}.json`, backupBlob, () => { prefs.backedUpAt = C.iso(new Date()); savePrefs(); render(); toast('Backup file made'); }),
  csvInventory: () => offerFile('Export Inventory', 'Opens in Numbers or Excel, with one row per lot.', 'Cigar Inventory.csv', () => new Blob(['\uFEFF', C.inventoryCSV(S)], { type: 'text/csv' })),
  csvSmokes: () => offerFile('Export Smoke Log', 'Opens in Numbers or Excel, with one row per smoke.', 'Smoke Log.csv', () => new Blob(['\uFEFF', C.smokeCSV(S)], { type: 'text/csv' })),
  async copies() {
    const names = (await keys('copies')).sort().reverse();
    if (!names.length) return tell('Earlier Copies', 'There are none yet. One is kept each day you open the app, and before every restore.');
    menu('Earlier Copies', names.map(n => [n, async () => { const f = C.readFile(await get('copies', n)); if (await ask('Go back to this copy?', `<p>It has ${describe(f)}.</p><p>You now have ${describe(S)}, which is kept as a copy too.</p>`, 'Go Back')) replaceCollection(f, [], 'Earlier copy restored').catch(e => tell('The copy was not restored', e.message)); }]));
  },
  // In sheets
  cancel: (el, sh) => sh.close(), save: (el, sh) => { sh.close(); sh.onSave(); },
  step(el, sh) { const k = el.dataset.b, old = sh.draft[k], v = Math.min(Number(el.dataset.max) || 1e4, Math.max(0, old + Number(el.dataset.n))); sh.draft[k] = v; $(`[data-bind="${k}"]`, sh.el).value = v; sh.changed?.(k, v); live(sh); },
  rest(el, sh) { sh.draft.restDays = Number(el.dataset.v); sh.refresh(); },
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  const dlg = el.closest('dialog'), sh = dlg && sheets.find(s => s.el === dlg), f = sh?.on?.[el.dataset.act] || acts[el.dataset.act];
  if (el.closest('label') && el.tagName !== 'INPUT') e.preventDefault();
  // A button that fails says so instead of doing nothing.
  (async () => f?.(el, sh))().catch(err => { console.error(err); tell("That didn't work", `Close the app, open it again, and try once more. If it keeps happening, tell Claude this message: ${err.message || err}`); });
});
document.addEventListener('input', e => { if (e.target.id === 'search') { ui.search = e.target.value; collection.results(); } });
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'sort') { prefs.sort = t.value; savePrefs(); render(); }
  if (t.id === 'withEmpty') { ui.withEmpty = t.checked; render(); }
  if (t.type !== 'file' || !t.files.length) return;
  const files = [...t.files]; t.value = '';
  if (t.id === 'restoreFile') restoreFile(files[0]);
  if (t.id === 'journalFiles') importFiles(files);
  if (t.id === 'photoFiles') {
    const names = []; let bad = 0;
    for (const f of files) try { const b = await (await shrink(f)).arrayBuffer(), n = C.uuid() + '.jpg'; await tx(['photos'], 'readwrite', s => s.put(b, n)); names.push(n); } catch { bad++; }
    if (names.length) change(() => C.cigar(S, t.dataset.id).photos.push(...names));
    if (bad) tell('Some photos were not added', `${C.plural(bad, 'photo')} couldn't be read or stored.`);
  }
});

// MARK: Start

addEventListener('popstate', () => { ui.depth = history.state?.depth ?? ui.depth + 1; if (!history.state) history.replaceState({ depth: ui.depth }, ''); });
let day = C.dayKey(new Date());
document.addEventListener('visibilitychange', () => {   // ages and rest days move on overnight
  if (document.visibilityState !== 'visible') return;
  navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {});
  if (day !== C.dayKey(new Date()) && !sheets.length) { day = C.dayKey(new Date()); render(); }
});

async function start() {
  try {
    const [data, p] = [await get('kv', 'data'), await get('kv', 'prefs')];
    prefs = { ...prefs, ...p };
    S = data ? C.readFile(data) : C.empty();
    if (!data) await tx(['kv'], 'readwrite', s => s.put(S, 'data'));
  } catch (e) {   // never show an empty collection over one that merely couldn't be read
    $('#view').innerHTML = `<div class="empty"><h2>Your collection couldn't be opened</h2><p>${esc(e.message || e)}</p><p>Close the app and open it again. If you're in Private Browsing, use a normal tab.</p></div>`;
    return;
  }
  history.replaceState({ depth: 0 }, '');
  if (!location.hash) history.replaceState({ depth: 0 }, '', '#/inventory');
  if (['inventory', 'all', 'h'].includes(route()[0])) ui.home = location.hash;
  render();
  navigator.storage?.persist?.();
  if (S.cigars.length && !(await keys('copies')).some(k => k.startsWith(C.dayKey(new Date())))) await keepCopy('daily');
  tidyPhotos().catch(() => {});
}
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) location.reload(); else if (route()[0] === 'settings') render(); });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    const offer = () => { if (reg.waiting && navigator.serviceWorker.controller) { $('#toast').innerHTML = '<span>A new version is ready</span><button data-act="update">Update</button>'; clearTimeout(toastTimer); } };
    offer();
    reg.addEventListener('updatefound', () => { const w = reg.installing; w?.addEventListener('statechange', offer); });
  }).catch(() => {});
}
start();
