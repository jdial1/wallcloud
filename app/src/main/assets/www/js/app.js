import { PRODUCTS, PRECIPITATION, level3Codes, isTdwr } from './products.js';
import { colorAt } from './palette.js';
import { palettes, loadStorms } from './decoder.js';
import { listFrames, listLevel3Products, fetchAlerts } from './net.js';
import { parseAlerts, isActive, isUrgent, alertBounds, EVENT_NAMES, SOUND_RANK } from './alerts.js';
import { sample, rangeAndAzimuth } from './sweep.js';
import { describeStorm } from './storms.js';
import { loadPlacefile, placefileFeatures, hasTimes } from './placefile.js';
import { playTone, inArea } from './sound.js';
import { loadForecast, limited, drawChart, headline, hourSummary, total, when } from './forecast.js';
import { Pane } from './pane.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
};
const MINUTE = 60000, FRAME_MS = 220, HOLD_MS = 900, KM_TO_MI = 0.621371, M_TO_FT = 3.28084;
const STORM_AGE = 20 * MINUTE, PLACEFILE_REFRESH = 5 * MINUTE, PLACEFILE_MIN = 15000;
const PLAY = 'M8 5v14l11-7z', PAUSE = 'M7 5h4v14H7zM14 5h4v14h-4z';

const DEFAULTS = {
  site: 'KEAX', view: null, minutes: 60, opacity: 0.85, showAlerts: true, showLegend: false, showProbe: false, showStorms: true,
  sound: 'off', forecastPlace: 'home', placefiles: [], paneCount: 1,
  panes: [
    { product: 'REF', group: 'L3', code: 'N0B', tilt: 0.5 },
    { product: 'VEL', group: 'L3', code: 'N0G', tilt: 0.5 },
    { product: 'CC', group: 'L3', code: 'N0C', tilt: 0.5 },
    { product: 'SRM', group: 'L3', code: 'N0S', tilt: 0.5 },
  ],
};
const state = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('state') ?? '{}') };
const save = () => localStorage.setItem('state', JSON.stringify(state));

const sites = await (await fetch('data/sites.json')).json();
const siteById = new Map(sites.map(s => [s.id, s]));

const shared = {
  site: siteById.get(state.site),
  available: new Set(),     // Level 3 products of this site
  tilts: [],                // Level 2 tilts of this site
  tiltAngles: new Map(),    // Level 3 code -> last elevation angle
  archiveEnd: null,         // null means live
  get minutes() { return state.minutes; },
};
let panes = [];
let active = null;          // the pane that the controls change
let following = true;       // stay on the newest frame
let playing = 0;            // id of the current loop, or 0
let siteLoad = 0;
let allAlerts = [];         // all of the country
let alerts = [];            // the area of the current radar site
let probe = null;
let home = null;            // phone position [lon, lat]

// ---------- Text ----------
const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = t => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
function age(t) {
  const m = Math.max(0, Math.round((Date.now() - t) / MINUTE));
  if (m >= 24 * 60) return day(t);
  return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
}
const tiltText = pane => pane.shown.sweep.elevation ? ` ${pane.shown.sweep.elevation.toFixed(1)}°` : '';

// Shows a load or error message on the map.
function setStatus(text, note = '', error = false) {
  $('status').hidden = false;
  $('status').className = error ? 'error' : '';
  $('status').replaceChildren(text, ' ', el('small', { textContent: note }));
}

// The radar is on the map: removes the message and shows the radar time.
function describe() {
  $('status').hidden = true;
  drawTime();
}

function drawTime() {
  const time = active.shown?.sweep.time;
  $('time').firstElementChild.textContent = time ? clock(time) : '';
  $('time').lastElementChild.textContent = !time ? '' : shared.archiveEnd ? day(time) : age(time);
}

// ---------- Panes ----------
const paneEvents = {
  status(pane, text, note, error) {
    pane.tag.textContent = `${pane.product.id} ${text === 'Load' ? '…' : error ? 'no data' : text}`;
    if (pane === active && !playing) setStatus(text, note, error);
  },
  changed(pane) {
    pane.tag.textContent = pane.shown ? `${pane.product.id}${tiltText(pane)} ${clock(pane.shown.sweep.time)}` : pane.product.id;
    if (pane !== active) return;
    if (pane.shown && !(playing && !looping)) describe(); else drawTime();
    drawTilts();
    drawTimeline();
    drawProbe();
    drawStorms();
    drawPlacefiles(true);
  },
};

let syncing = false;
function syncCameras(source) {
  if (syncing) return;
  syncing = true;
  const camera = { center: source.getCenter(), zoom: source.getZoom() };
  for (const p of panes) if (p.view && p.view.map !== source) p.view.map.jumpTo(camera);
  syncing = false;
}

