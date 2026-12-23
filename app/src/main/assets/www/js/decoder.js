// The decoder worker and the cache of decoded frames.
import { PRODUCTS } from './products.js';
import { parsePalette, buildLookup } from './palette.js';

const CACHE = 60;

export const palettes = Object.fromEntries(await Promise.all([...new Set(PRODUCTS.map(p => p.palette))]
  .map(async n => [n, parsePalette(await (await fetch(`palettes/${n}.pal`)).text())])));

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const waiting = new Map();
let nextId = 0;
worker.onmessage = ({ data: { id, result, error } }) => {
  const w = waiting.get(id);
  waiting.delete(id);
  if (error) w.reject(new Error(error)); else w.resolve(result);
};
worker.onerror = e => { throw new Error(`Decoder: ${e.message}`); };

const decode = job => new Promise((resolve, reject) => {
  waiting.set(++nextId, { resolve, reject });
  worker.postMessage({ id: nextId, job });
});

const cache = new Map(); // id -> promise
function cached(id, make) {
  let value = cache.get(id);
  if (!value) {
    value = make();
    value.catch(() => cache.delete(id));
    cache.set(id, value);
    if (cache.size > CACHE) cache.delete(cache.keys().next().value);
  }
  return value;
}

export function loadSweep(pane, entry) {
  const { product, tilt, code, shared } = pane;
  if (pane.group === 'L3') {
    return cached(entry.key, async () => {
      const { sweep } = await decode({ group: 'L3', key: entry.key });
      shared.tiltAngles.set(code, sweep.elevation);
      return { product, sweep, colors: buildLookup(palettes[product.palette], product, sweep.values, sweep.rf) };
    });
  }
  const site = shared.site;
  return cached(`${entry.key}|${product.l2}|${tilt}`, async () => {
    const { sweep, tilts } = await decode({ group: 'L2', key: entry.key, size: entry.size, moment: product.l2, tilt, site });
    if (shared.site === site) shared.tilts = tilts;
    if (!sweep) throw new Error(`This volume has no ${product.name.toLowerCase()} at this tilt`);
    return { product, sweep, colors: buildLookup(palettes[product.palette], product, sweep.values, sweep.rf) };
  });
}

export const loadStorms = entry => cached(entry.key, () => decode({ group: 'NST', key: entry.key }));
