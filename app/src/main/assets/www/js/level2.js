// NEXRAD Level 2 (Archive II) decoder.
// The volume is read in order, one LDM record at a time. The reader stops as soon as
// the requested tilt is complete, so a low tilt needs only a part of the file.
import { bunzip2 } from './bzip2.js';
import { MS_TO_KT, julianToMs } from './sweep.js';

const CTM = 12, HEADER = 16, FRAME = 2432;
const END_OF_ELEVATION = 2, END_OF_VOLUME = 4;
const UNITS = { VEL: MS_TO_KT, 'SW ': MS_TO_KT };
const TILT_MATCH = 0.25;

// source.size is the file length. source.read(from, to) returns a promise of bytes.
export class Level2Volume {
  constructor(source, site) {
    this.source = source;
    this.site = site;
    this.pos = 0;
    this.cuts = null;     // elevation angles from message 5
    this.sweeps = [];     // { cut, elevation, radials: [], complete }
    this.vcp = 0;
    this.done = false;
    this.records = null;
  }

  async open() {
    const head = await this.source.read(0, 32);
    const magic = String.fromCharCode(...head.subarray(0, 4));
    if (magic !== 'AR2V' && magic !== 'ARCH') throw new Error('Level 2: bad volume header');
    this.pos = 24;
    this.compressed = head[28] === 0x42 && head[29] === 0x5a;
    if (this.compressed) await this.readRecord(); // metadata
    else this.parseMessages(await this.source.read(24, this.source.size), true);
  }

  async readRecord() {
    if (this.pos + 4 > this.source.size) { this.finish(); return; }
    const h = await this.source.read(this.pos, this.pos + 4);
    const size = Math.abs(new DataView(h.buffer, h.byteOffset, 4).getInt32(0));
    const from = this.pos + 4, to = from + size;
    if (size === 0 || to > this.source.size) { this.finish(); return; }
    this.parseMessages(bunzip2(await this.source.read(from, to)), false);
    this.pos = to;
  }

  finish() {
    this.done = true;
  }

  parseMessages(b, wholeFile) {
    const v = new DataView(b.buffer, b.byteOffset, b.length);
    let p = 0;
    while (p + CTM + HEADER <= b.length) {
      const m = p + CTM, halfwords = v.getUint16(m), type = b[m + 3];
      if (type === 31) {
        this.parseRadial31(b, v, m + HEADER);
        p = m + halfwords * 2;
      } else {
        if (type === 5 && halfwords > 0) this.parsePattern(v, m + HEADER);
        if (type === 1 && halfwords > 0) this.parseRadial1(b, v, m + HEADER);
        p += FRAME;
      }
    }
    if (wholeFile) this.finish();
  }

  parsePattern(v, p) {
    this.vcp = v.getUint16(p + 4);
    const count = v.getUint16(p + 6), cuts = [];
    if (count < 1 || count > 32) throw new Error('Level 2: bad elevation cut count');
    for (let i = 0; i < count; i++) cuts.push(v.getUint16(p + 22 + i * 46) * 180 / 32768);
    this.cuts = cuts;
  }

  addRadial(cut, status, radial) {
    let sweep = this.sweeps[this.sweeps.length - 1];
    if (!sweep || sweep.cut !== cut) {
      if (sweep) sweep.complete = true;
      sweep = { cut, elevation: this.cuts?.[cut - 1] ?? radial.elevation, radials: [], complete: false };
      this.sweeps.push(sweep);
    }
    sweep.radials.push(radial);
    if (status === END_OF_ELEVATION || status === END_OF_VOLUME) sweep.complete = true;
    if (status === END_OF_VOLUME) this.finish();
  }

