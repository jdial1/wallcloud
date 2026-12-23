// GRLevelX placefiles. This file parses the text and makes map features.
import { requestPlacefile } from './net.js';

const VIEW_NM = 13300;        // width of a phone map at zoom 0, in nautical miles
const ALWAYS = 999;
const BLOCKS = new Set(['line', 'triangles', 'image', 'polygon']);

function stripComment(line) {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ';' && !quoted) return line.slice(0, i).trim();
  }
  return line.trim();
}

// Splits at commas outside quotes. The last field keeps its commas.
function fields(text, count = Infinity) {
  const out = [];
  let quoted = false, from = 0;
  for (let i = 0; i < text.length && out.length < count - 1; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (text[i] === ',' && !quoted) { out.push(text.slice(from, i).trim()); from = i + 1; }
  }
  out.push(text.slice(from).trim());
  return out;
}

const plain = s => (s ?? '').replace(/^"|"$/g, '').replace(/\\n/g, '\n');
const number = s => {
  const n = Number(s);
  if (s === undefined || s === '' || Number.isNaN(n)) throw new Error(`bad number "${s}"`);
  return n;
};
const rgba = list => {
  const [r, g, b, a = 255] = list.map(number);
  return `rgba(${r},${g},${b},${a / 255})`;
};
const same = (a, b) => a[0] === b[0] && a[1] === b[1];

export function parsePlacefile(text, url) {
  const file = { title: url, refreshMs: null, fonts: new Map(), sheets: new Map(), items: [], skipped: 0 };
  let color = 'rgba(255,255,255,1)', threshold = ALWAYS, start = null, end = null;
  let object = null, block = null;

  const add = item => file.items.push({ color, threshold, start, end, ...item });
  // Inside an object, the numbers are pixel offsets from the object position.
  const place = (a, b) => object
    ? { at: object, dx: number(a), dy: -number(b) }
    : { at: [number(b), number(a)], dx: 0, dy: 0 };

  const finish = () => {
    const { kind, points } = block;
    if (block.object) file.skipped++;
    else if (kind === 'line') add({ kind, points: points.map(p => p.at), width: block.width, hover: block.hover });
    else if (kind === 'polygon') {
      const rings = [];
      let ring = [];
      for (const p of points) {
        ring.push(p.at);
        if (ring.length > 3 && same(ring[0], p.at)) { rings.push(ring); ring = []; }
      }
      if (ring.length > 2) rings.push([...ring, ring[0]]);
      if (rings.length) add({ kind, rings, color: points[0].color ?? color });
    } else if (kind === 'triangles') {
      for (let i = 0; i + 2 < points.length; i += 3) {
        const t = points.slice(i, i + 3);
        add({ kind: 'polygon', rings: [[...t.map(p => p.at), t[0].at]], color: t[0].color ?? color });
      }
    } else {
      // A picture needs its four corners. Other texture shapes are not supported.
      const corner = (u, v) => points.find(p => p.u === u && p.v === v)?.at;
      const corners = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
      if (corners.every(Boolean)) add({ kind, corners, src: new URL(block.src, url).href }); else file.skipped++;
    }
    block = null;
  };

  const element = line => {
    const f = fields(line), at = [number(f[1]), number(f[0])];
    if (block.kind === 'image') block.points.push({ at, u: number(f[2]), v: number(f[3] ?? f[2]) });
    else block.points.push({ at, color: f.length >= 5 ? rgba(f.slice(2, 6)) : undefined });
  };

  const statement = (key, rest) => {
    const words = rest.split(/\s+/);
    switch (key) {
      case 'title': file.title = rest; break;
      case 'refresh': file.refreshMs = number(words[0]) * 60000; break;
      case 'refreshseconds': file.refreshMs = number(words[0]) * 1000; break;
      case 'threshold': threshold = number(words[0]); break;
      case 'timerange': {
        [start, end] = words.map(w => Date.parse(/Z$/.test(w) ? w : `${w}Z`));
        if (!(start <= end)) throw new Error('bad time range');
        break;
      }
      case 'color': color = rgba(words.slice(0, 4)); break;
      case 'font': { const f = fields(rest, 4); file.fonts.set(number(f[0]), number(f[1])); break; }
      case 'iconfile': {
        const f = fields(rest, 6);
        file.sheets.set(number(f[0]), { w: number(f[1]), h: number(f[2]), hotX: number(f[3]), hotY: number(f[4]), src: new URL(plain(f[5]), url).href });
        break;
      }
      case 'icon': {
        const f = fields(rest, 6);
        add({ kind: 'icon', ...place(f[0], f[1]), angle: number(f[2]), sheet: number(f[3]), number: number(f[4]), hover: plain(f[5]) });
        break;
      }
      case 'place': { const f = fields(rest, 3); add({ kind: 'text', ...place(f[0], f[1]), text: plain(f[2]), size: 12, hover: '' }); break; }
      case 'text': {
        const f = fields(rest, 5);
        add({ kind: 'text', ...place(f[0], f[1]), size: file.fonts.get(number(f[2])) ?? 12, text: plain(f[3]), hover: plain(f[4]) });
        break;
      }
      case 'object': { const f = fields(rest); object = [number(f[1]), number(f[0])]; break; }
      case 'end': object = null; break;
      default:
        if (!BLOCKS.has(key)) { file.skipped++; break; }
        block = { kind: key, points: [], object: !!object };
        if (key === 'line') { const f = fields(rest, 3); block.width = number(f[0]); block.hover = plain(f[2]); }
        if (key === 'image') block.src = plain(rest);
    }
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = stripComment(raw);
    if (!line) continue;
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    try {
      if (block && m?.[1].toLowerCase() === 'end') finish();
      else if (block) { if (!block.object) element(line); }
      else if (m) statement(m[1].toLowerCase(), m[2].trim());
      else file.skipped++;
    } catch {
      file.skipped++; // the settings page shows this count
    }
  }
  if (!file.items.length && !/^\s*(title|refresh|refreshseconds|threshold|color|iconfile|font)\s*:/im.test(text)) {
    throw new Error('This is not a placefile');
  }
  return file;
}

