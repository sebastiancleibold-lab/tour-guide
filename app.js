'use strict';
// Tour-Guide: liest eine Tour-Datei (JSON) und führt damit durch den Tag.
// Eingebaute Touren: tours/index.json. Hochgeladene Touren: localStorage.

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('Speichern im Browser nicht möglich'); } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let builtin = [];        // [{id, titel, datei}]
let tour = null;         // aktuelle Tour-Datei
let S = {};              // id -> Station (inkl. "start")
let prog = null;         // Fortschritt {done:[], skipped:[], order:[]}
let me = null;           // {lat, lon, acc, t}
let map, layer, meMarker, meCircle, line;
let view = 'route';     // route | map | set
let fitted = false;

/* ---------- Hilfen ---------- */
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.remove('hidden'); clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.add('hidden'), 2600); }
function hm(d) { return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }
function dist(a, b) { // Meter
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function fmtDist(m) { return m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1).replace('.', ',') + ' km'; }
function walkMin(m) { return Math.max(1, Math.round(m * (tour.tour.umweg_faktor || 1.25) / (tour.tour.tempo_m_pro_min || 60))); } // Umweg-Faktor Straße
let fromNow = !!LS.get('tg:jetzt', false); // „Ab jetzt rechnen“: Zeiten heute ab der aktuellen Uhrzeit, egal welcher Tag
function atTime(hhmm) { const [h, m] = String(hhmm).split(':').map(Number); const d = fromNow ? new Date() : new Date(tour.tour.datum + 'T00:00:00'); d.setHours(h, m, 0, 0); return d; }
function isTourDay() { if (fromNow) return true; const d = new Date(); const s = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); return s === tour.tour.datum; }
function fixFor(id) { return (tour.fixpunkte || []).find(f => f.station === id); }
function gmaps(st) { return 'https://www.google.com/maps/dir/?api=1&destination=' + st.lat + ',' + st.lon + '&travelmode=walking'; }
function gdrive(st) { return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(st.adresse || (st.lat + ',' + st.lon)) + '&travelmode=driving'; }
function adrive(st) { return 'https://maps.apple.com/?daddr=' + encodeURIComponent(st.adresse || (st.lat + ',' + st.lon)) + '&dirflg=d'; }
function amaps(st) { return 'https://maps.apple.com/?daddr=' + st.lat + ',' + st.lon + '&dirflg=w&q=' + encodeURIComponent(st.name); }

/* ---------- Format tour-guide/1.0 (Ort-Pool + Plan + Alternativen) in das App-Format umwandeln ---------- */
const TYP_ICON = { parken: '🅿️', verkehr: '🚉', markt: '🎄', sehenswuerdigkeit: '🏛️', museum: '🖼️', cafe: '☕', spielplatz: '🛝', 'indoor-spielplatz': '🤸', wirtshaus: '🍺', essen: '🌭' };
const WT = ['so', 'mo', 'di', 'mi', 'do', 'fr', 'sa'];
function normalize(t) {
  if (!t || !Array.isArray(t.orte) || !Array.isArray(t.plan)) return t;
  const T = t.tour || {};
  const wt = T.wochentag || (T.datum ? WT[new Date(T.datum + 'T12:00').getDay()] : 'so');
  const byId = Object.fromEntries(t.orte.map(o => [o.id, o]));
  const startP = t.plan[0] || {}; const startO = byId[startP.ort] || {};
  const planP = t.plan.slice(1).filter(p => p.ort !== startP.ort);
  const back = t.plan.slice(1).some(p => p.ort === startP.ort);
  const inPlan = new Set(planP.map(p => p.ort));
  const alt = t.alternativen || {};
  const st = t.orte.filter(o => o.id !== startP.ort).map(o => {
    const oe = o.oeffnung && typeof o.oeffnung === 'object' ? (o.oeffnung[wt] || '') : (o.oeffnung || '');
    const zeiten = /^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/.test(oe) ? oe : '';
    const n = {
      id: o.id, name: o.name, icon: TYP_ICON[o.typ] || '📍', typ: o.typ, lat: o.lat, lon: o.lon, adresse: o.adresse,
      oeffnung: zeiten === '00:00-24:00' ? 'immer offen' : zeiten ? zeiten.replace('-', '–') + ' Uhr' : oe, oeffnung_zeiten: zeiten,
      dauer_min: o.dauer_min, text: o.text, kindertipp: o.kindertipp, hinweis: o.hinweis, kosten: o.kosten, telefon: o.telefon,
      tags: o.tags || [], quellen: o.quellen || [], bild: o.bild || null,
      weiter: (alt[o.id] || []).map(a => ({ ziel: a.ziel === startP.ort ? 'start' : a.ziel, etikett: a.etikett, grund: a.grund, gehzeit_min: a.gehzeit_min }))
    };
    if (!inPlan.has(o.id)) n.nur_alternative = true;
    return n;
  });
  // Plan-Reihenfolge = Reihenfolge der Stationen
  st.sort((a, b) => (inPlan.has(a.id) ? planP.findIndex(p => p.ort === a.id) : 1e3) - (inPlan.has(b.id) ? planP.findIndex(p => p.ort === b.id) : 1e3));
  if (back && planP.length) { const last = st.find(x => x.id === planP[planP.length - 1].ort); if (last) last.weiter.unshift({ ziel: 'start', etikett: 'Zurück zum Auto' }); }
  const kmh = T.gehtempo_kmh || 3.6;
  return {
    format: 1, quelle_format: t.format,
    tour: {
      id: T.id, titel: T.titel, untertitel: T.stadt, datum: T.datum, personen: T.personen, wetter: T.wetter,
      tempo_m_pro_min: Math.round(kmh * 1000 / 60), umweg_faktor: T.umweg_faktor || 1.25,
      start: { name: startO.name || 'Start', lat: startO.lat, lon: startO.lon, zeit: startP.an || startP.zeit, adresse: startO.adresse, text: startO.text, telefon: startO.telefon, typ: startO.typ },
      kontakt: T.kontakt, hinweise: t.hinweise, entwurf: T.entwurf
    },
    filter: t.filter || [],
    fixpunkte: t.plan.filter(p => p.fix && (T.treffen_anzeigen || !/treff/i.test(p.fix_text || ''))).map(p => ({ zeit: p.fix, station: p.ort, text: p.fix_text || 'Fixpunkt' })),
    stationen: st
  };
}

