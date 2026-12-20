/* Garage Build Sheets — engine (store.js).
 * Plain JavaScript, no dependencies. Pure logic: data model,
 * validation, lifecycle math, money masking, sheet renderers,
 * share text/card model, QR payload, QR encoder, export/import,
 * and seed data. No DOM, no IndexedDB, no canvas here — the
 * browser shell (app.js) owns all of that. Node can require this
 * file directly: node test.js.
 *
 * Rules this file enforces:
 * - Money is NEVER formatted except through fmtMoney(bike, n).
 *   Every sheet renderer, the share text, and the export all route
 *   through it (or scrubMoney for free text). When a bike hides
 *   money, no dollar figure may appear anywhere for that bike.
 * - The sheet footer is ONE shared function (sheetFoot) used by
 *   every style renderer, so a footer can never leak dollars in
 *   one style while masked in the others.
 * - One canonical lifecycle stage per mod (idea → planned →
 *   purchased → installed). No legacy status field.
 */
'use strict';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

var APP_VERSION = '1.0.6';
var CACHE_NAME = 'garage-build-sheets-v12';

var STYLES = [
  { id: 'treatment1990', name: '1990 Treatment',
    tag: 'House look', desc: 'Gloss tank black, chrome, purple. The Pocket Garage house look.',
    swatches: ['#070709', '#e8e8ec', '#9d6bff'] },
  { id: 'magazine', name: 'Magazine Feature',
    tag: 'Easyriders rundown', desc: 'White page, big photo, spec rundown grouped by section like a magazine feature.',
    swatches: ['#ffffff', '#111111', '#b3261e'] },
  { id: 'manual', name: 'Shop Manual',
    tag: 'Old manual page', desc: 'Aged cream paper, typewriter type, a "Shop copy" stamp.',
    swatches: ['#f4efe4', '#211d18', '#b3261e'] },
  { id: 'hotbike', name: 'Hot Bike Gloss',
    tag: 'Modern gloss', desc: 'Full color, giant white condensed headlines, red accents — off the Feb 2015 Hot Bike cover.',
    swatches: ['#111111', '#ffffff', '#d42a1e'] },
  { id: 'newsprint', name: 'B&W Newsprint',
    tag: 'Early Easyriders', desc: 'Black-and-white halftone photos, newsprint paper, bold condensed headlines, roundup block.',
    swatches: ['#efece4', '#111111', '#555555'] },
  { id: 'jammer', name: "Jammer's Catalog",
    tag: 'Handbook pages', desc: 'Cream paper, bold condensed headers in black, red and blue, dot-leader part lists.',
    swatches: ['#f7f2df', '#111111', '#1c4ed8'] }
];
var DEFAULT_STYLE = 'treatment1990';

/* Sibling Pocket Garage apps a build sheet can link to. Each keeps
 * its own bike list and its own JSON export, and none accepts a bike
 * via URL, so the jump links below open the app and the user picks
 * the bike there. What Stage 2 adds is the shared roster (see the
 * roster section below): one roster entry per build, holding the
 * bike's identity in each sibling app, so the same physical bike is
 * ONE bike across all four apps instead of a fresh name match in
 * each place. The live URLs are the published Pages sites. */
var LINKED_APPS = [
  { id: 'maintenance', name: 'Bike Maintenance Log',
    blurb: 'Service history — tasks, intervals, what was done and when.',
    url: 'https://joshuapopps.github.io/bike-maintenance-log-pwa/' },
  { id: 'carb', name: 'Carb Tune Journal',
    blurb: 'Carb setups — jetting, baselines, and how each change ran.',
    url: 'https://joshuapopps.github.io/carb-tune-journal-pwa/' },
  { id: 'timing', name: 'Ignition Timing Helper',
    blurb: 'Timing logs — static and dynamic timing jobs, Dyna 2000i curves.',
    url: 'https://joshuapopps.github.io/ignition-timing-helper/' }
];
function linkedAppById(id) {
  for (var i = 0; i < LINKED_APPS.length; i++) if (LINKED_APPS[i].id === id) return LINKED_APPS[i];
  return null;
}

var STAGES = ['idea', 'planned', 'purchased', 'installed'];
var STAGE_LABELS = { idea: 'Idea', planned: 'Planned', purchased: 'Purchased', installed: 'Installed' };
/* Progress weights — a mod counts for this much of "built". */
var STAGE_WEIGHTS = { idea: 0, planned: 0.25, purchased: 0.55, installed: 1 };

var CATEGORIES = ['Engine', 'Carb & Fuel', 'Ignition & Electrical', 'Exhaust',
  'Frame & Chassis', 'Wheels & Brakes', 'Paint & Tins', 'Controls & Seat', 'Other'];
/* Magazine Feature groups mods under these headings. */
var MAG_GROUPS = ['Engine', 'Frame', 'Front End', 'Wheels', 'Paint', 'Accessories'];
var MAG_GROUP_MAP = {
  'Engine': 'Engine', 'Carb & Fuel': 'Engine', 'Ignition & Electrical': 'Engine',
  'Exhaust': 'Engine', 'Frame & Chassis': 'Frame', 'Wheels & Brakes': 'Wheels',
  'Paint & Tins': 'Paint', 'Controls & Seat': 'Accessories', 'Other': 'Accessories'
};

var SEVERITIES = ['low', 'medium', 'high', 'critical'];
var SEVERITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical — do not ride' };

var PHASES = ['before', 'during', 'after'];
var PHASE_LABELS = { before: 'Before', during: 'During', after: 'After' };

/* Default photo-tag spots (percent across/down the hero photo),
 * keyed by what the mod name sounds like. Spots assume a full
 * side-profile photo with the front wheel on the right. */
var TAG_SPOTS = [
  { re: /carb|super e|intake|air cleaner|linkert|cv40/i, x: 58, y: 58 },
  { re: /dyna|ignition|rewire|wiring|coil|voes/i, x: 50, y: 48 },
  { re: /seat/i, x: 40, y: 50 },
  { re: /fender/i, x: 22, y: 58 },
  { re: /springer|fork/i, x: 72, y: 42 },
  { re: /exhaust|pipe|muffler/i, x: 55, y: 73 },
  { re: /brake|reservoir/i, x: 20, y: 70 },
  { re: /bar|grip|mirror|control/i, x: 70, y: 31 },
  { re: /tank|tin|paint/i, x: 60, y: 46 },
  { re: /title|lien|mvd|paper/i, x: 50, y: 58 }
];

function styleById(id) {
  for (var i = 0; i < STYLES.length; i++) if (STYLES[i].id === id) return STYLES[i];
  return STYLES[0];
}
function tagSpotFor(name) {
  for (var i = 0; i < TAG_SPOTS.length; i++) {
    if (TAG_SPOTS[i].re.test(name || '')) return { x: TAG_SPOTS[i].x, y: TAG_SPOTS[i].y };
  }
  return { x: 50, y: 50 };
}

/* Photo-tag drag math (pure — no DOM). Pins live at percent
 * coordinates across/down the hero photo. New pins are clamped to
 * 2–98% by the hero-click handler; dragging uses the same bounds
 * so a pin can never leave the photo. */
var TAG_MIN = 2, TAG_MAX = 98, TAP_SLOP_PX = 6;
function clampTagValue(v) {
  var n = numOr(v, 50);
  if (n < TAG_MIN) return TAG_MIN;
  if (n > TAG_MAX) return TAG_MAX;
  return Math.round(n);
}
/* Client coords -> percent tag position inside the hero photo.
 * rect is the hero image's bounding rect. A zero-size rect (photo
 * not laid out yet) falls back to the centre. */
function tagPointFromClient(clientX, clientY, rect) {
  if (!rect || !rect.width || !rect.height) return { x: 50, y: 50 };
  return {
    x: clampTagValue(((clientX - rect.left) / rect.width) * 100),
    y: clampTagValue(((clientY - rect.top) / rect.height) * 100)
  };
}
/* True while the pointer has barely moved — still a tap, so the
 * pin's click opens the mod popup instead of moving the pin. */
function isTapGesture(dx, dy) {
  return Math.hypot(numOr(dx, 0), numOr(dy, 0)) < TAP_SLOP_PX;
}
/* Move a mod's tag to a clamped percent position. Returns the tag. */
function moveTag(mod, x, y) {
  if (!mod) throw new Error('moveTag needs a mod.');
  mod.tag = { x: clampTagValue(x), y: clampTagValue(y) };
  return mod.tag;
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function newId(prefix) {
  return (prefix || 'id') + '-' + Date.now().toString(36) +
    '-' + Math.floor(Math.random() * 0xffffff).toString(36);
}
function todayISO() {
  var d = new Date();
  function p(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function esc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function isDateStr(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
}
function numOr(n, fallback) {
  var v = Number(n);
  return isFinite(v) ? v : fallback;
}

/* ------------------------------------------------------------------ */
/* Money — THE choke point. Nothing formats a dollar except here.     */
/* ------------------------------------------------------------------ */

/* Plain formatter. Callers must NOT use this directly for display —
 * use fmtMoney so the hide-money toggle is honored. */
function money(n) {
  var v = numOr(n, 0);
  var sign = v < 0 ? '-' : '';
  var abs = Math.abs(v);
  var dollars = Math.floor(abs);
  var cents = Math.round((abs - dollars) * 100);
  if (cents === 100) { dollars += 1; cents = 0; }
  var ds = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + '$' + ds + (cents ? '.' + (cents < 10 ? '0' : '') + cents : '');
}

/* THE masking helper: every dollar on screen, in a download, in an
 * export, and on the share card goes through this one function. */
function fmtMoney(bike, n) {
  if (bike && bike.hideMoney) return 'Hidden';
  return money(n);
}

/* Scrub dollar amounts out of free text (notes, mod notes, issue
 * detail, story). "$1,250", "$45.50", "$300" → "Hidden". */
var MONEY_RE = /\$\s?\d[\d,]*(?:\.\d{1,2})?/g;
function scrubMoney(text, hide) {
  if (!hide) return text || '';
  return String(text || '').replace(MONEY_RE, 'Hidden');
}
/* True when a string still contains a dollar amount. Used by tests
 * to prove a hidden-money render leaks nothing. */
function hasDollarAmount(s) {
  return /\$\s?\d/.test(String(s || ''));
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function validateBike(b) {
  if (!b || typeof b !== 'object') throw new Error('Bike must be an object.');
  if (typeof b.id !== 'string' || !b.id.trim()) throw new Error('Bike needs an id.');
  if (typeof b.name !== 'string' || !b.name.trim()) throw new Error('Bike needs a name.');
  if (typeof b.base !== 'string' || !b.base.trim()) throw new Error('Bike needs a base (year/make/model).');
  if (STYLES.map(function (s) { return s.id; }).indexOf(b.styleId) === -1) throw new Error('Unknown style: ' + b.styleId);
  if (typeof b.hideMoney !== 'boolean') throw new Error('Bike hideMoney must be true/false.');
  if (b.rosterId !== undefined && (typeof b.rosterId !== 'string' || !b.rosterId.trim())) throw new Error('Bike rosterId must be a string.');
  if (!Array.isArray(b.specs) || b.specs.length === 0) throw new Error('Bike needs a specs list.');
  b.specs.forEach(function (sp) {
    if (typeof sp.label !== 'string' || typeof sp.value !== 'string') throw new Error('Spec needs label and value strings.');
  });
  /* Linked-app summaries are optional. When present, each must be a
   * valid summary for a known sibling app (or null). */
  if (b.links !== undefined && b.links !== null) {
    if (typeof b.links !== 'object' || Array.isArray(b.links)) throw new Error('Bike links must be an object.');
    Object.keys(b.links).forEach(function (k) {
      if (!linkedAppById(k)) throw new Error('Unknown linked app: ' + k);
      if (b.links[k] !== null) validateLinkSummary(k, b.links[k]);
    });
  }
  return true;
}
function validateMod(m) {
  if (!m || typeof m !== 'object') throw new Error('Mod must be an object.');
  if (typeof m.id !== 'string' || !m.id.trim()) throw new Error('Mod needs an id.');
  if (typeof m.bikeId !== 'string' || !m.bikeId.trim()) throw new Error('Mod needs a bikeId.');
  if (typeof m.name !== 'string' || !m.name.trim()) throw new Error('Mod needs a name.');
  if (CATEGORIES.indexOf(m.cat) === -1) throw new Error('Unknown mod category: ' + m.cat);
  if (STAGES.indexOf(m.stage) === -1) throw new Error('Unknown mod stage: ' + m.stage);
  if (m.date && !isDateStr(m.date)) throw new Error('Mod date must be YYYY-MM-DD.');
  var c = numOr(m.cost, NaN);
  if (isNaN(c) || c < 0) throw new Error('Mod cost must be a number ≥ 0.');
  var h = numOr(m.hours, NaN);
  if (isNaN(h) || h < 0) throw new Error('Mod hours must be a number ≥ 0.');
  if (m.vendorUrl && !/^https?:\/\//.test(m.vendorUrl)) throw new Error('Vendor link must start with http:// or https://.');
  if (m.tag && (numOr(m.tag.x, -1) < 0 || numOr(m.tag.x, 101) > 100 ||
      numOr(m.tag.y, -1) < 0 || numOr(m.tag.y, 101) > 100)) throw new Error('Photo tag must be 0–100%.');
  if (m.wiringPlan !== undefined && m.wiringPlan !== null) {
    try { validatePocketWiringPlan(m.wiringPlan); }
    catch (e) { throw new Error('Mod wiring plan is not valid: ' + e.message); }
  }
  return true;
}
function validatePhoto(p) {
  if (!p || typeof p !== 'object') throw new Error('Photo must be an object.');
  if (typeof p.id !== 'string' || !p.id.trim()) throw new Error('Photo needs an id.');
  if (typeof p.bikeId !== 'string' || !p.bikeId.trim()) throw new Error('Photo needs a bikeId.');
  if (PHASES.indexOf(p.phase) === -1) throw new Error('Unknown photo phase: ' + p.phase);
  return true;
}
function validateNote(n) {
  if (!n || typeof n !== 'object') throw new Error('Note must be an object.');
  if (typeof n.id !== 'string' || !n.id.trim()) throw new Error('Note needs an id.');
  if (typeof n.bikeId !== 'string' || !n.bikeId.trim()) throw new Error('Note needs a bikeId.');
  if (!isDateStr(n.date)) throw new Error('Note date must be YYYY-MM-DD.');
  if (typeof n.title !== 'string' || !n.title.trim()) throw new Error('Note needs a headline.');
  if (typeof n.body !== 'string' || !n.body.trim()) throw new Error('Note needs a body.');
  return true;
}
function validateIssue(i) {
  if (!i || typeof i !== 'object') throw new Error('Issue must be an object.');
  if (typeof i.id !== 'string' || !i.id.trim()) throw new Error('Issue needs an id.');
  if (typeof i.bikeId !== 'string' || !i.bikeId.trim()) throw new Error('Issue needs a bikeId.');
  if (typeof i.title !== 'string' || !i.title.trim()) throw new Error('Issue needs a title.');
  if (SEVERITIES.indexOf(i.severity) === -1) throw new Error('Unknown severity: ' + i.severity);
  if (!isDateStr(i.date)) throw new Error('Issue date must be YYYY-MM-DD.');
  if (i.status !== 'open' && i.status !== 'resolved') throw new Error('Issue status must be open or resolved.');
  if (i.status === 'resolved' && !isDateStr(i.resolvedDate)) throw new Error('A resolved issue needs a resolved date.');
  return true;
}
function emptyStore() {
  return { version: 1, bikes: [], mods: [], photos: [], notes: [], issues: [], roster: [], selectedBikeId: null };
}

/* ------------------------------------------------------------------ */
/* Edit helpers — apply an edit in place, keeping every field the     */
/* form does not carry. The app shell calls these from its submit     */
/* handlers; node tests them directly. A build grows over time, so   */
/* everything in it must stay editable: a note keeps its original    */
/* date, a resolved issue keeps its status and fix, a photo keeps    */
/* its blob. Bad values never overwrite good ones — the old value    */
/* stands and validation still runs.                                 */
/* ------------------------------------------------------------------ */

function applyNoteEdit(note, data) {
  if (!note) throw new Error('applyNoteEdit needs a note.');
  note.title = String(data.title || '').trim();
  note.body = String(data.body || '').trim();
  validateNote(note); /* date, id, bikeId untouched */
  return note;
}
function applyIssueEdit(issue, data) {
  if (!issue) throw new Error('applyIssueEdit needs an issue.');
  issue.title = String(data.title || '').trim();
  if (SEVERITIES.indexOf(data.severity) !== -1) issue.severity = data.severity;
  if (isDateStr(data.date)) issue.date = data.date;
  issue.detail = String(data.detail || '').trim();
  validateIssue(issue); /* status, fix, resolvedDate, photoId untouched */
  return issue;
}
function applyPhotoEdit(photo, data) {
  if (!photo) throw new Error('applyPhotoEdit needs a photo.');
  photo.caption = String(data.caption || '').trim();
  if (PHASES.indexOf(data.phase) !== -1) photo.phase = data.phase;
  validatePhoto(photo); /* id, bikeId, blob/dataUrl untouched */
  return photo;
}
function validateStore(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('Store must be an object.');
  if (s.version !== 1) throw new Error('Store version must be 1.');
  ['bikes', 'mods', 'photos', 'notes', 'issues'].forEach(function (k) {
    if (!Array.isArray(s[k])) throw new Error('Store needs a ' + k + ' array.');
  });
  s.bikes.forEach(validateBike);
  s.mods.forEach(validateMod);
  s.photos.forEach(validatePhoto);
  s.notes.forEach(validateNote);
  s.issues.forEach(validateIssue);
  /* The roster is optional in a stored file — a garage saved before
   * the roster has none, and migrateStore adds it on load. When one
   * is present it must be sound, and every bike's rosterId must
   * point at a real entry. */
  if (s.roster !== undefined) {
    if (!Array.isArray(s.roster)) throw new Error('Store roster must be an array.');
    s.roster.forEach(validateRosterEntry);
    var rosterIds = {};
    s.roster.forEach(function (e) {
      if (rosterIds[e.id]) throw new Error('Duplicate roster entry: ' + e.id);
      rosterIds[e.id] = true;
    });
    s.bikes.forEach(function (b) {
      if (b.rosterId && !rosterIds[b.rosterId]) throw new Error('Bike points at a missing roster entry.');
    });
  }
  var bikeIds = {};
  s.bikes.forEach(function (b) { bikeIds[b.id] = true; });
  s.mods.forEach(function (m) { if (!bikeIds[m.bikeId]) throw new Error('Mod points at a missing bike.'); });
  s.photos.forEach(function (p) { if (!bikeIds[p.bikeId]) throw new Error('Photo points at a missing bike.'); });
  s.notes.forEach(function (n) { if (!bikeIds[n.bikeId]) throw new Error('Note points at a missing bike.'); });
  s.issues.forEach(function (i) { if (!bikeIds[i.bikeId]) throw new Error('Issue points at a missing bike.'); });
  return true;
}

/* ------------------------------------------------------------------ */
/* Lifecycle math                                                      */
/* ------------------------------------------------------------------ */

function modsFor(store, bikeId) {
  return store.mods.filter(function (m) { return m.bikeId === bikeId; });
}
function photosFor(store, bikeId) {
  return store.photos.filter(function (p) { return p.bikeId === bikeId; });
}
function notesFor(store, bikeId) {
  return store.notes.filter(function (n) { return n.bikeId === bikeId; })
    .sort(function (a, b) { return b.date < a.date ? -1 : b.date > a.date ? 1 : 0; });
}
function issuesFor(store, bikeId) {
  return store.issues.filter(function (i) { return i.bikeId === bikeId; });
}
function openIssues(store, bikeId) {
  return issuesFor(store, bikeId).filter(function (i) { return i.status === 'open'; });
}
/* Invested = Purchased + Installed only. Ideas and planned parts
 * sit on the sheet total only. */
function invested(mods) {
  var sum = 0;
  mods.forEach(function (m) {
    if (m.stage === 'purchased' || m.stage === 'installed') sum += numOr(m.cost, 0);
  });
  return Math.round(sum * 100) / 100;
}
function sheetTotal(mods) {
  var sum = 0;
  mods.forEach(function (m) { sum += numOr(m.cost, 0); });
  return Math.round(sum * 100) / 100;
}
function totalHours(mods) {
  var sum = 0;
  mods.forEach(function (m) { sum += numOr(m.hours, 0); });
  return Math.round(sum * 10) / 10;
}
/* Progress = mean of the stage weights. A bike with no mods sits at
 * 5% — a sheet just created, nothing wrenched yet. */
function progressPct(mods) {
  if (!mods.length) return 5;
  var sum = 0;
  mods.forEach(function (m) { sum += STAGE_WEIGHTS[m.stage] || 0; });
  return Math.round((sum / mods.length) * 100);
}
function installedCount(mods) {
  return mods.filter(function (m) { return m.stage === 'installed'; }).length;
}
function stageCounts(mods) {
  var out = { idea: 0, planned: 0, purchased: 0, installed: 0 };
  mods.forEach(function (m) { out[m.stage]++; });
  return out;
}
function modsByCategory(mods) {
  var groups = {};
  mods.forEach(function (m) {
    var g = MAG_GROUP_MAP[m.cat] || 'Accessories';
    (groups[g] = groups[g] || []).push(m);
  });
  return groups;
}

/* ------------------------------------------------------------------ */
/* QR encoder — byte mode, error-correction level L, versions 1–10.   */
/* Zero dependencies, written to the ISO 18004 layout: Galois field   */
/* GF(256) Reed–Solomon, format/version info, all 8 masks with the    */
/* standard penalty evaluation. Verified by decoding with jsQR in    */
/* the test run (see TESTING.md) — a code that does not scan fails.   */
/* ------------------------------------------------------------------ */

/* EC table, level L: [total codewords, EC codewords per block,
 * group-1 block count, group-1 data codewords per block,
 * group-2 block count, group-2 data codewords per block]. */
var QR_TABLE_L = {
  1: [26, 7, 1, 19, 0, 0],
  2: [44, 10, 1, 34, 0, 0],
  3: [70, 15, 1, 55, 0, 0],
  4: [100, 20, 1, 80, 0, 0],
  5: [134, 26, 1, 108, 0, 0],
  6: [172, 18, 2, 68, 0, 0],
  7: [196, 20, 2, 78, 0, 0],
  8: [242, 24, 2, 97, 0, 0],
  9: [292, 30, 2, 116, 0, 0],
  10: [346, 18, 2, 68, 2, 69]
};
var QR_FORMAT_L = [0x77C4, 0x72F3, 0x7DAA, 0x789D, 0x662F, 0x6318, 0x6C41, 0x6976];
var QR_VERSION_INFO = { 7: 0x07C94, 8: 0x085BC, 9: 0x09A99, 10: 0x0A4D3 };
var QR_ALIGN = {
  2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
  7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
};
var QR_MAX_VERSION = 10;

function qrByteCapacity(version) {
  var t = QR_TABLE_L[version];
  var dataCodewords = t[2] * t[3] + t[4] * t[5];
  var countBits = version < 10 ? 8 : 16;
  return Math.floor((dataCodewords * 8 - 4 - countBits - 4) / 8);
}
function qrUtf8(str) {
  var bytes = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) { bytes.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F)); }
    else if (c >= 0xD800 && c < 0xDC00 && i + 1 < str.length) {
      var c2 = str.charCodeAt(i + 1);
      if (c2 >= 0xDC00 && c2 < 0xE000) {
        var cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
        bytes.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F),
          0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
        i++;
      } else bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
    } else bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
  }
  return bytes;
}

