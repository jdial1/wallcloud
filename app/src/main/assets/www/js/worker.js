// Downloads and decodes radar data away from the interface thread.
import { decodeLevel3 } from './level3.js';
import { decodeStorms } from './storms.js';
import { Level2Volume } from './level2.js';
import { azimuthLookup } from './sweep.js';
import { objectUrl, requestBytes } from './net.js';

const BLOCK = 1 << 20, VOLUMES = 4;
const volumes = new Map(); // key -> promise of Level2Volume
let level2Queue = Promise.resolve();

// Reads a remote file forward in 1 MB blocks. Old blocks are dropped.
class RemoteFile {
  constructor(url, size) {
    this.url = url;
    this.size = size;
    this.blocks = new Map();
  }

  async read(from, to) {
    to = Math.min(to, this.size);
    const first = Math.floor(from / BLOCK), last = Math.floor((to - 1) / BLOCK);
    for (const i of this.blocks.keys()) if (i < first) this.blocks.delete(i);
    const out = new Uint8Array(to - from);
    for (let i = first; i <= last; i++) {
      const start = i * BLOCK;
      if (!this.blocks.has(i)) {
        this.blocks.set(i, await requestBytes(this.url, [start, Math.min(start + BLOCK, this.size)]));
      }
      const b = this.blocks.get(i), a = Math.max(from, start), e = Math.min(to, start + BLOCK);
      out.set(b.subarray(a - start, e - start), a - from);
    }
    return out;
  }
}

async function gunzipped(url) {
  const zipped = await requestBytes(url);
  const stream = new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return { size: bytes.length, read: async (from, to) => bytes.subarray(from, to) };
}

function volume({ key, size, site }) {
  let v = volumes.get(key);
  if (v) {
    volumes.delete(key);
  } else {
    v = (async () => {
      const url = objectUrl('L2', key);
      const vol = new Level2Volume(key.endsWith('.gz') ? await gunzipped(url) : new RemoteFile(url, size), site);
      await vol.open();
      return vol;
    })();
    v.catch(() => volumes.delete(key));
  }
  volumes.set(key, v);
  if (volumes.size > VOLUMES) volumes.delete(volumes.keys().next().value);
  return v;
}

async function loadLevel2(job) {
  const vol = await volume(job);
  const tilts = await vol.tilts();
  const tilt = tilts.reduce((a, b) => Math.abs(b - job.tilt) < Math.abs(a - job.tilt) ? b : a);
  return { sweep: await vol.sweep(job.moment, tilt), tilts, tilt };
}

const loaders = {
  L3: async job => ({ sweep: decodeLevel3(await requestBytes(objectUrl('L3', job.key))) }),
  NST: async job => decodeStorms(await requestBytes(objectUrl('L3', job.key))),
  // A volume reader keeps its position, so Level 2 jobs run one at a time.
  L2: job => {
    const result = level2Queue.then(() => loadLevel2(job));
    level2Queue = result.catch(() => {});
    return result;
  },
};

self.onmessage = async ({ data: { id, job } }) => {
  try {
    const result = await loaders[job.group](job);
    const s = result.sweep;
    if (s) s.lookup = azimuthLookup(s);
    self.postMessage({ id, result }, s ? [s.data.buffer, s.lookup.buffer, s.values.buffer] : []);
  } catch (e) {
    self.postMessage({ id, error: e.message });
  }
};