async function setPaneCount(count) {
  stop();
  state.paneCount = count;
  while (panes.length > count) panes.pop().destroy();
  if (!panes.includes(active)) active = panes[0] ?? null;
  $('panes').dataset.count = count;
  while (panes.length < count) {
    const pane = new Pane(state.panes[panes.length], shared, paneEvents);
    $('panes').append(pane.element);
    const view = panes.length ? { center: panes[0].view.map.getCenter(), zoom: panes[0].view.map.getZoom() }
      : state.view ?? { center: [shared.site.lon, shared.site.lat], zoom: 6.8 };
    await pane.init(sites, view, !panes.length, {
      site: (id, lngLat) => { if (id === shared.site.id) setProbe(pane, lngLat); else pickSite(id); },
      probe: lngLat => setProbe(pane, lngLat),
      move: syncCameras,
      settle: v => { state.view = v; save(); },
    });
    pane.view.radar.setOpacity(state.opacity);
    pane.view.showAlerts(state.showAlerts);
    pane.view.setAlerts(alerts);
    if (home) pane.view.setPin(home);
    panes.push(pane);
    active ??= pane;
    if (shared.available.size) { pane.fit(); pane.reload(currentTime()); }
  }
  activate(active);
  saveAll();
}

function setProbe(pane, lngLat) {
  if (state.showProbe) probe = lngLat;
  activate(pane);
}

function activate(pane) {
  if (pane !== active) stop();
  active = pane;
  for (const p of panes) p.element.classList.toggle('active', p === active);
  drawControls();
  if (pane.shown) describe(); else drawTime();
  drawTimeline();
  drawProbe();
  drawStorms();
  drawPlacefiles(true);
}

function saveAll() {
  panes.forEach((p, i) => { state.panes[i] = p.config(); });
  save();
}

// The time on the timeline. null means the newest frame.
const currentTime = () => following ? null : active?.frames[active.index]?.time ?? null;
const shownTime = () => active?.frames[active.index]?.time ?? shared.archiveEnd ?? Date.now();

async function reloadActive() {
  const time = currentTime();
  stop();
  saveAll();
  drawControls();
  await active.reload(time);
}

async function reloadAll() {
  stop();
  following = true;
  saveAll();
  drawControls();
  await Promise.all([...panes.map(p => p.reload()), refreshStorms()]);
}

// Shows one frame of the active pane, and the same time in the other panes.
async function showIndex(i) {
  const { time } = active.frames[i];
  const others = panes.filter(p => p !== active && p.frames.length);
  active.index = i;
  drawTimeline();
  await Promise.all([active.show(i), ...others.map(p => p.show(p.indexAt(time)))]);
}

// ---------- Loop ----------
let loopId = 0;
let looping = false; // false while the loop loads its frames
async function play() {
  if (active.frames.length < 2) return;
  const id = playing = ++loopId;
  looping = false;
  $('play-icon').setAttribute('d', PAUSE);
  const keys = active.frames.map(f => f.key), jobs = [];
  for (const f of active.frames) jobs.push([active, f]);
  for (const p of panes) {
    if (p === active || !p.frames.length) continue;
    for (const i of new Set(active.frames.map(f => p.indexAt(f.time)))) jobs.push([p, p.frames[i]]);
  }
  let ready = 0;
  const bad = new Set();
  setStatus('Load loop', `0 of ${jobs.length}`);
  await Promise.all(jobs.map(([p, f]) => p.load(f)
    .catch(() => { if (p === active) bad.add(f.key); })
    .finally(() => { if (playing === id) setStatus('Load loop', `${++ready} of ${jobs.length}`); })));
  const good = keys.filter(k => !bad.has(k));
  if (playing !== id) return;
  if (good.length < 2) {
    stop();
    setStatus('The loop needs 2 frames', '', true);
    return;
  }
  looping = true;
  for (let n = 0; playing === id; n = (n + 1) % good.length) {
    const i = active.frames.findIndex(f => f.key === good[n]);
    if (i >= 0) await showIndex(i);
    await new Promise(r => setTimeout(r, n === good.length - 1 ? HOLD_MS : FRAME_MS));
  }
}

function stop() {
  playing = 0;
  $('play-icon').setAttribute('d', PLAY);
}

function drawTimeline() {
  const { frames, index } = active, last = Math.max(0, frames.length - 1), s = $('scrub');
  s.max = last;
  s.value = Math.max(0, index);
  s.disabled = frames.length < 2;
  s.style.setProperty('--fill', `${last ? Math.max(0, index) / last * 100 : 100}%`);
  $('live').classList.toggle('on', !shared.archiveEnd && following);
  $('live').textContent = shared.archiveEnd ? 'Go live' : 'Live';
}

// ---------- Controls ----------
function drawControls() {
  const { site } = shared;
  $('site').firstElementChild.textContent = site.id;
  $('site').ariaLabel = `Radar site ${site.id}, ${site.place}, ${site.state}`;
  $('product').firstElementChild.textContent = active.product.id;
  $('product').lastElementChild.textContent = active.product.name;
  for (const b of $('source').children) {
    b.classList.toggle('on', b.dataset.group === active.group);
    b.disabled = b.dataset.group === 'L2' && isTdwr(site);
  }
  drawTilts();
  drawLegend();
}