/* --- Galois field GF(256), primitive polynomial 0x11D --- */
var QR_EXP = [], QR_LOG = [];
(function () {
  var x = 1;
  for (var i = 0; i < 255; i++) {
    QR_EXP[i] = x;
    QR_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11D;
  }
  QR_EXP[255] = QR_EXP[0];
})();
function qrGfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return QR_EXP[(QR_LOG[a] + QR_LOG[b]) % 255];
}
function qrRsGenerator(degree) {
  var poly = [1];
  for (var i = 0; i < degree; i++) {
    var next = new Array(poly.length + 1).fill(0);
    for (var j = 0; j < poly.length; j++) {
      next[j] ^= qrGfMul(poly[j], QR_EXP[i]);
      next[j + 1] ^= poly[j];
    }
    poly = next;
  }
  return poly;
}
function qrRsRemainder(data, degree) {
  var gen = qrRsGenerator(degree); /* low-to-high coefficients */
  var res = new Array(degree).fill(0);
  for (var i = 0; i < data.length; i++) {
    var factor = data[i] ^ res[0];
    res.shift();
    res.push(0);
    /* Generator coefficients high-to-low, excluding the leading
     * x^degree term: gen[degree-1] .. gen[0]. */
    for (var j = 0; j < degree; j++) res[j] ^= qrGfMul(gen[degree - 1 - j], factor);
  }
  return res;
}

/* --- Bit stream: mode 0100, byte count, data, terminator, pad --- */
function qrBitStream(bytes, dataCodewords, version) {
  var bits = [];
  function put(val, len) {
    for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  }
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (var i = 0; i < bytes.length; i++) put(bytes[i], 8);
  var capacity = dataCodewords * 8;
  var term = Math.min(4, capacity - bits.length);
  for (var t = 0; t < term; t++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  var pad = [0xEC, 0x11], pi = 0;
  while (bits.length < capacity) {
    put(pad[pi % 2], 8);
    pi++;
  }
  var out = [];
  for (var b = 0; b < bits.length; b += 8) {
    var v = 0;
    for (var k = 0; k < 8; k++) v = (v << 1) | bits[b + k];
    out.push(v);
  }
  return out;
}
function qrInterleave(dataCodewords, table) {
  var total = table[0], ec = table[1];
  var g1n = table[2], g1d = table[3], g2n = table[4], g2d = table[5];
  var blocks = [], off = 0;
  for (var i = 0; i < g1n; i++) { blocks.push(dataCodewords.slice(off, off + g1d)); off += g1d; }
  for (var j = 0; j < g2n; j++) { blocks.push(dataCodewords.slice(off, off + g2d)); off += g2d; }
  var ecc = blocks.map(function (b) { return qrRsRemainder(b, ec); });
  var out = [];
  var maxData = Math.max(g1d, g2d);
  for (var k = 0; k < maxData; k++) {
    blocks.forEach(function (b) { if (k < b.length) out.push(b[k]); });
  }
  for (var e = 0; e < ec; e++) {
    ecc.forEach(function (c) { out.push(c[e]); });
  }
  return out;
}

/* --- Matrix build --- */
function qrMaskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
    case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
    case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
  }
  return false;
}
function qrPenalty(modules) {
  var size = modules.length, score = 0, r, c, i, run, color, k;
  function runScore(len) { return len >= 5 ? 3 + (len - 5) : 0; }
  for (r = 0; r < size; r++) {
    run = 1; color = modules[r][0];
    for (c = 1; c < size; c++) {
      if (modules[r][c] === color) run++;
      else { score += runScore(run); run = 1; color = modules[r][c]; }
    }
    score += runScore(run);
  }
  for (c = 0; c < size; c++) {
    run = 1; color = modules[0][c];
    for (r = 1; r < size; r++) {
      if (modules[r][c] === color) run++;
      else { score += runScore(run); run = 1; color = modules[r][c]; }
    }
    score += runScore(run);
  }
  for (r = 0; r < size - 1; r++) {
    for (c = 0; c < size - 1; c++) {
      var v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3;
    }
  }
  function finderLike(line) {
    var n = line.length;
    var patA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    var patB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    function matches(pat, at) {
      for (var k = 0; k < 11; k++) if (line[at + k] !== pat[k]) return false;
      return true;
    }
    function lightBefore(at, count) {
      if (at < count) return false;
      for (var k = 1; k <= count; k++) if (line[at - k] !== 0) return false;
      return true;
    }
    function lightAfter(at, count) {
      if (at + 11 + count > n) return false;
      for (var k = 0; k < count; k++) if (line[at + 11 + k] !== 0) return false;
      return true;
    }
    for (i = 0; i + 11 <= n; i++) {
      if ((matches(patA, i) && lightBefore(i, 4)) ||
          (matches(patB, i) && lightAfter(i, 4))) score += 40;
    }
  }
  for (r = 0; r < size; r++) finderLike(modules[r]);
  for (c = 0; c < size; c++) {
    var col = [];
    for (r = 0; r < size; r++) col.push(modules[r][c]);
    finderLike(col);
  }
  var dark = 0;
  for (r = 0; r < size; r++) for (c = 0; c < size; c++) if (modules[r][c]) dark++;
  var pct = (dark * 100) / (size * size);
  var dev = Math.floor(Math.abs(pct - 50) / 5);
  score += dev * 10;
  return score;
}

/* Encode text to a QR matrix. Returns {version, size, modules}
 * where modules is an array of rows of 0/1. Throws when the text
 * does not fit in version 10 level L. */
