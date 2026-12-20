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
function walkMin(m) { return Math.max(1, Math.round(m * 1.25 / (tour.tour.tempo_m_pro_min || 60))); } // 1,25 = Umweg-Faktor Straße
function atTime(hhmm) { const [h, m] = String(hhmm).split(':').map(Number); const d = new Date(tour.tour.datum + 'T00:00:00'); d.setHours(h, m, 0, 0); return d; }
function isTourDay() { const d = new Date(); const s = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); return s === tour.tour.datum; }
function fixFor(id) { return (tour.fixpunkte || []).find(f => f.station === id); }
function gmaps(st) { return 'https://www.google.com/maps/dir/?api=1&destination=' + st.lat + ',' + st.lon + '&travelmode=walking'; }
function amaps(st) { return 'https://maps.apple.com/?daddr=' + st.lat + ',' + st.lon + '&dirflg=w&q=' + encodeURIComponent(st.name); }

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
  const errs = validate(t);
  if (errs.length) { toast('Tour fehlerhaft: ' + errs[0]); return false; }
  tour = t; tour.tour.id = tourId(t);
  S = { start: { id: 'start', name: tour.tour.start.name, lat: tour.tour.start.lat, lon: tour.tour.start.lon, nur_alternative: true, dauer_min: 0, weiter: [] } };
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
    const w = prevId && (S[prevId].weiter || []).find(x => x.ziel === id);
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
    rows.push({ id, st, walk, arr, begin, end, fix, state, diff });
    t = end; pos = st; prevId = id;
  }
  return rows;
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
  save(); render(); $('#tab-jetzt').scrollTop = 0;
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
  renderMap(rows);
  renderNow(rows);
  renderPlan(rows);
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
    const cr = [st.bild.urheber, st.bild.lizenz].filter(Boolean).join(', ');
    return '<div class="photo"><img src="' + esc(st.bild.url) + '" alt="' + esc(st.name) + '" loading="lazy" onerror="this.parentNode.classList.add(\'ph\');this.parentNode.innerHTML=\'🏛️\'">' +
      (cr ? '<div class="credit">Foto: ' + (st.bild.seite ? '<a href="' + esc(st.bild.seite) + '" target="_blank" rel="noopener">' + esc(cr) + '</a>' : esc(cr)) + '</div>' : '') + '</div>';
  }
  return '<div class="photo ph">' + (st.icon || '🏛️') + '</div>';
}