/* ---------- Tour prüfen ---------- */
function validate(t) {
  const errs = [];
  if (!t || typeof t !== 'object') return ['Keine JSON-Struktur gefunden.'];
  if (!t.tour) errs.push('Abschnitt "tour" fehlt.');
  else {
    if (!t.tour.titel) errs.push('tour.titel fehlt.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.tour.datum || '')) errs.push('tour.datum fehlt oder ist nicht JJJJ-MM-TT.');
    const s = t.tour.start;
    if (!s || typeof s.lat !== 'number' || typeof s.lon !== 'number') errs.push('tour.start braucht name, lat, lon.');
    else if (!/^\d{1,2}:\d{2}$/.test(s.zeit || '')) errs.push('tour.start.zeit fehlt (z. B. "14:10").');
  }
  if (!Array.isArray(t.stationen) || !t.stationen.length) errs.push('Liste "stationen" fehlt oder ist leer.');
  else {
    const ids = new Set();
    t.stationen.forEach((st, i) => {
      const n = 'Station ' + (i + 1) + (st && st.name ? ' (' + st.name + ')' : '');
      if (!st.id) errs.push(n + ': id fehlt.');
      else if (ids.has(st.id) || st.id === 'start') errs.push(n + ': id "' + st.id + '" doppelt.');
      ids.add(st.id);
      if (!st.name) errs.push(n + ': name fehlt.');
      if (typeof st.lat !== 'number' || typeof st.lon !== 'number') errs.push(n + ': lat/lon fehlen.');
    });
    t.stationen.forEach(st => (st.weiter || []).forEach(w => { if (w.ziel !== 'start' && !ids.has(w.ziel)) errs.push((st.name || st.id) + ': Alternative "' + w.ziel + '" gibt es nicht.'); }));
    (t.fixpunkte || []).forEach(f => { if (!ids.has(f.station)) errs.push('Fixpunkt ' + f.zeit + ': Station "' + f.station + '" gibt es nicht.'); if (!/^\d{1,2}:\d{2}$/.test(f.zeit || '')) errs.push('Fixpunkt ohne gültige zeit.'); });
  }
  return errs;
}
function tourId(t) { return t.tour.id || (t.tour.titel + '-' + t.tour.datum).toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-'); }

/* ---------- Laden ---------- */
async function loadBuiltin() {
  try { const r = await fetch('tours/index.json', { cache: 'no-cache' }); builtin = (await r.json()).touren || []; } catch (e) { builtin = []; }
}
function uploaded() { return LS.get('tg:uploads', {}); }
async function openTour(id) {
  let t = uploaded()[id];
  if (!t) {
    const b = builtin.find(x => x.id === id);
    if (!b) return false;
    try { const r = await fetch('tours/' + b.datei, { cache: 'no-cache' }); t = await r.json(); } catch (e) { toast('Tour konnte nicht geladen werden'); return false; }
  }
  t = normalize(t);
  const errs = validate(t);
  if (errs.length) { toast('Tour fehlerhaft: ' + errs[0]); return false; }
  tour = t; tour.tour.id = tourId(t);
  S = {};
  tour.stationen.forEach(st => S[st.id] = st);
  applyStart(null);
  prog = LS.get('tg:prog:' + tour.tour.id, null);
  if (!prog || !Array.isArray(prog.order)) prog = { done: [], skipped: [], order: planIds() };
  // neue Stationen aus einer aktualisierten Datei ergänzen, verschwundene entfernen
  prog.order = prog.order.filter(id => S[id]);
  prog.done = prog.done.filter(id => S[id]); prog.skipped = prog.skipped.filter(id => S[id]);
  planIds().forEach(id => { if (!prog.order.includes(id) && !prog.done.includes(id) && !prog.skipped.includes(id)) prog.order.push(id); });
  applyStart(prog.startId);
  LS.set('tg:last', tour.tour.id);
  fitted = false;
  const u = new URL(location.href); u.searchParams.set('tour', tour.tour.id); history.replaceState(null, '', u);
  render();
  return true;
}
// Start bzw. Parkplatz: der aus der Tour-Datei oder ein anderer Parkplatz aus der Datei
function applyStart(altId) {
  const alt = altId && S[altId];
  const pick = alt ? { name: alt.name, adresse: alt.adresse, lat: alt.lat, lon: alt.lon, telefon: alt.telefon, text: alt.text, bild: alt.bild, quellen: alt.quellen, oeffnung: alt.oeffnung, typ: 'parken', icon: alt.icon } : {};
  S.start = Object.assign({}, tour.tour.start, pick, { id: 'start', nur_alternative: true, dauer_min: 0, weiter: [] });
}
function parkOpts() { const l = tour.stationen.filter(o => o.typ === 'parken' && dist(o, S.start) > 30 && dist(o, tour.tour.start) > 30); if (prog.startId) l.unshift(Object.assign({}, tour.tour.start, { id: '__start0', typ: 'parken', icon: TYP_ICON.parken })); return l; }
function chooseStart(id) {
  const base = tour.tour.start;
  prog.startId = id && S[id] && dist(S[id], base) > 30 ? id : null;
  applyStart(prog.startId); save(); renderLight();
  toast('Parken: ' + S.start.name);
}
function planIds() { return tour.stationen.filter(s => !s.nur_alternative).map(s => s.id); }
function save() { LS.set('tg:prog:' + tour.tour.id, prog); }

/* ---------- Zeitplan ---------- */
// Rechnet ab jetzt (bzw. am Vortag ab Startzeit) die restlichen Stationen durch.
function schedule(order = prog.order) {
  const live = isTourDay();
  const start = atTime(tour.tour.start.zeit);
  let t = live ? new Date(Math.max(Date.now(), start.getTime())) : new Date(start);
  let pos = (live && me) ? me : lastPos();
  let prevId = prog.done[prog.done.length - 1] || null;
  const rows = [];
  for (const id of order) {
    const st = S[id];
    const w = prevId && (S[prevId].weiter || []).find(x => x.ziel === id && typeof x.gehzeit_min === 'number');
    const rt = cachedRoute(pos, st);
    const walk = rt ? Math.max(1, Math.round(rt.d / (tour.tour.tempo_m_pro_min || 60))) : (w && !(live && me && prevId === lastDoneId() && rows.length === 0)) ? w.gehzeit_min : walkMin(dist(pos, st));
    const arr = new Date(t.getTime() + walk * 60000);
    const fix = fixFor(id);
    let begin = arr, state = null, diff = 0;
    if (fix) {
      const ft = atTime(fix.zeit);
      diff = Math.round((arr - ft) / 60000);
      state = diff > 0 ? 'bad' : diff > -10 ? 'warn' : 'ok';
      if (arr < ft) begin = ft;
    }
    let end = new Date(begin.getTime() + (st.dauer_min || 0) * 60000);
    if (live && rows.length === 0 && prog.here && prog.here.id === id) { // schon da: Aufenthalt läuft seit Ankunft
      const a = new Date(prog.here.t); begin = fix && a < atTime(fix.zeit) ? atTime(fix.zeit) : a;
      end = new Date(Math.max(Date.now(), begin.getTime() + (st.dauer_min || 0) * 60000));
      state = fix ? (a > atTime(fix.zeit) ? 'bad' : 'ok') : null; diff = fix ? Math.round((a - atTime(fix.zeit)) / 60000) : 0;
      rows.push({ id, st, walk: 0, arr: a, begin, end, fix, state, diff, here: true }); t = end; pos = st; prevId = id; continue;
    }
    rows.push({ id, st, walk, arr, begin, end, fix, state, diff, zu: closedNote(st, begin, end) });
    t = end; pos = st; prevId = id;
  }
  return rows;
}
function closedNote(st, from, to) { // Hinweis, wenn der Ort beim Besuch zu hat
  const z = st.oeffnung_zeiten; if (!z || z === '00:00-24:00') return '';
  const [a, b] = z.split('-'); const open = atTime(a), close = b === '24:00' ? new Date(atTime('23:59').getTime() + 60000) : atTime(b);
  if (close <= open) close.setDate(close.getDate() + 1);
  if (from >= close || to <= open) return 'hat dann zu (' + z.replace('-', '–') + ')';
  if (from < open) return 'öffnet erst ' + a;
  if (to > close) return 'schließt schon ' + b;
  return '';
}
function lastDoneId() { return prog.done[prog.done.length - 1] || null; }
function lastPos() { const id = lastDoneId(); return id ? S[id] : S.start; }
function fixWarnings(rows) {
  return rows.filter(r => r.fix).map(r => ({ r, txt: r.fix.text + ' ' + r.fix.zeit + ': ' + (r.state === 'bad' ? 'ca. ' + r.diff + ' min zu spät' : r.state === 'warn' ? 'knapp, Ankunft ca. ' + hm(r.arr) : 'gut, Ankunft ca. ' + hm(r.arr)) }));
}

/* ---------- Aktionen ---------- */
function markDone(id) {
  prog.order = prog.order.filter(x => x !== id);
  prog.skipped = prog.skipped.filter(x => x !== id);
  if (!prog.done.includes(id)) prog.done.push(id);
  save(); render();
}
function moveFirst(id) { prog.order = prog.order.filter(x => x !== id); prog.skipped = prog.skipped.filter(x => x !== id); prog.done = prog.done.filter(x => x !== id); prog.order.unshift(id); save(); render(); }
function restore(id) { // übersprungene Station wieder an ihre Plan-Position
  prog.skipped = prog.skipped.filter(x => x !== id);
  const plan = planIds(); const pi = plan.indexOf(id);
  let at = pi < 0 ? -1 : prog.order.findIndex(x => plan.indexOf(x) > pi);
  if (at < 0) at = prog.order.length;
  prog.order.splice(at, 0, id); save(); render();
}
function undoDone(id) { prog.done = prog.done.filter(x => x !== id); restore(id); }
function resetProg() { prog = { done: [], skipped: [], order: planIds() }; save(); render(); toast('Fortschritt zurückgesetzt'); }

/* ---------- Fußwege entlang der Straßen ---------- */
// Wege kommen vom OSM-Fußgänger-Routing (FOSSGIS) und bleiben auf dem Gerät gespeichert.
const ROUTER = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/';
let routes = LS.get('tg:routes', {});
const routeWait = new Set();
function rkey(a, b) { return (+a.lat).toFixed(5) + ',' + (+a.lon).toFixed(5) + '>' + (+b.lat).toFixed(5) + ',' + (+b.lon).toFixed(5); }
function cachedRoute(a, b) { return a && b ? routes[rkey(a, b)] || null : null; }
let routeTimer = null;
function needRoute(a, b) {
  if (!a || !b || dist(a, b) < 15) return;
  const k = rkey(a, b);
  if (routes[k] || routeWait.has(k)) return;
  routeWait.add(k);
  fetch(ROUTER + (+a.lon) + ',' + (+a.lat) + ';' + (+b.lon) + ',' + (+b.lat) + '?overview=full&geometries=geojson')
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(j => {
      const r = j.routes && j.routes[0]; if (!r) return;
      routes[k] = { d: Math.round(r.distance), c: r.geometry.coordinates.map(p => [+p[1].toFixed(5), +p[0].toFixed(5)]) };
      const keys = Object.keys(routes); if (keys.length > 300) keys.slice(0, keys.length - 300).forEach(x => delete routes[x]);
      LS.set('tg:routes', routes);
      clearTimeout(routeTimer); routeTimer = setTimeout(renderLight, 250);
    })
    .catch(() => {})
    .finally(() => setTimeout(() => routeWait.delete(k), 20000));
}
function legPts(a, b) { const r = cachedRoute(a, b); return r ? [[a.lat, a.lon], ...r.c, [b.lat, b.lon]] : [[a.lat, a.lon], [b.lat, b.lon]]; }
function wantRoutes(rows) { // alle Abschnitte der aktuellen Reihenfolge laden
  let a = lastPos();
  rows.forEach(r => { needRoute(a, r.st); a = r.st; });
  let p = S.start; prog.done.forEach(id => { needRoute(p, S[id]); p = S[id]; });
}

/* ---------- Anzeige ---------- */
let openId = null;       // Station in der Detailseite
let moreOpen = false, moreTyp = null, spontOpen = false, selId = null;
let mapOpen = false;
function render() {
  document.title = tour.tour.titel;
  renderLight();
  renderSet();
}
function renderLight() {
  const rows = schedule();
  wantRoutes(rows);
  renderRoute(rows);
  if (openId) renderDetail(rows);
  if (mapOpen) renderMap(rows);
}
function seqNo(id) { const k = [...prog.done, ...prog.order.filter(x => x !== 'start')].indexOf(id); return k < 0 ? 0 : k + 1; }
function isPark() { return S.start.typ === 'parken' || /park|garage/i.test(S.start.name || ''); }
// Getauschte Station erbt die Alternativen ihres Platzes; der ursprünglich geplante Ort bleibt als Alternative
function slotWeiter(st) {
  const o = prog.slot && prog.slot[st.id];
  if (!o || !S[o] || o === st.id) return st.weiter || [];
  const m = new Map();
  [{ ziel: o, etikett: 'ursprünglich geplant' }, ...(st.weiter || []), ...(S[o].weiter || [])].forEach(w => { if (!m.has(w.ziel)) m.set(w.ziel, w); });
  return [...m.values()];
}
// Alternativen: aus der Tour-Datei, dazu alle Orte derselben Art (nach Entfernung), ohne eingeplante
const TYP_GRUPPE = { essen: 'wirtshaus', 'indoor-spielplatz': 'spielplatz' };
const grp = t => TYP_GRUPPE[t] || t;
function altsFor(st, rows) {
  const inOrder = new Set(rows.map(r => r.id));
  const ok = id => S[id] && id !== 'start' && id !== st.id && !prog.done.includes(id) && !inOrder.has(id);
  const l = slotWeiter(st).filter(w => ok(w.ziel));
  const have = new Set(l.map(w => w.ziel));
  const o = prog.slot && S[prog.slot[st.id]];
  const typs = new Set([st.typ, o && o.typ].filter(t => t && t !== 'parken' && t !== 'verkehr').map(grp));
  if (typs.size) tour.stationen.filter(x => typs.has(grp(x.typ)) && !have.has(x.id) && ok(x.id))
    .sort((a, b) => dist(st, a) - dist(st, b)).forEach(x => l.push({ ziel: x.id, etikett: 'gleiche Art' }));
  return l;
}
function shortName(st) { return st.kurz || st.name; }
function photoHero(st) {
  if (st.bild && st.bild.url) {
    const cr = [st.bild.urheber, st.bild.lizenz].filter(Boolean).join(' · ');
    return '<div class="hero"><img src="' + esc(st.bild.url) + '" alt="" onerror="this.parentNode.classList.add(\'ph\');this.remove()"><span class="ic">' + (st.icon || '📍') + '</span>' +
      (cr ? '<a class="credit" href="' + esc(st.bild.seite || st.bild.url) + '" target="_blank" rel="noopener">Foto: ' + esc(cr) + '</a>' : '') + '</div>';
  }
  return '<div class="hero ph"><span class="ic">' + (st.icon || '📍') + '</span></div>';
}
function thumb(o) {
  return o.bild && o.bild.url ? '<img class="thumb" src="' + esc(o.bild.url) + '" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement(\'span\'),{className:\'thumb ph\',textContent:\'' + (o.icon || '📍') + '\'}))">' : '<span class="thumb ph">' + (o.icon || '📍') + '</span>';
}
function headChips(rows) {
  const live = isTourDay();
  let h = '';
  h += '<div class="hc">noch <b>' + rows.length + ' Station' + (rows.length === 1 ? '' : 'en') + '</b></div>';
  if (!live) h += '<div class="hc">Vorschau ab <b>' + esc(tour.tour.start.zeit) + '</b></div>';
  else if (fromNow) h += '<div class="hc">gerechnet <b>ab jetzt</b></div>';
  return '<div class="hchips">' + h + '</div>';
}
function subLine(r, cur) {
  const st = r.st;
  if (r.zu) return '<span class="warn">⚠︎ ' + esc(r.zu) + '</span>';
  if (cur) return '<span class="now">' + (r.here ? 'Ihr seid hier · bis ca. ' + hm(r.end) : 'Jetzt · ' + r.walk + ' Min zu Fuß') + '</span>';
  if (r.fix) return '<span class="fx ' + r.state + '">' + esc(r.fix.zeit + ' ' + r.fix.text) + (r.state === 'bad' ? ' · ' + r.diff + ' Min zu spät' : '') + '</span>';
  return esc((TYP_LABEL[st.typ] || '') + (st.dauer_min ? ' · ' + st.dauer_min + ' Min' : ''));
}
function renderRoute(rows) {
  const el = $('#v-route'); const sc = el.scrollTop;
  const d = new Date(tour.tour.datum + 'T12:00');
  let h = '<div class="hd"><small>' + esc(d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' })) + '</small><h1>' + esc(tour.tour.titel) + '</h1>' + (tour.tour.wetter ? '<div class="wx">' + esc(tour.tour.wetter) + '</div>' : '') + '</div>' + headChips(rows);
  h += '<ol class="rl" id="rl">';
  const s0 = S.start;
  h += '<li class="r start' + (prog.started || prog.done.length ? ' done' : '') + '" data-id="start"><div class="rc"><span class="nb">' + (isPark() ? 'P' : '▶') + '</span><span class="tx"><span class="n">' + esc(isPark() ? 'Parken: ' + s0.name : s0.name) + '</span><span class="m">' + rubIco('parken', true) + esc(s0.adresse || 'Start') + '</span></span><span class="t">' + esc(tour.tour.start.zeit) + '</span></div></li>';
  prog.done.forEach(id => { h += '<li class="r done" data-id="' + esc(id) + '"><div class="rc"><span class="nb">✓</span><span class="tx"><span class="n">' + esc(shortName(S[id])) + '</span><span class="m">erledigt</span></span><span class="t"></span></div></li>'; });
  rows.forEach((r, i) => {
    h += '<li class="r drag' + (i === 0 ? ' cur' : '') + '" data-id="' + esc(r.id) + '"><button class="del" data-del="' + esc(r.id) + '">Löschen</button><div class="rc"><span class="nb">' + seqNo(r.id) + '</span><span class="tx"><span class="n">' + esc(shortName(r.st)) + '</span><span class="m">' + rubIco(r.st.typ) + subLine(r, i === 0) + '</span></span><span class="t">' + (r.here ? 'jetzt' : hm(r.arr)) + '</span></div></li>';
  });
  h += '</ol>';
  if (rows.length > 1) h += '<p class="hint center">Gedrückt halten und schieben, um die Reihenfolge zu ändern.</p>';
  if (!rows.length) h += '<div class="box center"><b>Alle Stationen erledigt 🎉</b><div class="btnrow"><a class="btn primary" href="' + gmaps(S.start) + '" target="_blank" rel="noopener">🧭 Zurück zum ' + (isPark() ? 'Auto' : 'Start') + '</a></div></div>';
  // Spontan
  if (tour.filter && tour.filter.length && rows[0]) {
    h += '<button class="sect" id="b-spont">' + (spontOpen ? '▾' : '▸') + ' Spontan: Was brauchen wir gerade?</button>';
    if (spontOpen) h += '<div class="box">' + filterBox(rows[0].st, rows[0]) + '</div>'; else suggestions = [];
  }
  const extra = [...prog.skipped.map(id => ({ o: S[id], sk: true })), ...tour.stationen.filter(s => s.nur_alternative && !prog.order.includes(s.id) && !prog.done.includes(s.id) && s.typ !== 'parken').map(o => ({ o }))];
  if (extra.length) {
    h += '<button class="sect" id="b-more">' + (moreOpen ? '▾' : '▸') + ' Weitere Orte (' + extra.length + ')</button>';
    if (moreOpen) {
      const from = rows[0] ? rows[0].st : S.start;
      const gs = RUBRIKEN.map(g => ({ g, l: extra.filter(x => g.typen.includes(x.o.typ)) })).filter(x => x.l.length);
      const rest = extra.filter(x => !RUBRIKEN.some(g => g.typen.includes(x.o.typ)));
      if (rest.length) gs.push({ g: { id: 'sonst', label: 'Sonstiges', icon: '📍' }, l: rest });
      if (moreTyp && !gs.some(x => x.g.id === moreTyp)) moreTyp = null;
      const item = x => { const wm = walkMin(dist(from, x.o)); return '<button class="li" data-det="' + esc(x.o.id) + '"><span class="tx"><span class="n">' + esc(x.o.name) + '</span><span class="m">' + rubIco(x.o.typ) + esc([moreTyp ? '' : rubrik(x.o), wm + ' Min zu Fuß', x.sk ? 'übersprungen' : ''].filter(Boolean).join(' · ')) + '</span></span><span class="chev">›</span></button>'; };
      const byDist = l => l.slice().sort((a, b) => dist(from, a.o) - dist(from, b.o));
      h += '<div class="box list"><div class="chips rub"><button class="chip' + (moreTyp ? '' : ' on') + '" data-rub="">Alle <b>' + extra.length + '</b></button>' +
        gs.map(x => '<button class="chip' + (moreTyp === x.g.id ? ' on' : '') + '" data-rub="' + x.g.id + '">' + rubIco(x.g.id, true) + ' ' + esc(x.g.label) + ' <b>' + x.l.length + '</b></button>').join('') + '</div>';
      h += moreTyp ? byDist(gs.find(x => x.g.id === moreTyp).l).map(item).join('')
        : gs.map(x => '<div class="rubhd">' + esc(x.g.label) + '</div>' + byDist(x.l).map(item).join('')).join('');
      h += '<p class="hint">Sortiert nach Fußweg ab ' + esc(shortName(from)) + '.</p></div>';
    }
  }
  el.innerHTML = h; el.scrollTop = sc;
  el.querySelectorAll('.r').forEach(li => li.addEventListener('click', e => {
    if (dragJustEnded || swipeJustEnded) return;
    if (e.target.closest('.del')) { removeStation(e.target.closest('.del').dataset.del); return; }
    if (openSwipe) { closeSwipe(); return; }
    openDetail(li.dataset.id);
  }));
  bindRowSwipe($('#rl'));
  el.querySelectorAll('[data-det]').forEach(b => b.onclick = () => openDetail(b.dataset.det));
  el.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { activeFilter = activeFilter === b.dataset.filter ? null : b.dataset.filter; renderLight(); });
  el.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { const z = b.dataset.go; activeFilter = null; spontOpen = false; moveFirst(z); toast('Als Nächstes: ' + S[z].name); });
  el.querySelectorAll('.chip.on').forEach(c => { const rw = c.parentNode; rw.scrollLeft = c.offsetLeft - rw.clientWidth / 2 + c.clientWidth / 2; });
  const sm = $('#b-sugmap'); if (sm) sm.onclick = () => setView('map');
  const sp = $('#b-spont'); if (sp) sp.onclick = () => { spontOpen = !spontOpen; if (!spontOpen) activeFilter = null; renderLight(); };
  const mo = $('#b-more'); if (mo) mo.onclick = () => { moreOpen = !moreOpen; renderLight(); };
  el.querySelectorAll('[data-rub]').forEach(b => b.onclick = () => { moreTyp = b.dataset.rub || null; renderLight(); });
  bindDrag($('#rl'));
}

/* ---------- Verschieben per langem Drücken ---------- */
let dragJustEnded = false;
function bindDrag(list) {
  if (!list) return;
  let timer = null, drag = null, sx = 0, sy = 0;
  const items = () => [...list.querySelectorAll('.r.drag')];
  const cancel = () => { clearTimeout(timer); timer = null; };
  const start = (li, x, y) => {
    sx = x; sy = y;
    timer = setTimeout(() => {
      timer = null;
      const its = items(); const rect = li.getBoundingClientRect();
      drag = { li, its, from: its.indexOf(li), to: its.indexOf(li), h: rect.height + 3, y0: y, tops: its.map(e => e.getBoundingClientRect().top) };
      li.classList.add('lift'); list.classList.add('dragging');
      if (navigator.vibrate) navigator.vibrate(15);
    }, 380);
  };
  const move = (x, y, e) => {
    if (timer && (Math.abs(x - sx) > 8 || Math.abs(y - sy) > 8)) cancel();
    if (!drag) return;
    if (e && e.cancelable) e.preventDefault();
    const dy = y - drag.y0;
    drag.li.style.transform = 'translateY(' + dy + 'px) scale(1.02)';
    const mid = drag.tops[drag.from] + drag.h / 2 + dy;
    let to = drag.its.length - 1;
    for (let i = 0; i < drag.its.length; i++) { if (mid < drag.tops[i] + drag.h / 2) { to = i; break; } }
    drag.to = to;
    drag.its.forEach((it, i) => {
      if (it === drag.li) return;
      let s = 0;
      if (drag.from < to && i > drag.from && i <= to) s = -drag.h;
      if (drag.from > to && i < drag.from && i >= to) s = drag.h;
      it.style.transform = s ? 'translateY(' + s + 'px)' : '';
    });
    const v = $('#v-route'), vr = v.getBoundingClientRect();
    if (y < vr.top + 60) v.scrollTop -= 8; else if (y > vr.bottom - 60) v.scrollTop += 8;
  };
  const end = () => {
    cancel();
    if (!drag) return;
    const { from, to, its } = drag;
    drag.li.classList.remove('lift'); list.classList.remove('dragging');
    its.forEach(it => it.style.transform = '');
    drag = null;
    dragJustEnded = true; setTimeout(() => dragJustEnded = false, 350);
    if (from !== to) {
      const ids = its.map(e => e.dataset.id);
      const [m] = ids.splice(from, 1); ids.splice(to, 0, m);
      if (prog.here && prog.here.id !== ids[0]) prog.here = null;
      prog.order = ids; save(); renderLight();
      toast(S[m].name + ' ist jetzt Station ' + seqNo(m));
    }
  };
  items().forEach(li => {
    li.addEventListener('touchstart', e => start(li, e.touches[0].clientX, e.touches[0].clientY), { passive: true });
    li.addEventListener('mousedown', e => { if (e.button === 0) start(li, e.clientX, e.clientY); });
    li.addEventListener('contextmenu', e => e.preventDefault());
  });
  list.addEventListener('touchmove', e => move(e.touches[0].clientX, e.touches[0].clientY, e), { passive: false });
  list.addEventListener('touchend', end); list.addEventListener('touchcancel', end);
  if (!bindDrag.mouse) { bindDrag.mouse = true; }
  document.onmousemove = e => move(e.clientX, e.clientY, e);
  document.onmouseup = end;
}

/* ---------- Nach links wischen: Löschen ---------- */
let openSwipe = null, swipeJustEnded = false;
const DELW = 96;
function closeSwipe() { if (openSwipe) { const rc = openSwipe.querySelector('.rc'); rc.style.transition = 'transform .2s ease'; rc.style.transform = ''; const li = openSwipe; setTimeout(() => li.classList.remove('sw'), 200); openSwipe = null; } }
function bindRowSwipe(list) {
  if (!list) return;
  list.querySelectorAll('.r.drag').forEach(li => {
    const rc = li.querySelector('.rc');
    let sx = 0, sy = 0, dx = 0, mode = null, base = 0;
    li.addEventListener('touchstart', e => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; dx = 0; mode = null; base = openSwipe === li ? -DELW : 0; if (openSwipe && openSwipe !== li) closeSwipe(); }, { passive: true });
    li.addEventListener('touchmove', e => {
      if (mode === 'no' || list.classList.contains('dragging')) return;
      const t = e.touches[0]; dx = t.clientX - sx; const dy = t.clientY - sy;
      if (!mode) { if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3) mode = 'x'; else if (Math.abs(dy) > 10) { mode = 'no'; return; } else return; }
      if (e.cancelable) e.preventDefault();
      li.classList.add('sw');
      rc.style.transition = 'none';
      rc.style.transform = 'translateX(' + Math.max(-DELW - 30, Math.min(0, base + dx)) + 'px)';
    }, { passive: false });
    li.addEventListener('touchend', () => {
      if (mode !== 'x') return;
      swipeJustEnded = true; setTimeout(() => swipeJustEnded = false, 350);
      rc.style.transition = 'transform .2s ease';
      if (base + dx < -DELW / 2) { rc.style.transform = 'translateX(' + -DELW + 'px)'; openSwipe = li; }
      else { rc.style.transform = ''; setTimeout(() => li.classList.remove('sw'), 200); if (openSwipe === li) openSwipe = null; }
    });
  });
}
function removeStation(id) {
  openSwipe = null;
  prog.order = prog.order.filter(x => x !== id);
  if (!prog.skipped.includes(id)) prog.skipped.push(id);
  if (prog.here && prog.here.id === id) prog.here = null;
  save(); renderLight();
  toast(S[id].name + ' entfernt. Steht jetzt unten bei „Weitere Orte“.');
}