function qrEncode(text) {
  var bytes = qrUtf8(text);
  var version = -1;
  for (var v = 1; v <= QR_MAX_VERSION; v++) {
    if (bytes.length <= qrByteCapacity(v)) { version = v; break; }
  }
  if (version === -1) throw new Error('Text too long for a QR code (max ' + qrByteCapacity(QR_MAX_VERSION) + ' bytes).');
  var table = QR_TABLE_L[version];
  var dataCodewords = table[2] * table[3] + table[4] * table[5];
  var data = qrBitStream(bytes, dataCodewords, version);
  var remByVersion = { 2: 7, 3: 7, 4: 7, 5: 7, 6: 7 };
  var inter = qrInterleave(data, table);
  var allBits = [];
  inter.forEach(function (cw) {
    for (var i = 7; i >= 0; i--) allBits.push((cw >>> i) & 1);
  });
  for (var rb = 0; rb < (remByVersion[version] || 0); rb++) allBits.push(0);

  var size = 21 + (version - 1) * 4;
  var modules = [], isFunc = [];
  for (var r = 0; r < size; r++) {
    modules.push(new Array(size).fill(0));
    isFunc.push(new Array(size).fill(false));
  }
  function set(r, c, val, func) {
    modules[r][c] = val ? 1 : 0;
    if (func) isFunc[r][c] = true;
  }
  function finder(cx, cy) {
    for (var dr = -4; dr <= 4; dr++) {
      for (var dc = -4; dc <= 4; dc++) {
        var rr = cy + dr, cc = cx + dc;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        var d = Math.max(Math.abs(dr), Math.abs(dc));
        set(rr, cc, d !== 2 && d !== 4, true);
      }
    }
  }
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  for (var i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0, true);
    set(i, 6, i % 2 === 0, true);
  }
  (QR_ALIGN[version] || []).forEach(function (cy) {
    (QR_ALIGN[version] || []).forEach(function (cx) {
      var overlap = (Math.abs(cx - 3) <= 4 && Math.abs(cy - 3) <= 4) ||
        (Math.abs(cx - (size - 4)) <= 4 && Math.abs(cy - 3) <= 4) ||
        (Math.abs(cx - 3) <= 4 && Math.abs(cy - (size - 4)) <= 4);
      if (overlap) return;
      for (var dr = -2; dr <= 2; dr++) {
        for (var dc = -2; dc <= 2; dc++) {
          set(cy + dr, cx + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1, true);
        }
      }
    });
  });
  set(size - 8, 8, 1, true);
  if (version >= 7) {
    var rem = QR_VERSION_INFO[version];
    for (var vi = 0; vi < 18; vi++) {
      var bit = (rem >>> vi) & 1;
      var a = size - 11 + (vi % 3), b = Math.floor(vi / 3);
      set(a, b, bit, true);
      set(b, a, bit, true);
    }
  }
  /* Reserve the format-info positions BEFORE data placement, or
   * data bits written there get clobbered when the format info
   * is drawn after masking. Values are filled in later. */
  for (var fi = 0; fi <= 5; fi++) set(8, fi, 0, true);
  set(8, 7, 0, true);
  set(8, 8, 0, true);
  set(7, 8, 0, true);
  for (var fj = 9; fj < 15; fj++) set(14 - fj, 8, 0, true);
  /* Second copy: vertical strip rows size-1..size-7, horizontal
   * strip cols size-8..size-1. The dark module at (size-8, 8)
   * is NOT part of the format strip. */
  for (var fk = 0; fk < 7; fk++) set(size - 1 - fk, 8, 0, true);
  for (var fl = 7; fl < 15; fl++) set(8, size - 15 + fl, 0, true);
  /* Data placement: zigzag up/down in 2-column bands, skipping col 6. */
  var bitIdx = 0;
  var upward = true;
  for (var col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (var rowStep = 0; rowStep < size; rowStep++) {
      var row = upward ? size - 1 - rowStep : rowStep;
      for (var cc = 0; cc < 2; cc++) {
        var ccol = col - cc;
        if (isFunc[row][ccol]) continue;
        var bit = bitIdx < allBits.length ? allBits[bitIdx] : 0;
        set(row, ccol, bit, false);
        bitIdx++;
      }
    }
    upward = !upward;
  }
  /* Pick the best mask by the standard penalty score. */
  var bestMask = 0, bestScore = Infinity, bestModules = null;
  for (var mask = 0; mask < 8; mask++) {
    var trial = modules.map(function (row) { return row.slice(); });
    for (var mr = 0; mr < size; mr++) {
      for (var mc = 0; mc < size; mc++) {
        if (!isFunc[mr][mc] && qrMaskBit(mask, mr, mc)) trial[mr][mc] ^= 1;
      }
    }
    var s = qrPenalty(trial);
    if (s < bestScore) { bestScore = s; bestMask = mask; bestModules = trial; }
  }
  modules = bestModules;
  /* Format info (level L row). Bits are placed MSB-first along the
   * standard layout: bit 14 at (8,0), bit 0 at (0,8). */
  var fmt = QR_FORMAT_L[bestMask];
  function fbit(x, k) { return (x >>> k) & 1; }
  for (var fi = 0; fi <= 5; fi++) set(8, fi, fbit(fmt, 14 - fi), true);
  set(8, 7, fbit(fmt, 8), true);
  set(8, 8, fbit(fmt, 7), true);
  set(7, 8, fbit(fmt, 6), true);
  for (var fj = 9; fj < 15; fj++) set(14 - fj, 8, fbit(fmt, 14 - fj), true);
  /* Second copy: bit 14 at (size-1, 8) up to bit 8 at (size-7, 8),
   * then bit 7 at (8, size-8) across to bit 0 at (8, size-1). */
  for (var fk = 0; fk < 7; fk++) set(size - 1 - fk, 8, fbit(fmt, 14 - fk), true);
  for (var fl = 7; fl < 15; fl++) set(8, size - 15 + fl, fbit(fmt, 14 - fl), true);
  return { version: version, size: size, modules: modules, mask: bestMask };
}
function qrToSvg(text, scale) {
  var q = qrEncode(text);
  var s = scale || 4;
  var quiet = 4;
  var dim = (q.size + quiet * 2) * s;
  var rects = [];
  for (var r = 0; r < q.size; r++) {
    for (var c = 0; c < q.size; c++) {
      if (q.modules[r][c]) {
        rects.push('<rect x="' + ((c + quiet) * s) + '" y="' + ((r + quiet) * s) +
          '" width="' + s + '" height="' + s + '"/>');
      }
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim +
    '" role="img" aria-label="QR code for this build"><rect width="' + dim + '" height="' + dim +
    '" fill="#fff"/>' + rects.join('') + '</svg>';
}

/* QR payload for a bike: compact JSON of the shared sheet (no
 * photos — those travel in the JSON export). Money is omitted
 * entirely when the bike hides it, never written as "Hidden".
 * Falls back to a short plain-text summary when the JSON is too
 * long for a version-10 code. */
function qrPayload(bike, ctx) {
  var mods = ctx.mods || [];
  var top = mods.slice().sort(function (a, b) {
    var wa = STAGE_WEIGHTS[a.stage] || 0, wb = STAGE_WEIGHTS[b.stage] || 0;
    if (wb !== wa) return wb - wa;
    return numOr(b.cost, 0) - numOr(a.cost, 0);
  }).slice(0, 3).map(function (m) { return [m.name, m.stage]; });
  var obj = {
    n: bike.name, b: bike.base, s: styleById(bike.styleId).name,
    p: progressPct(mods), m: mods.length, i: installedCount(mods), top: top
  };
  if (!bike.hideMoney) { obj.v = invested(mods); obj.t = sheetTotal(mods); }
  var json = JSON.stringify(obj);
  if (qrUtf8(json).length <= qrByteCapacity(QR_MAX_VERSION)) return json;
  var text = bike.name + ' — ' + bike.base + ' — ' + obj.s + ' — ' +
    obj.p + '% built, ' + obj.m + ' mods';
  if (!bike.hideMoney) text += ' — ' + money(obj.v) + ' invested of ' + money(obj.t);
  if (qrUtf8(text).length > qrByteCapacity(QR_MAX_VERSION)) {
    text = text.slice(0, qrByteCapacity(QR_MAX_VERSION) - 3) + '...';
  }
  return text;
}

/* ------------------------------------------------------------------ */
/* Sheet renderers — one per style. Every renderer uses fmtMoney /    */
/* scrubMoney and NOTHING else for dollars, and every renderer ends   */
/* with the SAME shared footer (sheetFoot). A style can never leak    */
/* dollars in its footer while the others mask them.                  */
/* ------------------------------------------------------------------ */

function modRowHtml(bike, m) {
  var vendor = m.vendorUrl
    ? '<a href="' + esc(m.vendorUrl) + '" target="_blank" rel="noopener">' + esc(m.vendor || m.vendorUrl) + '</a>'
    : esc(m.vendor || '—');
  return '<tr><td>' + esc(m.name) + (m.tag ? ' <span class="tag-badge">Tagged on photo</span>' : '') +
    '</td><td>' + esc(m.cat) + '</td><td><span class="stage-badge stage-' + m.stage + '">' +
    STAGE_LABELS[m.stage] + '</span></td><td>' + esc(m.date || '—') + '</td>' +
    '<td class="num">' + fmtMoney(bike, m.cost) + '</td>' +
    '<td class="num">' + (m.hours ? m.hours + ' h' : '—') + '</td><td>' + vendor + '</td></tr>';
}
function modTableHtml(bike, mods) {
  if (!mods.length) return '<p class="muted">No mods on the sheet yet — add the first one.</p>';
  var rows = mods.map(function (m) { return modRowHtml(bike, m); }).join('');
  return '<div class="table-scroll"><table class="sheet-table"><thead><tr><th>Part</th><th>Category</th><th>Stage</th>' +
    '<th>Date</th><th class="num">Cost</th><th class="num">Hours</th><th>Vendor</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table></div>';
}
function specGridHtml(bike) {
  return '<div class="spec-grid">' + bike.specs.map(function (sp) {
    return '<div class="spec"><span class="spec-label">' + esc(sp.label) +
      '</span><span class="spec-value">' + esc(scrubMoney(sp.value, bike.hideMoney)) + '</span></div>';
  }).join('') + '</div>';
}
/* THE shared footer. Every style renderer ends with this — one
 * place where invested/total are printed, one place to test. */
function sheetFoot(bike, mods, ctx) {
  return '<div class="sheet-foot">' +
    '<div class="sheet-foot-money">Invested so far: <b>' + fmtMoney(bike, invested(mods)) +
    '</b> &middot; Total on sheet: ' + fmtMoney(bike, sheetTotal(mods)) + '</div>' +
    '<div class="sheet-foot-style">Style: ' + esc(styleById(bike.styleId).name) + '</div>' +
    '<div class="sheet-foot-qr">' + qrToSvg(qrPayload(bike, ctx || { mods: mods }), 3) +
    '<span>Scan for the build summary</span></div>' +
    '<p class="sheet-foot-note">* Invested = Purchased + Installed. ' +
    'Ideas and planned parts sit on the sheet total only.</p></div>';
}
function notesListHtml(bike, notes) {
  if (!notes.length) return '';
  return '<h4>Notes &amp; updates</h4><ul class="sheet-notes">' + notes.map(function (n) {
    return '<li><b>' + esc(n.date) + ' — ' + esc(n.title) + '</b><br>' +
      esc(scrubMoney(n.body, bike.hideMoney)) + '</li>';
  }).join('') + '</ul>';
}
function openIssuesHtml(bike, issues) {
  var open = issues.filter(function (i) { return i.status === 'open'; });
  if (!open.length) return '<p class="muted">No open issues.</p>';
  return '<h4>Open issues</h4><ul class="sheet-notes">' + open.map(function (i) {
    return '<li><b>' + esc(i.title) + '</b> — ' + esc(SEVERITY_LABELS[i.severity]) +
      '<br>' + esc(scrubMoney(i.detail || '', bike.hideMoney)) + '</li>';
  }).join('') + '</ul>';
}
function heroImgHtml(ctx, cls) {
  if (!ctx || !ctx.heroUrl) return '';
  return '<div class="sheet-hero ' + (cls || '') + '"><img src="' + esc(ctx.heroUrl) +
    '" alt="Hero photo for this build"></div>';
}

function renderSheetTreatment1990(bike, ctx) {
  return '<div class="sheet sheet-treatment1990">' +
    '<h3 class="sheet-title chrome-text">' + esc(bike.name) + '</h3>' +
    '<p class="sheet-base">' + esc(bike.base) + ' &middot; ' + esc(bike.direction) + '</p>' +
    heroImgHtml(ctx) + specGridHtml(bike) +
    '<p class="sheet-story">' + esc(scrubMoney(bike.story || '', bike.hideMoney)) + '</p>' +
    modTableHtml(bike, ctx.mods) + openIssuesHtml(bike, ctx.issues) +
    notesListHtml(bike, ctx.notes) + linkedBlockHtml(bike) + sheetFoot(bike, ctx.mods, ctx) + '</div>';
}
function renderSheetMagazine(bike, ctx) {
  var groups = modsByCategory(ctx.mods);
  var out = '<div class="sheet sheet-magazine">' +
    '<p class="mag-kicker">Feature Bike</p>' +
    '<h3 class="sheet-title">' + esc(bike.name) + '</h3>' +
    heroImgHtml(ctx) +
    '<p class="mag-credits">Owner: ' + esc(bike.owner || '—') + ' &middot; City: ' + esc(bike.city || '—') +
    ' &middot; Builder: ' + esc(bike.builder || '—') + '<br>Model: ' + esc(bike.base) +
    ' &middot; Photo by: ' + esc(bike.photoBy || '—') + '</p>';
  MAG_GROUPS.forEach(function (g) {
    var list = groups[g] || [];
    out += '<h4>' + esc(g.toUpperCase()) + '</h4>';
    if (!list.length) { out += '<p class="muted">No ' + esc(g) + ' mods yet — add one.</p>'; return; }
    out += '<ul class="mag-list">' + list.map(function (m) {
      return '<li><b>' + esc(m.name) + '</b> — ' + esc(m.vendor || '—') +
        ' &middot; ' + STAGE_LABELS[m.stage] + ' &middot; ' + fmtMoney(bike, m.cost) + '</li>';
    }).join('') + '</ul>';
  });
  out += notesListHtml(bike, ctx.notes) + linkedBlockHtml(bike) + sheetFoot(bike, ctx.mods, ctx) + '</div>';
  return out;
}
function renderSheetManual(bike, ctx) {
  return '<div class="sheet sheet-manual">' +
    '<div class="manual-stamp">Shop copy</div>' +
    '<h3 class="sheet-title">' + esc(bike.name) + '</h3>' +
    '<p class="sheet-base">' + esc(bike.base) + ' &middot; ' + esc(bike.direction) + '</p>' +
    specGridHtml(bike) + modTableHtml(bike, ctx.mods) +
    openIssuesHtml(bike, ctx.issues) + notesListHtml(bike, ctx.notes) +
    linkedBlockHtml(bike) + sheetFoot(bike, ctx.mods, ctx) + '</div>';
}
function renderSheetHotbike(bike, ctx) {
  var top = ctx.mods.slice().sort(function (a, b) {
    var wa = STAGE_WEIGHTS[a.stage] || 0, wb = STAGE_WEIGHTS[b.stage] || 0;
    if (wb !== wa) return wb - wa;
    return numOr(b.cost, 0) - numOr(a.cost, 0);
  }).slice(0, 5);
  var out = '<div class="sheet sheet-hotbike">' +
    '<p class="hotbike-kicker">Custom &middot; Chopper &middot; Bobber</p>' +
    '<h3 class="sheet-title">' + esc(bike.name.toUpperCase()) + '</h3>' +
    heroImgHtml(ctx) +
    '<p class="sheet-base">' + esc(bike.base) + ' &middot; ' + esc(bike.direction) + '</p>';
  if (top.length) {
    out += '<ul class="hotbike-top">' + top.map(function (m) {
      return '<li><span class="dot"></span>' + esc(m.name) + ' — ' + STAGE_LABELS[m.stage] + '</li>';
    }).join('') + '</ul>';
  }
  out += modTableHtml(bike, ctx.mods) + linkedBlockHtml(bike) + sheetFoot(bike, ctx.mods, ctx) + '</div>';
  return out;
}
function renderSheetNewsprint(bike, ctx) {
  var out = '<div class="sheet sheet-newsprint">' +
    '<h3 class="sheet-title">' + esc(bike.name) + '</h3>' +
    heroImgHtml(ctx, 'newsprint-photo') +
    '<div class="roundup">' +
    '<p><b>Bike:</b> ' + esc(bike.name) + '</p>' +
    '<p><b>Owner:</b> ' + esc(bike.owner || '—') + '</p>' +
    '<p><b>City:</b> ' + esc(bike.city || '—') + '</p>' +
    '<p><b>Builder:</b> ' + esc(bike.builder || '—') + '</p>' +
    '<p><b>Model:</b> ' + esc(bike.base) + '</p>' +
    '<p><b>Photo by:</b> ' + esc(bike.photoBy || '—') + '</p></div>';
  if (!ctx.mods.length) out += '<p class="muted">No mods on the sheet yet.</p>';
  else {
    out += '<ul class="news-list">' + ctx.mods.map(function (m) {
      return '<li><b>' + esc(m.name) + '</b> — ' + esc(m.cat) + ' &middot; ' +
        STAGE_LABELS[m.stage] + ' &middot; ' + fmtMoney(bike, m.cost) + '</li>';
    }).join('') + '</ul>';
  }
  out += linkedBlockHtml(bike) + sheetFoot(bike, ctx.mods, ctx) + '</div>';
  return out;
}
function renderSheetJammer(bike, ctx) {
  var letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  var out = '<div class="sheet sheet-jammer">' +
    '<h3 class="sheet-title">' + esc(bike.name) + '</h3>' +
    '<p class="sheet-base">' + esc(bike.base) + ' &middot; ' + esc(bike.direction) + '</p>';
  var cats = {};
  ctx.mods.forEach(function (m) { (cats[m.cat] = cats[m.cat] || []).push(m); });
  var idx = 0;
  Object.keys(cats).forEach(function (cat, ci) {
    out += '<h4 class="jammer-head h' + (ci % 3) + '">' + esc(cat.toUpperCase()) + '</h4>';
    out += '<div class="jammer-grid">' + cats[cat].map(function (m) {
      var letter = letters[idx++ % 26];
      return '<div class="jammer-line"><span class="jammer-letter">' + letter + '</span>' +
        '<span class="jammer-name">' + esc(m.name) + '</span>' +
        '<span class="jammer-dots"></span>' +
        '<span class="jammer-price">' + fmtMoney(bike, m.cost) + '</span></div>';
    }).join('') + '</div>';
  });
  if (!ctx.mods.length) out += '<p class="muted">No mods on the sheet yet — add the first one.</p>';
  out += linkedBlockHtml(bike) + sheetFoot(bike, ctx.mods, ctx) + '</div>';
  return out;
}
var SHEET_RENDERERS = {
  treatment1990: renderSheetTreatment1990,
  magazine: renderSheetMagazine,
  manual: renderSheetManual,
  hotbike: renderSheetHotbike,
  newsprint: renderSheetNewsprint,
  jammer: renderSheetJammer
};
function renderSheet(styleId, bike, ctx) {
  var fn = SHEET_RENDERERS[styleId] || SHEET_RENDERERS.treatment1990;
  return fn(bike, ctx);
}

/* ------------------------------------------------------------------ */
/* Connected apps — Stage 2: the shared bike roster.                 */
/*                                                                     */
/* The sibling Pocket Garage apps each keep their own bike list and   */
/* their own JSON export, and none accepts a bike via URL. So a       */
/* "connection" here is two honest things, nothing faked:             */
/*   1. Jump links that open the sibling app (the user picks the      */
/*      bike there — the UI says so plainly).                         */
/*   2. An attached summary: the user hands this app a sibling's     */
/*      JSON export file, picks which bike in that file matches this  */
/*      build, and a compact summary is stored on the bike and       */
/*      shown on the sheet.                                           */
/*                                                                     */
/* Stage 2 is the roster that ties those summaries to ONE bike:      */
/*                                                                     */
/* - `store.roster` holds one entry per build: { id, name, base,     */
/*   linked: { maintenance, carb, timing } }. Each linked value is   */
/*   the bike's key in that sibling app's export — the bike id for    */
/*   Maintenance and Carb (their exports key bikes by id), the bike  */
/*   name for Timing (its export carries no ids, just a bike name    */
/*   per entry). A build points at its entry with `bike.rosterId`.    */
/* - Attaching an export records the key it attached to              */
/*   (`summary.sourceKey` + `roster.linked[app]`), so the NEXT       */
/*   export from the same sibling bike resolves by that key even if  */
/*   the bike was renamed over there — the name match is only the    */
/*   fallback for the first attach.                                   */
/* - A roster key that is NOT in the file being attached is never    */
/*   silently worked around: the attach is ambiguous and the user    */
/*   picks, and picking re-points the roster link to the bike they   */
/*   chose. A name match that finds zero or two-plus bikes asks too, */
/*   exactly as Stage 1 did.                                          */
/* - Old exports that carry no roster identity still attach the      */
/*   Stage 1 way (by name, as before). Bikes created before the      */
/*   roster, and summaries attached under Stage 1, are migrated in   */
/*   place on load (see migrateStore): nothing is wiped or orphaned. */
/*   A Stage 1 summary keeps rendering; its roster link is filled    */
/*   in from what the summary already knows (Timing's key IS the     */
/*   name; newer summaries carry sourceKey), and a maintenance/carb  */
/*   summary with no recorded key stays attached unlinked until the  */
/*   export is attached again, which pins it.                        */
/*                                                                     */
/* Money rule, same as everywhere else: every dollar in a linked      */
/* summary goes through fmtMoney, and free text through scrubMoney.   */
/* The roster itself carries no money at all — only names and keys —  */
/* so there is nothing for hide-money to mask in it. The linked      */
/* block is rendered by ONE shared helper inside every style's       */
/* sheet, so a style can never leak a linked dollar while another    */
/* masks it.                                                           */
/* ------------------------------------------------------------------ */

/* One roster entry: the shared identity of one physical bike. */
function newRosterEntry(name, base) {
  return {
    id: newId('roster'), name: String(name || 'Bike'), base: String(base || ''),
    linked: { maintenance: null, carb: null, timing: null }
  };
}
function validateRosterEntry(e) {
  if (!e || typeof e !== 'object') throw new Error('Roster entry must be an object.');
  if (typeof e.id !== 'string' || !e.id.trim()) throw new Error('Roster entry needs an id.');
  if (typeof e.name !== 'string' || !e.name.trim()) throw new Error('Roster entry needs a name.');
  if (typeof e.base !== 'string') throw new Error('Roster entry base must be a string.');
  if (!e.linked || typeof e.linked !== 'object' || Array.isArray(e.linked)) throw new Error('Roster entry needs a linked map.');
  Object.keys(e.linked).forEach(function (k) {
    if (!linkedAppById(k)) throw new Error('Unknown linked app in roster: ' + k);
    if (e.linked[k] !== null && (typeof e.linked[k] !== 'string' || !e.linked[k].trim())) {
      throw new Error('Roster link must be a bike key or null.');
    }
  });
  /* Pocket Garage handoff pin (see the handoff section below): the
   * shared roster key (b1/b2/b3) this build was confirmed as. Null
   * until a confirmed handoff pins it — never set by a name match. */
  if (e.rosterKey !== undefined && e.rosterKey !== null &&
      (typeof e.rosterKey !== 'string' || !e.rosterKey.trim())) {
    throw new Error('Roster entry rosterKey must be a key or null.');
  }
  return true;
}
/* The roster entry a build points at, or null. */
function rosterForBike(store, bike) {
  if (!store || !Array.isArray(store.roster)) return null;
  var id = bike && bike.rosterId;
  if (!id) return null;
  for (var i = 0; i < store.roster.length; i++) if (store.roster[i].id === id) return store.roster[i];
  return null;
}
/* Return the bike's roster entry, creating it (and pointing the
 * bike at it) when the bike has none. */
function ensureRosterForBike(store, bike) {
  if (!store || typeof store !== 'object') throw new Error('ensureRosterForBike needs a store.');
  if (!bike || typeof bike !== 'object') throw new Error('ensureRosterForBike needs a bike.');
  if (!Array.isArray(store.roster)) store.roster = [];
  var entry = rosterForBike(store, bike);
  if (entry) return entry;
  entry = newRosterEntry(bike.name, bike.base);
  store.roster.push(entry);
  bike.rosterId = entry.id;
  return entry;
}
/* Drop roster entries no bike points at (a deleted bike's entry).
 * The roster view only ever lists bikes, so an orphan is invisible
 * anyway — this just keeps the stored list honest. */
function pruneRoster(store) {
  if (!store || !Array.isArray(store.roster)) return store;
  var used = {};
  (store.bikes || []).forEach(function (b) { if (b.rosterId) used[b.rosterId] = true; });
  store.roster = store.roster.filter(function (e) { return used[e.id]; });
  return store;
}
/* Bring a pre-roster store up to the roster shape, in place.
 * Idempotent: a second call changes nothing. Every bike ends up
 * with a rosterId pointing at a real entry; every entry is
 * well-formed; orphans are pruned; and Stage 1 summaries hand over
 * whatever identity they already carry (a timing summary's key is
 * its bike name; any summary with a sourceKey hands that over). A
 * maintenance/carb summary from before the roster has no recorded
 * key, so its link stays empty until that export is attached again
 * — the summary itself is untouched and keeps rendering. */
function migrateStore(s) {
  if (!s || typeof s !== 'object') throw new Error('migrateStore needs a store.');
  if (!Array.isArray(s.roster)) s.roster = [];
  var seen = {};
  s.roster = s.roster.filter(function (e) {
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !e.id.trim() || seen[e.id]) return false;
    seen[e.id] = true;
    if (typeof e.name !== 'string' || !e.name.trim()) e.name = 'Bike';
    if (typeof e.base !== 'string') e.base = '';
    if (e.rosterKey !== undefined && typeof e.rosterKey !== 'string') e.rosterKey = null;
    if (!e.linked || typeof e.linked !== 'object' || Array.isArray(e.linked)) e.linked = {};
    LINKED_APPS.forEach(function (a) {
      if (e.linked[a.id] !== null && typeof e.linked[a.id] !== 'string') e.linked[a.id] = null;
      if (typeof e.linked[a.id] === 'string' && !e.linked[a.id].trim()) e.linked[a.id] = null;
    });
    return true;
  });
  (s.bikes || []).forEach(function (b) {
    var entry = rosterForBike(s, b);
    if (!entry) {
      entry = newRosterEntry(b.name, b.base);
      s.roster.push(entry);
      b.rosterId = entry.id;
    }
    if (b.links) {
      Object.keys(b.links).forEach(function (app) {
        var sum = b.links[app];
        if (!sum || !linkedAppById(app) || entry.linked[app]) return;
        if (app === 'timing' && sum.sourceBike) entry.linked[app] = sum.sourceBike;
        else if (sum.sourceKey) entry.linked[app] = sum.sourceKey;
      });
    }
  });
  return pruneRoster(s);
}
/* Record that this build IS a given bike in a sibling app. Used
 * when an export attaches, and when the user picks a bike in the
 * ambiguous picker (which re-points the link). */
function recordRosterLink(store, bike, app, key) {
  if (!store || typeof store !== 'object') throw new Error('recordRosterLink needs a store.');
  if (!bike || typeof bike !== 'object') throw new Error('recordRosterLink needs a bike.');
  if (!linkedAppById(app)) throw new Error('Unknown linked app: ' + app);
  if (typeof key !== 'string' || !key.trim()) throw new Error('Roster link needs a bike key.');
  var entry = ensureRosterForBike(store, bike);
  entry.linked[app] = key;
  return entry;
}
/* Unlink a build from one sibling app: the roster link goes and
 * the attached summary goes with it, so the sheet stops showing
 * that app for this build. The other apps are untouched. */
function unlinkRosterIdentity(store, bike, app) {
  if (!store || typeof store !== 'object') throw new Error('unlinkRosterIdentity needs a store.');
  if (!bike || typeof bike !== 'object') throw new Error('unlinkRosterIdentity needs a bike.');
  if (!linkedAppById(app)) throw new Error('Unknown linked app: ' + app);
  var entry = rosterForBike(store, bike);
  if (entry && entry.linked) entry.linked[app] = null;
  removeLinkedSummary(bike, app);
  return bike;
}
/* Per-app link status for one build, for the roster view. No money
 * anywhere in it — names and keys only — so hide-money has nothing
 * to mask here. hasSummary is true for a Stage 1 summary attached
 * before the roster recorded a key: it still renders on the sheet,
 * and attaching that app's export again pins it to the roster. */
function rosterLinkStatus(store, bike) {
  return LINKED_APPS.map(function (a) {
    var entry = rosterForBike(store, bike);
    var key = entry && entry.linked ? entry.linked[a.id] : null;
    var summary = bike && bike.links ? bike.links[a.id] : null;
    return {
      app: a.id, name: a.name,
      linked: !!key, key: key || null,
      hasSummary: !!summary, sourceBike: summary ? summary.sourceBike : null
    };
  });
}
/* Resolve which candidate bike in a sibling export this build is.
 * Roster first: when the roster knows this build's key in that app
 * and the file holds that key, that is the answer — even if the
 * bike was renamed over there since the last attach. When the
 * roster knows a key the file does NOT hold, the file may be from
 * another garage or the bike may have been rebuilt over there, so
 * the attach is ambiguous and the user picks (rosterMiss). With no
 * roster key yet, the Stage 1 name match decides, exactly as
 * before — old exports that carry no roster identity attach by
 * name. Returns { matched, ambiguous, via, rosterMiss }. */
function resolveLinkedCandidate(store, bike, app, parsed) {
  if (!linkedAppById(app)) throw new Error('Unknown linked app: ' + app);
  var candidates = (parsed && parsed.candidates) || [];
  var entry = store ? rosterForBike(store, bike) : null;
  var key = entry && entry.linked ? entry.linked[app] : null;
  if (key) {
    var byKey = candidates.filter(function (c) { return c.key === key; });
    if (byKey.length === 1) return { matched: byKey[0], ambiguous: false, via: 'roster', rosterMiss: false };
    return { matched: null, ambiguous: true, via: null, rosterMiss: true };
  }
  var m = matchLinkedCandidate(bike, candidates);
  return { matched: m.matched, ambiguous: m.ambiguous, via: m.matched ? 'name' : null, rosterMiss: false };
}

/* ------------------------------------------------------------------ */
/* Pocket Garage handoff (receiving side) — see HANDOFF-FORMAT.md.    */
/*                                                                     */
/* This is the RECEIVING side for kinds "dyno-run-to-mod" and         */
/* "wiring-to-mod", delivered as a ?handoff=<base64url(JSON)> URL     */
/* parameter (or pasted JSON on the Data tab). It is NOT the          */
/* sell-handoff above (whole bike + claim code) — that is a           */
/* different feature with a different payload, and the two must not   */
/* be confused.                                                        */
/*                                                                     */
/* The payload is validated, the bike is resolved by roster key       */
/* first / name match second, and NOTHING is written until the user    */
/* confirms on the card. The dyno run becomes ONE mod: stage idea,    */
/* category Engine, cost 0 — a run is an estimate of a combination,   */
/* not a part bought or fitted, and the dyno knows no price.           */
/* ------------------------------------------------------------------ */
var POCKET_HANDOFF_FORMAT = 'pocket-garage-handoff';
var POCKET_HANDOFF_VERSION = 1;
var POCKET_HANDOFF_KINDS = ['dyno-run-to-mod', 'wiring-to-mod'];
var POCKET_HANDOFF_KIND = 'dyno-run-to-mod';
var POCKET_HANDOFF_KIND_WIRING = 'wiring-to-mod';
var POCKET_HANDOFF_MAX_CHARS = 8000;

function pocketB64urlEncode(str) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(str, 'utf8').toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function pocketB64urlDecode(str) {
  var s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  if (typeof Buffer !== 'undefined') return Buffer.from(s, 'base64').toString('utf8');
  return decodeURIComponent(escape(atob(s)));
}
function encodePocketHandoff(obj) {
  return pocketB64urlEncode(JSON.stringify(obj));
}
function pocketIsNonEmptyString(v) { return typeof v === 'string' && v.trim().length > 0; }

/* Validate a dyno run record — the dyno's own saved-run shape
 * (makeRunRecord() in dyno.js), verbatim. peak_hp / peak_tq must be
 * real positive numbers; the baseline is checked only for presence,
 * NOT against the dyno catalog (this app has no catalog) — the
 * confirm card says so. */
function validatePocketDynoRun(run) {
  if (!run || typeof run !== 'object' || Array.isArray(run)) throw new Error('That handoff has no dyno run in it.');
  if (!pocketIsNonEmptyString(run.id)) throw new Error('That dyno run has no id.');
  if (!pocketIsNonEmptyString(run.savedAt) || isNaN(Date.parse(run.savedAt))) throw new Error('That dyno run has no usable date.');
  if (!pocketIsNonEmptyString(run.label)) throw new Error('That dyno run has no label.');
  if (!run.combo || typeof run.combo !== 'object' || Array.isArray(run.combo)) throw new Error('That dyno run has no combination in it.');
  if (!pocketIsNonEmptyString(run.combo.baseline)) throw new Error('That dyno run names no baseline.');
  if (typeof run.peak_hp !== 'number' || !(run.peak_hp > 0)) throw new Error('That dyno run has no peak horsepower.');
  if (typeof run.peak_tq !== 'number' || !(run.peak_tq > 0)) throw new Error('That dyno run has no peak torque.');
  if (run.tempF !== undefined && run.tempF !== null && typeof run.tempF !== 'number') throw new Error('That dyno run has a bad temperature.');
  if (run.altFt !== undefined && run.altFt !== null && typeof run.altFt !== 'number') throw new Error('That dyno run has a bad altitude.');
  return {
    id: run.id, savedAt: run.savedAt, label: run.label,
    combo: {
      baseline: run.combo.baseline,
      displacement_ci: run.combo.displacement_ci == null ? null : run.combo.displacement_ci,
      compression: run.combo.compression == null ? null : run.combo.compression,
      carb: run.combo.carb || null, cam: run.combo.cam || null,
      exhaust: run.combo.exhaust || null, heads: run.combo.heads || null,
      air: run.combo.air || null, fuel: run.combo.fuel || null,
      rev_limit: run.combo.rev_limit == null ? null : run.combo.rev_limit
    },
    peak_hp: run.peak_hp, peak_hp_rpm: run.peak_hp_rpm == null ? null : run.peak_hp_rpm,
    peak_tq: run.peak_tq, peak_tq_rpm: run.peak_tq_rpm == null ? null : run.peak_tq_rpm,
    tempF: run.tempF == null ? null : run.tempF,
    altFt: run.altFt == null ? null : run.altFt
  };
}

/* Validate a wiring plan summary — the Evo Wiring Planner's
 * handoff payload (kind "wiring-to-mod"). SUMMARY only: ignition,
 * options, wire-run count, wire by gauge (routed feet + 20%
 * slack), fuse list, at most 3 planner notes. The full wire list
 * stays in the planner. No price is ever carried — the planner's
 * shopping-list prices are estimates, so the mod costs $0. */
var POCKET_WIRING_IGNITIONS = ['stock', 'dyna-2000i', 'dyna-s', 'hi-4', 'points', 'magneto'];
var POCKET_WIRING_FRAMES = ['rigid', 'softail', 'dyna', 'fxr', 'sportster', 'touring'];
var POCKET_WIRING_CONTROLS = ['stock', 'custom', 'minimal'];
function validatePocketWiringPlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('That handoff has no wiring plan in it.');
  if (POCKET_WIRING_IGNITIONS.indexOf(plan.ignition) === -1) throw new Error('That wiring plan names an ignition this app does not know.');
  if (!pocketIsNonEmptyString(plan.ignitionLabel)) throw new Error('That wiring plan has no ignition name.');
  if (plan.frame !== null && POCKET_WIRING_FRAMES.indexOf(plan.frame) === -1) throw new Error('That wiring plan names a frame this app does not know.');
  var o = plan.options;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('That wiring plan has no options in it.');
  var boolKeys = ['electricStart', 'headlight', 'highLow', 'tailBrake', 'turnSignals', 'horn'];
  var i;
  for (i = 0; i < boolKeys.length; i++) {
    if (typeof o[boolKeys[i]] !== 'boolean') throw new Error('That wiring plan is missing its ' + boolKeys[i] + ' choice.');
  }
  if (o.controls !== null && POCKET_WIRING_CONTROLS.indexOf(o.controls) === -1) throw new Error('That wiring plan names controls this app does not know.');
  if (typeof plan.wireRunCount !== 'number' || plan.wireRunCount % 1 !== 0 || !(plan.wireRunCount > 0)) throw new Error('That wiring plan has no wire-run count.');
  var byGauge = plan.wireByGauge;
  if (!byGauge || typeof byGauge !== 'object' || Array.isArray(byGauge)) throw new Error('That wiring plan has no wire-by-gauge list.');
  var gauges = Object.keys(byGauge);
  if (!gauges.length) throw new Error('That wiring plan has no wire-by-gauge list.');
  for (i = 0; i < gauges.length; i++) {
    if (typeof byGauge[gauges[i]] !== 'number' || !(byGauge[gauges[i]] > 0)) throw new Error('That wiring plan has a bad wire length for ' + gauges[i] + '.');
  }
  if (!Array.isArray(plan.fuses)) throw new Error('That wiring plan has no fuse list.');
  for (i = 0; i < plan.fuses.length; i++) {
    if (!pocketIsNonEmptyString(plan.fuses[i])) throw new Error('That wiring plan has a blank fuse entry.');
  }
  if (!plan.fuses.length && plan.ignition !== 'magneto') throw new Error('That wiring plan has no fuses.');
  var notes = plan.notes == null ? [] : plan.notes;
  if (!Array.isArray(notes)) throw new Error('That wiring plan has bad notes.');
  if (notes.length > 3) throw new Error('That wiring plan carries more than 3 notes.');
  for (i = 0; i < notes.length; i++) {
    if (typeof notes[i] !== 'string' || notes[i].length > 200) throw new Error('That wiring plan has a note that is too long.');
  }
  var cleanGauges = {};
  gauges.forEach(function (g) { cleanGauges[g] = byGauge[g]; });
  return {
    ignition: plan.ignition, ignitionLabel: plan.ignitionLabel.trim(),
    frame: plan.frame == null ? null : plan.frame,
    options: {
      electricStart: o.electricStart, headlight: o.headlight, highLow: o.highLow,
      tailBrake: o.tailBrake, turnSignals: o.turnSignals, horn: o.horn,
      controls: o.controls == null ? null : o.controls
    },
    wireRunCount: plan.wireRunCount, wireByGauge: cleanGauges,
    fuses: plan.fuses.slice(), notes: notes.slice()
  };
}

