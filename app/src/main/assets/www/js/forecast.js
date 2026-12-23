// The National Weather Service forecast for one position: current conditions and the next 48 hours.
import { request } from './net.js';
import { parseAlert, byUrgency } from './alerts.js';

const API = 'https://api.weather.gov', HOURS = 48, HOUR = 3600000;
const MM_TO_IN = 1 / 25.4, KMH_TO_MPH = 0.621371;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const LIMIT_MS = 20000;

// Every step has a name and a time limit, so a silent server gives an error that names the step.
export function limited(name, promise, ms = LIMIT_MS) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name}: no answer in ${ms / 1000} seconds`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const json = (name, url) => limited(name, request(url).then(r => r.json()));

// Reads an ISO 8601 interval such as 2026-12-22T18:00:00+00:00/P1DT6H.
export function interval(text) {
  const [start, length] = text.split('/');
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(length);
  if (!m) throw new Error(`Forecast: bad time length "${length}"`);
  const from = Date.parse(start);
  return [from, from + (+(m[1] ?? 0) * 24 + +(m[2] ?? 0) + +(m[3] ?? 0) / 60) * HOUR];
}

// The grid gives one amount for several hours. This spreads it evenly over them.
export function amountInHour(values, start) {
  let sum = 0, known = false;
  for (const { validTime, value } of values) {
    const [from, to] = interval(validTime);
    const overlap = Math.min(to, start + HOUR) - Math.max(from, start);
    if (overlap <= 0 || value === null) continue;
    known = true;
    sum += value * overlap / (to - from);
  }
  return known ? sum * MM_TO_IN : null;
}

async function loadCurrent(stationsUrl) {
  const station = (await json('Station list', stationsUrl)).features[0].properties;
  const p = (await json('Station report', `${API}/stations/${station.stationIdentifier}/observations/latest`)).properties;
  const read = q => q?.value ?? null;
  if (read(p.temperature) === null) throw new Error(`${station.name} did not report a temperature`);
  const wind = read(p.windSpeed), gust = read(p.windGust), from = read(p.windDirection);
  return {
    station: station.name, time: Date.parse(p.timestamp), text: p.textDescription,
    temperature: p.temperature.value * 9 / 5 + 32,
    wind: wind === null ? 'Wind not reported' : wind < 1 ? 'Calm wind'
      : `Wind ${from === null ? '' : `${COMPASS[Math.round(from / 45) % 8]} `}${Math.round(wind * KMH_TO_MPH)} mph${gust === null ? '' : `, gusts ${Math.round(gust * KMH_TO_MPH)} mph`}`,
  };
}

// onstep gets the name of the step that runs now. The result comes when the chart data is ready.
// "current" and "alerts" are promises, because the chart must not wait for them.
export async function loadForecast(lat, lon, onstep) {
  const point = `${+lat.toFixed(4)},${+lon.toFixed(4)}`;
  onstep('forecast office');
  const { properties: p } = await json('Forecast office', `${API}/points/${point}`);
  const settle = promise => promise.then(value => ({ value }), e => ({ error: e.message }));
  const current = settle(loadCurrent(p.observationStations));
  const alerts = settle(json('Local alerts', `${API}/alerts/active?point=${point}`).then(a =>
    a.features.filter(f => f.properties.status === 'Actual').map(parseAlert).sort(byUrgency)));
  onstep('hourly forecast and rain amounts');
  const [hourly, grid] = await Promise.all([json('Hourly forecast', p.forecastHourly), json('Rain amounts', p.forecastGridData)]);
  const now = Date.now(), { quantitativePrecipitation: rain, snowfallAmount: snow } = grid.properties;
  const hours = hourly.properties.periods.filter(h => Date.parse(h.endTime) > now).slice(0, HOURS).map(h => {
    const time = Date.parse(h.startTime);
    return {
      time, chance: h.probabilityOfPrecipitation.value ?? 0, amount: amountInHour(rain.values, time), snow: amountInHour(snow.values, time),
      temperature: h.temperature, wind: `${h.windDirection} ${h.windSpeed}`.trim(), text: h.shortForecast,
    };
  });
  if (!hours.length) throw new Error('The forecast has no hours');
  const near = p.relativeLocation.properties;
  return {
    place: `${near.city}, ${near.state}`, current, alerts, hours,
  };
}

// ---------- Text ----------
const hourText = t => new Date(t).toLocaleTimeString([], { hour: 'numeric' });
const dayText = t => new Date(t).toLocaleDateString([], { weekday: 'short' });
export const when = t => `${dayText(t)} ${hourText(t)}`;
const inches = v => v === null ? 'no amount' : v > 0 && v < 0.01 ? 'less than 0.01 in' : `${v.toFixed(2)} in`;
export const total = (hours, key) => hours.reduce((sum, h) => sum + (h[key] ?? 0), 0);

export function headline(hours) {
  const likely = hours.find(h => h.chance >= 50);
  if (likely) return likely === hours[0] ? 'Rain or snow is likely now.' : `Rain or snow is likely from ${when(likely.time)}.`;
  const top = hours.reduce((a, b) => b.chance > a.chance ? b : a);
  return top.chance >= 20 ? `Rain or snow is possible. The highest chance is ${top.chance}%, ${when(top.time)}.` : 'Rain or snow is not likely in the next 48 hours.';
}

export const hourSummary = h => [
  `${when(h.time)}: ${h.text}`,
  `${h.chance}% chance, ${inches(h.amount)}${h.snow >= 0.05 ? `, ${h.snow.toFixed(1)} in of snow` : ''}, ${h.temperature}°F, wind ${h.wind}`,
];

// ---------- Chart ----------
// Three panels share one time axis. Each panel has one unit, so no panel has two scales.
const NS = 'http://www.w3.org/2000/svg', LEFT = 34, RIGHT = 6, TITLE = 20;
const PANELS = { chance: { top: 18, height: 84 }, amount: { top: 134, height: 64 }, temperature: { top: 230, height: 64 } };
const BOTTOM = 294, HEIGHT = 326;
const RAIN_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10];

export function drawChart(width, hours, onpick) {
  const make = (tag, attributes, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attributes)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const svg = make('svg', { style: `width:${width}px;height:${HEIGHT}px`, viewBox: `0 0 ${width} ${HEIGHT}`, class: 'chart', role: 'img',
    'aria-label': 'Chance of rain or snow, amount and temperature for the next 48 hours. The table below has the same data.' });
  const add = (...a) => svg.appendChild(make(...a));
  const step = (width - LEFT - RIGHT) / hours.length, x = i => LEFT + i * step;

  // Day lines and hour labels.
  hours.forEach((h, i) => {
    const hour = new Date(h.time).getHours();
    if (hour === 0 && i > 0) add('line', { x1: x(i), x2: x(i), y1: 4, y2: BOTTOM, class: 'day' });
    if (hour % 12 === 0 && x(i) < width - 24) add('text', { x: x(i), y: BOTTOM + 15, 'text-anchor': 'middle' }, hourText(h.time));
    if (hour === 12 && x(i) < width - 24) add('text', { x: x(i), y: BOTTOM + 29, 'text-anchor': 'middle', class: 'name' }, dayText(h.time));
  });

  const panel = (key, title, low, high, ticks, unit) => {
    const { top, height } = PANELS[key], y = v => top + TITLE + (height - TITLE) * (1 - (v - low) / (high - low));
    add('text', { x: LEFT, y: top + 8, class: 'title' }, title);
    for (const t of ticks) {
      add('line', { x1: LEFT, x2: width - RIGHT, y1: y(t), y2: y(t), class: 'grid' });
      add('text', { x: LEFT - 5, y: y(t) + 4, 'text-anchor': 'end' }, `${t}${unit}`);
    }
    return y;
  };
  const bars = (key, y) => {
    const base = y(0), w = Math.max(1, step - 2), r = Math.min(4, w / 2);
    hours.forEach((h, i) => {
      if (!h[key]) return;
      const top = Math.min(y(h[key]), base - 1), k = Math.min(r, base - top), a = x(i) + 1;
      add('path', { class: 'bar', d: `M${a},${base}V${top + k}q0,${-k} ${k},${-k}h${w - 2 * k}q${k},0 ${k},${k}V${base}z` });
    });
  };

  bars('chance', panel('chance', 'Chance of rain or snow', 0, 100, [0, 50, 100], '%'));
  const most = Math.max(...hours.map(h => h.amount ?? 0)), high = RAIN_STEPS.find(s => s >= most) ?? Math.ceil(most);
  const yAmount = panel('amount', most ? 'Amount in each hour (inches, as water)' : 'Amount: none expected', 0, high, [0, high], '');
  bars('amount', yAmount);

  const temps = hours.map(h => h.temperature), cold = Math.floor((Math.min(...temps) - 1) / 10) * 10, warm = Math.ceil((Math.max(...temps) + 1) / 10) * 10;
  const yTemp = panel('temperature', 'Temperature (°F)', cold, warm, [cold, warm], '°');
  const middle = i => x(i) + step / 2;
  add('polyline', { class: 'line', points: hours.map((h, i) => `${middle(i)},${yTemp(h.temperature)}`).join(' ') });

  const cursor = add('line', { class: 'cursor', y1: 4, y2: BOTTOM });
  const dot = add('circle', { class: 'dot', r: 4 });
  svg.append(...svg.querySelectorAll('.title'));
  const pick = i => {
    for (const k of ['x1', 'x2']) cursor.setAttribute(k, middle(i));
    dot.setAttribute('cx', middle(i));
    dot.setAttribute('cy', yTemp(hours[i].temperature));
    onpick(hours[i]);
  };
  const follow = e => {
    const at = e.clientX - svg.getBoundingClientRect().left;
    pick(Math.max(0, Math.min(hours.length - 1, Math.floor((at - LEFT) / step))));
  };
  svg.addEventListener('pointerdown', follow);
  svg.addEventListener('pointermove', follow);
  pick(0);
  return svg;
}
