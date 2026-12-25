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
let tab = 'jetzt';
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
function atTime(hhmm) { const [h, m] = String(hhmm).split(':').map(Number); const d = new Date(tour.tour.datum + 'T00:00:00'); d.setHours(h, m, 0, 0); return d; }
function isTourDay() { const d = new Date(); const s = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); return s === tour.tour.datum; }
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
    fixpunkte: t.plan.filter(p => p.fix).map(p => ({ zeit: p.fix, station: p.ort, text: p.fix_text || 'Fixpunkt' })),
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
  S = { start: Object.assign({}, tour.tour.start, { id: 'start', nur_alternative: true, dauer_min: 0, weiter: [] }) };
  tour.stationen.forEach(st => S[st.id] = st);
  prog = LS.get('tg:prog:' + tour.tour.id, null);
  if (!prog || !Array.isArray(prog.order)) prog = { done: [], skipped: [], order: planIds() };
  // neue Stationen aus einer aktualisierten Datei ergänzen, verschwundene entfernen
  prog.order = prog.order.filter(id => S[id]);
  prog.done = prog.done.filter(id => S[id]); prog.skipped = prog.skipped.filter(id => S[id]);
  planIds().forEach(id => { if (!prog.order.includes(id) && !prog.done.includes(id) && !prog.skipped.includes(id)) prog.order.push(id); });
  LS.set('tg:last', tour.tour.id);
  fitted = false;
  const u = new URL(location.href); u.searchParams.set('tour', tour.tour.id); history.replaceState(null, '', u);
  render();
  return true;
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
    const walk = (w && !(live && me && prevId === lastDoneId() && rows.length === 0)) ? w.gehzeit_min : walkMin(dist(pos, st));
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
  save(); render(); $('#main').scrollTop = 0;
}
function moveFirst(id) { prog.order = prog.order.filter(x => x !== id); prog.skipped = prog.skipped.filter(x => x !== id); prog.done = prog.done.filter(x => x !== id); prog.order.unshift(id); save(); render(); }
function restore(id) { // übersprungene Station wieder an ihre Plan-Position
  prog.skipped = prog.skipped.filter(x => x !== id);
  const plan = planIds(); const pi = plan.indexOf(id);
  let at = prog.order.findIndex(x => plan.indexOf(x) > pi);
  if (at < 0) at = prog.order.length;
  prog.order.splice(at, 0, id); save(); render();
}
function undoDone(id) { prog.done = prog.done.filter(x => x !== id); restore(id); }
function resetProg() { prog = { done: [], skipped: [], order: planIds() }; save(); render(); toast('Fortschritt zurückgesetzt'); }