/* Validate a decoded handoff object. Returns a normalized copy or
 * throws with a plain-words reason. */
function validatePocketHandoff(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('That link is not a Pocket Garage handoff.');
  if (obj.format !== POCKET_HANDOFF_FORMAT) throw new Error('That link is not a Pocket Garage handoff (wrong format).');
  if (obj.version !== POCKET_HANDOFF_VERSION) throw new Error('That handoff is version ' + obj.version + ' — this app only takes version ' + POCKET_HANDOFF_VERSION + '.');
  if (POCKET_HANDOFF_KINDS.indexOf(obj.kind) === -1) throw new Error('This app takes dyno-run and wiring-plan handoffs, not "' + obj.kind + '".');
  if (!pocketIsNonEmptyString(obj.sentAt) || isNaN(Date.parse(obj.sentAt))) throw new Error('That handoff has no usable sent date.');
  if (!pocketIsNonEmptyString(obj.from)) throw new Error('That handoff does not say which app sent it.');
  if (!obj.bike || !pocketIsNonEmptyString(obj.bike.rosterKey)) throw new Error('That handoff does not say which bike it is for.');
  if (!pocketIsNonEmptyString(obj.bike.name)) throw new Error('That handoff has no bike name.');
  if (!obj.payload || typeof obj.payload !== 'object' || Array.isArray(obj.payload)) throw new Error('That handoff has no payload in it.');
  if (obj.kind === POCKET_HANDOFF_KIND_WIRING) {
    return {
      format: obj.format, version: obj.version, kind: obj.kind,
      sentAt: obj.sentAt, from: obj.from,
      bike: { rosterKey: obj.bike.rosterKey.trim(), name: obj.bike.name.trim() },
      payload: { plan: validatePocketWiringPlan(obj.payload.plan) }
    };
  }
  return {
    format: obj.format, version: obj.version, kind: obj.kind,
    sentAt: obj.sentAt, from: obj.from,
    bike: { rosterKey: obj.bike.rosterKey.trim(), name: obj.bike.name.trim() },
    payload: { run: validatePocketDynoRun(obj.payload.run) }
  };
}