// The tilts of the active pane, and the one that is in use.
function tiltList() {
  const level2 = active.group === 'L2';
  const codes = level2 ? shared.tilts : level3Codes(active.product, shared.site, shared.available);
  const chosen = level2 && codes.length
    ? codes.reduce((a, b) => Math.abs(b - active.tilt) < Math.abs(a - active.tilt) ? b : a) : active.code;
  const label = (c, i) => {
    const angle = level2 ? c : shared.tiltAngles.get(c);
    return angle ? `${angle.toFixed(1)}°` : `Tilt ${i + 1}`;
  };
  return codes.map((c, i) => ({ code: c, label: label(c, i), on: c === chosen }));
}

function drawTilts() {
  const list = tiltList();
  $('tilt').disabled = list.length < 2;
  $('tilt').firstElementChild.textContent = active.shown && !active.shown.sweep.elevation ? 'No tilt' : list.find(t => t.on)?.label ?? '';
  measure();
}

// ---------- Menus ----------
// A menu opens upward from its button. items: { name, detail, on, pick }
let menuButton = null;
function openMenu(button, items) {
  const wasOpen = menuButton === button;
  closeMenu();
  if (wasOpen) return;
  menuButton = button;
  button.setAttribute('aria-expanded', 'true');
  const menu = $('menu'), box = button.getBoundingClientRect(), gap = 8;
  menu.replaceChildren(...items.map(({ name, detail, on, pick }) => {
    const row = el('button', { className: on ? 'on' : '', onclick: () => { closeMenu(); pick(); } }, el('b', { textContent: name }));
    if (detail) row.append(el('span', { textContent: detail }));
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', on);
    return row;
  }));
  const statusBar = parseFloat(getComputedStyle($('top')).paddingTop);
  Object.assign(menu.style, {
    left: `${box.left}px`, minWidth: `${box.width}px`,
    bottom: `${innerHeight - box.top + gap}px`, maxHeight: `${box.top - gap * 2 - statusBar}px`,
  });
  menu.hidden = false;
  menu.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}

function closeMenu() {
  if (!menuButton) return false;
  menuButton.setAttribute('aria-expanded', 'false');
  menuButton = null;
  $('menu').hidden = true;
  return true;
}

const openProducts = () => openMenu($('product'), PRODUCTS.filter(p => active.usable(p)).map(p => ({
  name: p.id, detail: p.name, on: p === active.product,
  pick: () => { active.product = p; active.fit(); reloadActive(); },
})));

// The highest tilt is at the top, as in the sky.
const openTilts = () => openMenu($('tilt'), tiltList().reverse().map(t => ({
  name: t.label, on: t.on,
  pick: () => { active[active.group === 'L2' ? 'tilt' : 'code'] = t.code; reloadActive(); },
})));

function drawLegend() {
  $('legend').hidden = !state.showLegend;
  const { product } = active, bar = $('legend-bar'), ctx = bar.getContext('2d'), palette = palettes[product.palette];
  const put = (x, w, c) => { ctx.fillStyle = `rgb(${c.slice(0, 3)})`; ctx.fillRect(x, 0, w, 1); };
  ctx.clearRect(0, 0, bar.width, 1);
  const tick = (text, at) => el('span', { textContent: text, style: `left:${at * 100}%` });
  if (product.classes) {
    const list = Object.entries(PRECIPITATION), w = bar.width / list.length;
    list.forEach(([v], i) => put(i * w, w - 1, colorAt(palette, +v)));
    $('legend-ticks').replaceChildren(el('i'), ...list.map(([, [short]], i) => tick(short, (i + 0.5) / list.length)), el('i'));
    return;
  }
  const { ticks, factor = 1, unit } = product, lo = ticks[0], hi = ticks[ticks.length - 1];
  for (let x = 0; x < bar.width; x++) put(x, 1, colorAt(palette, (lo + (hi - lo) * x / (bar.width - 1)) * factor));
  $('legend-ticks').replaceChildren(...ticks.map((t, i) =>
    tick(i === ticks.length - 1 ? `${t} ${unit}`.trim() : `${t}`, (t - lo) / (hi - lo))));
}

function measure() {
  const root = document.documentElement.style;
  root.setProperty('--top-height', `${$('top').offsetHeight}px`);
  root.setProperty('--dock-height', `${$('dock').offsetHeight}px`);
}