  parseRadial31(b, v, p) {
    const radial = {
      time: julianToMs(v.getUint16(p + 8), v.getUint32(p + 4)),
      azimuth: v.getFloat32(p + 12),
      width: b[p + 20] === 1 ? 0.5 : 1,
      elevation: v.getFloat32(p + 24),
      moments: {},
    };
    const blocks = v.getUint16(p + 30);
    for (let i = 0; i < blocks; i++) {
      const at = p + v.getUint32(p + 32 + i * 4);
      const kind = String.fromCharCode(b[at]), name = String.fromCharCode(b[at + 1], b[at + 2], b[at + 3]);
      if (kind === 'R' && name === 'VOL') {
        radial.lat = v.getFloat32(at + 8);
        radial.lon = v.getFloat32(at + 12);
        radial.altM = v.getInt16(at + 16) + v.getUint16(at + 18);
      } else if (kind === 'D') {
        const gates = v.getUint16(at + 8), wide = b[at + 19] === 16, d = new Uint16Array(gates);
        for (let g = 0; g < gates; g++) d[g] = wide ? v.getUint16(at + 28 + g * 2) : b[at + 28 + g];
        radial.moments[name] = {
          gates, data: d, wide,
          firstKm: v.getInt16(at + 10) / 1000,
          gateKm: v.getUint16(at + 12) / 1000,
          scale: v.getFloat32(at + 20),
          offset: v.getFloat32(at + 24),
        };
      }
    }
    this.addRadial(b[p + 22], b[p + 21], radial);
  }

  // Message 1 is the format from before 2008.
  parseRadial1(b, v, p) {
    const angle = o => v.getUint16(p + o) * 180 / 32768;
    const radial = {
      time: julianToMs(v.getUint16(p + 4), v.getUint32(p)),
      azimuth: angle(8), width: 1, elevation: angle(14), moments: {},
      lat: this.site.lat, lon: this.site.lon, altM: this.site.elevation * 0.3048,
    };
    const moment = (name, pointer, gates, firstM, gateM, scale, offset) => {
      if (!pointer || !gates) return;
      radial.moments[name] = {
        gates, data: Uint16Array.from(b.subarray(p + pointer, p + pointer + gates)), wide: false,
        firstKm: firstM / 1000, gateKm: gateM / 1000, scale, offset,
      };
    };
    const dopplerFirst = v.getInt16(p + 20), dopplerSize = v.getUint16(p + 24), dopplerGates = v.getUint16(p + 28);
    moment('REF', v.getUint16(p + 36), v.getUint16(p + 26), v.getInt16(p + 18), v.getUint16(p + 22), 2, 66);
    moment('VEL', v.getUint16(p + 38), dopplerGates, dopplerFirst, dopplerSize, v.getUint16(p + 42) === 4 ? 1 : 2, 129);
    moment('SW ', v.getUint16(p + 40), dopplerGates, dopplerFirst, dopplerSize, 2, 129);
    this.addRadial(v.getUint16(p + 16), v.getUint16(p + 12), radial);
  }

  // The tilts come from the coverage pattern. A volume without one must be read fully.
  async tilts() {
    if (!this.cuts) while (!this.done) await this.readRecord();
    const angles = (this.cuts ?? this.sweeps.map(s => s.elevation)).map(a => Math.round(a * 10) / 10);
    return [...new Set(angles)].sort((a, b) => a - b);
  }

  find(moment, tilt) {
    return this.sweeps.find(s => s.complete && Math.abs(s.elevation - tilt) < TILT_MATCH
      && s.radials.some(r => r.moments[moment]));
  }

  // Returns null if this volume does not have the moment at this tilt.
  async sweep(moment, tilt) {
    let found = this.find(moment, tilt);
    while (!found && !this.done) {
      await this.readRecord();
      found = this.find(moment, tilt);
    }
    return found ? this.grid(found, moment) : null;
  }

  grid(sweep, moment) {
    const list = sweep.radials.filter(r => r.moments[moment]);
    const first = list[0].moments[moment], n = list.length;
    const gates = Math.max(...list.map(r => r.moments[moment].gates));
    const data = new Uint16Array(n * gates);
    const azimuths = new Float32Array(n), widths = new Float32Array(n);
    let elevation = 0;
    list.forEach((r, i) => {
      data.set(r.moments[moment].data, i * gates);
      azimuths[i] = r.azimuth - r.width / 2;
      widths[i] = r.width;
      elevation += r.elevation / n;
    });
    if (!first.scale) throw new Error('Level 2: scale is zero');
    const unit = UNITS[moment] ?? 1;
    const values = new Float32Array(first.wide ? 65536 : 256).fill(NaN);
    for (let i = 2; i < values.length; i++) values[i] = (i - first.offset) / first.scale * unit;
    return {
      radials: n, gates, data, azimuths, widths, values, rf: 1,
      firstKm: first.firstKm - first.gateKm / 2, gateKm: first.gateKm,
      elevation, lat: list[0].lat, lon: list[0].lon, altM: list[0].altM,
      time: list[0].time, vcp: this.vcp,
    };
  }
}