/* ---------- Anzeige ---------- */
function render() {
  $('#t-title').textContent = tour.tour.titel;
  $('#t-sub').textContent = [new Date(tour.tour.datum + 'T12:00').toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' }), tour.tour.wetter].filter(Boolean).join(' · ');
  document.title = tour.tour.titel;
  const rows = schedule();
  renderBanner(rows);
  renderMain(rows);
  if (mapOpen) renderMap(rows);
  renderTours();
}
function renderBanner(rows) {
  const b = $('#banner');
  const w = fixWarnings(rows);
  const live = isTourDay();
  let cls = 'info', txt = '';
  const bad = w.find(x => x.r.state === 'bad') || w.find(x => x.r.state === 'warn');
  if (bad) { cls = bad.r.state; txt = (bad.r.state === 'bad' ? '⚠️ ' : '⏱ ') + bad.txt; }
  else if (w.length) { cls = 'ok'; txt = '✓ ' + w[0].txt; }
  if (!live) { cls = 'info'; txt = 'Vorschau: Zeiten gerechnet ab Start ' + tour.tour.start.zeit + ' am ' + new Date(tour.tour.datum + 'T12:00').toLocaleDateString('de-DE') + '.' + (bad ? ' ' + bad.txt : ''); }
  if (tour.tour.entwurf) txt = (txt ? txt + ' · ' : '') + tour.tour.entwurf;
  b.className = 'banner ' + cls + (txt ? '' : ' hidden');
  b.textContent = txt;
}

function stationPhoto(st) {
  if (st.bild && st.bild.url) {
    const cr = [st.bild.umgebung, st.bild.urheber, st.bild.lizenz].filter(Boolean).join(' · ');
    return '<div class="photo"><img src="' + esc(st.bild.url) + '" alt="' + esc(st.name) + '" loading="lazy" onerror="this.parentNode.classList.add(\'ph\');this.parentNode.innerHTML=\'🏛️\'">' +
      (cr ? '<div class="credit">Foto: ' + (st.bild.seite ? '<a href="' + esc(st.bild.seite) + '" target="_blank" rel="noopener">' + esc(cr) + '</a>' : esc(cr)) + '</div>' : '') + '</div>';
  }
  return '<div class="photo ph">' + (st.icon || '🏛️') + '</div>';
}


/* ---------- Hauptansicht: übersichtliche Stationsliste ---------- */
let openId = null;      // aufgeklappte Station
let altOpen = null;     // Station, deren Alternativen aufgeklappt sind
let moreOpen = false;   // weitere Orte aufgeklappt
let mapOpen = false;
function seqNo(id) { const k = [...prog.done, ...prog.order.filter(x => x !== 'start')].indexOf(id); return k < 0 ? 0 : k + 1; }
function altsFor(st, rows) { // Alternativen zu einer Station (aus der Tour-Datei)
  const inOrder = new Set(rows.map(r => r.id));
  const next = rows[rows.findIndex(r => r.id === st.id) + 1];
  return (st.weiter || []).filter(w => S[w.ziel] && w.ziel !== 'start' && w.ziel !== st.id && !prog.done.includes(w.ziel) && !(next && w.ziel === next.id) && !inOrder.has(w.ziel));
}
function badge(r) {
  let b = '';
  if (r.fix) b += '<span class="fix ' + r.state + '">' + esc(r.fix.zeit) + ' ' + esc(r.fix.text) + (r.state === 'bad' ? ' · ' + r.diff + ' min zu spät' : r.state === 'warn' ? ' · knapp' : '') + '</span>';
  if (r.zu) b += '<span class="fix bad">' + esc(r.zu) + '</span>';
  return b;
}
function details(st, r, isCur) {
  let h = '<div class="det">' + stationPhoto(st);
  if (r) {
    const here = me && isTourDay() ? dist(me, st) : null;
    h += '<div class="dist">' + (here != null ? '<span><b>' + fmtDist(here) + '</b> · <b>' + walkMin(here) + ' min</b> zu Fuß</span>' : '<span><b>' + r.walk + ' min</b> Weg</span>') +
      (r.here ? '<span>Da seit <b>' + hm(r.arr) + '</b></span>' : '<span>Ankunft ca. <b>' + hm(r.arr) + '</b></span>') + '</div>';
  }
  if (st.text) h += '<p>' + esc(st.text) + '</p>';
  h += '<dl class="facts">';
  if (st.adresse) h += '<dt>Adresse</dt><dd>' + esc(st.adresse) + '</dd>';
  if (st.oeffnung) h += '<dt>Geöffnet</dt><dd>' + esc(st.oeffnung) + '</dd>';
  if (st.kosten) h += '<dt>Kosten</dt><dd>' + esc(st.kosten) + '</dd>';
  if (st.telefon) h += '<dt>Telefon</dt><dd><a href="tel:' + esc(String(st.telefon).replace(/[^\d+]/g, '')) + '">' + esc(st.telefon) + '</a></dd>';
  if (st.dauer_min && r) h += '<dt>Aufenthalt</dt><dd>ca. ' + st.dauer_min + ' min (bis ca. ' + hm(r.end) + ')</dd>';
  h += '</dl>';
  if (st.kindertipp) h += '<div class="kid">👧 ' + esc(st.kindertipp) + '</div>';
  if (st.hinweis) h += '<div class="kid" style="background:var(--warn-soft)">ℹ️ ' + esc(st.hinweis) + '</div>';
  h += '<div class="btnrow"><a class="btn primary" href="' + gmaps(st) + '" target="_blank" rel="noopener">🚶 Hinlaufen</a>' +
    '<button class="btn wa" data-wa="' + esc(st.id) + '">WhatsApp teilen</button></div>';
  h += '<div class="btnrow" style="margin-top:0">' + (isCur ? '<button class="btn dark" data-done="' + esc(st.id) + '">✓ Erledigt</button>' : r ? '<button class="btn small" data-first="' + esc(st.id) + '">als Nächstes</button>' : '<button class="btn small" data-first="' + esc(st.id) + '">einplanen (als Nächstes)</button>') +
    '<button class="btn small" data-onmap="' + esc(st.id) + '">Auf Karte</button><a class="btn small" href="' + amaps(st) + '" target="_blank" rel="noopener">Apple Karten</a></div>';
  if (st.quellen && st.quellen.length) h += '<ul class="src">' + st.quellen.map(q => '<li><a href="' + esc(q.url) + '" target="_blank" rel="noopener">' + esc(q.titel || q.url) + '</a></li>').join('') + '</ul>';
  return h + '</div>';
}
function altList(st, rows) {
  const alts = altsFor(st, rows);
  if (!alts.length) return '';
  return '<div class="alts">' + alts.map(w => { const o = S[w.ziel]; return '<div class="alt">' + thumb(o) +
    '<span class="nm"><span class="lbl">' + esc(w.etikett || 'Alternative') + '</span> ' + esc(o.name) + (TYP_LABEL[o.typ] ? ' <span class="typ">' + esc(TYP_LABEL[o.typ]) + '</span>' : '') +
    (w.grund ? '<br><span class="why">' + esc(w.grund) + '</span>' : '') + '</span>' +
    '<span class="altbtns"><button class="btn small primary" data-instead="' + esc(st.id) + '|' + esc(o.id) + '">stattdessen</button><button class="btn small" data-after="' + esc(st.id) + '|' + esc(o.id) + '">danach</button><button class="btn small" data-peek="' + esc(o.id) + '">ⓘ</button></span></div>' +
    (openId === o.id ? details(o, null, false) : ''); }).join('') + '</div>';
}
function row(r, i, rows) {
  const st = r.st, cur = i === 0, open = openId === st.id, n = seqNo(st.id);
  const ac = altsFor(st, rows).length;
  let h = '<li class="row' + (cur ? ' cur' : '') + (open ? ' open' : '') + '" id="row-' + esc(st.id) + '">' +
    '<button class="rowhead" data-open="' + esc(st.id) + '"><span class="time">' + (r.here ? 'jetzt' : hm(r.arr)) + '</span><span class="dot">' + (n || st.icon || '•') + '</span>' + thumb(st) +
    '<span class="nm">' + (cur ? '<span class="now">' + (r.here ? 'Ihr seid hier' : 'Als Nächstes') + '</span><br>' : '') + esc(st.name) + (TYP_LABEL[st.typ] ? ' <span class="typ">' + esc(TYP_LABEL[st.typ]) + '</span>' : '') + '<br>' + badge(r) + '</span><span class="chev">' + (open ? '▾' : '▸') + '</span></button>';
  if (open) h += details(st, r, cur);
  if (ac) h += '<button class="altbtn' + (altOpen === st.id ? ' on' : '') + '" data-alts="' + esc(st.id) + '">↔ ' + ac + ' Alternative' + (ac > 1 ? 'n' : '') + (altOpen === st.id ? ' ▾' : ' ▸') + '</button>';
  if (altOpen === st.id) h += altList(st, rows);
  return h + '</li>';
}
function renderMain(rows) {
  const el = $('#main');
  const sc = el.scrollTop;
  let h = '';
  // Start / Anfahrt als erste Zeile
  const s0 = S.start, isPark = s0.typ === 'parken' || /park|garage/i.test(s0.name || '');
  const startOpen = openId === 'start' || (openId == null && !prog.started && !prog.done.length);
  h += '<ol class="list"><li class="row start' + (startOpen ? ' open' : '') + '"><button class="rowhead" data-open="start"><span class="time">' + esc(tour.tour.start.zeit) + '</span><span class="dot">' + (isPark ? 'P' : '▶') + '</span><span class="nm">' + (isPark ? 'Anfahrt · Parken' : 'Start') + '<br><b>' + esc(s0.name) + '</b>' + (s0.adresse ? '<br><span class="why">' + esc(s0.adresse) + '</span>' : '') + '</span><span class="chev">' + (startOpen ? '▾' : '▸') + '</span></button>';
  if (startOpen) {
    h += '<div class="det">';
    if (s0.adresse) h += '<div class="adr"><span>' + esc(s0.adresse) + '</span><button class="btn small" id="b-copyadr">Kopieren</button></div>';
    if (s0.text) h += '<p class="hint" style="margin:6px 0">' + esc(s0.text) + '</p>';
    h += '<div class="btnrow"><a class="btn primary" href="' + gdrive(s0) + '" target="_blank" rel="noopener">🚗 Google Maps</a><a class="btn" href="' + adrive(s0) + '" target="_blank" rel="noopener">Apple Karten</a></div>';
    if (s0.telefon) h += '<p class="hint" style="margin:0 0 8px">Telefon: <a href="tel:' + esc(String(s0.telefon).replace(/[^\d+]/g, '')) + '">' + esc(s0.telefon) + '</a></p>';
    if (!prog.started) h += '<div class="btnrow" style="margin-top:0"><button class="btn small" id="b-arrived">✓ Angekommen' + (isPark ? ', geparkt' : '') + '</button></div>';
    h += '</div>';
  }
  h += '</li>';
  prog.done.forEach(id => { h += '<li class="row done"><button class="rowhead" data-undo="' + esc(id) + '"><span class="time">✓</span><span class="dot">' + (seqNo(id) || '•') + '</span><span class="nm">' + esc(S[id].name) + '</span><span class="chev small">zurück</span></button></li>'; });
  rows.forEach((r, i) => { h += row(r, i, rows); });
  h += '</ol>';
  if (!rows.length) h += '<div class="kicker" style="margin-top:12px">Geschafft</div><div class="st-name">Alle Stationen erledigt 🎉</div><div class="btnrow"><a class="btn dark" href="' + gmaps(S.start) + '" target="_blank" rel="noopener">🚶 Zurück zum Start</a></div>';
  if (tour.filter && tour.filter.length && rows[0]) h += '<hr class="sep">' + filterBox(rows[0].st, rows[0]);
  // weitere Orte
  const extra = [...prog.skipped.map(id => ({ o: S[id], sk: true })), ...tour.stationen.filter(s => s.nur_alternative && !prog.order.includes(s.id) && !prog.done.includes(s.id) && s.typ !== 'parken').map(o => ({ o }))];
  if (extra.length) {
    h += '<button class="altbtn wide" id="b-more">' + (moreOpen ? '▾' : '▸') + ' Alle weiteren Orte (' + extra.length + ')</button>';
    if (moreOpen) h += '<div class="alts">' + extra.map(x => '<div class="alt">' + thumb(x.o) + '<span class="nm">' + esc(x.o.name) + (TYP_LABEL[x.o.typ] ? ' <span class="typ">' + esc(TYP_LABEL[x.o.typ]) + '</span>' : '') + '<br><span class="why">' + esc(x.sk ? 'übersprungen' : (x.o.oeffnung || '')) + '</span></span><span class="altbtns">' +
      (x.sk ? '<button class="btn small" data-restore="' + esc(x.o.id) + '">wieder rein</button>' : '<button class="btn small" data-first="' + esc(x.o.id) + '">als Nächstes</button>') + '<button class="btn small" data-peek="' + esc(x.o.id) + '">ⓘ</button></span></div>' + (openId === x.o.id ? details(x.o, null, false) : '')).join('') + '</div>';
  }
  if (tour.tour.kontakt) h += kontaktBox(rows);
  el.innerHTML = h;
  el.scrollTop = sc;
  bindMain(rows);
}
function bindMain(rows) {
  const el = $('#main');
  const rr = () => renderLight();
  el.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { const id = b.dataset.open; const wasOpen = id === 'start' ? el.querySelector('.row.start.open') : openId === id; openId = wasOpen ? '' : id; rr(); });
  el.querySelectorAll('[data-peek]').forEach(b => b.onclick = () => { openId = openId === b.dataset.peek ? '' : b.dataset.peek; rr(); });
  el.querySelectorAll('[data-alts]').forEach(b => b.onclick = () => { altOpen = altOpen === b.dataset.alts ? null : b.dataset.alts; rr(); });
  el.querySelectorAll('[data-instead]').forEach(b => b.onclick = () => { const [x, y] = b.dataset.instead.split('|'); replaceStation(x, y); });
  el.querySelectorAll('[data-after]').forEach(b => b.onclick = () => { const [x, y] = b.dataset.after.split('|'); insertAfter(x, y); });
  el.querySelectorAll('[data-first]').forEach(b => b.onclick = () => { const z = b.dataset.first; openId = null; moveFirst(z); toast('Als Nächstes: ' + S[z].name); });
  el.querySelectorAll('[data-done]').forEach(b => b.onclick = () => { openId = null; altOpen = null; markDone(b.dataset.done); });
  el.querySelectorAll('[data-undo]').forEach(b => b.onclick = () => undoDone(b.dataset.undo));
  el.querySelectorAll('[data-restore]').forEach(b => b.onclick = () => restore(b.dataset.restore));
  el.querySelectorAll('[data-wa]').forEach(b => b.onclick = () => shareStation(S[b.dataset.wa]));
  el.querySelectorAll('[data-onmap]').forEach(b => b.onclick = () => openMap(b.dataset.onmap));
  el.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { activeFilter = activeFilter === b.dataset.filter ? null : b.dataset.filter; rr(); });
  el.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { const z = b.dataset.go; activeFilter = null; moveFirst(z); toast('Als Nächstes: ' + S[z].name); });
  el.querySelectorAll('.chip.on').forEach(c => { const rw = c.parentNode; rw.scrollLeft = c.offsetLeft - rw.clientWidth / 2 + c.clientWidth / 2; });
  const sm = $('#b-sugmap'); if (sm) sm.onclick = () => openMap();
  const mo = $('#b-more'); if (mo) mo.onclick = () => { moreOpen = !moreOpen; rr(); };
  const c = $('#b-copyadr'); if (c) c.onclick = async () => { try { await navigator.clipboard.writeText(S.start.adresse); toast('Adresse kopiert'); } catch (e) { toast(S.start.adresse); } };
  const a = $('#b-arrived'); if (a) a.onclick = () => { prog.started = true; openId = null; save(); rr(); };
  const wa = $('#b-wa'); if (wa) wa.onclick = sendWa;
}
function replaceStation(x, y) {
  const k = prog.order.indexOf(x);
  if (k < 0) return;
  prog.order = prog.order.filter(id => id !== y);
  const k2 = prog.order.indexOf(x);
  prog.order.splice(k2, 1, y);
  prog.skipped = prog.skipped.filter(id => id !== y);
  if (!S[x].nur_alternative && !prog.skipped.includes(x)) prog.skipped.push(x);
  if (prog.here && prog.here.id === x) prog.here = null;
  altOpen = null; openId = y; save(); render();
  toast(S[y].name + ' statt ' + S[x].name);
}
function insertAfter(x, y) {
  prog.order = prog.order.filter(id => id !== y);
  prog.order.splice(prog.order.indexOf(x) + 1, 0, y);
  prog.skipped = prog.skipped.filter(id => id !== y);
  altOpen = null; save(); render();
  toast(S[y].name + ' nach ' + S[x].name + ' eingeplant');
}
function shareStation(st) {
  const r = schedule().find(x => x.id === st.id);
  let txt = (r && r.here ? 'Wir sind gerade hier: ' : r ? 'Wir sind ca. ' + hm(r.arr) + ' hier: ' : 'Hier: ') + st.name + (st.adresse ? ', ' + st.adresse : '') + '\nhttps://maps.google.com/?q=' + st.lat + ',' + st.lon;
  if (me && isTourDay()) txt += '\nUnser Standort gerade: https://maps.google.com/?q=' + me.lat.toFixed(5) + ',' + me.lon.toFixed(5);
  const k = tour.tour.kontakt || {};
  const num = String(k.telefon || '').replace(/[^\d]/g, '').replace(/^00/, '');
  location.href = 'https://wa.me/' + num + '?text=' + encodeURIComponent(txt);
}