/* Parse handoff text: raw JSON (pasted) or base64url JSON (from the
 * ?handoff= parameter). Throws with a plain-words reason. */
function parsePocketHandoff(text) {
  if (text == null) throw new Error('Nothing to read — no handoff there.');
  var raw = String(text).trim();
  if (!raw) throw new Error('Nothing to read — no handoff there.');
  if (raw.length > POCKET_HANDOFF_MAX_CHARS * 2) throw new Error('That handoff is too big — handoffs are one record at a time.');
  var json;
  try {
    json = raw.charAt(0) === '{' ? raw : pocketB64urlDecode(raw);
  } catch (e) {
    throw new Error('That link is not a readable handoff — the code in it is garbled.');
  }
  if (json.length > POCKET_HANDOFF_MAX_CHARS) throw new Error('That handoff is too big — handoffs are one record at a time.');
  var obj;
  try { obj = JSON.parse(json); } catch (e) { throw new Error('That link is not a Pocket Garage handoff (not JSON).'); }
  return validatePocketHandoff(obj);
}

/* Resolve which local bike a handoff belongs to. Roster key first
 * (a build already pinned to that key, on its roster entry); name
 * match second, only when exactly one bike matches; otherwise
 * unknown — the UI asks the user to pick. Never guesses, never
 * creates a bike. */
function resolvePocketHandoffBike(store, handoff) {
  var key = handoff.bike.rosterKey;
  var i, b, entry;
  for (i = 0; i < (store.bikes || []).length; i++) {
    b = store.bikes[i];
    entry = rosterForBike(store, b);
    if (entry && entry.rosterKey === key) return { status: 'matched', via: 'roster', bike: b, bikeId: b.id };
  }
  var hits = (store.bikes || []).filter(function (bike) {
    return namesMatch(bike.name, handoff.bike.name) || namesMatch(bike.base, handoff.bike.name);
  });
  if (hits.length === 1) return { status: 'matched', via: 'name', bike: hits[0], bikeId: hits[0].id };
  return { status: 'unknown', via: null, bike: null, candidates: hits.length };
}

/* Pin a roster key to a build — only called after the user confirms
 * a handoff onto that build. Refuses if the key already belongs to
 * a different build. */
function pinPocketRosterKey(store, rosterKey, bikeId) {
  var bike = null;
  (store.bikes || []).forEach(function (b) { if (b.id === bikeId) bike = b; });
  if (!bike) throw new Error('Bike not found.');
  var clash = (store.roster || []).some(function (e) {
    return e.rosterKey === rosterKey && e.id !== (bike.rosterId || null);
  });
  if (clash) throw new Error('That roster key already belongs to another bike in this garage.');
  var entry = ensureRosterForBike(store, bike);
  entry.rosterKey = rosterKey;
  return entry;
}

/* The mod a confirmed dyno-run handoff creates — fields only, NOT
 * inserted (the shell adds the id/bikeId, validates, and saves).
 * Stage idea, category Engine, cost 0: an estimate is an idea until
 * the parts are bought and fitted, and the dyno knows no price. The
 * note carries the whole run so the sheet shows what was estimated,
 * in what air, and says plainly it is not a dyno sheet. */
function modFromDynoHandoff(store, handoff, bikeId) {
  var bike = null;
  (store.bikes || []).forEach(function (b) { if (b.id === bikeId) bike = b; });
  if (!bike) throw new Error('Pick a bike first.');
  var run = handoff.payload.run;
  var name = 'Dyno run: ' + run.label;
  if (name.length > 100) name = name.slice(0, 97) + '…';
  var parts = [];
  if (run.combo.baseline) parts.push('baseline ' + run.combo.baseline);
  if (run.combo.carb) parts.push('carb ' + run.combo.carb);
  if (run.combo.cam) parts.push('cam ' + run.combo.cam);
  if (run.combo.exhaust) parts.push('exhaust ' + run.combo.exhaust);
  if (run.combo.displacement_ci) parts.push(run.combo.displacement_ci + ' ci');
  if (run.combo.compression) parts.push(run.combo.compression + ':1');
  if (run.combo.rev_limit) parts.push('rev limit ' + run.combo.rev_limit + ' rpm');
  var note = 'ESTIMATE — not a dyno sheet. ' + run.label + ': ' + run.peak_hp + ' hp' +
    (run.peak_hp_rpm != null ? ' @ ' + run.peak_hp_rpm + ' rpm' : '') + ', ' + run.peak_tq + ' ft-lb' +
    (run.peak_tq_rpm != null ? ' @ ' + run.peak_tq_rpm + ' rpm' : '') + '.' +
    (run.tempF != null || run.altFt != null
      ? ' Run in' + (run.tempF != null ? ' ' + run.tempF + '°F' : '') +
        (run.altFt != null ? ' at ' + run.altFt + ' ft' : '') + '.' : '') +
    (parts.length ? ' Combo: ' + parts.join(', ') + '.' : '');
  var date = '';
  try { date = new Date(run.savedAt).toISOString().slice(0, 10); } catch (e) { date = todayISO(); }
  return {
    name: name, cat: 'Engine', stage: 'idea', date: date,
    vendor: 'Pocket Garage Dyno (estimate)', vendorUrl: '',
    cost: 0, hours: 0, note: note, tag: tagSpotFor(name), receiptPhotoId: null
  };
}

/* The name + note a wiring plan becomes on the sheet. One source
 * of truth: the mod creator below and the duplicate check both
 * build from this, so "the same plan summary" means the same name
 * and the same note in both places. Takes a validated plan. */
function wiringPlanSummary(plan) {
  var o = plan.options;
  var name = 'Wiring plan: ' + plan.ignitionLabel;
  if (name.length > 100) name = name.slice(0, 97) + '…';
  var choices = [];
  choices.push(o.electricStart ? 'electric start' : 'kick-only');
  if (o.headlight) choices.push(o.highLow ? 'headlight high/low' : 'headlight single-beam');
  if (o.tailBrake) choices.push('tail/brake');
  choices.push(o.turnSignals ? 'turn signals' : 'no turn signals');
  choices.push(o.horn ? 'horn' : 'no horn');
  if (o.controls) choices.push(o.controls + ' controls');
  var wireBits = Object.keys(plan.wireByGauge).map(function (g) {
    return g + ' ~' + plan.wireByGauge[g] + ' ft';
  });
  var note = 'PLAN — not installed. ' + plan.ignitionLabel +
    (plan.frame ? ', ' + plan.frame + ' frame' : '') + ': ' +
    plan.wireRunCount + ' wire runs. ' + choices.join(', ') + '. ' +
    'Wire: ' + wireBits.join(', ') + ' (incl. 20% slack).' +
    (plan.fuses.length ? ' Fuses: ' + plan.fuses.join(', ') + '.' : '') +
    ' Full wire-by-wire list stays in the planner — print it from there.';
  if (plan.notes.length) note += '\n' + plan.notes.join('\n');
  return { name: name, note: note };
}

/* A canonical key for a wiring plan, for the duplicate check: the
 * validated plan with its gauge keys sorted, so two plans that
 * carry the same choices in a different key order still match. */
function wiringPlanKey(plan) {
  var clean = validatePocketWiringPlan(plan);
  var gauges = Object.keys(clean.wireByGauge).sort();
  var byGauge = {};
  gauges.forEach(function (g) { byGauge[g] = clean.wireByGauge[g]; });
  return JSON.stringify({
    ignition: clean.ignition, ignitionLabel: clean.ignitionLabel,
    frame: clean.frame, options: clean.options,
    wireRunCount: clean.wireRunCount, wireByGauge: byGauge,
    fuses: clean.fuses, notes: clean.notes
  });
}

/* Find a mod on this bike that already carries this same wiring
 * plan summary — the duplicate the confirm card warns about.
 * Returns the mod, or null. A mod made since the plan started
 * being stored on the record compares by the stored plan; a mod
 * from before that (v11, the plan only in its name + note)
 * compares by the name and note, which ARE the plan summary.
 * Only mods from the wiring planner count — a hand-typed mod
 * with a similar name is not a duplicate. This check only
 * informs the card: confirming anyway still adds the mod. */
function findWiringPlanDuplicate(store, bikeId, plan) {
  var key = wiringPlanKey(plan);
  var summary = wiringPlanSummary(validatePocketWiringPlan(plan));
  var mods = modsFor(store, bikeId);
  for (var i = 0; i < mods.length; i++) {
    var m = mods[i];
    if (m.vendor !== 'Evo Wiring Planner (plan)') continue;
    if (m.wiringPlan) {
      try { if (wiringPlanKey(m.wiringPlan) === key) return m; }
      catch (e) { /* a stored plan that no longer validates never counts as a match */ }
    } else if (m.name === summary.name && m.note === summary.note) {
      return m;
    }
  }
  return null;
}

/* The mod a confirmed wiring-plan handoff creates — fields only,
 * NOT inserted (the shell adds the id/bikeId, validates, and
 * saves). Stage idea, category Ignition & Electrical, cost 0: a
 * plan is an idea until the wire is bought and run, and the
 * planner carries no verified price. The note says plainly the
 * plan is not installed, names the run count and gauges, lists
 * the fuses, and points back at the planner for the full wire
 * list. The validated plan itself is stored on the mod as
 * `wiringPlan` (summary only — the handoff never carries the
 * wire-by-wire list, so there is nothing fuller to store), so
 * the sheet can show the wire list without linking out to the
 * planner, which is a private artifact. */
function modFromWiringHandoff(store, handoff, bikeId) {
  var bike = null;
  (store.bikes || []).forEach(function (b) { if (b.id === bikeId) bike = b; });
  if (!bike) throw new Error('Pick a bike first.');
  var plan = validatePocketWiringPlan(handoff.payload.plan);
  var summary = wiringPlanSummary(plan);
  var date = '';
  try { date = new Date(handoff.sentAt).toISOString().slice(0, 10); } catch (e) { date = todayISO(); }
  return {
    name: summary.name, cat: 'Ignition & Electrical', stage: 'idea', date: date,
    vendor: 'Evo Wiring Planner (plan)', vendorUrl: '',
    cost: 0, hours: 0, note: summary.note, tag: tagSpotFor(summary.name), receiptPhotoId: null,
    wiringPlan: plan
  };
}

/* Normalize a bike name for matching: lowercase, letters and
 * digits only. "1995 Fat Boy Bobber" -> "1995fatboybobber". */
function normalizeName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
/* Two names match when one normalized name contains the other —
 * "1995 Fat Boy" matches "1995 Fat Boy Bobber". Short strings never
 * match, so a stray "FL" or "S" cannot claim a bike. */
