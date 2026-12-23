// NEXRAD and TDWR Level 3 decoder for radial products (packets 16 and 0xAF1F).
import { bunzip2 } from './bzip2.js';
import { MS_TO_KT, julianToMs } from './sweep.js';

const linear10 = (hw, unit) => n => (hw.i16(31) / 10 + n * hw.u16(32) / 10) * unit;
const float32 = (hw, unit) => {
  const scale = hw.f32(31), offset = hw.f32(33);
  if (!scale) throw new Error('Level 3: scale is zero');
  return n => (n - offset) / scale * unit;
};

// gateKm, first valid level, range-folded level, and the level -> value rule.
const PRODUCTS = {
  30:  { gateKm: 1,    coded: true },
  56:  { gateKm: 1,    coded: true },
  94:  { gateKm: 1,    from: 2, rf: -1, rule: linear10, unit: 1, minus: 2 },
  99:  { gateKm: 0.25, from: 2, rf: 1,  rule: linear10, unit: MS_TO_KT, minus: 2 },
  153: { gateKm: 0.25, from: 2, rf: -1, rule: linear10, unit: 1, minus: 2 },
  154: { gateKm: 0.25, from: 2, rf: 1,  rule: linear10, unit: MS_TO_KT, minus: 2 },
  180: { gateKm: 0.15, from: 2, rf: -1, rule: linear10, unit: 1, minus: 2 },
  182: { gateKm: 0.15, from: 2, rf: 1,  rule: linear10, unit: MS_TO_KT, minus: 2 },
  186: { gateKm: 0.3,  from: 2, rf: -1, rule: linear10, unit: 1, minus: 2 },
  134: { gateKm: 1,    from: 2, to: 254, rf: -1, rule: digitalVil },
  135: { gateKm: 1,    from: 2, rf: -1, rule: echoTops },
  159: { gateKm: 0.25, from: 2, rf: 1,  rule: float32, unit: 1 },
  161: { gateKm: 0.25, from: 2, rf: 1,  rule: float32, unit: 1 },
  163: { gateKm: 0.25, from: 2, rf: 1,  rule: float32, unit: 1 },
  165: { gateKm: 0.25, from: 10, to: 150, rf: 150, rule: () => n => n },
  177: { gateKm: 0.25, from: 10, to: 150, rf: 150, rule: () => n => n },
  170: { gateKm: 0.25, from: 1, rf: -1, rule: float32, unit: 0.01 },
  172: { gateKm: 0.25, from: 1, rf: -1, rule: float32, unit: 0.01 },
  173: { gateKm: 0.25, from: 1, rf: -1, rule: float32, unit: 0.01 },
};

function float16(v) {
  const sign = v & 0x8000 ? -1 : 1, exp = (v >> 10) & 0x1f, frac = v & 0x3ff;
  return exp === 0 ? sign * 2 * (frac / 1024) : sign * 2 ** (exp - 16) * (1 + frac / 1024);
}

function digitalVil(hw) {
  const linScale = float16(hw.u16(31)), linOffset = float16(hw.u16(32)), logStart = hw.u16(33);
  const logScale = float16(hw.u16(34)), logOffset = float16(hw.u16(35));
  return n => n < logStart ? (n - linOffset) / linScale : Math.exp((n - logOffset) / logScale);
}

function echoTops(hw) {
  const mask = hw.u16(31), scale = hw.u16(32), offset = hw.i16(33);
  return n => (n & mask) / scale - offset;
}

// Products with 16 levels keep one coded threshold for each level.
function codedValues(hw) {
  const values = new Float32Array(256).fill(NaN);
  let rf = -1;
  for (let i = 0; i < 16; i++) {
    const t = hw.u16(31 + i), low = t & 0xff;
    if (t & 0x8000) {
      if (low === 3) rf = i;
      continue;
    }
    let f = 1;
    if (t & 0x4000) f *= 0.01;
    if (t & 0x2000) f *= 0.05;
    if (t & 0x1000) f *= 0.1;
    if (t & 0x0100) f *= -1;
    values[i] = low * f;
  }
  return { values, rf };
}

export function skipTextHeader(bytes) {
  const text = String.fromCharCode(...bytes.subarray(0, 120));
  const m = /[A-Z]{4}\d{2} [A-Z]{4} \d{6}[^\n]*\n[A-Z0-9 ]{4,6}\s*?\r\r\n/.exec(text);
  if (!m) throw new Error('Level 3: no WMO header');
  return m.index + m[0].length;
}

export function parseLevel3(bytes) {
  const start = skipTextHeader(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, bytes.length - start);
  const at = n => (n - 1) * 2; // the format counts halfwords from 1
  const hw = {
    u16: n => view.getUint16(at(n)),
    i16: n => view.getInt16(at(n)),
    u32: n => view.getUint32(at(n)),
    i32: n => view.getInt32(at(n)),
    f32: n => view.getFloat32(at(n)),
  };
  if (hw.i16(10) !== -1) throw new Error('Level 3: bad product description block');

  const code = hw.i16(16), product = PRODUCTS[code];
  if (!product) throw new Error(`Level 3: product code ${code} is not supported`);

  let values, rf;
  if (product.coded) {
    ({ values, rf } = codedValues(hw));
  } else {
    values = new Float32Array(256).fill(NaN);
    const rule = product.rule(hw, product.unit), minus = product.minus ?? 0, to = product.to ?? 256;
    for (let n = product.from; n < to; n++) values[n] = rule(n - minus);
    rf = product.rf;
  }

  let body = bytes.subarray(start + 120);
  if (body[0] === 0x42 && body[1] === 0x5a) body = bunzip2(body);

  return {
    code,
    ...parseRadials(body),
    gateKm: product.gateKm,
    lat: hw.i32(11) / 1000,
    lon: hw.i32(13) / 1000,
    altM: hw.i16(15) * 0.3048,
    vcp: hw.u16(18),
    time: julianToMs(hw.u16(21), hw.u32(22) * 1000),
    elevation: hw.u16(29) > 0 ? hw.i16(30) / 10 : 0,
    values,
    rf,
  };
}

function parseRadials(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  if (v.getInt16(0) !== -1 || v.getInt16(2) !== 1) throw new Error('Level 3: bad symbology block');
  let p = 16; // block header (10 bytes), layer header (6 bytes)
  const packet = v.getUint16(p);
  if (packet !== 16 && packet !== 0xaf1f) throw new Error(`Level 3: packet ${packet} is not supported`);
  const firstGate = v.getUint16(p + 2), gates = v.getUint16(p + 4), radials = v.getUint16(p + 12);
  p += 14;

  const data = new Uint16Array(radials * gates);
  const azimuths = new Float32Array(radials), widths = new Float32Array(radials);
  for (let r = 0; r < radials; r++) {
    const count = v.getUint16(p);
    azimuths[r] = v.getUint16(p + 2) / 10;
    widths[r] = v.getUint16(p + 4) / 10;
    p += 6;
    const row = r * gates;
    if (packet === 16) {
      data.set(b.subarray(p, p + Math.min(count, gates)), row);
      p += count;
    } else {
      let g = 0;
      for (const e = p + count * 2; p < e; p++) {
        const run = b[p] >> 4;
        data.fill(b[p] & 15, row + g, row + Math.min(g + run, gates));
        g += run;
      }
    }
  }
  return { radials, gates, data, azimuths, widths, firstGate };
}

export function decodeLevel3(bytes) {
  const { firstGate, ...sweep } = parseLevel3(bytes);
  return { ...sweep, firstKm: firstGate * sweep.gateKm };
}