// ---------- Icons ----------
const sheets = new Map(); // url -> promise of a canvas

function sheetCanvas(src) {
  let c = sheets.get(src);
  if (!c) {
    c = (async () => {
      const bitmap = await createImageBitmap(await (await requestPlacefile(src)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d', { willReadFrequently: true }).drawImage(bitmap, 0, 0);
      return canvas;
    })();
    c.catch(() => sheets.delete(src));
    sheets.set(src, c);
  }
  return c;
}

const iconId = (sheet, n) => `${sheet.src}|${sheet.w}x${sheet.h}|${n}`;

export async function loadPlacefile(url) {
  const file = parsePlacefile(await (await requestPlacefile(url)).text(), url);
  file.icons = new Map();
  for (const item of file.items.filter(i => i.kind === 'icon')) {
    const sheet = file.sheets.get(item.sheet);
    if (!sheet) { file.skipped++; continue; }
    const id = iconId(sheet, item.number);
    if (!file.icons.has(id)) {
      const canvas = await sheetCanvas(sheet.src), columns = Math.floor(canvas.width / sheet.w), n = item.number - 1;
      const x = n % columns * sheet.w, y = Math.floor(n / columns) * sheet.h;
      if (columns < 1 || n < 0 || y + sheet.h > canvas.height) { file.skipped++; continue; }
      file.icons.set(id, canvas.getContext('2d').getImageData(x, y, sheet.w, sheet.h));
    }
    item.icon = id;
  }
  return file;
}

// ---------- Map features ----------
export function placefileFeatures(file, time) {
  const features = [], images = [];
  for (const i of file.items) {
    if (i.start !== null && (time < i.start || time > i.end)) continue;
    const minzoom = i.threshold >= ALWAYS ? 0 : Math.max(0, Math.round(Math.log2(VIEW_NM / i.threshold)));
    const push = (type, coordinates, properties) => features.push({
      type: 'Feature', properties: { kind: i.kind, color: i.color, hover: i.hover ?? '', minzoom, ...properties }, geometry: { type, coordinates },
    });
    if (i.kind === 'line' && i.points.length > 1) push('LineString', i.points, { width: i.width });
    else if (i.kind === 'polygon') push('MultiPolygon', i.rings.map(r => [r]), {});
    else if (i.kind === 'text') push('Point', i.at, { text: i.text, size: i.size, offset: [i.dx / i.size, i.dy / i.size] });
    else if (i.kind === 'image') images.push(i);
    else if (i.kind === 'icon' && i.icon) {
      // MapLibre turns the offset with the icon. The hot spot must turn, the object offset must not.
      const s = file.sheets.get(i.sheet), a = i.angle * Math.PI / 180;
      push('Point', i.at, { icon: i.icon, angle: i.angle, offset: [
        s.w / 2 - s.hotX + i.dx * Math.cos(a) + i.dy * Math.sin(a),
        s.h / 2 - s.hotY - i.dx * Math.sin(a) + i.dy * Math.cos(a)] });
    }
  }
  return { features, images };
}

export const hasTimes = file => file.items.some(i => i.start !== null);