function namesMatch(a, b) {
  var na = normalizeName(a), nb = normalizeName(b);
  if (na.length < 4 || nb.length < 4) return false;
  return na.indexOf(nb) !== -1 || nb.indexOf(na) !== -1;
}
/* Find which candidate bike in a sibling export matches this build.
 * Unambiguous = exactly one candidate matches the bike's name or
 * base. Zero or two-plus matches is ambiguous — the user picks. */
function matchLinkedCandidate(bike, candidates) {
  var hits = (candidates || []).filter(function (c) {
    return namesMatch(c.name, bike.name) || namesMatch(c.name, bike.base);
  });
  if (hits.length === 1) return { matched: hits[0], ambiguous: false };
  return { matched: null, ambiguous: true };
}

function parseJsonObject(raw) {
  var data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error('Not valid JSON.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Import must be a JSON object.');
  return data;
}
/* A cost that may arrive as a string ('48.50'), a number, or
 * nothing at all. Null when there is no usable cost. */
function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}
function byDateDesc(a, b) {
  return (b.date || '') < (a.date || '') ? -1 : (b.date || '') > (a.date || '') ? 1 : 0;
}
function byDateAsc(a, b) { return byDateDesc(b, a); }

/* Parse a sibling app's JSON export. Returns
 * { app, candidates: [{ key, name, detail }] } where key is what
 * buildLinkedSummary needs to build the summary for that bike.
 * Throws on garbage or on a file that is not that app's export. */
function parseLinkedExport(app, raw) {
  if (!linkedAppById(app)) throw new Error('Unknown linked app: ' + app);
  var data = parseJsonObject(raw);
  if (app === 'maintenance') {
    if (!data.bikes || typeof data.bikes !== 'object' || Array.isArray(data.bikes)) throw new Error('Maintenance export is missing "bikes".');
    if (!data.tasks || typeof data.tasks !== 'object' || Array.isArray(data.tasks)) throw new Error('Maintenance export is missing "tasks".');
    if (!Array.isArray(data.entries)) throw new Error('Maintenance export is missing "entries".');
    var cands = Object.keys(data.bikes).map(function (id) {
      var b = data.bikes[id];
      if (!b || !b.name) throw new Error('Bike "' + id + '" has no name.');
      var n = data.entries.filter(function (e) { return e.bike_id === id; }).length;
      return { key: id, name: String(b.name), detail: n + (n === 1 ? ' service' : ' services') + ' logged' };
    });
    if (!cands.length) throw new Error('Maintenance export has no bikes.');
    return { app: app, candidates: cands };
  }
  if (app === 'carb') {
    if (!data.bikes || typeof data.bikes !== 'object') throw new Error('Carb export is missing "bikes".');
    if (!data.carbs || typeof data.carbs !== 'object') throw new Error('Carb export is missing "carbs".');
    if (!Array.isArray(data.entries)) throw new Error('Carb export is missing "entries".');
    var cands2 = Object.keys(data.bikes).map(function (id) {
      var b = data.bikes[id];
      if (!b || !b.name) throw new Error('Bike "' + id + '" has no name.');
      var n = Object.keys(data.carbs).filter(function (cid) { return data.carbs[cid].bike_id === id; }).length;
      return { key: id, name: String(b.name), detail: n + (n === 1 ? ' carb' : ' carbs') };
    });
    if (!cands2.length) throw new Error('Carb export has no bikes.');
    return { app: app, candidates: cands2 };
  }
  /* timing */
  if (!Array.isArray(data.entries)) throw new Error('Timing export is missing "entries".');
  var names = {};
  data.entries.forEach(function (e) {
    if (!e || typeof e.bike !== 'string' || !e.bike.trim()) throw new Error('Timing entry has no bike.');
    names[e.bike] = (names[e.bike] || 0) + 1;
  });
  var cands3 = Object.keys(names).map(function (nm) {
    return { key: nm, name: nm, detail: names[nm] + (names[nm] === 1 ? ' timing job' : ' timing jobs') };
  });
  if (!cands3.length) throw new Error('Timing export has no entries.');
  return { app: app, candidates: cands3 };
}

/* Build the compact summary for one bike in a sibling export.
 * key is the candidate key from parseLinkedExport. The summary is
 * plain data — no dollars formatted here; display goes through
 * fmtMoney, so the hide-money toggle is honored at render time. */
function buildLinkedSummary(app, raw, key) {
  if (!linkedAppById(app)) throw new Error('Unknown linked app: ' + app);
  var data = parseJsonObject(raw);
  parseLinkedExport(app, raw); /* shape check — throws on garbage */
  if (app === 'maintenance') {
    var bike = data.bikes[key];
    if (!bike) throw new Error('No bike "' + key + '" in that file.');
    var entries = data.entries.filter(function (e) { return e.bike_id === key; }).sort(byDateDesc);
    var total = 0, hasCost = false;
    entries.forEach(function (e) {
      var c = numOrNull(e.cost);
      if (c !== null) { total += c; hasCost = true; }
    });
    var last = entries[0] || null;
    return {
      app: 'maintenance', sourceBike: String(bike.name),
      tasksDone: entries.length,
      totalSpent: hasCost ? Math.round(total * 100) / 100 : null,
      lastService: last ? {
        date: last.date || '',
        task: (data.tasks[last.task_id] && data.tasks[last.task_id].name) || '',
        odometer: last.odometer == null || last.odometer === '' ? null : last.odometer,
        cost: numOrNull(last.cost)
      } : null
    };
  }
  if (app === 'carb') {
    var cbike = data.bikes[key];
    if (!cbike) throw new Error('No bike "' + key + '" in that file.');
    var carbs = Object.keys(data.carbs).map(function (id) { return data.carbs[id]; })
      .filter(function (c) { return c.bike_id === key; });
    var allEntries = data.entries.filter(function (e) {
      return carbs.some(function (c) { return c.id === e.carb_id; });
    });
    var summaries = carbs.map(function (c) {
      /* Current jetting = baseline specs, then every entry's changes
       * in order (oldest first), so the latest change wins. */
      var cur = {};
      var base = (c.baseline && c.baseline.specs) || {};
      Object.keys(base).forEach(function (k) { cur[k] = base[k]; });
      data.entries.filter(function (e) { return e.carb_id === c.id; })
        .sort(function (a, b) { return byDateAsc(a, b) || ((a.num || 0) - (b.num || 0)); })
        .forEach(function (e) {
          Object.keys(e.changes || {}).forEach(function (k) { cur[k] = e.changes[k]; });
        });
      var cEntries = data.entries.filter(function (e) { return e.carb_id === c.id; }).sort(byDateDesc);
      return {
        name: String(c.nickname || c.model || c.id),
        status: c.status || 'on-bike',
        mainJet: cur.main_jet === undefined || cur.main_jet === null ? '—' : String(cur.main_jet),
        pilotJet: cur.pilot_jet === undefined || cur.pilot_jet === null ? '—' : String(cur.pilot_jet),
        source: (c.baseline && c.baseline.source) || '',
        lastEntryDate: cEntries.length ? (cEntries[0].date || '') : ''
      };
    });
    /* On-bike carbs first — that's the setup on the bike now. */
    summaries.sort(function (a, b) { return (a.status === 'on-bike' ? 0 : 1) - (b.status === 'on-bike' ? 0 : 1); });
    return {
      app: 'carb', sourceBike: String(cbike.name),
      entries: allEntries.length, carbs: summaries
    };
  }
  /* timing — the key IS the bike name. */
  var list = data.entries.filter(function (e) { return e.bike === key; }).sort(byDateDesc);
  if (!list.length) throw new Error('No timing jobs for "' + key + '" in that file.');
  var lastT = list[0];
  return {
    app: 'timing', sourceBike: key,
    entries: list.length,
    last: {
      date: lastT.date || '',
      ignition: lastT.ignition || '',
      method: lastT.method || '',
      curve: (lastT.curve === null || lastT.curve === undefined) ? null : lastT.curve,
      result: String(lastT.result || '')
    }
  };
}

/* Validate one linked summary. Throws on garbage. A summary may
 * carry sourceKey — the bike's key in the sibling app's export,
 * recorded when it attached (see attachLinkedSummary). */
function validateLinkSummary(app, s) {
  if (!s || typeof s !== 'object' || s.app !== app) throw new Error('Linked summary must be an object for ' + app + '.');
  if (typeof s.sourceBike !== 'string' || !s.sourceBike.trim()) throw new Error('Linked summary needs a source bike name.');
  if (s.sourceKey !== undefined && (typeof s.sourceKey !== 'string' || !s.sourceKey.trim())) throw new Error('Linked summary sourceKey must be a string.');
  if (app === 'maintenance') {
    if (typeof s.tasksDone !== 'number' || s.tasksDone < 0) throw new Error('Maintenance summary needs tasksDone.');
    if (s.totalSpent !== null && (typeof s.totalSpent !== 'number' || s.totalSpent < 0)) throw new Error('Maintenance summary totalSpent must be a number or null.');
    if (s.lastService !== null && (typeof s.lastService !== 'object' || !s.lastService.date)) throw new Error('Maintenance summary lastService is bad.');
  }
  if (app === 'carb') {
    if (!Array.isArray(s.carbs)) throw new Error('Carb summary needs a carbs list.');
    if (typeof s.entries !== 'number' || s.entries < 0) throw new Error('Carb summary needs an entries count.');
    s.carbs.forEach(function (c) {
      if (typeof c.name !== 'string' || !c.name.trim()) throw new Error('Carb summary entry needs a name.');
      if (typeof c.mainJet !== 'string' || typeof c.pilotJet !== 'string') throw new Error('Carb summary entry needs jet strings.');
    });
  }
  if (app === 'timing') {
    if (typeof s.entries !== 'number' || s.entries < 0) throw new Error('Timing summary needs an entries count.');
    if (s.last !== null && (typeof s.last !== 'object' || !s.last.date)) throw new Error('Timing summary last entry is bad.');
  }
  return true;
}

/* Attach a summary to a bike. sourceKey is the candidate key it
 * attached to in the sibling export (optional — Stage 1 callers
 * pass none); when given it is stored on the summary so the roster
 * migration and the next attach can resolve by key. */
function attachLinkedSummary(bike, summary, sourceKey) {
  if (!bike || typeof bike !== 'object') throw new Error('attachLinkedSummary needs a bike.');
  validateLinkSummary(summary.app, summary);
  if (sourceKey !== undefined && sourceKey !== null) {
    if (typeof sourceKey !== 'string' || !sourceKey.trim()) throw new Error('attachLinkedSummary needs a bike key.');
    summary.sourceKey = sourceKey;
  }
  bike.links = bike.links || {};
  bike.links[summary.app] = summary;
  validateBike(bike);
  return bike;
}
function removeLinkedSummary(bike, app) {
  if (!bike || typeof bike !== 'object') throw new Error('removeLinkedSummary needs a bike.');
  if (bike.links) delete bike.links[app];
  return bike;
}

/* One summary, as plain text lines — the .txt download uses these,
 * and the sheet block below renders them as list items. Dollars go
 * through fmtMoney, free text through scrubMoney. */
function linkedSummaryLines(bike, s) {
  var lines = [];
  if (s.app === 'maintenance') {
    lines.push(s.tasksDone + (s.tasksDone === 1 ? ' service' : ' services') + ' logged' +
      (s.totalSpent !== null ? ' · ' + fmtMoney(bike, s.totalSpent) + ' spent' : ''));
    if (s.lastService) {
      lines.push('Last: ' + (s.lastService.task || 'Service') + ' — ' + s.lastService.date +
        (s.lastService.odometer !== null && s.lastService.odometer !== undefined && s.lastService.odometer !== '' ? ' · ' + s.lastService.odometer + ' mi' : '') +
        (s.lastService.cost !== null && s.lastService.cost !== undefined ? ' · ' + fmtMoney(bike, s.lastService.cost) : ''));
    }
  }
  if (s.app === 'carb') {
    s.carbs.forEach(function (c) {
      lines.push(c.name + ' (' + c.status + ') — main ' + c.mainJet + ', pilot ' + c.pilotJet +
        (c.lastEntryDate ? ' · last entry ' + c.lastEntryDate : ''));
    });
    if (!s.carbs.length) lines.push('No carbs in that file for this bike.');
  }
  if (s.app === 'timing') {
    lines.push(s.entries + (s.entries === 1 ? ' timing job' : ' timing jobs'));
    if (s.last) {
      lines.push('Last: ' + s.last.date + ' · ' +
        (s.last.ignition === 'dyna-2000i' ? 'Dyna 2000i' : 'Stock module') + ' · ' + s.last.method +
        (s.last.curve !== null && s.last.curve !== undefined ? ' · curve ' + s.last.curve : '') +
        ' — ' + scrubMoney(s.last.result, bike.hideMoney));
    }
  }
  return lines;
}
/* The linked block inside the styled sheet. One shared helper for
 * all six renderers, so the summaries — and their money masking —
 * are identical in every style. */
function linkedBlockHtml(bike) {
  var links = bike.links || {};
  var apps = LINKED_APPS.filter(function (a) { return links[a.id]; });
  if (!apps.length) return '';
  var out = '<h4>Connected apps</h4><ul class="sheet-notes linked-notes">';
  apps.forEach(function (a) {
    var s = links[a.id];
    out += '<li><b>' + esc(a.name) + '</b> — from ' + esc(scrubMoney(s.sourceBike, bike.hideMoney)) +
      (s.importedAt ? ' · linked ' + esc(s.importedAt) : '') + '<br>' +
      linkedSummaryLines(bike, s).map(function (ln) { return esc(ln); }).join('<br>') + '</li>';
  });
  return out + '</ul>';
}
/* The same block for the .txt download. */
function linkedTextLines(bike) {
  var links = bike.links || {};
  var apps = LINKED_APPS.filter(function (a) { return links[a.id]; });
  if (!apps.length) return [];
  var L = [];
  apps.forEach(function (a) {
    var s = links[a.id];
    L.push(a.name + ' — from ' + scrubMoney(s.sourceBike, bike.hideMoney) +
      (s.importedAt ? ' · linked ' + s.importedAt : ''));
    linkedSummaryLines(bike, s).forEach(function (ln) { L.push('  ' + ln); });
  });
  return L;
}

/* ------------------------------------------------------------------ */
/* Share — opt-in only. Text + card model. Nothing posts itself.      */
/* ------------------------------------------------------------------ */

function topMods(mods, n) {
  return mods.slice().sort(function (a, b) {
    var wa = STAGE_WEIGHTS[a.stage] || 0, wb = STAGE_WEIGHTS[b.stage] || 0;
    if (wb !== wa) return wb - wa;
    return numOr(b.cost, 0) - numOr(a.cost, 0);
  }).slice(0, n || 5);
}
function shareText(bike, ctx) {
  var mods = ctx.mods || [];
  var lines = [];
  lines.push(bike.name + ' — ' + bike.base);
  lines.push(bike.direction + ' · ' + styleById(bike.styleId).name);
  lines.push(progressPct(mods) + '% built · ' + mods.length + ' mods · ' +
    installedCount(mods) + ' installed');
  lines.push('Invested ' + fmtMoney(bike, invested(mods)) + ' of ' +
    fmtMoney(bike, sheetTotal(mods)) + ' on the sheet');
  var top = topMods(mods, 5);
  if (top.length) {
    lines.push('Top mods:');
    top.forEach(function (m) {
      lines.push('- ' + m.name + ' (' + STAGE_LABELS[m.stage] + ') — ' + fmtMoney(bike, m.cost));
    });
  }
  var latest = (ctx.notes || [])[0];
  if (latest) lines.push('Latest: ' + latest.title + ' — ' + scrubMoney(latest.body, bike.hideMoney));
  lines.push(bike.isExample ? 'Example build — shared from Garage Build Sheets.' : 'Shared from Garage Build Sheets.');
  return lines.join('\n');
}
/* Pure model for the 1080×1080 share card. app.js only draws it. */
function shareCardModel(bike, ctx) {
  var mods = ctx.mods || [];
  return {
    title: bike.name, base: bike.base, direction: bike.direction,
    styleName: styleById(bike.styleId).name, progress: progressPct(mods),
    modsCount: mods.length, installed: installedCount(mods),
    investedLabel: fmtMoney(bike, invested(mods)),
    totalLabel: fmtMoney(bike, sheetTotal(mods)),
    moneyHidden: !!bike.hideMoney,
    topMods: topMods(mods, 3).map(function (m) { return { name: m.name, stage: STAGE_LABELS[m.stage] }; }),
    heroUrl: ctx.heroUrl || null,
    isExample: !!bike.isExample
  };
}