/* ---------- Detailseite ---------- */
let detStack = []; // Rückweg: von welcher Detailseite man kam (mit Scrollposition)
function openDetail(id, push) {
  if (!S[id]) return;
  if (push && openId && openId !== id) detStack.push({ id: openId, sc: $('#detail').scrollTop }); else if (!push) detStack = [];
  openId = id; $('#detail').classList.remove('hidden'); document.body.classList.add('det'); renderDetail(schedule()); $('#detail').scrollTop = 0;
}
function goBack() {
  const prev = detStack.pop();
  if (prev && S[prev.id]) { openId = prev.id; renderDetail(schedule()); $('#detail').scrollTop = prev.sc; return; }
  closeDetail();
}
function closeDetail() { detStack = []; openId = null; $('#detail').classList.add('hidden'); document.body.classList.remove('det'); }
const ico = (d, w) => '<svg viewBox="0 0 24 24" width="' + (w || 24) + '" height="' + (w || 24) + '" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
const I = {
    gmap: ico('<path d="M12 21.5s-6.5-6.9-6.5-12a6.5 6.5 0 0 1 13 0c0 5.1-6.5 12-6.5 12z"/><circle cx="12" cy="9.5" r="2.4"/>'),
    fwd: ico('<path d="M12 3v12"/><path d="M7.5 7.5 12 3l4.5 4.5"/><path d="M8.5 10.5H7a2 2 0 0 0-2 2V19a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6.5a2 2 0 0 0-2-2h-1.5"/>'),
    first: ico('<path d="M5 4h14"/><path d="M12 20V9"/><path d="M7 13l5-5 5 5"/>'),
    done: ico('<path d="M5 12.5l4.5 4.5L19 7"/>'),
    undo: ico('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
    restore: ico('<path d="M12 5v14M5 12h14"/>'),
    map: ico('<path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z"/><path d="M9 4v13.5M15 6.5V20"/>')
  };
function renderDetail(rows) {
  const el = $('#detail'); const st = S[openId]; if (!st) return closeDetail();
  const k = rows.findIndex(r => r.id === st.id), r = rows[k], cur = k === 0;
  const done = prog.done.includes(st.id);
  let h = '<button class="back" id="b-back">‹</button>' + photoHero(st) + '<div class="ib">';
  if (st.id === 'start') {
    h += '<small>' + (isPark() ? 'ANFAHRT · PARKEN' : 'START') + ' · ' + esc(tour.tour.start.zeit) + '</small><h2>' + esc(st.name) + '</h2>';
    if (st.adresse) h += '<div class="adr"><span>' + esc(st.adresse) + '</span><button class="btn small" id="b-copyadr">Kopieren</button></div>';
    if (st.text) h += '<p>' + esc(st.text) + '</p>';
    const arr = isPark() ? 'Angekommen, geparkt' : 'Angekommen';
    h += '<div class="btnrow icons">' +
      '<a class="btn ic" href="' + gdrive(st) + '" target="_blank" rel="noopener" aria-label="In Google Maps hinfahren" title="In Google Maps hinfahren">' + I.gmap + '</a>' +
      '<button class="btn ic" id="b-share" aria-label="Per WhatsApp schicken" title="Per WhatsApp schicken">' + I.fwd + '</button>' +
      (!prog.started ? '<button class="btn ic ok" id="b-arrived" aria-label="' + arr + '" title="' + arr + '">' + I.done + '</button>' : '') +
      '<button class="btn ic" id="b-onmap" aria-label="Auf der Karte" title="Auf der Karte">' + I.map + '</button></div>';
    if (st.telefon) h += '<p class="hint">Telefon: <a href="tel:' + esc(String(st.telefon).replace(/[^\d+]/g, '')) + '">' + esc(st.telefon) + '</a></p>';
    const po = parkOpts(), first = rows[0] ? rows[0].st : null;
    if (po.length) h += '<div class="al"><div class="lab">ANDERE PARKMÖGLICHKEITEN</div>' + po.map(o => {
      const wm = first ? (cachedRoute(o, first) ? Math.max(1, Math.round(cachedRoute(o, first).d / (tour.tour.tempo_m_pro_min || 60))) : walkMin(dist(o, first))) : null;
      if (first) needRoute(o, first);
      const back = dist(o, tour.tour.start) < 30;
      return '<div class="alt">' + '<button class="tx"' + (S[o.id] ? ' data-det="' + esc(o.id) + '"' : '') + '><span class="n full">' + esc(o.name) + (back ? ' <span class="plan">geplant</span>' : '') + '</span>' + (wm != null ? '<span class="m">' + rubIco('parken', true) + wm + ' Min zu Fuß</span>' : '') + '</button><button class="tausch" data-park="' + esc(o.id) + '" aria-label="Hier parken" title="Hier parken"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="M17 20l4-4-4-4"/><path d="M21 16H7"/></svg></button></div>';
    }).join('') + '</div>';
    el.innerHTML = h + '</div>'; bindDetail(st); return;
  }
  h += '<small>' + (r ? 'STATION ' + seqNo(st.id) + ' · ' + (r.here ? 'JETZT' : hm(r.arr)) : done ? 'ERLEDIGT' : prog.skipped.includes(st.id) ? 'ÜBERSPRUNGEN' : 'NICHT IM PLAN') + (TYP_LABEL[st.typ] ? ' · ' + esc(TYP_LABEL[st.typ].toUpperCase()) : '') + '</small><h2>' + esc(st.name) + '</h2>';
  if (st.text) h += '<p>' + esc(st.text) + '</p>';
  const here = me && isTourDay() ? dist(me, st) : null;
  const wayMin = here != null ? (cachedRoute(me, st) ? Math.max(1, Math.round(cachedRoute(me, st).d / (tour.tour.tempo_m_pro_min || 60))) : walkMin(here)) : r ? r.walk : null;
  h += '<div class="facts">' + (st.dauer_min ? '<div>Dauer<b>' + st.dauer_min + ' Min</b></div>' : '') + (st.oeffnung_zeiten && st.oeffnung_zeiten !== '00:00-24:00' ? '<div>Geöffnet<b>' + esc(st.oeffnung_zeiten.replace('-', '–')) + '</b></div>' : st.oeffnung ? '<div>Geöffnet<b>' + esc(String(st.oeffnung).slice(0, 18)) + '</b></div>' : '') + (wayMin != null ? '<div>Weg<b>' + wayMin + ' Min</b></div>' : '') + '</div>';
  if (r && r.fix) h += '<div class="note ' + r.state + '">⏰ ' + esc(r.fix.zeit + ' ' + r.fix.text) + ': ' + (r.state === 'bad' ? 'ca. ' + r.diff + ' Min zu spät' : r.state === 'warn' ? 'wird knapp' : 'passt') + '</div>';
  if (r && r.zu) h += '<div class="note bad">⚠︎ ' + esc(r.zu) + '</div>';
  if (st.kindertipp) h += '<div class="note kid">👧 ' + esc(st.kindertipp) + '</div>';
  if (st.hinweis) h += '<div class="note">ℹ️ ' + esc(st.hinweis) + '</div>';
  const st3 = cur ? ['b-done', 'Erledigt', I.done, ' ok'] : done ? ['b-undo', 'Doch noch nicht erledigt', I.undo, ''] : prog.skipped.includes(st.id) ? ['b-restore', 'Wieder einplanen', I.restore, ''] : ['b-first', 'Als Nächstes', I.first, ''];
  h += '<div class="btnrow icons">' +
    '<a class="btn ic" href="' + gmaps(st) + '" target="_blank" rel="noopener" aria-label="In Google Maps hinlaufen" title="In Google Maps hinlaufen">' + I.gmap + '</a>' +
    '<button class="btn ic" id="b-share" aria-label="Per WhatsApp schicken" title="Per WhatsApp schicken">' + I.fwd + '</button>' +
    '<button class="btn ic' + st3[3] + '" id="' + st3[0] + '" aria-label="' + st3[1] + '" title="' + st3[1] + '">' + st3[2] + '</button>' +
    '<button class="btn ic" id="b-onmap" aria-label="Auf der Karte" title="Auf der Karte">' + I.map + '</button></div>';
  const alts = r ? altsFor(st, rows) : [];
  if (alts.length) h += '<div class="al"><div class="lab">STATTDESSEN</div>' + alts.map(w => { const o = S[w.ziel]; return '<div class="alt"><button class="tx" data-det="' + esc(o.id) + '"><span class="n full">' + esc(o.name) + '</span>' + (rubrik(o) || w.etikett === 'ursprünglich geplant' ? '<span class="m">' + rubIco(o.typ) + esc([rubrik(o), w.etikett === 'ursprünglich geplant' ? 'ursprünglich geplant' : ''].filter(Boolean).join(' · ')) + '</span>' : '') + '</button><button class="tausch" data-instead="' + esc(o.id) + '" aria-label="Tauschen" title="Tauschen"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="M17 20l4-4-4-4"/><path d="M21 16H7"/></svg></button></div>'; }).join('') + '</div>';
  const fk = []; if (st.adresse) fk.push(['Adresse', esc(st.adresse)]); if (st.oeffnung) fk.push(['Öffnungszeiten', esc(st.oeffnung)]); if (st.kosten) fk.push(['Kosten', esc(st.kosten)]);
  if (st.telefon) fk.push(['Telefon', '<a href="tel:' + esc(String(st.telefon).replace(/[^\d+]/g, '')) + '">' + esc(st.telefon) + '</a>']);
  if (fk.length) h += '<dl class="dl">' + fk.map(x => '<dt>' + x[0] + '</dt><dd>' + x[1] + '</dd>').join('') + '</dl>';
  if (st.quellen && st.quellen.length) h += '<ul class="src">' + st.quellen.map(q => '<li><a href="' + esc(q.url) + '" target="_blank" rel="noopener">' + esc(q.titel || q.url) + '</a></li>').join('') + '</ul>';
  el.innerHTML = h + '</div>';
  bindDetail(st);
}
function bindDetail(st) {
  const el = $('#detail'), on = (id, f) => { const b = el.querySelector('#' + id); if (b) b.onclick = f; };
  on('b-back', goBack);
  on('b-share', () => shareStation(st));
  on('b-done', () => { closeDetail(); markDone(st.id); });
  on('b-undo', () => { closeDetail(); undoDone(st.id); });
  on('b-restore', () => { restore(st.id); toast(st.name + ' wieder im Plan'); });
  on('b-first', () => { moveFirst(st.id); toast('Als Nächstes: ' + st.name); });
  on('b-onmap', () => openFocus(st.id));
  on('b-copyadr', async () => { try { await navigator.clipboard.writeText(st.adresse); toast('Adresse kopiert'); } catch (e) { toast(st.adresse); } });
  on('b-arrived', () => { prog.started = true; save(); closeDetail(); renderLight(); });
  el.querySelectorAll('[data-det]').forEach(b => b.onclick = () => openDetail(b.dataset.det, true));
  el.querySelectorAll('[data-park]').forEach(b => b.onclick = () => chooseStart(b.dataset.park));
  el.querySelectorAll('[data-instead]').forEach(b => b.onclick = () => replaceStation(st.id, b.dataset.instead));
}
function replaceStation(x, y) {
  const k = prog.order.indexOf(x);
  if (k < 0) return;
  prog.order = prog.order.filter(id => id !== y);
  prog.order.splice(prog.order.indexOf(x), 1, y);
  prog.skipped = prog.skipped.filter(id => id !== y);
  if (!S[x].nur_alternative && !prog.skipped.includes(x)) prog.skipped.push(x);
  prog.slot = prog.slot || {}; const o = prog.slot[x] || x; delete prog.slot[x]; if (o !== y) prog.slot[y] = o; else delete prog.slot[y];
  if (prog.here && prog.here.id === x) prog.here = null;
  save(); openId = y; render();
  toast(S[y].name + ' statt ' + S[x].name);
}
function shareStation(st) {
  const r = schedule().find(x => x.id === st.id);
  let txt = (r && r.here ? 'Wir sind gerade hier: ' : r ? 'Wir sind ca. ' + hm(r.arr) + ' hier: ' : 'Hier: ') + st.name + (st.adresse ? ', ' + st.adresse : '') + '\nhttps://maps.google.com/?q=' + st.lat + ',' + st.lon;
  if (me && isTourDay()) txt += '\nUnser Standort gerade: https://maps.google.com/?q=' + me.lat.toFixed(5) + ',' + me.lon.toFixed(5);
  // direkt die WhatsApp-App öffnen; falls sie nicht reagiert, über wa.me
  const t = encodeURIComponent(txt);
  let gone = false; const h = () => { gone = true; }; document.addEventListener('visibilitychange', h, { once: true });
  location.href = 'whatsapp://send?text=' + t;
  setTimeout(() => { document.removeEventListener('visibilitychange', h); if (!gone && !document.hidden) location.href = 'https://wa.me/?text=' + t; }, 1200);
}
/* ---------- Spontan: Vorschläge nach Bedürfnis oder Art ---------- */
let activeFilter = null, suggestions = [], sugLayer = null;
const RUBRIKEN = [
  { id: 'essen', label: 'Essen', icon: '🍺', typen: ['wirtshaus', 'essen'] },
  { id: 'cafe', label: 'Cafés', icon: '☕', typen: ['cafe'] },
  { id: 'museum', label: 'Museen', icon: '🖼️', typen: ['museum'] },
  { id: 'sehen', label: 'Sehenswertes', icon: '🏛️', typen: ['sehenswuerdigkeit'] },
  { id: 'markt', label: 'Märkte', icon: '🎄', typen: ['markt'] },
  { id: 'spiel', label: 'Spielplätze', icon: '🛝', typen: ['spielplatz', 'indoor-spielplatz'] }
];
const RUB_SVG = {'essen': '<path d="M7 3v7a2 2 0 0 0 2 2v9"/><path d="M11 3v7a2 2 0 0 1-2 2"/><path d="M9 3v6"/><path d="M17 21V3c-2 1.5-3 4-3 7h3"/>', 'cafe': '<path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M16 11h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3v3M12 3v3"/>', 'museum': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m3 17 5-5 4 4 3-3 6 6"/><circle cx="15.5" cy="8.5" r="1.5"/>', 'sehen': '<path d="M3 21h18M5 21V10M10 21V10M14 21V10M19 21V10M3 10l9-6 9 6z"/>', 'markt': '<path d="M12 3 6 11h3l-4 6h14l-4-6h3z"/><path d="M12 17v4"/>', 'spiel': '<path d="M4 21V5h4l9 16"/><path d="M4 11h5"/><path d="M14 21h6"/>', 'parken': '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M10 17V7h3a3 3 0 0 1 0 6h-3"/>', 'sonst': '<path d="M12 21.5s-6.5-6.9-6.5-12a6.5 6.5 0 0 1 13 0c0 5.1-6.5 12-6.5 12z"/><circle cx="12" cy="9.5" r="2.4"/>'};
function rubGroup(t) { const g = RUBRIKEN.find(x => x.typen.includes(t)); return g ? g.id : t === 'parken' ? 'parken' : 'sonst'; }
function rubIco(idOrTyp, isGroup) { const k = isGroup ? idOrTyp : rubGroup(idOrTyp); return '<svg class="rico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (RUB_SVG[k] || RUB_SVG.sonst) + '</svg>'; }
function rubrik(o) { return TYP_LABEL[o.typ] || ''; }
const TYP_LABEL = { cafe: 'Café', sehenswuerdigkeit: 'Sehenswürdigkeit', museum: 'Museum', markt: 'Markt', wirtshaus: 'Wirtshaus', essen: 'Imbiss', spielplatz: 'Spielplatz', 'indoor-spielplatz': 'Indoor-Spielplatz' };
const LETTERS = 'ABCDEF';
function filterBox(st, r) {
  let h = '<div class="chips">' + tour.filter.map(f => '<button class="chip' + (activeFilter === f.id ? ' on' : '') + '" data-filter="' + esc(f.id) + '">' + esc(f.label) + '</button>').join('') + '</div>';
  const typs = [...new Set(tour.stationen.filter(o => TYP_LABEL[o.typ] && !prog.done.includes(o.id)).map(o => o.typ))];
  if (typs.length > 1) h += '<div class="chips">' + typs.map(t => { const o = tour.stationen.find(x => x.typ === t); return '<button class="chip' + (activeFilter === 'typ:' + t ? ' on' : '') + '" data-filter="typ:' + esc(t) + '">' + (o.icon || '') + ' ' + esc(TYP_LABEL[t]) + '</button>'; }).join('') + '</div>';
  suggestions = [];
  const f = tour.filter.find(x => x.id === activeFilter);
  const typ = activeFilter && activeFilter.startsWith('typ:') ? activeFilter.slice(4) : null;
  if (!f && !typ) return h;
  const from = me && isTourDay() ? me : st;
  const t0 = isTourDay() ? new Date() : r.arr;
  const prev = lastDoneId();
  const planAlt = new Map();
  [...slotWeiter(st), ...((prev && slotWeiter(S[prev])) || [])].forEach(w => { if (!planAlt.has(w.ziel)) planAlt.set(w.ziel, w); });
  let shut = 0;
  const cands = tour.stationen.filter(o => !prog.done.includes(o.id) && o.typ !== 'parken' && o.id !== st.id).map(o => {
    const tags = o.tags || [];
    const plus = typ ? (o.typ === typ ? 1 : 0) : (f.bevorzugt || []).filter(x => tags.includes(x) || o.typ === x).length;
    const minus = typ ? 0 : (f.meidet || []).filter(x => tags.includes(x)).length;
    const w = walkMin(dist(from, o));
    const arr = new Date(t0.getTime() + w * 60000);
    const zu = closedNote(o, arr, new Date(arr.getTime() + (o.dauer_min || 15) * 60000));
    return { o, plus, minus, w, zu, alt: planAlt.get(o.id) };
  }).filter(c => {
    if (!(c.plus > 0 && c.minus === 0)) return false;
    if (/hat dann zu/.test(c.zu)) { shut++; return false; }
    return true;
  }).sort((a, b) => (!!b.alt - !!a.alt) || (b.plus - a.plus) || (a.w - b.w)).slice(0, 6);
  suggestions = cands.map((c, i) => ({ o: c.o, label: LETTERS[i] }));
  if (!cands.length) return h + '<p class="hint">Gerade nichts Passendes offen' + (shut ? ' (' + shut + ' passende Orte haben dann zu)' : '') + '.</p>';
  h += '<div class="list">' + cands.map((c, i) => '<button class="li" data-go="' + esc(c.o.id) + '"><span class="sug">' + LETTERS[i] + '</span>' + thumb(c.o) + '<span class="tx"><span class="n">' + esc(c.o.name) + (c.alt ? ' <span class="plan">passt zum Plan</span>' : '') + '</span>' +
    '<span class="m">' + esc(c.alt && c.alt.grund ? c.alt.grund : (c.o.text || '').slice(0, 80)) + (c.zu ? ' · ' + esc(c.zu) : '') + '</span></span><span class="tm">' + c.w + ' Min</span></button>').join('') + '</div>';
  return h + '<div class="btnrow"><button class="btn" id="b-sugmap">Vorschläge auf der Karte</button></div><p class="hint">Antippen = als nächste Station einplanen, der Rest bleibt.' + (shut ? ' ' + shut + ' weitere passende Orte haben dann schon zu.' : '') + '</p>';
}

/* ---------- Einstellungen ---------- */
let upOpen = false;
function confirmReset() { return window.confirm ? confirm('Fortschritt dieser Tour zurücksetzen?') : true; }
function renderSet() {
  const el = $('#v-set');
  const up = uploaded();
  const items = [...builtin.map(b => ({ id: b.id, titel: b.titel, datum: b.datum, eigen: false })),
    ...Object.values(up).map(t => ({ id: tourId(t), titel: t.tour.titel, datum: t.tour.datum, eigen: true }))];
  let h = '<div class="sethd"><h1>Einstellungen</h1><button id="b-setclose">Fertig</button></div>';
  h += '<div class="lab">Touren</div><div class="grp">' + items.map(i => '<div class="gi">' + '<span class="tx"><span class="n">' + esc(i.titel) + '</span><span class="m">' + esc(i.datum ? new Date(i.datum + 'T12:00').toLocaleDateString('de-DE') : '') + (i.eigen ? ' · hochgeladen' : '') + '</span></span>' +
    (tour && i.id === tour.tour.id ? '<span class="on">✓ aktiv</span>' : '<button class="a" data-open="' + esc(i.id) + '">Öffnen</button>') + (i.eigen ? '<button class="del" data-del="' + esc(i.id) + '">✕</button>' : '') + '</div>').join('') +
    '<button class="gi a" id="b-up">＋ Neue Tour laden</button>';
  if (upOpen) h += '<div class="gi col"><p class="hint">Tour-Datei (.json) wählen, zum Beispiel die Datei, die Claude für einen Ausflug erstellt hat. Sie bleibt auf diesem Gerät.</p><label class="btn primary">Datei auswählen<input type="file" id="f-up" accept=".json,application/json,text/plain" hidden></label><p class="hint">Oder den Inhalt einfügen:</p><textarea id="t-paste" placeholder="{ &quot;tour&quot;: { … } }"></textarea><button class="btn" id="b-paste">Eingefügte Tour laden</button><div id="up-err" class="err"></div></div>';
  h += '<button class="gi" id="b-sharetour"><span class="tx"><span class="n">Tour-Datei teilen</span></span><span class="chev">›</span></button></div>';
  if (tour.tour && Array.isArray(tour.tour.hinweise) && tour.tour.hinweise.length) h += '<div class="lab">Hinweise zur Tour</div><div class="grp"><ul class="src">' + tour.tour.hinweise.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul></div>';
  h += '<div class="lab">Darstellung</div><div class="grp"><button class="gi" id="b-dark"><span class="tx"><span class="n">Dunkle Ansicht</span></span><span class="tg' + (dark ? ' on' : '') + '"></span></button></div>';
  h += '<div class="lab">Zeiten</div><div class="grp"><button class="gi" id="b-now"><span class="tx"><span class="n">Ab jetzt rechnen</span><span class="m wrap">Zeiten gehen von der aktuellen Uhrzeit aus, auch wenn heute nicht der Tourtag (' + esc(new Date(tour.tour.datum + 'T12:00').toLocaleDateString('de-DE')) + ') ist.</span></span><span class="tg' + (fromNow ? ' on' : '') + '"></span></button></div>';
  h += '<div class="lab">Fortschritt</div><div class="grp"><button class="gi red" id="b-reset">Tour zurücksetzen</button></div>';
  h += '<p class="hint center">Fußwege: © OpenStreetMap-Mitwirkende, Routing FOSSGIS</p>';
  el.innerHTML = h;
  el.querySelectorAll('[data-open]').forEach(b => b.onclick = async () => { if (await openTour(b.dataset.open)) { closeSet(); setView('route'); toast('Tour geöffnet'); } });
  el.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
    if (!confirm('Hochgeladene Tour löschen?')) return;
    const u = uploaded(); delete u[b.dataset.del]; LS.set('tg:uploads', u); LS.del('tg:prog:' + b.dataset.del);
    if (tour && tour.tour.id === b.dataset.del) { const first = builtin[0] || Object.values(u)[0]; if (first) openTour(first.id || tourId(first)); } else renderSet();
  });
  $('#b-setclose').onclick = closeSet;
  $('#b-dark').onclick = () => { setDark(!dark); renderSet(); };
  $('#b-now').onclick = () => { fromNow = !fromNow; LS.set('tg:jetzt', fromNow); renderSet(); renderLight(); };
  $('#b-up').onclick = () => { upOpen = !upOpen; renderSet(); };
  if (upOpen) {
    $('#f-up').onchange = async e => { const f = e.target.files[0]; if (f) importText(await f.text()); e.target.value = ''; };
    $('#b-paste').onclick = () => importText($('#t-paste').value);
  }
  $('#b-reset').onclick = () => { if (confirmReset()) { resetProg(); closeSet(); setView('route'); } };
  $('#b-sharetour').onclick = shareTour;
}
async function importText(txt) {
  const err = $('#up-err'); err.textContent = '';
  let t;
  const m = String(txt).match(/\{[\s\S]*\}/);
  try { t = JSON.parse(m ? m[0] : txt); } catch (e) { err.textContent = 'Das ist kein gültiges JSON: ' + e.message; return; }
  t = normalize(t);
  const errs = validate(t);
  if (errs.length) { err.textContent = 'Die Tour hat Fehler:\n• ' + errs.slice(0, 8).join('\n• '); return; }
  const id = tourId(t); t.tour.id = id;
  const u = uploaded(); u[id] = t; LS.set('tg:uploads', u);
  if (LS.get('tg:uploads', {})[id] == null) { err.textContent = 'Speichern hat nicht geklappt (Speicher voll oder privater Modus?).'; return; }
  upOpen = false;
  await openTour(id); closeSet(); setView('route'); toast('Tour „' + t.tour.titel + '“ geladen');
}
async function shareTour() {
  const blob = new Blob([JSON.stringify(tour, null, 2)], { type: 'application/json' });
  const name = tour.tour.id + '.json';
  try {
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: tour.tour.titel }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------- Karte ---------- */
let markers = {};
function initMap() {
  map = L.map('map', { zoomControl: false, attributionControl: true, zoomSnap: 0.25 }).setView([tour.tour.start.lat, tour.tour.start.lon], 15);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  layer = L.layerGroup().addTo(map);
  map.on('zoomend', () => { if (mapFocus) spreadMarkers(); });
  map.on('click', () => { if (selId) { selId = null; if (mapFocus) renderMap(schedule()); else renderMapCard(schedule()); } });
  $('#b-me').onclick = () => { if (me) map.setView([me.lat, me.lon], 17); else { toast('Standort noch nicht verfügbar'); startGeo(true); } };
  $('#b-all').onclick = () => { if (mapFocus) { mapFocus = null; focusBack = null; selId = null; fitted = false; renderMap(schedule()); } else fitAll(); };
}
function fitAll() {
  const pts = [[S.start.lat, S.start.lon], ...[...prog.done, ...prog.order].map(id => [S[id].lat, S[id].lon])];
  if (me && dist(me, S.start) < 5000) pts.push([me.lat, me.lon]);
  map.fitBounds(pts, { padding: [40, 40], maxZoom: 17 });
}
/* ---------- Fokus-Karte: eine Station mit ihren Alternativen ---------- */
// Punkte, die sich auf der Karte überdecken, leicht auseinanderschieben (nur Anzeige)
let spreadMk = [];
function spreadMarkers() {
  if (!map || !spreadMk.length) return;
  const MIN = 34, P = spreadMk.map(x => ({ x, p: map.latLngToLayerPoint(x.ll) }));
  for (let it = 0; it < 12; it++) for (let a = 0; a < P.length; a++) for (let b = a + 1; b < P.length; b++) {
    const A = P[a], B = P[b]; let dx = B.p.x - A.p.x, dy = B.p.y - A.p.y, d = Math.hypot(dx, dy);
    if (d >= MIN) continue; if (d < 0.5) { dx = 1; dy = 0.6; d = Math.hypot(dx, dy); }
    const push = (MIN - d), ux = dx / d, uy = dy / d;
    const ma = A.x.move, mb = B.x.move; if (!ma && !mb) continue;
    const fa = ma && mb ? push / 2 : ma ? push : 0, fb = ma && mb ? push / 2 : mb ? push : 0;
    A.p = L.point(A.p.x - ux * fa, A.p.y - uy * fa); B.p = L.point(B.p.x + ux * fb, B.p.y + uy * fb);
  }
  P.forEach(o => { if (o.x.move) o.x.m.setLatLng(map.layerPointToLatLng(o.p)); });
}
let mapFocus = null, focusBack = null, focusStack = [];
function wmin(a, b) { needRoute(a, b); const r = cachedRoute(a, b); return r ? Math.max(1, Math.round(r.d / (tour.tour.tempo_m_pro_min || 60))) : walkMin(dist(a, b)); }
function focusSet(rows) {
  const id = mapFocus;
  if (id === 'start') {
    const target = rows[0] ? rows[0].st : null;
    return { F: S.start, origin: null, target, alts: parkOpts().map(o => ({ o, park: true })), next: target, park: true };
  }
  const F = S[id]; const k = rows.findIndex(r => r.id === id);
  const origin = k === 0 ? (me && isTourDay() && dist(me, F) < 3000 ? me : lastPos()) : k > 0 ? rows[k - 1].st : null;
  const next = k >= 0 && rows[k + 1] ? rows[k + 1].st : null;
  const alts = (k >= 0 ? altsFor(F, rows) : slotWeiter(F).filter(w => S[w.ziel] && w.ziel !== 'start')).map(w => ({ o: S[w.ziel], w }));
  return { F, origin, next, alts, k };
}
function renderFocus(rows) {
  const f = focusSet(rows), F = f.F; spreadMk = [];
  const ic = (cls, txt) => L.divIcon({ className: '', html: '<div class="mk ' + cls + '">' + txt + '</div>', iconSize: [34, 34], iconAnchor: [17, 17] });
  const lab = (m, t) => m.bindTooltip(t, { permanent: true, direction: 'right', offset: [16, 0], className: 'mlab' });
  const pts = [[F.lat, F.lon]];
  if (f.park) {
    // Parken: jeder Parkplatz mit Fußweg zur ersten Station
    const T = f.target;
    [{ o: F, cur: true }, ...f.alts].forEach(x => {
      if (T) L.polyline(legPts(x.o, T), { color: x.cur ? '#0f766e' : '#e0a800', weight: x.cur ? 5 : 4, dashArray: x.cur ? null : '3 7', interactive: false }).addTo(layer);
      const m = L.marker([x.o.lat, x.o.lon], { icon: ic(x.cur ? 'start sel' : 'alt pk', 'P'), zIndexOffset: x.cur ? 1000 : 0 }).on('click', () => selectMarker(x.cur ? 'start' : x.o.id)).addTo(layer);
      if (T) lab(m, wmin(x.o, T) + ' Min');
      pts.push([x.o.lat, x.o.lon]);
    });
    if (T) { L.marker([T.lat, T.lon], { icon: ic('', seqNo(T.id)) }).on('click', () => selectMarker(T.id)).addTo(layer); pts.push([T.lat, T.lon]); }
    $('#m-info').textContent = 'Parken: ' + (f.alts.length + 1) + ' Möglichkeiten';
  } else {
    const O = f.origin;
    if (O) {
      L.polyline(legPts(O, F), { color: '#0f766e', weight: 6, interactive: false }).addTo(layer);
      const sa = f.alts.find(x => x.o.id === selId); if (sa) L.polyline(legPts(O, sa.o), { color: '#e0a800', weight: 5, dashArray: '3 7', interactive: false }).addTo(layer);
      if (O !== me) L.marker([O.lat, O.lon], { icon: ic(O.id === 'start' ? 'start' : 'done', O.id === 'start' ? (isPark() ? 'P' : '▶') : (seqNo(O.id) || '•')) }).addTo(layer);
      pts.push([O.lat, O.lon]);
    }
    if (f.next) { L.polyline(legPts(F, f.next), { color: '#9aa3ad', weight: 4, dashArray: '2 7', interactive: false }).addTo(layer); const mn = L.marker([f.next.lat, f.next.lon], { icon: ic('', seqNo(f.next.id)) }).on('click', () => selectMarker(f.next.id)).addTo(layer); spreadMk.push({ m: mn, ll: L.latLng(f.next.lat, f.next.lon) }); lab(mn, 'danach'); pts.push([f.next.lat, f.next.lon]); }
    const mf = L.marker([F.lat, F.lon], { icon: ic('cur sel', seqNo(F.id) || rubIco(F.typ).replace('width="14" height="14"', 'width="17" height="17"')), zIndexOffset: 1000 }).on('click', () => selectMarker(F.id)).addTo(layer); spreadMk.push({ m: mf, ll: L.latLng(F.lat, F.lon) });
    if (O) lab(mf, wmin(O, F) + ' Min');
    f.alts.forEach((x, i) => {
      const am = L.marker([x.o.lat, x.o.lon], { icon: ic('alt' + (selId === x.o.id ? ' sel' : ''), rubIco(x.o.typ).replace('width="14" height="14"', 'width="17" height="17"')), zIndexOffset: selId === x.o.id ? 1500 : 0 }).on('click', () => selectMarker(x.o.id)).addTo(layer); spreadMk.push({ m: am, ll: L.latLng(x.o.lat, x.o.lon), move: true });
      pts.push([x.o.lat, x.o.lon]);
    });
    $('#m-info').textContent = shortName(F) + ' · ' + (f.alts.length ? f.alts.length + ' Alternative' + (f.alts.length > 1 ? 'n' : '') : 'keine Alternativen');
  }
  $('#b-all').textContent = 'Ganze Route';
  if (!fitted) { fitted = true; const fit = () => map.fitBounds(pts, { paddingTopLeft: [30, 120], paddingBottomRight: [60, 190], maxZoom: 18 }); map.invalidateSize(); fit(); setTimeout(() => { map.invalidateSize(); fit(); }, 300); }
  drawMe();
  renderFocusCard(rows, f);
  const cd = $('#m-card'); $('#m-alts').style.bottom = cd.classList.contains('hidden') ? '' : 'calc(var(--sb) + ' + (20 + cd.offsetHeight + 8) + 'px)';
  spreadMarkers();
}
function renderFocusCard(rows, f) {
  const el = $('#m-card'), ch = $('#m-alts');
  const from0 = f.park ? null : f.origin;
  if (!f.park && f.alts.length) {
    ch.innerHTML = '<span class="lbl">Stattdessen' + (from0 ? ' (Fußweg)' : '') + ':</span>' + f.alts.map(x => '<button class="chip' + (selId === x.o.id ? ' on' : '') + '" data-a="' + esc(x.o.id) + '">' + rubIco(x.o.typ) + esc(shortName(x.o)) + (from0 ? ' · ' + wmin(from0, x.o) + ' Min' : '') + '</button>').join('');
    ch.classList.remove('hidden');
    ch.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { selId = selId === b.dataset.a ? null : b.dataset.a; renderMap(schedule()); });
  } else ch.classList.add('hidden');
  const id = selId || mapFocus;
  const alt = f.alts.find(x => x.o.id === id);
  const st = id === 'start' ? S.start : alt ? alt.o : S[id];
  if (!st) { el.classList.add('hidden'); return; }
  const from = f.park ? f.target : f.origin;
  const mins = from && st !== from ? wmin(st, from) : null;
  const sub = f.park ? (st.adresse || '') + (mins ? ' · ' + mins + ' Min zu Fuß zu ' + shortName(f.target) : '') : (mins ? mins + ' Min zu Fuß' + (f.k > 0 ? ' von ' + shortName(f.origin) : '') : '') + (alt && alt.w && alt.w.grund ? ' · ' + alt.w.grund : '');
  const nb = f.park && (alt || id === 'start') ? 'P' : alt ? '' : seqNo(st.id) || '•';
  el.innerHTML = alt
    ? '<span class="nb sugm">' + (nb ? esc(nb) : rubIco(st.typ).replace('width="14" height="14"', 'width="18" height="18"')) + '</span><span class="tx"><span class="n full">' + esc(st.name) + '</span><span class="m">' + (f.park ? rubIco('parken', true) : rubIco(st.typ)) + esc([f.park ? '' : rubrik(st), mins ? mins + ' Min zu Fuß' : ''].filter(Boolean).join(' · ')) + '</span>' + '</span><button class="tausch" id="mc-swap" aria-label="' + (f.park ? 'Hier parken' : 'Tauschen') + '"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="M17 20l4-4-4-4"/><path d="M21 16H7"/></svg></button>'
    : '<span class="nb">' + esc(nb) + '</span><span class="tx"><span class="n full">' + esc(st.name) + '</span><span class="m">' + (id === 'start' || f.park ? rubIco('parken', true) : rubIco(st.typ)) + esc(sub) + '</span></span>';
  el.classList.remove('hidden');
  el.onclick = alt || (id.startsWith && id.startsWith('__')) ? null : e => { if (!e.target.closest('button')) openDetail(id); };
  const sw = $('#mc-swap'); if (sw) sw.onclick = () => {
    if (f.park) { chooseStart(st.id); selId = null; }
    else { replaceStation(mapFocus, st.id); closeDetail(); mapFocus = st.id; focusBack = st.id; focusStack = []; selId = null; }
    fitted = false; renderMap(schedule());
  };
}

function renderMap(rows) {
  if (!map) return;
  layer.clearLayers(); markers = {};
  if (mapFocus && (mapFocus === 'start' || S[mapFocus])) { if (sugLayer) sugLayer.clearLayers(); return renderFocus(rows); }
  $('#m-alts').classList.add('hidden');
  $('#b-all').textContent = 'Alle zeigen';
  const ic = (cls, txt) => L.divIcon({ className: '', html: '<div class="mk ' + cls + '">' + txt + '</div>', iconSize: [34, 34], iconAnchor: [17, 17] });
  // Weg: erledigt grau, offen in Petrol, jeweils entlang der Straßen
  let p = S.start;
  prog.done.forEach(id => { L.polyline(legPts(p, S[id]), { color: '#9aa3ad', weight: 4, dashArray: '3 7', interactive: false }).addTo(layer); p = S[id]; });
  p = lastPos();
  rows.forEach((r, i) => { const pts = legPts(p, r.st); L.polyline(pts, { color: '#0f766e', weight: i === 0 ? 6 : 5, opacity: i === 0 ? .95 : .7, dashArray: pts.length === 2 ? '6 8' : null, interactive: false }).addTo(layer); p = r.st; });
  if (me && isTourDay() && rows[0] && dist(me, rows[0].st) < 3000) {
    if (!renderMap.meAt || dist(renderMap.meAt, me) > 40) { renderMap.meAt = { lat: me.lat, lon: me.lon }; }
    needRoute(renderMap.meAt, rows[0].st);
    const pts = legPts(renderMap.meAt, rows[0].st);
    L.polyline(pts, { color: '#2b6fd6', weight: 4, opacity: .8, dashArray: '2 7', interactive: false }).addTo(layer);
  }
  L.marker([S.start.lat, S.start.lon], { icon: ic('start', isPark() ? 'P' : '▶') }).on('click', () => selectMarker('start')).addTo(layer);
  const shown = new Set([...prog.done, ...rows.map(r => r.id)]);
  tour.stationen.forEach(st => {
    const cur = rows[0] && rows[0].id === st.id;
    const inPlan = shown.has(st.id);
    if (!inPlan && selId !== st.id) return;
    const cls = (cur ? 'cur' : prog.done.includes(st.id) ? 'done' : inPlan ? '' : 'alt') + (selId === st.id ? ' sel' : '');
    const m = L.marker([st.lat, st.lon], { icon: ic(cls, inPlan ? seqNo(st.id) : rubIco(st.typ).replace('width="14" height="14"', 'width="17" height="17"')), zIndexOffset: cur ? 1000 : 0 }).on('click', () => selectMarker(st.id)).addTo(layer);
    markers[st.id] = m;
  });
  if (!fitted) { map.invalidateSize(); fitAll(); fitted = true; setTimeout(() => { map.invalidateSize(); if (!suggestions.length && !selId) fitAll(); }, 300); }
  $('#m-info').textContent = rows.length + ' offene Station' + (rows.length === 1 ? '' : 'en');
  drawSuggestions(rows[0] ? rows[0].st : S.start);
  drawMe();
  renderMapCard(rows);
}
function selectMarker(id) { selId = id; if (mapFocus) renderMap(schedule()); else renderMapCard(schedule()); }
function renderMapCard(rows) {
  const el = $('#m-card'); el.onclick = null;
  const id = selId || (rows[0] && rows[0].id);
  const sg = suggestions.find(x => x.o.id === id);
  if (!id || !S[id]) { el.classList.add('hidden'); return; }
  const st = S[id], r = rows.find(x => x.id === id);
  const n = id === 'start' ? (isPark() ? 'P' : '▶') : sg && !r ? sg.label : seqNo(id) || '•';
  const sub = id === 'start' ? (st.adresse || 'Start') : r ? (r.here ? 'Ihr seid hier' : hm(r.arr) + ' · ' + r.walk + ' Min zu Fuß') : prog.done.includes(id) ? 'erledigt' : 'nicht im Plan';
  el.innerHTML = '<span class="nb' + (sg && !r ? ' sugm' : '') + '">' + esc(n) + '</span><span class="tx"><span class="n full">' + esc(st.name) + '</span><span class="m">' + (id === 'start' ? rubIco('parken', true) : rubIco(st.typ)) + esc(sub) + '</span></span>' +
    (sg && !r ? '<button class="a" id="mc-first">Als Nächstes</button>' : '');
  el.classList.remove('hidden');
  el.onclick = e => { if (!e.target.closest('button')) openDetail(id); };
  const f = $('#mc-first'); if (f) f.onclick = () => { moveFirst(id); activeFilter = null; spontOpen = false; selId = null; toast('Als Nächstes: ' + st.name); };
}
function drawSuggestions(st) {
  if (!map || !mapOpen) return;
  if (!sugLayer) sugLayer = L.layerGroup().addTo(map);
  sugLayer.clearLayers();
  if (!suggestions.length) { drawSuggestions.key = null; return; }
  const from = me && isTourDay() ? me : st;
  suggestions.forEach(sg => {
    needRoute(from, sg.o);
    L.polyline(legPts(from, sg.o), { color: '#e0a800', weight: 3, dashArray: '2 7', interactive: false }).addTo(sugLayer);
    L.marker([sg.o.lat, sg.o.lon], { icon: L.divIcon({ className: '', html: '<div class="mk sugm">' + sg.label + '</div>', iconSize: [32, 32], iconAnchor: [16, 16] }), zIndexOffset: 3000 })
      .on('click', () => selectMarker(sg.o.id)).addTo(sugLayer);
  });
  const key = activeFilter + suggestions.map(x => x.o.id).join();
  if (drawSuggestions.key !== key) {
    drawSuggestions.key = key;
    map.fitBounds([[from.lat, from.lon], ...suggestions.map(x => [x.o.lat, x.o.lon])], { padding: [50, 50], maxZoom: 17 });
  }
}
function drawMe() {
  if (!me || !map) return;
  if (!meMarker) {
    meMarker = L.marker([me.lat, me.lon], { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 2000, interactive: false }).addTo(map);
    meCircle = L.circle([me.lat, me.lon], { radius: me.acc, color: '#2b6fd6', weight: 1, fillOpacity: .1, interactive: false }).addTo(map);
  } else { meMarker.setLatLng([me.lat, me.lon]); meCircle.setLatLng([me.lat, me.lon]).setRadius(me.acc); }
}

/* ---------- Standort ---------- */
let geoId = null, lastRender = 0;
function startGeo(userAsked) {
  if (!('geolocation' in navigator)) { if (userAsked) toast('Dieses Gerät gibt keinen Standort her'); return; }
  if (geoId != null && !userAsked) return;
  if (geoId != null) navigator.geolocation.clearWatch(geoId);
  geoId = navigator.geolocation.watchPosition(p => {
    const first = !me;
    me = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
    drawMe();
    if (tour && prog && prog.order[0] && S[prog.order[0]] && dist(me, S[prog.order[0]]) < 70 && isTourDay() && Date.now() >= atTime(tour.tour.start.zeit).getTime() - 3600000 && (!prog.here || prog.here.id !== prog.order[0])) {
      prog.here = { id: prog.order[0], t: Date.now() }; save(); renderLight();
    }
    if (first && userAsked && map) map.setView([me.lat, me.lon], 17);
    if (first || Date.now() - lastRender > 15000) { lastRender = Date.now(); if (!document.querySelector('#rl.dragging')) renderLight(); }
  }, e => {
    if (userAsked || e.code === 1) toast(e.code === 1 ? 'Standort nicht freigegeben (Einstellungen › Safari › Standort)' : 'Standort gerade nicht verfügbar');
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
}

/* ---------- Route ↔ Karte per Wischen, Einstellungen über das Zahnrad ---------- */
let dark = !!LS.get('tg:dark', false);
function setDark(v) { dark = v; LS.set('tg:dark', v); document.body.classList.toggle('dark', v); const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = v ? '#14181f' : '#f2f4f7'; }
setDark(dark);
function openSet() { renderSet(); $('#v-set').classList.remove('hidden'); }
function closeSet() { $('#v-set').classList.add('hidden'); upOpen = false; }
function place(dx, anim, side) { // dx: Fingerweg; side: von welcher Seite die andere Seite kommt
  const W = innerWidth, R = $('#v-route'), M = $('#v-map');
  [R, M].forEach(e => e.style.transition = anim ? 'transform .25s ease' : 'none');
  if (view === 'route') { R.style.transform = 'translateX(' + dx + 'px)'; M.style.transform = 'translateX(' + (dx + side * W) + 'px)'; }
  else { M.style.transform = 'translateX(' + dx + 'px)'; R.style.transform = 'translateX(' + (dx + side * W) + 'px)'; }
}
// Alternative (nicht im Plan): Karte auf die Station fokussieren, zu der sie Alternative ist, und sie dort auswählen
function focusParent(id, rows) {
  if (id === 'start' || rows.some(r => r.id === id)) return null;
  if (S[id] && S[id].typ === 'parken' || id === '__start0') return 'start';
  const up = detStack.length ? detStack[detStack.length - 1].id : null;
  if (up && rows.some(r => r.id === up) && altsFor(S[up], rows).some(w => w.ziel === id)) return up;
  const r = rows.find(r => altsFor(r.st, rows).some(w => w.ziel === id));
  return r ? r.id : null;
}
function openFocus(id) {
  const par = focusParent(id, schedule());
  const stack = detStack.slice();
  closeDetail(); mapFocus = par || id; setView('map', null, true); selId = par && (par !== 'start' || parkOpts().some(o => o.id === id)) ? id : null; focusBack = id; focusStack = stack;
  if (par) renderMap(schedule());
}
function setView(v, focusId, keepFocus) {
  const prev = view; view = v; closeDetail();
  if (!keepFocus) { mapFocus = null; focusBack = null; }
  const R = $('#v-route'), M = $('#v-map');
  const side = setView.side || 1;
  [R, M].forEach(e => e.style.transition = prev !== v ? 'transform .25s ease' : 'none');
  R.style.transform = v === 'route' ? 'translateX(0)' : 'translateX(' + (-side * 100) + '%)';
  M.style.transform = v === 'map' ? 'translateX(0)' : 'translateX(' + (side * 100) + '%)';
  setView.side = 1;
  document.body.classList.toggle('onmap', v === 'map');
  const sw = $('#b-switch'); sw.innerHTML = v === 'map' ? '<b><svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg></b><small>Route</small>' : '<b><svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z"/><path d="M9 4v13.5M15 6.5V20"/></svg></b><small>Karte</small>'; sw.setAttribute('aria-label', v === 'map' ? 'Zur Route' : 'Zur Karte');
  mapOpen = v === 'map';
  if (v === 'map') {
    if (!map) initMap();
    setTimeout(() => map.invalidateSize(), 260); map.invalidateSize();
    if (!focusId && !keepFocus) selId = null;
    fitted = !!focusId;
    renderMap(schedule());
    if (focusId && S[focusId]) map.setView([S[focusId].lat, S[focusId].lon], 17);
    else if (suggestions.length) { drawSuggestions.key = null; drawSuggestions(schedule()[0] ? schedule()[0].st : S.start); }
  }
}
$('#b-switch').onclick = () => {
  closeSwipe();
  if (view === 'route') { if (openId) openFocus(openId); else setView('map'); return; }
  const back = focusBack; setView('route'); if (back && (back === 'start' || S[back])) { const st = focusStack; openDetail(back); detStack = st; }
};
$('#b-gear').onclick = openSet;
function tick() { $('#clock').textContent = hm(new Date()); }
tick(); setInterval(tick, 10000);
setInterval(() => { if (tour && document.visibilityState === 'visible' && !document.querySelector('#rl.dragging')) renderLight(); }, 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && tour) renderLight(); });

(async function boot() {
  await loadBuiltin();
  const want = new URL(location.href).searchParams.get('tour') || LS.get('tg:last', null);
  let ok = want && await openTour(want);
  if (!ok) { const first = builtin[0] || Object.values(uploaded())[0]; ok = first && await openTour(first.id || tourId(first)); }
  if (!ok) { tour = { tour: { id: '' } }; prog = { done: [], skipped: [], order: [] }; upOpen = true; try { openSet(); } catch (e) {} }
  else setView('route');
  startGeo(false);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();

// iOS 26: nach dem Wachsen der Home-Bildschirm-App Karte neu vermessen
addEventListener('resize', () => { if (map) map.invalidateSize(); });