async function pickSite(id, fly = true) {
  closeSheet();
  const mine = ++siteLoad, site = siteById.get(id);
  stop();
  following = true;
  Object.assign(shared, { site, available: new Set(), tilts: [], tiltAngles: new Map() });
  state.site = id;
  stormFrames = [];
  for (const p of panes) {
    p.generation++;
    p.frames = [];
    if (isTdwr(site)) p.group = 'L3';
    p.clear();
  }
  drawControls();
  drawAlerts();
  setStatus('Load', 'product list');
  const { map } = active.view;
  if (fly) map.flyTo({ center: [site.lon, site.lat], zoom: Math.max(6.6, Math.min(8, map.getZoom())), duration: 900 });
  let found;
  try {
    found = await listLevel3Products(site);
  } catch (e) {
    if (mine === siteLoad) setStatus(e.message, 'Check the connection', true);
    return;
  }
  if (mine !== siteLoad) return;
  shared.available = found;
  panes.forEach(p => p.fit());
  if (!active.usable(active.product)) { drawControls(); setStatus(`No data from ${site.id}`, '', true); return; }
  await reloadAll();
}

// ---------- Storm tracks ----------
let stormFrames = [], storms = [], stormDraw = 0;

async function refreshStorms() {
  const { site } = shared, to = shared.archiveEnd ?? Date.now();
  if (!state.showStorms || !shared.available.has('NST')) stormFrames = [];
  else {
    try {
      const list = await listFrames('L3', site, 'NST', to - state.minutes * MINUTE - STORM_AGE, to);
      if (site !== shared.site) return;
      stormFrames = list;
    } catch {
      stormFrames = []; // the radar request reports the same network error
    }
  }
  await drawStorms();
}

async function drawStorms() {
  const mine = ++stormDraw, time = shownTime();
  const entry = stormFrames.findLast(f => f.time <= time + 2 * MINUTE && f.time >= time - STORM_AGE);
  let found = [];
  if (entry && active.shown) {
    try {
      found = (await loadStorms(entry)).storms;
    } catch (e) {
      console.error(e);
    }
  }
  if (mine !== stormDraw || (found === storms && panes.every(p => p.storms === found))) return;
  storms = found;
  for (const p of panes) { p.storms = found; p.view.setStorms(found); }
}

// ---------- Placefiles ----------
const placefiles = new Map(); // url -> { file, error, next }

async function refreshPlacefiles() {
  const now = Date.now();
  const due = state.placefiles.filter(p => p.on && (placefiles.get(p.url)?.next ?? 0) <= now);
  await Promise.all(due.map(async ({ url }) => {
    const entry = placefiles.get(url) ?? { file: null };
    placefiles.set(url, entry);
    entry.next = Infinity;
    try {
      entry.file = await loadPlacefile(url);
      entry.error = null;
    } catch (e) {
      entry.error = e.message;
    }
    entry.next = Date.now() + Math.max(PLACEFILE_MIN, entry.file?.refreshMs ?? PLACEFILE_REFRESH);
  }));
  if (due.length) { drawPlacefiles(); updatePlacefileList(); }
}

const activePlacefiles = () => state.placefiles.filter(p => p.on).map(p => placefiles.get(p.url)?.file).filter(Boolean);

// A new radar time changes only the placefiles that have time ranges.
function drawPlacefiles(timeOnly = false) {
  const files = activePlacefiles();
  if (timeOnly && !files.some(hasTimes) && panes.every(p => p.placefiles)) return;
  const time = shownTime();
  const all = { features: [], images: [], icons: new Map() };
  for (const f of files) {
    const { features, images } = placefileFeatures(f, time);
    all.features.push(...features);
    all.images.push(...images);
    for (const [id, image] of f.icons) all.icons.set(id, image);
  }
  for (const p of panes) { p.placefiles = true; p.view.setPlacefiles(all); }
}

let updatePlacefileList = () => {};
function openPlacefiles() {
  const input = el('input', { className: 'search', type: 'url', placeholder: 'https://…', id: 'placefile-url', autocapitalize: 'off' });
  const message = el('p', { className: 'form-error' });
  const list = el('div');
  updatePlacefileList = () => list.replaceChildren(...state.placefiles.map(p => {
    const entry = placefiles.get(p.url), file = entry?.file;
    const note = !p.on ? 'Off' : entry?.error ? entry.error
      : file ? `${file.items.length} items${file.skipped ? `, ${file.skipped} lines not supported` : ''}` : 'Load…';
    return el('div', { className: 'placefile' },
      el('div', {}, el('b', { textContent: file?.title ?? p.url }), el('em', { textContent: note, className: p.on && entry?.error ? 'error' : '' })),
      el('button', { textContent: p.on ? 'Hide' : 'Show', onclick: () => {
        p.on = !p.on;
        save();
        if (p.on) placefiles.delete(p.url);
        drawPlacefiles();
        updatePlacefileList();
        refreshPlacefiles();
      } }),
      el('button', { textContent: 'Remove', onclick: () => {
        state.placefiles = state.placefiles.filter(x => x !== p);
        placefiles.delete(p.url);
        save();
        drawPlacefiles();
        updatePlacefileList();
      } }));
  }));
  const add = () => {
    let url;
    try { url = new URL(input.value.trim()); } catch { message.textContent = 'Type a full web address.'; return; }
    if (url.protocol !== 'https:') { message.textContent = 'The address must start with https://'; return; }
    if (state.placefiles.some(p => p.url === url.href)) { message.textContent = 'This placefile is in the list.'; return; }
    message.textContent = '';
    input.value = '';
    state.placefiles.push({ url: url.href, on: true });
    save();
    updatePlacefileList();
    refreshPlacefiles();
  };
  updatePlacefileList();
  openSheet('Placefiles', el('div', { className: 'field' }, el('label', { htmlFor: 'placefile-url', textContent: 'Placefile address' }), input, message,
    el('button', { className: 'wide', textContent: 'Add placefile', onclick: add })), list);
}