/* Plain-text sheet — the .txt download. Money through fmtMoney. */
function sheetText(bike, ctx) {
  var mods = ctx.mods || [];
  var L = [];
  L.push(bike.name.toUpperCase());
  L.push(bike.base + ' — ' + bike.direction);
  L.push('Style: ' + styleById(bike.styleId).name);
  L.push('Progress: ' + progressPct(mods) + '% built — ' + mods.length + ' mods, ' +
    installedCount(mods) + ' installed');
  L.push('Invested so far: ' + fmtMoney(bike, invested(mods)));
  L.push('Total on sheet: ' + fmtMoney(bike, sheetTotal(mods)));
  L.push('QR: scan for the build summary');
  L.push('');
  L.push('MODS');
  mods.forEach(function (m) {
    L.push('- ' + m.name + ' [' + STAGE_LABELS[m.stage] + '] ' + m.cat +
      ' — ' + (m.date || 'no date') + ' — ' + fmtMoney(bike, m.cost) +
      (m.hours ? ' — ' + m.hours + ' h' : '') +
      (m.vendor ? ' — ' + m.vendor : '') +
      (m.vendorUrl ? ' (' + m.vendorUrl + ')' : '') +
      (m.tag ? ' — tagged on photo' : ''));
    if (m.note) L.push('    ' + scrubMoney(m.note, bike.hideMoney));
  });
  L.push('');
  L.push('NOTES & UPDATES');
  (ctx.notes || []).forEach(function (n) {
    L.push('- ' + n.date + ' — ' + n.title + ': ' + scrubMoney(n.body, bike.hideMoney));
  });
  L.push('');
  L.push('ISSUES');
  (ctx.issues || []).forEach(function (i) {
    L.push('- ' + i.title + ' [' + SEVERITY_LABELS[i.severity] + '] ' + i.status +
      (i.status === 'resolved' ? ' — fixed: ' + scrubMoney(i.fixText || '', bike.hideMoney) : ''));
  });
  var linkLines = linkedTextLines(bike);
  if (linkLines.length) {
    L.push('');
    L.push('CONNECTED APPS');
    linkLines.forEach(function (ln) { L.push(ln); });
  }
  L.push('');
  L.push('* Invested = Purchased + Installed. Ideas and planned parts sit on the sheet total only.');
  if (bike.isExample) L.push('Example build — Garage Build Sheets.');
  return L.join('\n');
}

/* ------------------------------------------------------------------ */
/* Export / import                                                     */
/* ------------------------------------------------------------------ */

/* Export the whole store as JSON. photoDataById maps photo ids to
 * data URLs (app.js reads the blobs out of IndexedDB for this).
 * For a bike that hides money, the export is scrubbed the same way
 * the screen is: costs become null + costHidden, receipt photos are
 * stripped, dollar amounts in text are scrubbed. */
function exportJSON(store, photoDataById) {
  validateStore(store);
  var copy = JSON.parse(JSON.stringify(store));
  copy.photos.forEach(function (p) {
    if (photoDataById && photoDataById[p.id]) p.dataUrl = photoDataById[p.id];
  });
  copy.bikes.forEach(function (b) {
    if (!b.hideMoney) return;
    var receiptIds = {};
    copy.mods.forEach(function (m) {
      if (m.bikeId !== b.id) return;
      m.cost = null;
      m.costHidden = true;
      if (m.receiptPhotoId) receiptIds[m.receiptPhotoId] = true;
      m.receiptPhotoId = null;
      if (m.note) m.note = scrubMoney(m.note, true);
    });
    copy.notes.forEach(function (n) {
      if (n.bikeId === b.id) n.body = scrubMoney(n.body, true);
    });
    copy.issues.forEach(function (i) {
      if (i.bikeId !== b.id) return;
      if (i.detail) i.detail = scrubMoney(i.detail, true);
      if (i.fixText) i.fixText = scrubMoney(i.fixText, true);
    });
    copy.photos = copy.photos.filter(function (p) {
      return !(p.bikeId === b.id && receiptIds[p.id]);
    });
    copy.photos.forEach(function (p) {
      if (p.bikeId === b.id) delete p.dataUrl;
    });
    /* Linked summaries scrub the same way: money becomes null +
     * costHidden, dollar amounts in text are scrubbed. Jet sizes
     * and timing results are not dollars, but a result line could
     * carry one, so it gets scrubbed too. */
    if (b.links) {
      Object.keys(b.links).forEach(function (k) {
        var s = b.links[k];
        if (!s) return;
        if (s.totalSpent !== null && s.totalSpent !== undefined) { s.totalSpent = null; s.costHidden = true; }
        if (s.lastService && s.lastService.cost !== null && s.lastService.cost !== undefined) s.lastService.cost = null;
        if (s.sourceBike) s.sourceBike = scrubMoney(s.sourceBike, true);
        if (s.last && s.last.result) s.last.result = scrubMoney(s.last.result, true);
        if (s.carbs) s.carbs.forEach(function (c) { if (c.source) c.source = scrubMoney(c.source, true); });
      });
    }
  });
  return JSON.stringify(copy, null, 2);
}

function parseLooseDate(s, fallback) {
  if (isDateStr(s)) return s;
  var str = String(s || '');
  /* The mockup wrote dates like "Nov 18, 2026 — this session". */
  var cleaned = str.split(' — ')[0].split(' - ')[0].trim();
  var d = Date.parse(cleaned);
  if (!isNaN(d)) {
    var dt = new Date(d);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate());
  }
  return fallback;
}
/* Convert the mockup's single-bike .json export into a store. The
 * mockup had no import, nested its arrays in the bike, carried a
 * legacy status beside stage, and used session object URLs for
 * photos — none of that survives the trip; photos become clearly
 * labelled example placeholders. */
function mockupBikeToStore(b) {
  var bikeId = (typeof b.id === 'string' && b.id) || newId('bike');
  var bike = {
    id: bikeId, name: b.name || 'Imported bike', base: b.base || 'Unknown',
    year: null, make: '', model: '', direction: b.direction || b.style || '',
    styleId: STYLES.map(function (s) { return s.id; }).indexOf(b.styleId) !== -1 ? b.styleId : DEFAULT_STYLE,
    status: b.status || 'Imported', owner: '', city: '', builder: '', photoBy: '',
    specs: Array.isArray(b.specs) && b.specs.length ? b.specs.map(function (sp) {
      return { label: String(sp.label || ''), value: String(sp.value || '') };
    }) : [{ label: 'Base', value: b.base || 'Unknown' }],
    story: b.story || '', heroPhotoId: null,
    hideMoney: !!b.hideMoney, isExample: true, createdAt: todayISO()
  };
  var store = emptyStore();
  store.bikes.push(bike);
  store.selectedBikeId = bikeId;
  (b.mods || []).forEach(function (m) {
    store.mods.push({
      id: newId('mod'), bikeId: bikeId, name: String(m.name || 'Mod'),
      cat: CATEGORIES.indexOf(m.cat) !== -1 ? m.cat : 'Other',
      stage: STAGES.indexOf(m.stage) !== -1 ? m.stage : 'idea',
      date: parseLooseDate(m.date, todayISO()),
      vendor: String(m.vendor || ''), vendorUrl: String(m.vendorUrl || ''),
      cost: numOr(m.cost, 0), hours: numOr(m.hours, 0),
      note: String(m.note || ''), tag: m.tag || null, receiptPhotoId: null
    });
  });
  (b.notes || []).forEach(function (n) {
    store.notes.push({
      id: newId('note'), bikeId: bikeId,
      date: parseLooseDate(n.date, todayISO()),
      title: String(n.title || 'Note'), body: String(n.body || '')
    });
  });
  (b.issues || []).forEach(function (i) {
    store.issues.push({
      id: newId('issue'), bikeId: bikeId, title: String(i.title || 'Issue'),
      severity: SEVERITIES.indexOf(i.severity) !== -1 ? i.severity : 'medium',
      date: parseLooseDate(i.date, todayISO()),
      detail: String(i.detail || ''), photoId: null,
      status: i.status === 'resolved' ? 'resolved' : 'open',
      fixModId: null, fixText: String(i.fixText || ''),
      resolvedDate: i.status === 'resolved' ? parseLooseDate(i.resolvedDate, todayISO()) : null
    });
  });
  return store;
}
/* Validate an imported JSON blob. Returns {store, photoData} where
 * photoData maps photo ids to data URLs the app persists as blobs.
 * SVG placeholders stay inline (they are example art, not photos). */
function validateImport(raw) {
  var data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error('Not valid JSON.'); }
  if (!data || typeof data !== 'object') throw new Error('Import must be a store object or a single bike.');
  if (!Array.isArray(data.bikes) && data.name && Array.isArray(data.mods)) data = mockupBikeToStore(data);
  /* Pre-roster files migrate in place here: every bike gets a
   * roster entry and Stage 1 summaries hand over what they know,
   * so an old export lands exactly as it would have before. */
  migrateStore(data);
  validateStore(data);
  var photoData = {};
  data.photos.forEach(function (p) {
    if (p.dataUrl && p.dataUrl.indexOf('data:image/svg+xml') !== 0) {
      photoData[p.id] = p.dataUrl;
      delete p.dataUrl;
      p.hasBlob = true;
    }
  });
  if (data.selectedBikeId && !data.bikes.some(function (b) { return b.id === data.selectedBikeId; })) {
    data.selectedBikeId = data.bikes.length ? data.bikes[0].id : null;
  }
  return { store: data, photoData: photoData };
}

/* Merge an imported store INTO the existing garage instead of
 * replacing it. Returns { store, added, renamed, photoIdMap,
 * addedBikeIds }.
 *
 * - Every incoming bike is added alongside the garage's own bikes;
 *   nothing already in the garage is removed or overwritten.
 * - Every incoming record gets a FRESH id (bike, mod, photo, note,
 *   issue) and every cross-reference is remapped — heroPhotoId,
 *   receiptPhotoId, issue photoId / fixModId — so an import of a
 *   file exported from this same garage can never collide with the
 *   records already here. photoIdMap maps each incoming photo id
 *   to its new id, so the app shell can save the photo blobs under
 *   the right keys.
 * - Name conflicts keep BOTH bikes: the imported one is renamed
 *   "Name (imported)" ("Name (imported 2)", " (imported 3)" … when
 *   the file itself brings two of a name) and flagged imported so
 *   the garage and the sheet can badge it. The original bike's
 *   name is never touched.
 * - The imported bikes arrive with their mods, photos, notes,
 *   issues, linked summaries, and hideMoney flag intact — merge
 *   only re-keys and re-labels, it never edits a build's content.
 *   Each imported bike also keeps its own roster entry (fresh id)
 *   with its linked-app identities carried over.
 * - The existing selection stands; an empty garage selects the
 *   first imported bike.
 * Neither input store is mutated. */
function mergeImport(existing, incoming) {
  if (!existing || typeof existing !== 'object') throw new Error('mergeImport needs the current garage.');
  if (!incoming || typeof incoming !== 'object') throw new Error('mergeImport needs the imported garage.');
  validateStore(existing);
  validateStore(incoming);
  var merged = JSON.parse(JSON.stringify(existing));
  if (!Array.isArray(merged.roster)) merged.roster = [];
  var takenNames = {};
  merged.bikes.forEach(function (b) { takenNames[normalizeName(b.name)] = true; });
  var bikeIdMap = {}, photoIdMap = {}, modIdMap = {};
  var renamed = [], addedBikeIds = [];
  /* The incoming file's roster, keyed by its old entry ids — each
   * imported bike keeps its own entry (fresh id) with its linked
   * identities carried over, so a merged bike stays one bike
   * across the apps it was already linked to. */
  var incomingRosterById = {};
  (incoming.roster || []).forEach(function (e) { incomingRosterById[e.id] = e; });
  incoming.bikes.forEach(function (ib) {
    var bike = JSON.parse(JSON.stringify(ib));
    var oldId = bike.id;
    bike.id = newId('bike');
    bikeIdMap[oldId] = bike.id;
    /* Name conflict: keep both, label the imported one. */
    var baseName = String(bike.name || 'Imported bike');
    var name = baseName, suffix = 0;
    while (takenNames[normalizeName(name)]) {
      suffix++;
      name = baseName + ' (imported' + (suffix > 1 ? ' ' + suffix : '') + ')';
    }
    if (name !== baseName) renamed.push({ from: baseName, to: name });
    takenNames[normalizeName(name)] = true;
    bike.name = name;
    bike.imported = true;
    var oldEntry = ib.rosterId ? incomingRosterById[ib.rosterId] : null;
    var newEntry = newRosterEntry(bike.name, bike.base);
    if (oldEntry && oldEntry.linked) {
      LINKED_APPS.forEach(function (a) {
        if (oldEntry.linked[a.id]) newEntry.linked[a.id] = oldEntry.linked[a.id];
      });
    }
    merged.roster.push(newEntry);
    bike.rosterId = newEntry.id;
    merged.bikes.push(bike);
    addedBikeIds.push(bike.id);
  });
  /* Photos first: mods and issues point at them. */
  incoming.photos.forEach(function (ip) {
    var p = JSON.parse(JSON.stringify(ip));
    photoIdMap[p.id] = newId('photo');
    p.id = photoIdMap[ip.id];
    p.bikeId = bikeIdMap[p.bikeId] || p.bikeId;
    merged.photos.push(p);
  });
  incoming.mods.forEach(function (im) {
    var m = JSON.parse(JSON.stringify(im));
    modIdMap[m.id] = newId('mod');
    m.id = modIdMap[im.id];
    m.bikeId = bikeIdMap[m.bikeId] || m.bikeId;
    if (m.receiptPhotoId && photoIdMap[m.receiptPhotoId]) m.receiptPhotoId = photoIdMap[m.receiptPhotoId];
    merged.mods.push(m);
  });
  incoming.notes.forEach(function (ino) {
    var n = JSON.parse(JSON.stringify(ino));
    n.id = newId('note');
    n.bikeId = bikeIdMap[n.bikeId] || n.bikeId;
    merged.notes.push(n);
  });
  incoming.issues.forEach(function (ii) {
    var is = JSON.parse(JSON.stringify(ii));
    is.id = newId('issue');
    is.bikeId = bikeIdMap[is.bikeId] || is.bikeId;
    if (is.photoId && photoIdMap[is.photoId]) is.photoId = photoIdMap[is.photoId];
    if (is.fixModId && modIdMap[is.fixModId]) is.fixModId = modIdMap[is.fixModId];
    merged.issues.push(is);
  });
  /* Hero photos were remapped above; point each ADDED bike at its
   * own (new) hero photo id. Existing bikes are never touched —
   * an import of this garage's own export shares photo ids with
   * the garage, and re-pointing an existing hero at the imported
   * copy would tie it to a record the user may delete. */
  merged.bikes.forEach(function (b) {
    if (addedBikeIds.indexOf(b.id) === -1) return;
    if (b.heroPhotoId && photoIdMap[b.heroPhotoId]) b.heroPhotoId = photoIdMap[b.heroPhotoId];
  });
  if (!merged.selectedBikeId && merged.bikes.length) merged.selectedBikeId = merged.bikes[0].id;
  validateStore(merged);
  return {
    store: merged,
    added: incoming.bikes.length,
    renamed: renamed,
    photoIdMap: photoIdMap,
    addedBikeIds: addedBikeIds
  };
}

