// Storm tracks: Level 3 product 58 (NST).
import { skipTextHeader } from './level3.js';
import { destination, julianToMs } from './sweep.js';

const SYMBOL = 2, STORM_ID = 15, PAST = 23, FORECAST = 24, GRID_KM = 0.25;
const MOVEMENT = /^\s*([A-Z]\d)\s+\d+\/\s*\d+\s+(\d+)\/\s*(\d+)/;

export function decodeStorms(bytes) {
  const b = bytes.subarray(skipTextHeader(bytes));
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  if (v.getInt16(18) !== -1 || v.getInt16(30) !== 58) throw new Error('Storm tracks: not product 58');
  const lat = v.getInt32(20) / 1000, lon = v.getInt32(24) / 1000;
  const time = julianToMs(v.getUint16(40), v.getUint32(42) * 1000);
  const place = p => {
    const x = v.getInt16(p) * GRID_KM, y = v.getInt16(p + 2) * GRID_KM;
    return destination(lat, lon, Math.hypot(x, y), Math.atan2(x, y) * 180 / Math.PI);
  };

  const storms = new Map();
  let storm = null;
  const symbology = v.getUint32(108) * 2;
  if (symbology) {
    let p = symbology + 16;
    const end = p + v.getUint32(symbology + 12);
    while (p < end) {
      const code = v.getUint16(p), size = v.getUint16(p + 2), body = p + 4;
      if (code === STORM_ID) {
        for (let q = body; q < body + size; q += 6) {
          const id = String.fromCharCode(b[q + 4], b[q + 5]);
          storm = { id, at: place(q), past: [], forecast: [], from: null, knots: null };
          storms.set(id, storm);
        }
      } else if ((code === PAST || code === FORECAST) && storm) {
        const list = code === PAST ? storm.past : storm.forecast;
        for (let q = body; q < body + size; q += 4 + v.getUint16(q + 2)) {
          if (v.getUint16(q) === SYMBOL) list.push(place(q + 4));
        }
      }
      p = body + size;
    }
  }

  // The text pages hold the movement of each storm.
  const text = v.getUint32(116) * 2;
  if (text) {
    for (const line of new TextDecoder('latin1').decode(b.subarray(text)).split(/[^\x20-\x7e]+P?/)) {
      const m = MOVEMENT.exec(line);
      if (m && storms.has(m[1])) Object.assign(storms.get(m[1]), { from: +m[2], knots: +m[3] });
    }
  }
  return { time, storms: [...storms.values()] };
}

export function stormsToGeoJson(storms) {
  const feature = (kind, storm, type, coordinates) =>
    ({ type: 'Feature', properties: { kind, id: storm.id }, geometry: { type, coordinates } });
  return {
    type: 'FeatureCollection',
    features: storms.flatMap(s => [
      ...(s.past.length ? [feature('past', s, 'LineString', [s.at, ...s.past])] : []),
      ...(s.forecast.length ? [feature('forecast', s, 'LineString', [s.at, ...s.forecast])] : []),
      ...s.forecast.map(p => feature('step', s, 'Point', p)),
      feature('cell', s, 'Point', s.at),
    ]),
  };
}

export function describeStorm(s) {
  if (s.knots === null) return `Storm ${s.id}: new, no movement data`;
  return `Storm ${s.id}: moves toward ${(s.from + 180) % 360}° at ${Math.round(s.knots * 1.15078)} mph`;
}