// ---------- Probe ----------
function drawProbe() {
  $('probe').hidden = !probe;
  for (const p of panes) p.view.setCross(probe);
  if (!probe) return;
  const { view, shown, product } = active, { site } = shared;
  const here = view.alertIdsAt(probe), cells = view.stormIdsAt(probe);
  const lines = [...storms.filter(s => cells.includes(s.id)).map(describeStorm), ...view.placefileTextAt(probe)];
  $('probe-alerts').replaceChildren(
    ...lines.map(t => el('p', { textContent: t })),
    ...alerts.filter(a => state.showAlerts && here.includes(a.id)).map(alertRow));
  if (!shown) {
    const { km } = rangeAndAzimuth(site.lat, site.lon, probe.lat, probe.lng);
    $('probe-value').textContent = 'No radar data';
    $('probe-where').textContent = `${(km * KM_TO_MI).toFixed(0)} mi from ${site.id}`;
    return;
  }
  const read = pane => {
    const { sweep } = pane.shown, s = sample(sweep, sweep.lookup, probe.lat, probe.lng), p = pane.product;
    const text = s.folded ? 'Range folded'
      : Number.isNaN(s.value) || s.value < (p.min ?? -Infinity) ? 'No echo'
      : p.classes ? PRECIPITATION[s.value]?.[1] ?? `Class ${s.value}`
      : `${s.value.toFixed(p.digits)} ${p.unit}`.trim();
    return { ...s, text };
  };
  const s = read(active);
  $('probe-value').textContent = s.text;
  for (const p of panes) if (p !== active && p.shown) $('probe-alerts').prepend(el('p', { textContent: `${p.product.id}: ${read(p).text}` }));
  const beam = shown.sweep.elevation ? `, beam at ${Math.round(s.heightM * M_TO_FT / 100) * 100} ft` : '';
  $('probe-where').textContent = `${(s.km * KM_TO_MI).toFixed(1)} mi at ${Math.round(s.az) % 360}° from ${site.id}${beam}`;
}

// ---------- Alerts ----------
const alertRow = a => el('button', { className: 'item', onclick: () => openAlert(a) },
  el('span', { className: 'swatch', style: `background:${a.color}` }),
  el('b', { textContent: a.title }), el('em', { textContent: `until ${clock(a.ends)}` }),
  el('span', { className: 'detail', textContent: a.area }));

let alertError = null, alertsLoaded = false;
const heard = new Set(); // events that already made a sound

async function refreshAlerts() {
  try {
    allAlerts = parseAlerts(await fetchAlerts(EVENT_NAMES));
    alertError = null;
    alertsLoaded = true;
  } catch (e) {
    alertError = e.message;
  }
  const now = Date.now();
  allAlerts = allAlerts.filter(a => isActive(a, now));
  drawAlerts();
  soundAlerts();
}

function drawAlerts() {
  const { site } = shared;
  alerts = allAlerts.filter(a => inArea(a, 'radar', [site.lon, site.lat]));
  for (const p of panes) p.view.setAlerts(alerts);
  $('alert-count').hidden = !alerts.length && !alertError;
  $('alert-count').textContent = alertError ? '!' : alerts.length;
  drawProbe();
}

function soundAlerts() {
  if (state.sound === 'off') return;
  const position = state.sound === 'home' ? home : [shared.site.lon, shared.site.lat];
  if (!position) return;
  // "Near me" also hears alerts that are outside the radar area.
  const fresh = allAlerts.filter(a => a.rank <= SOUND_RANK && !heard.has(a.key) && inArea(a, state.sound, position));
  if (!fresh.length) return;
  fresh.forEach(a => heard.add(a.key));
  playTone(isUrgent(fresh[0]));
  const a = fresh[0]; // the list is in order of urgency
  $('banner').hidden = false;
  $('banner').style.setProperty('--color', a.color);
  $('banner').replaceChildren(el('b', { textContent: a.title }), el('span', { textContent: fresh.length > 1 ? `and ${fresh.length - 1} more` : a.area }));
  $('banner').onclick = () => { $('banner').hidden = true; if (fresh.length > 1) openAlerts(); else openAlert(a); };
}