/* ------------------------------------------------------------------ */
/* Sell handoff — QR + claim code                                      */
/*                                                                     */
/* Selling a bike? The seller hands the buyer two things: a handoff   */
/* file (this bike's full record) and a short claim code. The buyer    */
/* picks the file in Data → Claim a bike, types the code, and the      */
/* bike merges into their garage through mergeImport — the same merge  */
/* path as a whole-garage import, name-conflict labelling included.    */
/* A wrong code refuses the merge outright: the code is a real check,  */
/* not decoration.                                                     */
/*                                                                     */
/* The package is a one-bike store (exportJSON output) plus a         */
/* `handoff` block, so validateImport accepts it unchanged and the     */
/* merge path never learns a second import shape. Money is scrubbed    */
/* by exportJSON itself — a bike that hides money carries no dollars   */
/* in the package, exactly as in a whole-garage export (its photo      */
/* data URLs are stripped the same way, so a hidden-money handoff     */
/* arrives with photo records but no image data).                      */
/*                                                                     */
/* The QR encodes the claim code, the bike name, and a 2-character    */
/* checksum over both, so a mis-scan is caught before the code is     */
/* ever typed: parse the QR text and a bad checksum throws. A buyer    */
/* can also type the 6-character code by hand — the claim box         */
/* accepts either.                                                     */
/* ------------------------------------------------------------------ */

var HANDOFF_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
var HANDOFF_CODE_LENGTH = 6;
function newClaimCode() {
  var code = '';
  for (var i = 0; i < HANDOFF_CODE_LENGTH; i++) {
    code += HANDOFF_CODE_ALPHABET[Math.floor(Math.random() * HANDOFF_CODE_ALPHABET.length)];
  }
  return code;
}
function normalizeClaimCode(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function isClaimCode(s) {
  if (typeof s !== 'string' || s.length !== HANDOFF_CODE_LENGTH) return false;
  for (var i = 0; i < s.length; i++) {
    if (HANDOFF_CODE_ALPHABET.indexOf(s.charAt(i)) === -1) return false;
  }
  return true;
}
/* 2-character checksum over code + bike name, base-32 in the claim
 * alphabet. Catches a mistyped code or a wrong-bike QR. */
function handoffChecksum(code, name) {
  var str = String(code || '') + '|' + String(name || '');
  var hash = 0;
  for (var i = 0; i < str.length; i++) hash = ((hash * 31) + str.charCodeAt(i)) >>> 0;
  return HANDOFF_CODE_ALPHABET[hash % 32] + HANDOFF_CODE_ALPHABET[Math.floor(hash / 32) % 32];
}
function handoffQrText(code, name) {
  return JSON.stringify({ gbs: 'handoff', c: code, n: name, k: handoffChecksum(code, name) });
}
/* Pull the claim code out of what the buyer typed or pasted: either
 * the QR payload JSON (checksum verified) or the bare 6-character
 * code. Throws on a bad checksum, a wrong shape, or a bad code. */
function extractClaimCode(text) {
  var t = String(text || '').trim();
  if (t.charAt(0) === '{') {
    var obj = parseJsonObject(t);
    if (obj.gbs !== 'handoff' || typeof obj.c !== 'string' || typeof obj.n !== 'string' || typeof obj.k !== 'string') {
      throw new Error('That is not a handoff code.');
    }
    if (handoffChecksum(obj.c, obj.n) !== obj.k) {
      throw new Error('That QR code does not check out — scan it again, or type the 6-character code by hand.');
    }
    if (!isClaimCode(obj.c)) throw new Error('That QR code carries a bad claim code.');
    return obj.c;
  }
  var code = normalizeClaimCode(t);
  if (!isClaimCode(code)) throw new Error('A claim code is 6 letters and digits — no 0, O, 1, I, or L.');
  return code;
}
function isHandoffPackage(data) {
  return !!(data && data.handoff && data.handoff.kind === 'garage-build-sheets-handoff');
}
/* THE check: true only when the typed code matches the code baked
 * into the file. A wrong code means no merge, no peek. */
function verifyHandoffClaim(pkg, code) {
  if (!isHandoffPackage(pkg)) throw new Error('That file is not a handoff package.');
  return String(pkg.handoff.claimCode || '') === normalizeClaimCode(code);
}
/* Build the handoff package for one bike: the bike's full record —
 * mods, photos (data URLs included, same as the whole-garage
 * export), notes, issues, linked summaries — plus the handoff
 * block with a fresh claim code. */
function createHandoff(store, bikeId, photoDataById) {
  validateStore(store);
  var bike = null;
  store.bikes.forEach(function (b) { if (b.id === bikeId) bike = b; });
  if (!bike) throw new Error('No bike "' + bikeId + '" in this garage.');
  var one = {
    version: 1,
    bikes: [bike],
    mods: modsFor(store, bikeId),
    photos: photosFor(store, bikeId),
    notes: notesFor(store, bikeId),
    issues: issuesFor(store, bikeId),
    selectedBikeId: bikeId
  };
  var pkg = JSON.parse(exportJSON(one, photoDataById));
  pkg.handoff = {
    kind: 'garage-build-sheets-handoff', version: 1,
    claimCode: newClaimCode(), createdAt: todayISO()
  };
  return pkg;
}

/* ------------------------------------------------------------------ */
/* Seed data — three EXAMPLE bikes, clearly labelled, deletable.      */
/* Example prices only. No real personal data.                         */
/* ------------------------------------------------------------------ */

/* Demo hero art (Dec 20, 2026): an inline SVG placeholder, not a
 * photograph. The old seed carried real/generated photos of the
 * owner's own bikes; the public demo is a generic 1995 Fat Boy and
 * carries no personal photo, specs, or history. */
var SEED_PHOTO_DEMO = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">' +
  '<rect width="800" height="500" fill="#070709"/>' +
  '<rect y="392" width="800" height="3" fill="#9d6bff"/>' +
  '<rect y="400" width="800" height="2" fill="#d9d9e0"/>' +
  '<circle cx="215" cy="350" r="72" fill="none" stroke="#c6c6cf" stroke-width="14"/>' +
  '<circle cx="600" cy="350" r="72" fill="none" stroke="#c6c6cf" stroke-width="14"/>' +
  '<path d="M215 350 L360 235 L520 235 L600 350 M360 235 L430 350 L215 350" fill="none" stroke="#e6e6ec" stroke-width="13" stroke-linejoin="round"/>' +
  '<path d="M330 215 Q430 185 520 215" fill="none" stroke="#9d6bff" stroke-width="16" stroke-linecap="round"/>' +
  '<text x="400" y="120" text-anchor="middle" font-family="Georgia,serif" font-size="44" fill="#ededf2">1995 Fat Boy</text>' +
  '<text x="400" y="162" text-anchor="middle" font-family="Arial,sans-serif" font-size="22" letter-spacing="6" fill="#9d6bff">DEMO</text>' +
  '</svg>');
function bikePhoto(bikeId) {
  return SEED_PHOTO_DEMO;
}
function mkMod(bikeId, o) {
  var m = {
    id: newId('mod'), bikeId: bikeId, name: o.name, cat: o.cat, stage: o.stage,
    date: o.date || todayISO(), vendor: o.vendor || '', vendorUrl: o.vendorUrl || '',
    cost: numOr(o.cost, 0), hours: numOr(o.hours, 0), note: o.note || '',
    tag: o.tag || tagSpotFor(o.name), receiptPhotoId: null
  };
  validateMod(m);
  return m;
}
function mkNote(bikeId, date, title, body) {
  return { id: newId('note'), bikeId: bikeId, date: date, title: title, body: body };
}
function mkIssue(bikeId, o) {
  return {
    id: newId('issue'), bikeId: bikeId, title: o.title, severity: o.severity,
    date: o.date, detail: o.detail || '', photoId: null,
    status: o.status || 'open', fixModId: null, fixText: o.fixText || '',
    resolvedDate: o.resolvedDate || null
  };
}
function mkPhoto(bikeId, id, phase, caption) {
  return {
    id: id, bikeId: bikeId, phase: phase, caption: caption,
    isExample: true, hasBlob: false, dataUrl: bikePhoto(bikeId)
  };
}
function sampleStore() {
  /* One demo bike only (Dec 20, 2026, Joshua's call): a generic 1995
     Harley-Davidson Fat Boy, labelled demo, removable, with example
     mods at every stage so the sheet mechanics are obvious. Generic
     platform specs only (Evolution 1340, 5-speed) — no personal
     history, jetting, costs-from-life, or photos. */
  var store = emptyStore();
  var fat = {
    id: 'bike-fatboy-demo', name: '1995 Harley-Davidson Fat Boy (demo)',
    base: '1995 Harley-Davidson Fat Boy FLSTF',
    year: 1995, make: 'Harley-Davidson', model: 'Fat Boy FLSTF',
    direction: 'Demo build', styleId: 'treatment1990', status: 'In Progress',
    owner: 'Demo owner', city: 'Demo City', builder: 'Demo builder', photoBy: 'Demo art',
    specs: [
      { label: 'Year', value: '1995' }, { label: 'Make', value: 'Harley-Davidson' },
      { label: 'Model', value: 'Fat Boy FLSTF' }, { label: 'Engine', value: 'Evolution 1340' },
      { label: 'Transmission', value: '5-speed' }, { label: 'Status', value: 'In Progress' }
    ],
    story: 'Demo build sheet — tap a part, move it from Planned to Installed, hide the money, try a different sheet style. Then add your own bike and delete this one.',
    heroPhotoId: 'photo-fatboy-during', hideMoney: false, isExample: true, createdAt: '2026-12-20'
  };
  store.bikes.push(fat);
  store.mods.push(
    mkMod(fat.id, { name: 'Example installed part', tag: { x: 30, y: 40 }, cat: 'Engine', stage: 'installed', date: '2026-12-01', cost: 100, vendor: 'Example vendor', hours: 2, note: 'Demo mod — edit or delete me.' }),
    mkMod(fat.id, { name: 'Example purchased part', tag: { x: 55, y: 30 }, cat: 'Frame & Chassis', stage: 'purchased', date: '2026-12-05', cost: 50, vendor: 'Example vendor', hours: 1 }),
    mkMod(fat.id, { name: 'Example planned part', tag: { x: 70, y: 55 }, cat: 'Carb & Fuel', stage: 'planned', date: '2026-12-10', cost: 75, vendor: 'To be decided', hours: 1 }),
    mkMod(fat.id, { name: 'Example idea', tag: { x: 42, y: 68 }, cat: 'Other', stage: 'idea', date: '2026-12-12', cost: 0, vendor: 'To be decided', hours: 0 })
  );
  store.notes.push(
    mkNote(fat.id, '2026-12-20', 'Demo note', 'Notes live here — what you did, what you heard, what to check next.')
  );
  store.issues.push(
    mkIssue(fat.id, { title: 'Example open issue', severity: 'medium', date: '2026-12-20', detail: 'Demo issue — mark it resolved when the job is done.' }),
    mkIssue(fat.id, { title: 'Example fixed issue', severity: 'low', date: '2026-12-01', detail: 'Demo issue, already sorted.', status: 'resolved', fixText: 'Fixed it and wrote down how.', resolvedDate: '2026-12-02' })
  );
  store.photos.push(
    mkPhoto(fat.id, 'photo-fatboy-before', 'before', 'Demo art — before'),
    mkPhoto(fat.id, 'photo-fatboy-during', 'during', 'Demo art — during'),
    mkPhoto(fat.id, 'photo-fatboy-after', 'after', 'Demo art — after')
  );
  store.selectedBikeId = fat.id;
  migrateStore(store);
  validateStore(store);
  return store;
}

/* ------------------------------------------------------------------ */
/* Exports                                                             */
/* ------------------------------------------------------------------ */

var GBS_API = {
  APP_VERSION: APP_VERSION, CACHE_NAME: CACHE_NAME,
  STYLES: STYLES, DEFAULT_STYLE: DEFAULT_STYLE,
  STAGES: STAGES, STAGE_LABELS: STAGE_LABELS, STAGE_WEIGHTS: STAGE_WEIGHTS,
  CATEGORIES: CATEGORIES, MAG_GROUPS: MAG_GROUPS, MAG_GROUP_MAP: MAG_GROUP_MAP,
  SEVERITIES: SEVERITIES, SEVERITY_LABELS: SEVERITY_LABELS,
  PHASES: PHASES, PHASE_LABELS: PHASE_LABELS,
  styleById: styleById, tagSpotFor: tagSpotFor,
  clampTagValue: clampTagValue, tagPointFromClient: tagPointFromClient,
  isTapGesture: isTapGesture, moveTag: moveTag, TAP_SLOP_PX: TAP_SLOP_PX,
  newId: newId, todayISO: todayISO, esc: esc, isDateStr: isDateStr, numOr: numOr,
  money: money, fmtMoney: fmtMoney, scrubMoney: scrubMoney, hasDollarAmount: hasDollarAmount,
  validateBike: validateBike, validateMod: validateMod, validatePhoto: validatePhoto,
  validateNote: validateNote, validateIssue: validateIssue,
  applyNoteEdit: applyNoteEdit, applyIssueEdit: applyIssueEdit, applyPhotoEdit: applyPhotoEdit,
  emptyStore: emptyStore, validateStore: validateStore,
  modsFor: modsFor, photosFor: photosFor, notesFor: notesFor, issuesFor: issuesFor,
  openIssues: openIssues, invested: invested, sheetTotal: sheetTotal,
  totalHours: totalHours, progressPct: progressPct, installedCount: installedCount,
  stageCounts: stageCounts, modsByCategory: modsByCategory,
  renderSheet: renderSheet, sheetFoot: sheetFoot, sheetText: sheetText,
  shareText: shareText, shareCardModel: shareCardModel,
  qrEncode: qrEncode, qrToSvg: qrToSvg, qrPayload: qrPayload, qrByteCapacity: qrByteCapacity,
  exportJSON: exportJSON, validateImport: validateImport, mergeImport: mergeImport,
  HANDOFF_CODE_ALPHABET: HANDOFF_CODE_ALPHABET, HANDOFF_CODE_LENGTH: HANDOFF_CODE_LENGTH,
  newClaimCode: newClaimCode, normalizeClaimCode: normalizeClaimCode,
  isClaimCode: isClaimCode, handoffChecksum: handoffChecksum,
  handoffQrText: handoffQrText, extractClaimCode: extractClaimCode,
  isHandoffPackage: isHandoffPackage, verifyHandoffClaim: verifyHandoffClaim,
  createHandoff: createHandoff,
  LINKED_APPS: LINKED_APPS, linkedAppById: linkedAppById,
  normalizeName: normalizeName, namesMatch: namesMatch,
  matchLinkedCandidate: matchLinkedCandidate,
  resolveLinkedCandidate: resolveLinkedCandidate,
  newRosterEntry: newRosterEntry, validateRosterEntry: validateRosterEntry,
  rosterForBike: rosterForBike, ensureRosterForBike: ensureRosterForBike,
  migrateStore: migrateStore, pruneRoster: pruneRoster,
  recordRosterLink: recordRosterLink, unlinkRosterIdentity: unlinkRosterIdentity,
  rosterLinkStatus: rosterLinkStatus,
  parseLinkedExport: parseLinkedExport, buildLinkedSummary: buildLinkedSummary,
  validateLinkSummary: validateLinkSummary,
  attachLinkedSummary: attachLinkedSummary, removeLinkedSummary: removeLinkedSummary,
  linkedBlockHtml: linkedBlockHtml, linkedTextLines: linkedTextLines,
  POCKET_HANDOFF_FORMAT: POCKET_HANDOFF_FORMAT,
  POCKET_HANDOFF_VERSION: POCKET_HANDOFF_VERSION,
  POCKET_HANDOFF_KINDS: POCKET_HANDOFF_KINDS,
  POCKET_HANDOFF_KIND: POCKET_HANDOFF_KIND,
  POCKET_HANDOFF_KIND_WIRING: POCKET_HANDOFF_KIND_WIRING,
  POCKET_HANDOFF_MAX_CHARS: POCKET_HANDOFF_MAX_CHARS,
  encodePocketHandoff: encodePocketHandoff, parsePocketHandoff: parsePocketHandoff,
  validatePocketHandoff: validatePocketHandoff, validatePocketDynoRun: validatePocketDynoRun,
  validatePocketWiringPlan: validatePocketWiringPlan,
  resolvePocketHandoffBike: resolvePocketHandoffBike,
  pinPocketRosterKey: pinPocketRosterKey, modFromDynoHandoff: modFromDynoHandoff,
  modFromWiringHandoff: modFromWiringHandoff,
  findWiringPlanDuplicate: findWiringPlanDuplicate,
  sampleStore: sampleStore, bikePhoto: bikePhoto
};
if (typeof module !== 'undefined' && module.exports) module.exports = GBS_API;
if (typeof window !== 'undefined') window.GBS = GBS_API;
