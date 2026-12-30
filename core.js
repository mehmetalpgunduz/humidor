// Collection logic shared by every screen: dates, lookups, changes, CSV export and the Humidor Journal import.
// No page or storage code here. It mirrors Sources/Models.swift, Store.swift and HumidorJournalImport.swift,
// and the data keeps exactly the Mac app's version 2 file format, so one backup file works in both apps.
'use strict';
const Core = (() => {
  const DAY = 86400000;
  const UNASSIGNED = 'Travel / Not Stored';
  const STRENGTHS = ['', 'Mild', 'Mild-Medium', 'Medium', 'Medium-Full', 'Full'];
  const FLAVORS = ['Cedar', 'Leather', 'Earth', 'Pepper', 'Cocoa', 'Coffee', 'Nuts', 'Cream', 'Sweet', 'Fruit'];
  const REST_PRESETS = [['Ready now', 0], ['30 days', 30], ['60 days', 60], ['90 days', 90], ['120 days', 120]];
  const SCORES = [
    ['Appearance', 'Wrapper color, oils, veins, cap'], ['Aroma', 'Pre-light and while smoking'],
    ['Draw', 'Resistance through the smoke'], ['Flavor', 'Taste, balance, richness'],
    ['Complexity', 'Layers of flavor, how it evolves by thirds'], ['Burn', 'Evenness, need for touch-ups'],
    ['Construction', 'Firmness, ash, no soft spots'], ['Finish', 'Aftertaste, how it lingers'],
  ];
  const BANDS = [['fresh', 'Under 6 mo', 'fresh'], ['aged', '6–12 months', 'aged'], ['well', '1 year +', 'well aged']];

  const sum = (a, f = x => x) => a.reduce((t, x) => t + f(x), 0);
  const avg = a => a.length ? sum(a) / a.length : null;
  const ci = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  const trim = s => (s == null ? '' : String(s)).trim();
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  function uuid() {
    const b = new Uint8Array(16);
    if (typeof crypto !== 'undefined') crypto.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.random() * 256;
    b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
    return bytesToUUID(b);
  }
  function bytesToUUID(b) {
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
  }

  // MARK: Dates. Stored as ISO 8601 without fractions of a second, the only form the Mac app reads.

  const iso = d => new Date(d).toISOString().replace(/\.\d+Z$/, 'Z');
  const midnight = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const daysBetween = (a, b) => Math.round((midnight(b) - midnight(a)) / DAY);
  const dayKey = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  /** Moves a stored date to another calendar day (yyyy-mm-dd), keeping its time of day. */
  function setDay(old, day) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day);
    if (!m) return old;
    if (old && dayKey(old) === day) return old;
    const d = old ? new Date(old) : midnight(new Date());
    d.setFullYear(+m[1], m[2] - 1, +m[3]);
    return iso(d);
  }
  const shortDate = d => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const shortAge = n => n < 30 ? `${n}d` : n < 365 ? `${(n / 30.44).toFixed(1)} mo` : `${(n / 365.25).toFixed(1)} yrs`;
  function agingText(from, to = new Date()) {
    const a = new Date(from), b = new Date(to);
    if (b < a) return 'not yet';
    let m = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
    const at = n => { const d = new Date(a); d.setDate(1); d.setMonth(a.getMonth() + n); d.setDate(Math.min(a.getDate(), new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return d; };
    if (at(m) > b) m--;
    const days = Math.floor((b - at(m)) / DAY), y = Math.floor(m / 12), mo = m % 12, parts = [];
    if (y) parts.push(`${y} yr`);
    if (mo) parts.push(`${mo} mo`);
    if (!y && (days || !parts.length)) parts.push(plural(days, 'day'));
    return parts.join(' ');
  }

  // MARK: Reading a file. Fills in anything missing and leaves fields it doesn't know alone.

  const str = v => typeof v === 'string' ? v : '';
  const num = v => Number.isFinite(v) ? v : 0;
  const int = v => Math.trunc(num(v));
  const date = (v, or = null) => typeof v === 'string' && !isNaN(Date.parse(v)) ? iso(v) : or;
  const id = v => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v || '') ? v.toUpperCase() : null;
  const list = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
  const strings = v => Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  const texts = (o, keys) => Object.fromEntries(keys.map(k => [k, str(o[k])]));

  const makeLot = (o = {}) => ({ ...o, id: id(o.id) || uuid(), humidorID: id(o.humidorID), quantity: Math.max(0, int(o.quantity)),
    originalQuantity: 'originalQuantity' in o ? int(o.originalQuantity) : int(o.quantity), dateReceived: date(o.dateReceived, iso(new Date())),
    boxDate: date(o.boxDate), restDays: int(o.restDays), pricePaid: num(o.pricePaid), retailPrice: num(o.retailPrice),
    ...texts(o, ['seller', 'orderNumber', 'notes']) });
  const makeEvent = (o = {}) => ({ ...o, id: id(o.id) || uuid(), date: date(o.date, iso(new Date())), quantity: int(o.quantity), price: num(o.price), ...texts(o, ['type', 'humidor']) });
  const CIGAR_TEXT = ['brand', 'name', 'vitola', 'length', 'wrapper', 'binder', 'filler', 'origin', 'factory', 'strength', 'smokeTime', 'magazineRating'];
  const makeCigar = (o = {}) => ({ ...o, id: id(o.id) || uuid(), ...texts(o, [...CIGAR_TEXT, 'notes']), ringGauge: int(o.ringGauge), favorite: o.favorite === true,
    photos: strings(o.photos), lots: list(o.lots).map(makeLot), history: list(o.history).map(makeEvent), deletedAt: date(o.deletedAt) });
  const optInt = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null;
  const makeSmoke = (o = {}) => ({ ...o, id: id(o.id) || uuid(), date: date(o.date, iso(new Date())), cigarID: id(o.cigarID), lotID: id(o.lotID),
    ...texts(o, ['brand', 'name', 'vitola', 'wrapper', 'humidor', 'notes', 'pairing']), price: num(o.price), agedDays: Number.isFinite(o.agedDays) ? int(o.agedDays) : null,
    smokedEarly: o.smokedEarly === true, rating: optInt(o.rating, 0, 100), needsReview: o.needsReview === true, flavors: strings(o.flavors),
    smokeMinutes: int(o.smokeMinutes), imported: o.imported === true, strength: optInt(o.strength, 1, 5),
    scores: Object.fromEntries(Object.entries(o.scores || {}).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => [k, Math.round(v)])) });
  const makeHumidor = (o = {}) => ({ ...o, id: id(o.id) || uuid(), ...texts(o, ['name', 'notes']) });

  /** Checks and completes a data file; throws with a readable message when it isn't one. */
  function readFile(o) {
    if (!o || typeof o !== 'object' || !Array.isArray(o.cigars) || !Array.isArray(o.humidors)) throw new Error("This doesn't look like a Cigar Humidor backup.");
    if (!(o.version >= 2) || !Array.isArray(o.smokes)) throw new Error('This backup is from a very old version of the Mac app. Open the Mac app, save a new backup, and use that one.');
    if (o.version > 2) throw new Error('This backup is from a newer version of the app. Update this app first.');
    return { version: 2, humidors: list(o.humidors).map(makeHumidor), cigars: list(o.cigars).map(makeCigar), smokes: list(o.smokes).map(makeSmoke) };
  }
  const empty = () => ({ version: 2, humidors: [makeHumidor({ name: 'My Humidor' })], cigars: [], smokes: [] });

  // MARK: Lookups

  const agingStart = l => l.boxDate || l.dateReceived;
  const agingDays = (l, now = new Date()) => Math.max(0, daysBetween(agingStart(l), now));
  const readyDate = l => new Date(Date.parse(l.dateReceived) + l.restDays * DAY);
  const isReady = (l, now = new Date()) => l.restDays <= 0 || now >= readyDate(l);
  const restLeft = (l, now = new Date()) => Math.max(0, daysBetween(now, readyDate(l)));
  const restDone = (l, now = new Date()) => Math.max(0, Math.min(l.restDays, daysBetween(l.dateReceived, now)));
  const quantity = c => sum(c.lots, l => l.quantity);
  const stockLots = c => c.lots.filter(l => l.quantity > 0);
  const displayName = (c, none = 'Untitled Cigar') => [c.brand, c.name].filter(Boolean).join(' ') || none;
  const title = c => c.name || displayName(c);
  const brandKey = c => c.brand || 'Other';
  const matchKey = c => [c.brand, c.name, c.vitola].map(s => s.toLowerCase().trim()).join('|');
  function sizeText(c) {
    const dims = [c.length && `${c.length}"`, c.ringGauge > 0 && String(c.ringGauge)].filter(Boolean).join(' × ');
    return [c.vitola, dims].filter(Boolean).join(' · ');
  }
  const band = days => days < 183 ? 'fresh' : days < 365 ? 'aged' : 'well';
  const active = S => S.cigars.filter(c => !c.deletedAt);
  const trashed = S => S.cigars.filter(c => c.deletedAt);
  const cigar = (S, cid) => S.cigars.find(c => c.id === cid);
  const humidorName = (S, hid) => (hid && S.humidors.find(h => h.id === hid) || { name: UNASSIGNED }).name;

  // A scope is 'inventory', 'all', or 'h:' plus a humidor id ('h:' alone is Travel / Not Stored).
  const scopeHumidor = scope => scope.startsWith('h:') ? scope.slice(2) || null : undefined;
  function lotsIn(c, scope, withEmpty) {
    if (scope === 'inventory') return stockLots(c);
    if (scope === 'all') return c.lots;
    const h = scopeHumidor(scope);
    return c.lots.filter(l => l.humidorID === h && (withEmpty || l.quantity > 0));
  }
  function cigarsIn(S, scope, withEmpty) {
    if (scope === 'all') return active(S);
    return active(S).filter(c => lotsIn(c, scope, withEmpty).length);
  }
  const sticksIn = (S, scope) => sum(cigarsIn(S, scope), c => sum(lotsIn(c, scope), l => l.quantity));

  function entry(c, scope, withEmpty, now = new Date()) {
    const lots = lotsIn(c, scope, withEmpty), stock = lots.filter(l => l.quantity > 0);
    const ready = sum(stock.filter(l => isReady(l, now)), l => l.quantity), qty = sum(lots, l => l.quantity);
    const oldest = Math.max(0, ...(stock.length ? stock : lots).map(l => agingDays(l, now)));
    return { c, lots, stock, qty, ready, resting: qty - ready, oldest, band: band(oldest),
      newest: Math.max(0, ...lots.map(l => Date.parse(l.dateReceived))), value: sum(lots, l => l.quantity * l.pricePaid) };
  }
  const entries = (S, scope, withEmpty, now = new Date()) => cigarsIn(S, scope, withEmpty).map(c => entry(c, scope, withEmpty, now));

  function query(S, base, { filter = 'all', band: b = null, search = '', sort = 'longest', scope = 'inventory' }) {
    let out = base.filter(e => filter === 'favorites' ? e.c.favorite : filter === 'ready' ? e.ready > 0 : filter === 'resting' ? e.resting > 0
      : filter === 'multi' ? (scope === 'all' ? e.lots : e.stock).length >= 2 : true);
    if (b) out = out.filter(e => e.band === b);
    const fold = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), q = fold(search.trim());
    if (q) out = out.filter(({ c, lots }) => fold([c.brand, c.name, c.vitola, c.wrapper, c.origin, c.notes, ...lots.map(l => l.seller)].join(' ')).includes(q));
    if (sort === 'rating') { const r = averageRatings(S); out.sort((x, y) => (r.get(y.c.id) ?? -1) - (r.get(x.c.id) ?? -1)); }
    else out.sort({ longest: (x, y) => y.oldest - x.oldest, name: (x, y) => ci(displayName(x.c), displayName(y.c)), recent: (x, y) => y.newest - x.newest, quantity: (x, y) => y.qty - x.qty }[sort]);
    return out;
  }
  function nextUp(base, now = new Date()) {
    let best = null;
    for (const e of base) for (const l of e.stock) if (!isReady(l, now) && (!best || readyDate(l) < readyDate(best.l))) best = { c: e.c, l };
    return best;
  }

  const smokesOf = (S, cid) => S.smokes.filter(s => s.cigarID === cid).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  function averageRatings(S) {
    const m = new Map();
    for (const s of S.smokes) if (s.cigarID && s.rating != null) { const v = m.get(s.cigarID) || [0, 0]; m.set(s.cigarID, [v[0] + s.rating, v[1] + 1]); }
    return new Map([...m].map(([k, [t, n]]) => [k, Math.round(t / n)]));
  }
  /** Average and count of one number over a cigar's smokes, e.g. s => s.rating. */
  function average(S, cid, f) {
    const v = S.smokes.filter(s => s.cigarID === cid).map(f).filter(x => x != null);
    return v.length ? { value: Math.round(avg(v)), count: v.length } : null;
  }
  const toReview = S => S.smokes.filter(s => s.needsReview).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  /** Nothing has been noted about this smoke yet, so a review can still be added to it. */
  const isUnreviewed = s => s.rating == null && !Object.keys(s.scores).length && !s.strength && !s.flavors.length && !s.notes && !s.pairing && !s.smokeMinutes;
  /** Logged smokes of a cigar that a review can still be added to, newest first. Imported ones are old, and can be reviewed from the Smoke Log. */
  const unreviewedSmokes = (S, cid) => smokesOf(S, cid).filter(s => isUnreviewed(s) && !s.imported);
  /** Whether there is something to review: a stick to smoke, or a smoke logged without a review. */
  const canReview = (S, c) => quantity(c) > 0 || unreviewedSmokes(S, c.id).length > 0;
  const unique = a => [...new Set(a.filter(Boolean))].sort(ci);
  const suggestions = {
    brands: S => unique(active(S).map(c => c.brand)), vitolas: S => unique(S.cigars.map(c => c.vitola)),
    sellers: S => unique(S.cigars.flatMap(c => c.lots.map(l => l.seller))),
    names: (S, brand) => unique(active(S).filter(c => !brand || c.brand.toLowerCase() === brand.trim().toLowerCase()).map(c => c.name)),
  };

  // MARK: Changes. Each one edits the collection in place; the app handles saving and undo.

  function deleteHumidor(S, hid) {
    S.humidors = S.humidors.filter(h => h.id !== hid);
    for (const c of S.cigars) for (const l of c.lots) if (l.humidorID === hid) l.humidorID = null;
  }
  function moveHumidor(S, hid, by) {
    const a = S.humidors, i = a.findIndex(h => h.id === hid), j = i + by;
    if (i >= 0 && a[j]) [a[i], a[j]] = [a[j], a[i]];
  }
  function restoreCigar(S, cid) {
    const c = cigar(S, cid);
    c.deletedAt = null;
    for (const l of c.lots) if (l.humidorID && !S.humidors.some(h => h.id === l.humidorID)) l.humidorID = null;
  }
  function absorb(t, s) {
    t.lots.push(...s.lots); t.photos.push(...s.photos);
    t.history = [...t.history, ...s.history].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    t.favorite = t.favorite || s.favorite;
    for (const k of CIGAR_TEXT) t[k] = t[k] || s[k];
    t.ringGauge = t.ringGauge || s.ringGauge;
    if (s.notes && !t.notes.includes(s.notes)) t.notes = [t.notes, s.notes].filter(Boolean).join('\n');
  }
  function merge(S, from, into) {
    const s = cigar(S, from), t = cigar(S, into);
    if (!s || !t || s === t) return;
    absorb(t, s);
    for (const k of S.smokes) if (k.cigarID === from) k.cigarID = into;
    S.cigars = S.cigars.filter(c => c !== s);
  }
  const restingLots = S => active(S).flatMap(stockLots).filter(l => !isReady(l));
  /** Moves sticks to another humidor. A partial move splits the lot; both parts keep their dates. */
  function moveLot(S, cid, lid, dest, count) {
    const c = cigar(S, cid), l = c.lots.find(x => x.id === lid);
    if (!l || l.humidorID === dest || !l.quantity) return 0;
    const n = Math.max(1, Math.min(count, l.quantity));
    c.history.unshift(makeEvent({ type: 'Moved', quantity: n, humidor: `${humidorName(S, l.humidorID)} → ${humidorName(S, dest)}` }));
    if (n === l.quantity) l.humidorID = dest;
    else {
      c.lots.push({ ...l, id: uuid(), humidorID: dest, quantity: n, originalQuantity: n });
      l.quantity -= n; l.originalQuantity = Math.max(l.quantity, l.originalQuantity - n);
    }
    return n;
  }
  // Taking sticks from one or more cigars. A take is { cid, lid, n }: n sticks of one lot.

  /** Why sticks left the inventory without being smoked. Shown in a cigar's activity. */
  const REASONS = ['Gave away', 'Traded or sold', 'Damaged', 'Lost or miscounted'];
  /** The lots a cigar's sticks can be taken from in a scope (or only from one lot): ready ones first, then the longest aged. */
  const takeable = (c, scope, lid) => lotsIn(c, scope).filter(l => l.quantity > 0 && (!lid || l.id === lid))
    .sort((a, b) => !isReady(a) - !isReady(b) || Date.parse(agingStart(a)) - Date.parse(agingStart(b)));
  /** Spreads sticks over lots, using up each lot before starting the next: [[lot, count], …]. */
  function split(count, lots) {
    let left = count;
    return lots.map(l => { const n = Math.min(left, l.quantity); left -= n; return [l, n]; }).filter(([, n]) => n > 0);
  }
  /** Logs one smoke per stick, without a review. */
  function smokeSeveral(S, takes, date) { for (const t of takes) for (let i = 0; i < t.n; i++) logSmoke(S, { date, cigarID: t.cid, lotID: t.lid }); }
  /** Takes sticks out of the inventory that weren't smoked: gifts, trades, damaged ones. Kept in each cigar's activity only. */
  function takeOut(S, takes, reason, date) {
    for (const { cid, lid, n } of takes) {
      const c = cigar(S, cid), l = c.lots.find(x => x.id === lid);
      l.quantity -= n;
      c.history.unshift(makeEvent({ date, type: reason, quantity: -n, price: l.pricePaid, humidor: humidorName(S, l.humidorID) }));
    }
  }
  const matching = (S, line) => { const k = matchKey(line); return active(S).find(c => matchKey(c) === k); };
  const validLines = lines => lines.filter(l => l.quantity > 0 && (trim(l.brand) || trim(l.name)));
  function addBatch(S, lines, { seller, orderNumber, date: when, humidorID, restDays }) {
    for (const line of validLines(lines)) {
      const lot = makeLot({ humidorID, quantity: line.quantity, dateReceived: when, restDays: line.restDays ?? restDays, pricePaid: line.price, seller: trim(seller), orderNumber: trim(orderNumber) });
      const ev = makeEvent({ date: when, type: 'Added', quantity: line.quantity, price: line.price, humidor: humidorName(S, humidorID) });
      const c = matching(S, line);
      if (c) { c.lots.push(lot); c.history.unshift(ev); }
      else S.cigars.push(makeCigar({ brand: trim(line.brand), name: trim(line.name), vitola: trim(line.vitola), lots: [lot], history: [ev] }));
    }
  }
  /** Logs a smoke; when it comes from a lot, one stick is taken out of that lot. It only goes on the To Review list when the draft asks for it. */
  function logSmoke(S, draft) {
    const s = makeSmoke(draft), c = s.cigarID && cigar(S, s.cigarID);
    if (!isUnreviewed(s)) s.needsReview = false;
    if (c) {
      Object.assign(s, { brand: c.brand, name: c.name, vitola: c.vitola, wrapper: c.wrapper });
      const l = c.lots.find(x => x.id === s.lotID);
      if (l) {
        Object.assign(s, { humidor: humidorName(S, l.humidorID), price: l.pricePaid, agedDays: Math.max(0, daysBetween(agingStart(l), s.date)), smokedEarly: !isReady(l) });
        if (l.quantity > 0) l.quantity--;
        c.history.unshift(makeEvent({ date: s.date, type: 'Smoked', quantity: -1, price: l.pricePaid, humidor: s.humidor }));
      }
    }
    S.smokes.push(s);
    return s;
  }
  function updateSmoke(S, s) {
    const i = S.smokes.findIndex(x => x.id === s.id);
    if (i >= 0) S.smokes[i] = isUnreviewed(s) ? s : { ...s, needsReview: false };
  }
  /** Copies the review from one smoke to another. When and what was smoked stay as they are. */
  const withReview = (s, { rating, scores, strength, flavors, notes, pairing, smokeMinutes }) => ({ ...s, rating, scores, strength, flavors, notes, pairing, smokeMinutes });
  /** Takes smokes off the To Review list. They stay in the Smoke Log and their sticks stay smoked. */
  const clearToReview = (S, ids) => { for (const s of S.smokes) if (ids.includes(s.id)) s.needsReview = false; };
  /** The lot a logged smoke came from, when its stick can still go back there. */
  function sourceLot(S, s) {
    const c = !s.imported && cigar(S, s.cigarID);
    return c && !c.deletedAt && c.lots.find(x => x.id === s.lotID) || null;
  }
  /** Removes a smoke from the log. The cigar stays smoked unless putBack returns the stick to its lot. */
  function deleteSmoke(S, sid, putBack) {
    const s = S.smokes.find(x => x.id === sid);
    if (!s) return;
    S.smokes = S.smokes.filter(x => x !== s);
    const l = putBack && sourceLot(S, s), c = cigar(S, s.cigarID);
    if (!l) return;
    l.quantity++;
    const h = c.history.findIndex(e => e.type === 'Smoked' && Math.abs(Date.parse(e.date) - Date.parse(s.date)) < 1000);
    if (h >= 0) c.history.splice(h, 1);
  }

  // MARK: CSV export

  const toCSV = rows => rows.map(r => r.map(v => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v).join(',')).join('\n');
  function inventoryCSV(S) {
    const rows = [['Humidor', 'Brand', 'Name', 'Vitola', 'Length', 'Ring', 'Quantity', 'Bought', 'Price Paid', 'Retail Price', 'Date Received', 'Box Date', 'Aged Days', 'Rest Days', 'Status',
      'Seller', 'Order #', 'Wrapper', 'Binder', 'Filler', 'Origin', 'Factory', 'Strength', 'Favorite', 'Avg Rating', 'Smokes', 'Notes']], r = averageRatings(S);
    for (const c of active(S).sort((a, b) => displayName(a) < displayName(b) ? -1 : 1)) for (const l of c.lots)
      rows.push([humidorName(S, l.humidorID), c.brand, c.name, c.vitola, c.length, c.ringGauge > 0 ? c.ringGauge : '', l.quantity, l.originalQuantity, l.pricePaid.toFixed(2), l.retailPrice.toFixed(2),
        dayKey(l.dateReceived), l.boxDate ? dayKey(l.boxDate) : '', agingDays(l), l.restDays, isReady(l) ? 'Ready' : `Resting (${restLeft(l)}d left)`, l.seller, l.orderNumber, c.wrapper, c.binder, c.filler,
        c.origin, c.factory, c.strength, c.favorite ? 'Yes' : '', r.get(c.id) ?? '', S.smokes.filter(s => s.cigarID === c.id).length, c.notes].map(String));
    return toCSV(rows);
  }
  function smokeCSV(S) {
    const rows = [['Date', 'Brand', 'Name', 'Vitola', 'Wrapper', 'Humidor', 'Rating', 'Strength', 'Complexity', 'Flavors', 'Aged Days', 'Price', 'Smoked Early', 'Pairing', 'Minutes', 'Notes']];
    for (const s of [...S.smokes].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)))
      rows.push([dayKey(s.date), s.brand, s.name, s.vitola, s.wrapper, s.humidor, s.rating ?? '', STRENGTHS[s.strength || 0], s.scores.Complexity ?? '', s.flavors.join('; '), s.agedDays ?? '', s.price.toFixed(2),
        s.smokedEarly ? 'Yes' : '', s.pairing, s.smokeMinutes > 0 ? s.smokeMinutes : '', s.notes].map(String));
    return toCSV(rows);
  }

  // MARK: Smoke log statistics

  const FAMILIES = [['San Andrés', ['san andr']], ['Connecticut Broadleaf', ['broadleaf']], ['Maduro', ['maduro', 'oscuro']], ['Connecticut Shade', ['connecticut', 'shade']], ['Cameroon', ['cameroon']],
    ['Sumatra', ['sumatra']], ['Corojo', ['corojo']], ['Habano', ['habano', 'havana']], ['Criollo', ['criollo']], ['Candela', ['candela']], ['Rosado', ['rosado']], ['Sun Grown', ['sun grown', 'sungrown']]];
  function wrapperFamily(w) {
    const s = w.toLowerCase(), f = FAMILIES.find(([, keys]) => keys.some(k => s.includes(k)));
    return f ? f[0] : w.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '').slice(0, 24) || 'Unknown';
  }
  function groups(smokes, key) {
    const m = new Map();
    for (const s of smokes) { const k = key(s); m.has(k) ? m.get(k).push(s) : m.set(k, [s]); }
    return [...m].map(([k, a]) => { const r = a.map(s => s.rating).filter(x => x != null); return { key: k, smokes: a, count: a.length, ratings: r, avg: avg(r) }; })
      .sort((a, b) => b.count - a.count || (b.avg ?? 0) - (a.avg ?? 0));
  }
  /** Least-squares line of rating against days aged. */
  function agingTrend(smokes) {
    const p = smokes.filter(s => s.rating != null && s.agedDays != null).map(s => [s.agedDays, s.rating]);
    if (p.length < 3) return null;
    const mx = avg(p.map(a => a[0])), my = avg(p.map(a => a[1])), sxx = sum(p, a => (a[0] - mx) ** 2);
    return sxx > 0 ? { slope: sum(p, a => (a[0] - mx) * (a[1] - my)) / sxx, mx, my } : null;
  }

  // MARK: Humidor Journal import

  function parseCSV(text) {
    if (text[0] === '\uFEFF') text = text.slice(1);
    const rows = []; let row = [], field = '', quoted = false, data = false;
    const endRow = () => { row.push(field); field = ''; if (data || row.length > 1 || row[0]) rows.push(row); row = []; data = false; };
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) { if (ch !== '"') field += ch; else if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else if (ch === '"' && !field) quoted = data = true;
      else if (ch === ',') { row.push(field); field = ''; data = true; }
      else if (ch === '\n') endRow();
      else if (ch === '\r') { endRow(); if (text[i + 1] === '\n') i++; }
      else field += ch;
    }
    if (field || row.length || data) endRow();
    return rows;
  }
  /** Reads one export: { kind: 'inventory' | 'history', rows }, or null when it is something else. */
  function readJournal(text) {
    const [head, ...rest] = parseCSV(text), h = (head || []).map(trim);
    const kind = ['Event ID', 'Event Type', 'Item Name'].every(k => h.includes(k)) ? 'history' : ['Item ID', 'Name', 'Size', 'Humidor', 'Quantity'].every(k => h.includes(k)) ? 'inventory' : null;
    return kind && { kind, rows: rest.map(r => { const o = {}; h.forEach((k, i) => { if (!(k in o)) o[k] = r[i] ?? ''; }); return o; }) };
  }
  const norm = s => trim(s).toLowerCase().split(/\s+/).join(' ');
  const amount = s => { const v = Number(trim(s).replace(/[$,]/g, '') || 0); return Number.isFinite(v) ? v : 0; };
  function localDay(s) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(trim(s).slice(0, 10));
    return m ? iso(new Date(+m[1], m[2] - 1, +m[3])) : null;
  }
  const timestamp = s => /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:?\d\d)$/.test(trim(s)) && !isNaN(Date.parse(trim(s))) ? iso(trim(s)) : localDay(s);
  function splitSize(s) {
    const m = /^(.*?)\s*\(\s*([\d.]+)\s*["”]?\s*[x×]\s*(\d+)\s*\)\s*$/.exec(trim(s));
    return m ? { vitola: trim(m[1]), length: m[2].replace(/\.0$/, ''), ringGauge: +m[3] } : { vitola: trim(s), length: '', ringGauge: 0 };
  }
  const BRANDS = [ // prefix as written, brand to use, keep the prefix in the name? Longest first. Same list as Models.swift.
    ["La Mission du L'Atelier", "L'Atelier", true], ["La Mission du LAtelier", "L'Atelier", true], ["Flor de las Antillas", "My Father", true], ["Joya de Nicaragua", "Joya de Nicaragua", false], ["Hoyo de Monterrey", "Hoyo de Monterrey", false],
    ["Don Pepin Garcia", "Don Pepin Garcia", false], ["La Aroma de Cuba", "La Aroma de Cuba", false], ["Romeo y Julieta", "Romeo y Julieta", false], ["Cavalier Geneve", "Cavalier Geneve", false], ["Crowned Heads", "Crowned Heads", false],
    ["Aganorsa Leaf", "Aganorsa Leaf", false], ["Arturo Fuente", "Arturo Fuente", false], ["E.P. Carrillo", "E.P. Carrillo", false], ["Latitude Zero", "Latitude Zero", false], ["Southern Draw", "Southern Draw", false],
    ["Liga Privada", "Drew Estate", true], ["Jaime Garcia", "My Father", true], ["Crowned Head", "Crowned Heads", false], ["AJ Fernandez", "AJ Fernandez", false], ["Cuba Aliados", "Cuba Aliados", false],
    ["Alec Bradley", "Alec Bradley", false], ["Crown Heads", "Crowned Heads", false], ["Drew Estate", "Drew Estate", false], ["Montecristo", "Montecristo", false], ["Rocky Patel", "Rocky Patel", false],
    ["Brick House", "Brick House", false], ["Ferio Tego", "Ferio Tego", false], ["Foundation", "Foundation", false], ["RoMa Craft", "RoMa Craft", false], ["Dunbarton", "Dunbarton", false],
    ["Illusione", "Illusione", false], ["L'Atelier", "L'Atelier", false], ["La Aurora", "La Aurora", false], ["My Father", "My Father", false], ["Plasencia", "Plasencia", false],
    ["H. Upmann", "H. Upmann", false], ["Macanudo", "Macanudo", false], ["Partagas", "Partagas", false], ["Davidoff", "Davidoff", false], ["Casdagli", "Casdagli", false],
    ["Caldwell", "Caldwell", false], ["Cavalier", "Cavalier Geneve", false], ["Aladino", "Aladino", false], ["Quesada", "Quesada", false], ["Room101", "Room101", false],
    ["Tatuaje", "Tatuaje", false], ["Camacho", "Camacho", false], ["Perdomo", "Perdomo", false], ["Ashton", "Ashton", false], ["Gurkha", "Gurkha", false],
    ["Padron", "Padron", false], ["Padrón", "Padrón", false], ["Warped", "Warped", false], ["Oliva", "Oliva", false], ["Zino", "Zino", false],
    ["Crux", "Crux", false], ["LADC", "La Aroma de Cuba", false], ["CAO", "CAO", false], ["HVC", "HVC", false], ["Avo", "Avo", false],
  ];
  function splitBrand(full) {
    const t = trim(full), low = t.toLowerCase();
    for (const [prefix, brand, keep] of BRANDS) {
      if (low === prefix.toLowerCase()) return [brand, keep ? t : ''];
      if (low.startsWith(prefix.toLowerCase() + ' ')) return [brand, keep ? t : t.slice(prefix.length).trim()];
    }
    return ['', t];
  }
  function eventID(s) {
    if (id(s)) return id(s);
    const M = (1n << 64n) - 1n, P = 0x100000001b3n, b = [];
    let h1 = 0xcbf29ce484222325n, h2 = 0x84222325cbf29ce4n;
    for (const ch of unescape(encodeURIComponent(s))) { const x = BigInt(ch.charCodeAt(0)); h1 = (h1 ^ x) * P & M; h2 = (h2 * P & M) ^ x; }
    for (const h of [h1, h2]) for (let i = 0n; i < 8n; i++) b.push(Number(h >> 8n * i & 255n));
    b[6] = b[6] & 15 | 80; b[8] = b[8] & 63 | 128;
    return bytesToUUID(b);
  }

  /** Merges inventory rows (and optional purchase history) into S. Safe to run twice on the same export. */
  function importJournal(S, inventory, history) {
    const res = { newCigars: 0, lotsAdded: 0, lotsSkipped: 0, sticksAdded: 0, newHumidors: [], eventsUnmatched: 0, smokesAdded: 0 };
    const humidor = raw => {
      const n = trim(raw);
      if (!n || n.toLowerCase() === 'unassigned') return null;
      let h = S.humidors.find(x => norm(x.name) === norm(n));
      if (!h) { h = makeHumidor({ name: n }); S.humidors.push(h); res.newHumidors.push(n); }
      return h.id;
    };
    const today = iso(midnight(new Date()));
    const items = inventory.map(r => {
      const [brand, name] = splitBrand(r.Name), notes = [trim(r.Comments)], n = Math.trunc(amount(r['Review Count']));
      if (trim(r['Avg Rating'])) notes.push(`Humidor Journal rating: ${trim(r['Avg Rating'])}/5` + (n > 0 ? ` (${plural(n, 'review')})` : ''));
      const q = Math.max(0, Math.trunc(amount(r.Quantity)));
      return { events: [], itemID: trim(r['Item ID']), hum: norm(r.Humidor),
        cigar: makeCigar({ brand, name, ...splitSize(r.Size), wrapper: trim(r.Wrapper), binder: trim(r.Binder), filler: trim(r.Filler), origin: trim(r.Origin).replace(/\.+$/, ''), factory: trim(r.Factory),
          strength: trim(r.Strength), smokeTime: trim(r['Recording Time']), magazineRating: trim(r['Magazine Rating']), notes: notes.filter(Boolean).join('\n') }),
        lot: makeLot({ humidorID: humidor(r.Humidor), quantity: q, dateReceived: localDay(r['Date Added']) || today, boxDate: localDay(r['Box Date']), restDays: 30, pricePaid: amount(r.Cost), retailPrice: amount(r.Price) }) };
    });
    const byID = new Map(), byName = new Map(), idHum = new Map(), nameHum = new Map();
    const push = (m, k, i) => m.has(k) ? m.get(k).push(i) : m.set(k, [i]);
    items.forEach((it, i) => { const n = norm(inventory[i].Name); idHum.set(it.itemID + '|' + it.hum, i); nameHum.set(n + '|' + it.hum, i); push(byID, it.itemID, i); push(byName, n, i); });
    const only = a => a && a.length === 1 ? a[0] : undefined, seen = new Set();
    for (const e of history) {
      const eid = trim(e['Event ID']);
      if (eid) { if (seen.has(eid)) continue; seen.add(eid); }
      const n = norm(e['Item Name']), h = norm(e.Humidor), item = trim(e['Item ID']), when = timestamp(e.Date);
      const i = idHum.get(item + '|' + h) ?? nameHum.get(n + '|' + h) ?? only(byID.get(item)) ?? only(byName.get(n));
      if (i === undefined || !when) { res.eventsUnmatched++; continue; }
      items[i].events.push(makeEvent({ id: eid ? eventID(eid) : uuid(), date: when, type: trim(e['Event Type']), quantity: amount(e.Quantity), price: amount(e.Cost), humidor: trim(e.Humidor) }));
    }
    const existing = new Set(S.cigars.flatMap(c => c.lots.map(l => l.id))), claimed = new Set(), smokeIDs = new Set(S.smokes.map(s => s.id));
    for (const it of items) {
      it.lot.originalQuantity = it.lot.quantity + it.events.filter(e => e.type === 'Review Session').length;
      let c = matching(S, it.cigar);
      if (!c) { c = { ...it.cigar, photos: [], lots: [], history: [] }; S.cigars.push(c); res.newCigars++; }
      // A lot already here (same cigar, humidor and day received) is the same purchase, and is left as it is.
      const close = l => (l.pricePaid === it.lot.pricePaid ? 2 : 0) + (l.originalQuantity === it.lot.originalQuantity || l.quantity === it.lot.quantity ? 1 : 0);
      const dup = c.lots.filter(l => existing.has(l.id) && !claimed.has(l.id) && l.humidorID === it.lot.humidorID && dayKey(l.dateReceived) === dayKey(it.lot.dateReceived))
        .reduce((best, l) => !best || close(l) > close(best) ? l : best, null);
      if (dup) claimed.add(dup.id);
      const lot = dup || it.lot, add = !dup && !(!it.lot.quantity && !it.lot.originalQuantity && c.lots.length);
      if (add) { res.lotsAdded++; res.sticksAdded += it.lot.quantity; } else res.lotsSkipped++;
      const known = new Set(c.history.map(e => e.id)), fresh = it.events.filter(e => !known.has(e.id));
      absorb(c, { ...it.cigar, lots: add ? [it.lot] : [], history: fresh });
      for (const e of fresh) {
        if (e.type !== 'Review Session' || smokeIDs.has(e.id) || S.smokes.some(s => s.cigarID === c.id && dayKey(s.date) === dayKey(e.date))) continue;
        const aged = daysBetween(agingStart(lot), e.date);
        S.smokes.push(makeSmoke({ id: e.id, date: e.date, cigarID: c.id, lotID: lot.id, brand: c.brand, name: c.name, vitola: c.vitola, wrapper: c.wrapper, humidor: e.humidor,
          price: e.price > 0 ? e.price : lot.pricePaid, agedDays: aged >= 0 ? aged : null, imported: true }));
        smokeIDs.add(e.id); res.smokesAdded++;
      }
    }
    return res;
  }

  return { UNASSIGNED, STRENGTHS, FLAVORS, REST_PRESETS, SCORES, BANDS, sum, avg, ci, plural, uuid, iso, midnight, daysBetween, dayKey, setDay, shortDate, shortAge, agingText,
    makeLot, makeCigar, makeSmoke, makeHumidor, readFile, empty, agingStart, agingDays, readyDate, isReady, restLeft, restDone, quantity, stockLots, displayName, title, brandKey, sizeText, band,
    active, trashed, cigar, humidorName, scopeHumidor, cigarsIn, sticksIn, entry, entries, query, nextUp, smokesOf, averageRatings, average, toReview, isUnreviewed, unreviewedSmokes, canReview, suggestions,
    deleteHumidor, moveHumidor, restoreCigar, merge, restingLots, moveLot, REASONS, takeable, split, smokeSeveral, takeOut, matching, validLines, addBatch, logSmoke, updateSmoke, withReview, clearToReview, sourceLot, deleteSmoke, inventoryCSV, smokeCSV, wrapperFamily, groups, agingTrend, readJournal, importJournal };
})();