function openAlerts() {
  const rows = alerts.map(alertRow);
  if (alertError) rows.unshift(el('p', { className: 'empty', textContent: `The alert update failed: ${alertError}` }));
  else if (!alertsLoaded) rows.push(el('p', { className: 'empty', textContent: 'Load…' }));
  else if (!rows.length) rows.push(el('p', { className: 'empty', textContent: `There are no active alerts in the area of ${shared.site.id}.` }));
  openSheet(`Alerts near ${shared.site.id} (${alerts.length})`, ...rows);
}

function openAlert(a) {
  openSheet(a.title,
    el('p', { className: 'detail', textContent: `Until ${clock(a.ends)}, ${day(a.ends)}. ${a.area}` }),
    a.geometry ? el('button', { className: 'wide', textContent: 'Show on the map', onclick: () => {
      closeSheet();
      active.view.map.fitBounds(alertBounds(a.geometry), { padding: 40, maxZoom: 9.5 });
    } }) : '',
    el('div', { className: 'alert-tags' }, ...a.tags.map(t => el('span', { textContent: t }))),
    el('div', { className: 'alert-text', textContent: a.text }));
}

// ---------- Forecast ----------
const forecasts = new Map(); // position -> { time, result }
const FORECAST_AGE = 10 * MINUTE;

async function forecastFor([lon, lat], onstep) {
  const key = `${lon.toFixed(2)},${lat.toFixed(2)}`, saved = forecasts.get(key);
  if (saved && Date.now() - saved.time < FORECAST_AGE) return saved.result;
  const result = await loadForecast(lat, lon, onstep);
  forecasts.set(key, { time: Date.now(), result });
  // Do not keep a result with a missing part. The next open must ask for it again.
  for (const part of [result.current, result.alerts]) part.then(({ error }) => { if (error) forecasts.delete(key); });
  return result;
}

function openForecast() {
  const { site } = shared, body = el('div');
  let request = 0;
  const load = async () => {
    const mine = ++request;
    const show = (...content) => { if (mine === request) body.replaceChildren(...content); };
    const start = Date.now();
    let step = 'your location';
    const progress = () => show(el('p', { className: 'empty', textContent: `Load ${step}… ${Math.round((Date.now() - start) / 1000)} s` }));
    const onstep = name => { step = name; progress(); };
    progress();
    const timer = setInterval(progress, 1000);
    try {
      if (state.forecastPlace === 'home') await findHome().catch(e => { throw new Error(`No location: ${e.message}`); });
      const f = await forecastFor(state.forecastPlace === 'home' ? home : [site.lon, site.lat], onstep);
      clearInterval(timer);
      show(...forecastContent(f));
    } catch (e) {
      clearInterval(timer);
      show(el('p', { className: 'empty error', textContent: e.message }), el('button', { className: 'wide', textContent: 'Try again', onclick: load }));
    }
  };
  openSheet('Forecast',
    choice([['home', 'My location'], ['radar', `Radar site ${site.id}`]], state.forecastPlace, v => { state.forecastPlace = v; save(); load(); }), body);
  load();
}

function forecastContent({ place, current, hours, alerts: local }) {
  const readout = el('div', { className: 'readout' }), rain = total(hours, 'amount'), snow = total(hours, 'snow');
  const now = el('div', {}, el('p', { className: 'empty', textContent: 'Load current conditions…' }));
  current.then(({ value, error }) => now.replaceChildren(error
    ? el('p', { className: 'form-error', textContent: `No current conditions. ${error}` })
    : el('div', { className: 'now' }, el('b', { textContent: `${Math.round(value.temperature)}°` }),
      el('div', {}, el('strong', { textContent: value.text || place }), el('span', { textContent: value.wind }),
        el('span', { textContent: `${value.station}, ${clock(value.time)}` })))));
  const alertList = el('div');
  local.then(({ value, error }) => alertList.replaceChildren(...(error
    ? [el('p', { className: 'form-error', textContent: `No local alert data. ${error}` })] : value.map(alertRow))));
  const row = (cell, values) => el('tr', {}, ...values.map(v => el(cell, { textContent: v })));
  return [
    now, alertList,
    el('h3', { textContent: `Next 48 hours, ${place}` }),
    el('p', { textContent: `${headline(hours)} Total: ${rain.toFixed(2)} in${snow >= 0.05 ? `, with ${snow.toFixed(1)} in of snow` : ''}.` }),
    readout,
    drawChart(Math.min(604, $('sheet-body').clientWidth - 36), hours, h => {
      const [title, detail] = hourSummary(h);
      readout.replaceChildren(el('b', { textContent: title }), el('span', { textContent: detail }));
    }),
    el('details', {}, el('summary', { textContent: 'Hourly table' }),
      el('table', {}, row('th', ['Hour', 'Chance', 'Inches', 'Temp', 'Wind']),
        ...hours.map(h => row('td', [when(h.time), `${h.chance}%`, h.amount === null ? '–' : h.amount.toFixed(2), `${h.temperature}°`, h.wind])))),
    el('p', { className: 'source', textContent: 'Source: National Weather Service. Hourly amounts are an even split of longer forecast periods.' }),
  ];
}

