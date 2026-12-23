// A sweep is one decoded tilt of one product. Both decoders return this shape:
//   radials, gates     size of the data grid
//   data               Uint16Array, radials x gates, raw levels
//   azimuths           Float32Array, the start azimuth of each radial (degrees)
//   widths             Float32Array, the width of each radial (degrees)
//   firstKm, gateKm    slant range of the near edge of gate 0, and the gate length
//   elevation          degrees. 0 for products that have no tilt
//   lat, lon, altM     antenna position
//   time               ms since 1970
//   values             Float32Array, raw level -> display value. NaN means "no data"
//   rf                 the raw level that means "range folded", or -1
//   vcp                volume coverage pattern
export const MS_TO_KT = 1.943844;
const EARTH_KM = 6371.0088;
const RE43 = EARTH_KM * 4 / 3;
const RAD = Math.PI / 180;
const LOOKUP = 3600;
export const NO_RADIAL = 0xffff;

export const julianToMs = (days, ms) => (days - 1) * 86400000 + ms;

// Maps each 0.1 degree of azimuth to a data row. Gaps keep NO_RADIAL.
export function azimuthLookup(sweep) {
  const rows = new Uint16Array(LOOKUP).fill(NO_RADIAL);
  for (let r = 0; r < sweep.radials; r++) {
    const from = Math.round(sweep.azimuths[r] * 10);
    const to = Math.round((sweep.azimuths[r] + sweep.widths[r]) * 10);
    for (let i = from; i < to; i++) rows[((i % LOOKUP) + LOOKUP) % LOOKUP] = r;
  }
  return rows;
}

export const maxSlantKm = s => s.firstKm + s.gates * s.gateKm;

// The beam follows the usual 4/3 earth radius model.
export function groundToSlant(groundKm, elevation) {
  const a = groundKm / RE43, e = elevation * RAD;
  return RE43 * Math.sin(a) / Math.cos(e + a);
}

export function beamHeightM(slantKm, elevation, altM) {
  const e = elevation * RAD;
  return (Math.sqrt(slantKm * slantKm + RE43 * RE43 + 2 * slantKm * RE43 * Math.sin(e)) - RE43) * 1000 + altM;
}

export function rangeAndAzimuth(lat0, lon0, lat, lon) {
  const p0 = lat0 * RAD, p1 = lat * RAD, dp = p1 - p0, dl = (lon - lon0) * RAD;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p0) * Math.cos(p1) * Math.sin(dl / 2) ** 2;
  const km = 2 * EARTH_KM * Math.asin(Math.sqrt(h));
  const az = Math.atan2(Math.sin(dl) * Math.cos(p1),
    Math.cos(p0) * Math.sin(p1) - Math.sin(p0) * Math.cos(p1) * Math.cos(dl)) / RAD;
  return { km, az: (az + 360) % 360 };
}

// Reads the gate below a map position.
export function sample(sweep, lookup, lat, lon) {
  const { km, az } = rangeAndAzimuth(sweep.lat, sweep.lon, lat, lon);
  const slant = groundToSlant(km, sweep.elevation);
  const gate = Math.floor((slant - sweep.firstKm) / sweep.gateKm);
  const row = lookup[Math.floor(az * 10) % LOOKUP];
  const inside = row !== NO_RADIAL && gate >= 0 && gate < sweep.gates;
  const raw = inside ? sweep.data[row * sweep.gates + gate] : 0;
  return {
    km, az,
    heightM: beamHeightM(slant, sweep.elevation, sweep.altM),
    folded: inside && raw === sweep.rf,
    value: inside ? sweep.values[raw] : NaN,
  };
}

// The position at a distance and direction from the radar.
export function destination(lat0, lon0, km, az) {
  const d = km / EARTH_KM, a = az * RAD, p = lat0 * RAD;
  const lat = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(a));
  const lon = lon0 * RAD + Math.atan2(Math.sin(a) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(lat));
  return [lon / RAD, lat / RAD];
}