function renderNow(rows) {
  const el = $('#tab-jetzt');
  if (!rows.length) {
    el.innerHTML = '<div class="kicker">Geschafft</div><div class="st-name">Alle Stationen erledigt 🎉</div>' +
      '<div class="btnrow"><a class="btn dark" href="' + gmaps(S.start) + '" target="_blank" rel="noopener">Zurück zum Start (' + esc(S.start.name) + ')</a></div>' +
      '<div class="btnrow"><button class="btn small" id="b-reset2">Tour neu beginnen</button></div>';
    $('#b-reset2').onclick = () => { if (confirmReset()) resetProg(); };
    return;
  }
  const r = rows[0], st = r.st, fix = r.fix;
  const here = me ? dist(me, st) : null;
  const atSt = r.here || (here != null && here < 70);
  let h = '<div class="kicker">' + (atSt ? 'Du bist da' : 'Nächste Station') + (fix ? ' · ' + esc(fix.text) + ' ' + esc(fix.zeit) : '') + '</div>';
  h += '<div class="st-name">' + esc(st.name) + '</div>';
  h += stationPhoto(st);
  h += '<div class="dist">';
  if (here != null) h += '<span><b>' + fmtDist(here) + '</b> entfernt</span><span><b>' + walkMin(here) + ' min</b> zu Fuß</span>';
  else h += '<span><b>' + r.walk + ' min</b> zu Fuß (geschätzt)</span>';
  h += r.here ? '<span>Da seit <b>' + hm(r.arr) + '</b></span></div>' : '<span>Ankunft ca. <b>' + hm(r.arr) + '</b></span></div>';
  if (fix && r.state !== 'ok') h += '<div class="kid" style="background:var(--' + (r.state === 'bad' ? 'bad' : 'warn') + '-soft)">' + (r.state === 'bad' ? '⚠️ Ihr kommt ca. ' + r.diff + ' min zu spät.' : '⏱ Wird knapp: Ankunft ca. ' + hm(r.arr) + '.') + '</div>';
  h += '<div class="btnrow"><a class="btn primary" href="' + gmaps(st) + '" target="_blank" rel="noopener">🚶 Hinlaufen</a>' +
       '<a class="btn" href="' + amaps(st) + '" target="_blank" rel="noopener">Apple Karten</a></div>';
  if (st.text) h += '<p>' + esc(st.text) + '</p>';
  h += '<dl class="facts">';
  if (st.adresse) h += '<dt>Adresse</dt><dd>' + esc(st.adresse) + '</dd>';
  if (st.oeffnung) h += '<dt>Geöffnet</dt><dd>' + esc(st.oeffnung) + '</dd>';
  if (st.dauer_min) h += '<dt>Aufenthalt</dt><dd>ca. ' + st.dauer_min + ' min (bis ca. ' + hm(r.end) + ')</dd>';
  h += '</dl>';
  if (st.kindertipp) h += '<div class="kid">👧 ' + esc(st.kindertipp) + '</div>';
  if (st.quellen && st.quellen.length) h += '<ul class="src">' + st.quellen.map(q => '<li><a href="' + esc(q.url) + '" target="_blank" rel="noopener">' + esc(q.titel || q.url) + '</a></li>').join('') + '</ul>';

  h += '<div class="btnrow"><button class="btn dark" id="b-done">✓ Station erledigt</button></div>';

  // Wie geht's weiter? (nach dieser Station)
  const after = rows[1];
  const opts = [];
  const seen = new Set();
  if (after) { opts.push({ ziel: after.id, etikett: 'Plan', gehzeit_min: ((st.weiter || []).find(w => w.ziel === after.id) || {}).gehzeit_min }); seen.add(after.id); }
  (st.weiter || []).forEach(w => { if (!seen.has(w.ziel) && w.ziel !== st.id && !prog.done.includes(w.ziel)) { opts.push(w); seen.add(w.ziel); } });
  if (opts.length) {
    h += '<h3>Wie geht’s weiter?</h3><div class="opts">';
    opts.forEach((o, i) => {
      const t = S[o.ziel];
      const order = [st.id, ...previewOrder(o.ziel, prog.order.slice(1))];
      const sim = schedule(order);
      const w = sim.filter(x => x.fix && x.state === 'bad');
      const nxt = sim[1];
      h += '<button class="opt" data-ziel="' + esc(o.ziel) + '" data-first="' + (i === 0 && after && o.ziel === after.id ? 1 : 0) + '">' +
        '<span class="lbl' + (i === 0 && after && o.ziel === after.id ? ' plan' : '') + '">' + esc(i === 0 && after && o.ziel === after.id ? 'Plan' : o.etikett || 'Alternative') + '</span>' +
        '<span class="nm">' + esc(t.name) + '</span>' +
        '<span class="tm">' + (o.gehzeit_min ? o.gehzeit_min + ' min' : nxt ? nxt.walk + ' min' : '') +
        (w.length ? '<br><span class="warn">' + esc(w[0].fix.text) + ' +' + w[0].diff + ' min</span>' : '') + '</span></button>';
    });
    h += '</div><p class="hint">Antippen legt fest, wohin es nach dieser Station geht. Der Zeitplan rechnet sofort neu.</p>';
  }
  if (tour.tour.kontakt) h += kontaktBox(rows);
  el.innerHTML = h;
  $('#b-done').onclick = () => markDone(st.id);
  el.querySelectorAll('.opt').forEach(b => b.onclick = () => {
    if (b.dataset.first === '1') { toast('Bleibt beim Plan'); return; }
    const z = b.dataset.ziel;
    const rest = previewOrder(z, prog.order.slice(1));
    prog.order = [st.id, ...rest];
    // übersprungene merken
    const skipped = planIds().filter(id => !prog.order.includes(id) && !prog.done.includes(id) && !prog.skipped.includes(id));
    prog.skipped.push(...skipped);
    save(); render();
    toast('Danach: ' + S[z].name + (skipped.length ? ' · ' + skipped.length + ' übersprungen' : ''));
  });
  const wa = $('#b-wa'); if (wa) wa.onclick = sendWa;
}
// Reihenfolge, wenn nach der aktuellen Station "ziel" kommt (Stationen davor werden übersprungen, Fixpunkte bleiben)
function previewOrder(ziel, rest) {
  if (ziel === 'start') return ['start'];
  const k = rest.indexOf(ziel);
  if (k < 0) return [ziel, ...rest];
  const keepFix = rest.slice(0, k).filter(x => fixFor(x));
  return [ziel, ...keepFix, ...rest.slice(k + 1)];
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

function renderPlan(rows) {
  const el = $('#tab-plan');
  let h = '<ol class="tl">';
  h += '<li class="done"><span class="time">' + esc(tour.tour.start.zeit) + '</span><span class="dot">▶</span><span><span class="nm">Start: ' + esc(S.start.name) + '</span></span><span></span></li>';
  prog.done.forEach(id => {
    h += '<li class="done"><span class="time">✓</span><span class="dot">' + (planIds().indexOf(id) + 1 || '•') + '</span><span><span class="nm">' + esc(S[id].name) + '</span></span><span class="act"><button class="btn small" data-undo="' + esc(id) + '">zurück</button></span></li>';
  });
  rows.forEach((r, i) => {
    const fx = r.fix ? '<br><span class="fix ' + r.state + '">' + esc(r.fix.text) + ' ' + esc(r.fix.zeit) + (r.state === 'bad' ? ' · ' + r.diff + ' min zu spät' : r.state === 'warn' ? ' · knapp' : '') + '</span>' : '';
    h += '<li class="' + (i === 0 ? 'cur' : '') + '"><span class="time">' + hm(r.arr) + '</span><span class="dot">' + (planIds().indexOf(r.id) + 1 || '•') + '</span><span><span class="nm">' + esc(r.st.name) + '</span><br><span class="meta">' + r.walk + ' min Weg · ' + (r.st.dauer_min || 0) + ' min Aufenthalt' + (r.begin > r.arr ? ' · ' + Math.round((r.begin - r.arr) / 60000) + ' min Puffer' : '') + '</span>' + fx + '</span>' +
      '<span class="act">' + (i > 0 ? '<button class="btn small" data-first="' + esc(r.id) + '">als Nächstes</button>' : '') + '</span></li>';
  });
  h += '</ol>';
  if (prog.skipped.length) {
    h += '<h3>Übersprungen</h3><ol class="tl">' + prog.skipped.map(id => '<li class="skip"><span class="time">–</span><span class="dot">' + (planIds().indexOf(id) + 1 || '•') + '</span><span><span class="nm">' + esc(S[id].name) + '</span></span><span class="act"><button class="btn small" data-restore="' + esc(id) + '">wieder rein</button></span></li>').join('') + '</ol>';
  }
  const alts = tour.stationen.filter(s => s.nur_alternative && !prog.order.includes(s.id) && !prog.done.includes(s.id));
  if (alts.length) h += '<h3>Weitere Möglichkeiten</h3><ol class="tl">' + alts.map(s => '<li class="skip"><span class="time"></span><span class="dot">•</span><span><span class="nm">' + esc(s.name) + '</span><br><span class="meta">' + esc(s.oeffnung || '') + '</span></span><span class="act"><button class="btn small" data-first="' + esc(s.id) + '">als Nächstes</button></span></li>').join('') + '</ol>';
  h += '<p class="hint">' + esc(tour.tour.personen || '') + '</p>';
  el.innerHTML = h;
  el.querySelectorAll('[data-first]').forEach(b => b.onclick = () => { moveFirst(b.dataset.first); toast('Als Nächstes: ' + S[b.dataset.first].name); });
  el.querySelectorAll('[data-restore]').forEach(b => b.onclick = () => restore(b.dataset.restore));
  el.querySelectorAll('[data-undo]').forEach(b => b.onclick = () => undoDone(b.dataset.undo));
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
  layer.clearLayers();
  const ic = (cls, txt) => L.divIcon({ className: '', html: '<div class="mk ' + cls + '">' + txt + '</div>', iconSize: [36, 36], iconAnchor: [18, 18] });
  const num = id => planIds().indexOf(id) + 1 || '•';
  // Weg: Start → erledigt → offen
  const donePts = [S.start, ...prog.done.map(id => S[id])].map(s => [s.lat, s.lon]);
  const nextPts = [lastPos(), ...rows.map(r => r.st)].map(s => [s.lat, s.lon]);
  if (donePts.length > 1) L.polyline(donePts, { color: '#9aa39d', weight: 4, dashArray: '4 8' }).addTo(layer);
  if (nextPts.length > 1) L.polyline(nextPts, { color: '#c8553d', weight: 5, opacity: .85 }).addTo(layer);
  L.marker([S.start.lat, S.start.lon], { icon: ic('start', 'P') }).bindTooltip(S.start.name).addTo(layer);
  tour.stationen.forEach(st => {
    const cur = rows[0] && rows[0].id === st.id;
    const cls = cur ? 'cur' : prog.done.includes(st.id) ? 'done' : (st.nur_alternative && !prog.order.includes(st.id)) || prog.skipped.includes(st.id) ? 'alt' : '';
    const m = L.marker([st.lat, st.lon], { icon: ic(cls, num(st.id)), zIndexOffset: cur ? 1000 : 0 }).addTo(layer);
    const r = rows.find(x => x.id === st.id);
    m.bindPopup('<b>' + esc(st.name) + '</b><br>' + (r ? 'ca. ' + hm(r.arr) : prog.done.includes(st.id) ? 'erledigt' : 'nicht im Plan') +
      '<br><a href="' + gmaps(st) + '" target="_blank" rel="noopener">Hinlaufen</a>' + (cur ? '' : ' · <a href="#" data-pop-first="' + esc(st.id) + '">als Nächstes</a>'));
  });
  if (!fitted) { map.invalidateSize(); fitAll(); fitted = true; setTimeout(() => { map.invalidateSize(); fitAll(); }, 300); }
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
    if (first && userAsked) map.setView([me.lat, me.lon], 17);
    if (first || Date.now() - lastRender > 15000) { lastRender = Date.now(); if (tab === 'jetzt' || first) renderLight(); }
  }, e => {
    if (userAsked || e.code === 1) toast(e.code === 1 ? 'Standort nicht freigegeben (Einstellungen › Safari › Standort)' : 'Standort gerade nicht verfügbar');
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
}
function renderLight() { // ohne Karte neu zeichnen (Kartenausschnitt bleibt)
  const rows = schedule(); renderBanner(rows); renderNow(rows); renderPlan(rows);
}

/* ---------- Tabs, Uhr, Start ---------- */
function setTab(t) {
  tab = t;
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  ['jetzt', 'plan', 'touren'].forEach(x => $('#tab-' + x).classList.toggle('hidden', x !== t));
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
document.addEventListener('click', e => {
  const a = e.target.closest('[data-pop-first]');
  if (a) { e.preventDefault(); moveFirst(a.dataset.popFirst); map.closePopup(); toast('Als Nächstes: ' + S[a.dataset.popFirst].name); }
});
function tick() { $('#clock').textContent = hm(new Date()); }
setInterval(() => { tick(); if (tour && document.visibilityState === 'visible') renderLight(); }, 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && tour) renderLight(); });

(async function boot() {
  tick();
  await loadBuiltin();
  initMap();
  const want = new URL(location.href).searchParams.get('tour') || LS.get('tg:last', null);
  let ok = want && await openTour(want);
  if (!ok) { const first = builtin[0] || Object.values(uploaded())[0]; ok = first && await openTour(first.id || tourId(first)); }
  if (!ok) { setTab('touren'); $('#t-title').textContent = 'Tour-Guide'; renderToursEmpty(); }
  startGeo(false);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
function renderToursEmpty() { tour = { tour: { id: '' } }; prog = { done: [], skipped: [], order: [] }; const r = renderTours; try { r(); } catch (e) {} }