// ---------- Sheets ----------
function openSheet(title, ...content) {
  $('sheet-title').textContent = title;
  $('sheet-body').replaceChildren(...content);
  $('sheet-body').scrollTop = 0;
  $('sheet').hidden = $('shade').hidden = false;
}
function closeSheet() {
  $('sheet').hidden = $('shade').hidden = true;
  $('sheet-body').replaceChildren();
  updatePlacefileList = () => {};
}

function openSites() {
  const center = active.view.map.getCenter();
  const near = sites.map(s => ({ s, mi: rangeAndAzimuth(center.lat, center.lng, s.lat, s.lon).km * KM_TO_MI })).sort((a, b) => a.mi - b.mi);
  const list = el('div');
  const draw = query => {
    const q = query.trim().toLowerCase();
    list.replaceChildren(...near.filter(({ s }) => `${s.id} ${s.place} ${s.state}`.toLowerCase().includes(q)).map(({ s, mi }) =>
      el('button', { className: 'item', onclick: () => pickSite(s.id) },
        el('b', { textContent: s.id }),
        el('span', { textContent: `${s.place}, ${s.state}${isTdwr(s) ? ' (airport radar)' : ''}` }),
        el('em', { textContent: `${Math.round(mi)} mi` }))));
  };
  draw('');
  openSheet('Radar sites', el('input', { className: 'search', type: 'search', placeholder: 'Site, city or state', oninput: e => draw(e.target.value) }), list);
}

const pad = n => String(n).padStart(2, '0');
const localInput = t => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function choice(options, current, onpick) {
  const box = el('div', { className: 'choice' });
  box.append(...options.map(([value, text]) => el('button', { textContent: text, className: value === current ? 'on' : '', onclick: e => {
    for (const b of box.children) b.classList.toggle('on', b === e.target);
    onpick(value);
  } })));
  return box;
}
const field = (title, ...content) => el('div', { className: 'field' }, el('span', { textContent: title }), ...content);
const note = text => el('p', { textContent: text });

function setSound(mode) {
  state.sound = mode;
  save();
  window.Host?.keepScreenOn(mode !== 'off');
  if (mode === 'home') findHome().then(soundAlerts, e => setStatus('No location for alert sounds', e.message, true));
  else soundAlerts();
}

function openSettings() {
  const when = el('input', { type: 'datetime-local', id: 'when', value: localInput(shared.archiveEnd ?? Date.now()), max: localInput(Date.now()) });
  const opacity = el('input', { type: 'range', id: 'opacity', min: 20, max: 100, value: state.opacity * 100, style: `--fill:${(state.opacity * 100 - 20) / 0.8}%`, oninput: e => {
    state.opacity = e.target.value / 100;
    e.target.style.setProperty('--fill', `${(e.target.value - 20) / 0.8}%`);
    for (const p of panes) p.view.radar.setOpacity(state.opacity);
    save();
  } });
  openSheet('Settings',
    field('Map panes', choice([[1, '1'], [2, '2'], [4, '4']], state.paneCount, setPaneCount),
      note('Tap a pane to select it. The controls then change that pane.')),
    field('Storm tracks', choice([[true, 'Show'], [false, 'Hide']], state.showStorms, v => { state.showStorms = v; save(); refreshStorms(); })),
    field('Placefiles', el('button', { className: 'wide', textContent: `Placefiles (${state.placefiles.length})`, onclick: openPlacefiles })),
    field('Alert sound', choice([['off', 'Off'], ['home', 'Near me'], ['radar', 'Radar area']], state.sound, setSound),
      el('div', { className: 'pair' },
        el('button', { textContent: 'Test tornado', onclick: () => playTone(true) }),
        el('button', { textContent: 'Test other', onclick: () => playTone(false) })),
      note('A sound plays for new tornado, wind, thunderstorm, flash flood and snow squall warnings. "Near me" means within 25 miles. The app must be open. The screen stays on while the sound is on.')),
    field('Alert polygons', choice([[true, 'Show'], [false, 'Hide']], state.showAlerts, v => {
      state.showAlerts = v;
      for (const p of panes) p.view.showAlerts(v);
      save();
      drawProbe();
    })),
    field('Color bar', choice([[true, 'Show'], [false, 'Hide']], state.showLegend, v => {
      state.showLegend = v;
      save();
      drawLegend();
      measure();
    })),
    field('Tap details', choice([[true, 'Show'], [false, 'Hide']], state.showProbe, v => {
      state.showProbe = v;
      save();
      if (!v) { probe = null; drawProbe(); }
    }), note('Tap the map to read the radar value, storm movement, placefile text and alerts at that point.')),
    field('Loop length', choice([[30, '30 min'], [60, '1 hour'], [120, '2 hours']], state.minutes, v => { state.minutes = v; reloadAll(); })),
    el('div', { className: 'field' }, el('label', { htmlFor: 'opacity', textContent: 'Radar opacity' }), opacity),
    el('div', { className: 'field' }, el('label', { htmlFor: 'when', textContent: 'Archive: loop end time' }), when,
      el('button', { className: 'wide', textContent: 'Show this time', onclick: () => {
        if (!when.value) return;
        shared.archiveEnd = new Date(when.value).getTime();
        closeSheet();
        reloadAll();
      } }),
      note('Your phone time zone applies. L2 has the longest archive. Alert polygons always show current alerts.')),
    field('About',
      note('Wallcloud is an unofficial Android app based on Supercell Wx by Dan Paulat (MIT License). The Supercell Wx project did not make or approve it.'),
      note('Radar: NOAA NEXRAD through Unidata on AWS. Alerts: National Weather Service. Map: OpenFreeMap, OpenMapTiles, OpenStreetMap contributors. Map engine: MapLibre.'),
      el('button', { textContent: 'Open source licenses', className: 'link', onclick: async () => {
        const text = await (await fetch('licenses.txt')).text();
        openSheet('Open source licenses', el('div', { className: 'alert-text', textContent: text }));
      } }),
      note('Do not use this app as your only source of warnings.')));
}