/* ---------- Vollbild-Karte ---------- */
function openMap(focusId) {
  $('#mapview').classList.remove('hidden'); mapOpen = true;
  if (!map) initMap();
  map.invalidateSize();
  fitted = !!focusId;
  renderMap(schedule());
  if (focusId && S[focusId]) { map.setView([S[focusId].lat, S[focusId].lon], 17); const m = markers[focusId]; if (m) m.openPopup(); }
  else if (suggestions.length) { drawSuggestions.key = null; drawSuggestions(schedule()[0] ? schedule()[0].st : S.start); }
}
function closeMap() { $('#mapview').classList.add('hidden'); mapOpen = false; }
let markers = {};
function drawSuggestions(st) {
  if (!map || !mapOpen) return;
  if (!sugLayer) sugLayer = L.layerGroup().addTo(map);
  sugLayer.clearLayers();
  if (!suggestions.length) { drawSuggestions.shown = false; return; }
  const from = me && isTourDay() ? me : st;
  suggestions.forEach(sg => {
    L.polyline([[from.lat, from.lon], [sg.o.lat, sg.o.lon]], { color: '#e0a800', weight: 3, dashArray: '2 7', interactive: false }).addTo(sugLayer);
    L.marker([sg.o.lat, sg.o.lon], { icon: L.divIcon({ className: '', html: '<div class="mk sugm">' + sg.label + '</div>', iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: 3000 })
      .bindPopup('<b>' + sg.label + ': ' + esc(sg.o.name) + '</b><br><a href="#" data-pop-first="' + esc(sg.o.id) + '">als Nächstes</a> · <a href="' + gmaps(sg.o) + '" target="_blank" rel="noopener">Hinlaufen</a>').addTo(sugLayer);
  });
  const key = activeFilter + suggestions.map(x => x.o.id).join();
  if (drawSuggestions.key !== key) {
    drawSuggestions.key = key;
    map.fitBounds([[from.lat, from.lon], ...suggestions.map(x => [x.o.lat, x.o.lon])], { padding: [40, 40], maxZoom: 17 });
  }
}
// Reihenfolge, wenn nach der aktuellen Station "ziel" kommt (Stationen davor werden übersprungen, Fixpunkte bleiben)
function previewOrder(ziel, rest) {
  if (ziel === 'start') return ['start'];
  const k = rest.indexOf(ziel);
  if (k < 0) return [ziel, ...rest];
  const keepFix = rest.slice(0, k).filter(x => fixFor(x));
  return [ziel, ...keepFix, ...rest.slice(k + 1)];
}

let activeFilter = null, suggestions = [], sugLayer = null;
const TYP_LABEL = { cafe: 'Café', sehenswuerdigkeit: 'Sehenswürdigkeit', museum: 'Museum', markt: 'Markt', wirtshaus: 'Wirtshaus', essen: 'Imbiss', spielplatz: 'Spielplatz', 'indoor-spielplatz': 'Indoor-Spielplatz' };
const LETTERS = 'ABCDEF';
function filterBox(st, r) {
  let h = '<div id="filterbox" class="kicker" style="margin-bottom:6px">Was brauchen wir gerade?</div><div class="chips">' + tour.filter.map(f => '<button class="chip' + (activeFilter === f.id ? ' on' : '') + '" data-filter="' + esc(f.id) + '">' + esc(f.label) + '</button>').join('') + '</div>';
  const typs = [...new Set(tour.stationen.filter(o => TYP_LABEL[o.typ] && !prog.done.includes(o.id)).map(o => o.typ))];
  if (typs.length > 1) h += '<div class="kicker" style="margin:10px 0 6px">Oder nächster Stopp nach Art</div><div class="chips">' + typs.map(t => { const o = tour.stationen.find(x => x.typ === t); return '<button class="chip' + (activeFilter === 'typ:' + t ? ' on' : '') + '" data-filter="typ:' + esc(t) + '">' + (o.icon || '') + ' ' + esc(TYP_LABEL[t]) + '</button>'; }).join('') + '</div>';
  suggestions = [];
  const f = tour.filter.find(x => x.id === activeFilter);
  const typ = activeFilter && activeFilter.startsWith('typ:') ? activeFilter.slice(4) : null;
  if (!f && !typ) return h;
  const from = me && isTourDay() ? me : st;
  const t0 = isTourDay() ? new Date() : r.arr;
  // Alternativen der aktuellen und der vorigen Station zählen als „passt zum Plan“
  const prev = lastDoneId();
  const planAlt = new Map();
  [...(st.weiter || []), ...((prev && S[prev].weiter) || [])].forEach(w => { if (!planAlt.has(w.ziel)) planAlt.set(w.ziel, w); });
  let shut = 0;
  const cands = tour.stationen.filter(o => !prog.done.includes(o.id) && o.typ !== 'parken' && o.id !== st.id).map(o => {
    const tags = o.tags || [];
    const plus = typ ? (o.typ === typ ? 1 : 0) : (f.bevorzugt || []).filter(x => tags.includes(x) || o.typ === x).length;
    const minus = typ ? 0 : (f.meidet || []).filter(x => tags.includes(x)).length;
    const m = dist(from, o), w = walkMin(m);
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
  h += '<div class="opts">' + cands.map((c, i) => '<button class="opt" data-go="' + esc(c.o.id) + '"><span class="sug">' + LETTERS[i] + '</span>' + thumb(c.o) + '<span class="nm">' + esc(c.o.name) +
    (c.alt ? ' <span class="lbl plan">passt zum Plan</span>' : '') +
    '<br><span class="why">' + esc(c.alt && c.alt.grund ? c.alt.grund : (c.o.text || '').slice(0, 90)) + (c.zu ? ' · ' + esc(c.zu) : '') + '</span></span><span class="tm">' + c.w + ' min</span></button>').join('') + '</div>';
  return h + '<div class="btnrow"><button class="btn small" id="b-sugmap">🗺️ Vorschläge auf der Karte (A–' + LETTERS[cands.length - 1] + ')</button></div><p class="hint">' + (shut ? ' ' + shut + ' weitere passende Orte haben dann schon zu.' : '') + ' Antippen = als nächste Station einplanen, der Rest des Plans bleibt.</p>';
}
function thumb(o) {
  return o.bild && o.bild.url ? '<img class="thumb" src="' + esc(o.bild.url) + '" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement(\'span\'),{className:\'thumb ph\',textContent:\'' + (o.icon || '📍') + '\'}))">' : '<span class="thumb ph">' + (o.icon || '📍') + '</span>';
}
function kontaktBox(rows) {
  const k = tour.tour.kontakt;
  return '<h3>Kontakt' + (k.name ? ': ' + esc(k.name) : '') + '</h3><div class="btnrow"><button class="btn wa" id="b-wa">WhatsApp: Treffpunkt und Ankunftszeit</button></div>' +
    '<p class="hint">Öffnet WhatsApp mit einer fertigen Nachricht' + (me ? ' inkl. deinem aktuellen Standort' : '') + '. Du wählst dort noch den Empfänger' + (k.telefon ? ' (oder es geht direkt an ' + esc(k.name || k.telefon) + ')' : '') + '.</p>';
}
function sendWa() {
  const k = tour.tour.kontakt; const rows = schedule();
  const nf = rows.find(r => r.fix);
  let txt = k.text || '';
  if (nf) txt += (txt ? '\n' : '') + nf.fix.text + ' um ' + nf.fix.zeit + ' bei ' + nf.st.name + ' (' + (nf.st.adresse || '') + '). Wir sind ca. ' + hm(nf.arr) + ' da.\n' + 'https://maps.google.com/?q=' + nf.st.lat + ',' + nf.st.lon;
  if (me) txt += '\nWir sind gerade hier: https://maps.google.com/?q=' + me.lat.toFixed(5) + ',' + me.lon.toFixed(5);
  const num = String(k.telefon || '').replace(/[^\d]/g, '').replace(/^00/, '');
  location.href = 'https://wa.me/' + num + '?text=' + encodeURIComponent(txt);
}

function confirmReset() { return window.confirm ? confirm('Fortschritt dieser Tour zurücksetzen?') : true; }

function renderTours() {
  const el = $('#tab-touren');
  const up = uploaded();
  const items = [...builtin.map(b => ({ id: b.id, titel: b.titel, datum: b.datum, eigen: false })),
    ...Object.values(up).map(t => ({ id: tourId(t), titel: t.tour.titel, datum: t.tour.datum, eigen: true }))];
  let h = '<h3 style="margin-top:0">Touren</h3>';
  h += items.map(i => '<div class="tour-item' + (tour && i.id === tour.tour.id ? ' on' : '') + '"><span class="nm">' + esc(i.titel) + '<br><span class="hint">' + esc(i.datum ? new Date(i.datum + 'T12:00').toLocaleDateString('de-DE') : '') + (i.eigen ? ' · hochgeladen' : '') + '</span></span>' +
    (tour && i.id === tour.tour.id ? '<span class="hint">aktiv</span>' : '<button class="btn small" data-open="' + esc(i.id) + '">Öffnen</button>') +
    (i.eigen ? '<button class="btn small" data-del="' + esc(i.id) + '">✕</button>' : '') + '</div>').join('');
  h += '<h3>Neue Tour hochladen</h3>' +
    '<p class="hint">Tour-Datei (.json) wählen, z. B. die Datei, die Claude für einen Ausflug erstellt hat. Sie bleibt auf diesem Gerät gespeichert.</p>' +
    '<div class="btnrow"><label class="btn primary">Datei auswählen<input type="file" id="f-up" accept=".json,application/json,text/plain" hidden></label></div>' +
    '<p class="hint">Oder den Inhalt hier einfügen:</p><textarea id="t-paste" placeholder="{ &quot;tour&quot;: { … }, &quot;stationen&quot;: [ … ] }"></textarea>' +
    '<div class="btnrow"><button class="btn" id="b-paste">Eingefügte Tour laden</button></div><div id="up-err" class="err"></div>';
  if (tour.tour && Array.isArray(tour.tour.hinweise) && tour.tour.hinweise.length) h += '<h3>Hinweise zur Tour</h3><ul class="src">' + tour.tour.hinweise.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>';
  h += '<h3>Diese Tour</h3><div class="btnrow"><button class="btn small" id="b-reset">Fortschritt zurücksetzen</button><button class="btn small" id="b-share">Tour-Datei teilen</button></div>';
  el.innerHTML = h;
  el.querySelectorAll('[data-open]').forEach(b => b.onclick = async () => { if (await openTour(b.dataset.open)) { setTab('jetzt'); toast('Tour geöffnet'); } });
  el.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
    if (!confirm('Hochgeladene Tour löschen?')) return;
    const u = uploaded(); delete u[b.dataset.del]; LS.set('tg:uploads', u); LS.del('tg:prog:' + b.dataset.del);
    if (tour && tour.tour.id === b.dataset.del) { const first = builtin[0] || Object.values(u)[0]; if (first) openTour(first.id || tourId(first)); } else renderTours();
  });
  $('#f-up').onchange = async e => { const f = e.target.files[0]; if (f) importText(await f.text()); e.target.value = ''; };
  $('#b-paste').onclick = () => importText($('#t-paste').value);
  $('#b-reset').onclick = () => { if (confirmReset()) resetProg(); };
  $('#b-share').onclick = shareTour;
}
async function importText(txt) {
  const err = $('#up-err'); err.textContent = '';
  let t;
  // erlaubt auch Text mit ```json … ``` drumherum
  const m = String(txt).match(/\{[\s\S]*\}/);
  try { t = JSON.parse(m ? m[0] : txt); } catch (e) { err.textContent = 'Das ist kein gültiges JSON: ' + e.message; return; }
  t = normalize(t);
  const errs = validate(t);
  if (errs.length) { err.textContent = 'Die Tour hat Fehler:\n• ' + errs.slice(0, 8).join('\n• '); return; }
  const id = tourId(t); t.tour.id = id;
  const u = uploaded(); u[id] = t; LS.set('tg:uploads', u);
  if (LS.get('tg:uploads', {})[id] == null) { err.textContent = 'Speichern hat nicht geklappt (Speicher voll oder privater Modus?).'; return; }
  await openTour(id); setTab('jetzt'); toast('Tour „' + t.tour.titel + '“ geladen');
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
function initMap() {
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView([tour ? tour.tour.start.lat : 49.0, tour ? tour.tour.start.lon : 12.1], 15);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  L.control.zoom({ position: 'bottomleft' }).addTo(map);
  layer = L.layerGroup().addTo(map);
  const btns = document.querySelector('.mapbtns'); $('#map').appendChild(btns);
  L.DomEvent.disableClickPropagation(btns);
  $('#b-me').onclick = () => { if (me) map.setView([me.lat, me.lon], 17); else { toast('Standort noch nicht verfügbar'); startGeo(true); } };
  $('#b-all').onclick = () => fitAll();
}
function fitAll() {
  const pts = [[S.start.lat, S.start.lon], ...tour.stationen.filter(s => !s.nur_alternative || prog.order.includes(s.id)).map(s => [s.lat, s.lon])];
  if (me && dist(me, S.start) < 5000) pts.push([me.lat, me.lon]);
  map.fitBounds(pts, { padding: [30, 30], maxZoom: 17 });
}
function renderMap(rows) {
  if (!map) return;
  layer.clearLayers(); markers = {};
  const ic = (cls, txt) => L.divIcon({ className: '', html: '<div class="mk ' + cls + '">' + txt + '</div>', iconSize: [36, 36], iconAnchor: [18, 18] });
  const num = id => seqNo(id) || '•';
  // Weg: Start → erledigt → offen
  const donePts = [S.start, ...prog.done.map(id => S[id])].map(s => [s.lat, s.lon]);
  const nextPts = [lastPos(), ...rows.map(r => r.st)].map(s => [s.lat, s.lon]);
  if (donePts.length > 1) L.polyline(donePts, { color: '#9aa39d', weight: 4, dashArray: '4 8' }).addTo(layer);
  if (nextPts.length > 1) L.polyline(nextPts, { color: '#c8553d', weight: 5, opacity: .85 }).addTo(layer);
  L.marker([S.start.lat, S.start.lon], { icon: ic('start', 'P') }).bindTooltip(S.start.name).addTo(layer);
  tour.stationen.forEach(st => {
    const cur = rows[0] && rows[0].id === st.id;
    const cls = cur ? 'cur' : prog.done.includes(st.id) ? 'done' : prog.order.includes(st.id) ? '' : 'alt';
    const m = L.marker([st.lat, st.lon], { icon: ic(cls, cls === 'alt' ? (st.icon || '•') : num(st.id)), zIndexOffset: cur ? 1000 : cls === 'alt' ? -500 : 0 }).addTo(layer);
    markers[st.id] = m;
    const r = rows.find(x => x.id === st.id);
    m.bindPopup('<div class="pop">' + thumb(st) + '<div><b>' + (cls === 'alt' ? '' : num(st.id) + '. ') + esc(st.name) + '</b><br>' + (r ? 'ca. ' + hm(r.arr) : prog.done.includes(st.id) ? 'erledigt' : 'nicht im Plan') +
      '<br><a href="#" data-pop-det="' + esc(st.id) + '">Details</a> · <a href="' + gmaps(st) + '" target="_blank" rel="noopener">Hinlaufen</a>' + (cur || prog.done.includes(st.id) ? '' : ' · <a href="#" data-pop-first="' + esc(st.id) + '">als Nächstes</a>') + '</div></div>');
  });
  if (!fitted) { map.invalidateSize(); fitAll(); fitted = true; setTimeout(() => { map.invalidateSize(); if (!suggestions.length) fitAll(); }, 300); }
  drawSuggestions(rows[0] ? rows[0].st : S.start);
  drawMe();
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
    if (first || Date.now() - lastRender > 15000) { lastRender = Date.now(); renderLight(); }
  }, e => {
    if (userAsked || e.code === 1) toast(e.code === 1 ? 'Standort nicht freigegeben (Einstellungen › Safari › Standort)' : 'Standort gerade nicht verfügbar');
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
}
function renderLight() { // neu zeichnen, Kartenausschnitt bleibt
  const rows = schedule(); renderBanner(rows); renderMain(rows); if (mapOpen) renderMap(rows);
}

/* ---------- Tabs, Uhr, Start ---------- */
function setTab(t) { // 'touren' öffnet die Touren-Ansicht, alles andere schließt sie
  tab = t;
  $('#toursview').classList.toggle('hidden', t !== 'touren');
}
$('#b-tours').onclick = () => setTab('touren');
$('#b-toursclose').onclick = () => setTab('jetzt');
$('#b-map').onclick = () => openMap();
$('#b-mapclose').onclick = closeMap;
document.addEventListener('click', e => {
  const a = e.target.closest('[data-pop-first]');
  if (a) { e.preventDefault(); moveFirst(a.dataset.popFirst); map.closePopup(); toast('Als Nächstes: ' + S[a.dataset.popFirst].name); }
  const d = e.target.closest('[data-pop-det]');
  if (d) { e.preventDefault(); const id = d.dataset.popDet; map.closePopup(); closeMap(); openId = id; if (!prog.order.includes(id)) moreOpen = true; renderLight(); const rw = document.getElementById('row-' + id); if (rw) rw.scrollIntoView({ block: 'start' }); }
});
function tick() { $('#clock').textContent = hm(new Date()); }
setInterval(() => { tick(); if (tour && document.visibilityState === 'visible') renderLight(); }, 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && tour) renderLight(); });

(async function boot() {
  tick();
  await loadBuiltin();
  const want = new URL(location.href).searchParams.get('tour') || LS.get('tg:last', null);
  let ok = want && await openTour(want);
  if (!ok) { const first = builtin[0] || Object.values(uploaded())[0]; ok = first && await openTour(first.id || tourId(first)); }
  if (!ok) { setTab('touren'); $('#t-title').textContent = 'Tour-Guide'; renderToursEmpty(); }
  startGeo(false);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
function renderToursEmpty() { tour = { tour: { id: '' } }; prog = { done: [], skipped: [], order: [] }; const r = renderTours; try { r(); } catch (e) {} }