// ---------- Location ----------
// Android answers only one permission request at a time, so all callers share one request.
let homeRequest = null;
function findHome() {
  homeRequest ??= requestHome().finally(() => { homeRequest = null; });
  return homeRequest;
}

async function requestHome() {
  const { coords } = await limited('Phone location', new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 15000, maximumAge: 5 * MINUTE })));
  home = [coords.longitude, coords.latitude];
  for (const p of panes) p.view.setPin(home);
}

async function locate() {
  setStatus('Find your location');
  try {
    await findHome();
  } catch (e) {
    setStatus('No location', e.message, true);
    return;
  }
  const distance = s => rangeAndAzimuth(home[1], home[0], s.lat, s.lon).km;
  const nearest = sites.filter(s => !isTdwr(s)).reduce((a, b) => distance(b) < distance(a) ? b : a);
  active.view.map.flyTo({ center: home, zoom: 8, duration: 900 });
  if (nearest === shared.site && active.shown) describe(); else pickSite(nearest.id, false);
}

// ---------- Start ----------
$('site').onclick = openSites;
$('product').onclick = openProducts;
$('tilt').onclick = openTilts;
document.addEventListener('pointerdown', e => { if (!e.target.closest('#menu, .picker')) closeMenu(); }, true);
window.addEventListener('resize', closeMenu);
$('alerts-button').onclick = openAlerts;
$('forecast-button').onclick = openForecast;
$('settings-button').onclick = openSettings;
$('locate').onclick = locate;
$('sheet-close').onclick = $('shade').onclick = closeSheet;
$('probe-close').onclick = () => { probe = null; drawProbe(); };
$('play').onclick = () => { if (playing) { stop(); if (active.shown) describe(); } else play(); };
$('scrub').oninput = e => {
  stop();
  following = +e.target.value === active.frames.length - 1;
  showIndex(+e.target.value);
};
$('live').onclick = () => { shared.archiveEnd = null; reloadAll(); };
for (const b of $('source').children) b.onclick = () => { active.group = b.dataset.group; active.fit(); reloadActive(); };

// The icon shortcuts open one of these views.
window.openView = async view => {
  closeMenu();
  closeSheet();
  if (view === 'forecast') openForecast();
  if (view === 'alerts') {
    openAlerts();
    if (!alertsLoaded) { await refreshAlerts(); openAlerts(); }
  }
};

// MainActivity calls these functions.
window.onBack = () => {
  if (closeMenu()) return true;
  if (!$('sheet').hidden) { closeSheet(); return true; }
  if (probe) { probe = null; drawProbe(); return true; }
  return false;
};
window.setInsets = (top, bottom) => {
  document.documentElement.style.setProperty('--inset-top', `${top}px`);
  document.documentElement.style.setProperty('--inset-bottom', `${bottom}px`);
  measure();
};
if (window.Host) window.setInsets(...window.Host.insets().split(',').map(Number));

new ResizeObserver(measure).observe($('dock'));
await setPaneCount(state.paneCount);
pickSite(state.site, false);
setSound(state.sound);

const tick = () => {
  if (document.hidden) return;
  drawTime();
  if (state.sound === 'home') findHome().catch(e => setStatus('No location for alert sounds', e.message, true));
  refreshAlerts();
  if (!shared.archiveEnd && !playing && shared.available.size) {
    const time = currentTime();
    panes.forEach(p => p.refresh(time));
    refreshStorms();
  }
};
tick();
setInterval(tick, MINUTE);
window.openView(window.Host?.takeView());
refreshPlacefiles();
setInterval(() => { if (!document.hidden) refreshPlacefiles(); }, PLACEFILE_MIN);
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else tick(); });
