// bzip2 decoder. LDM records and Level 3 symbology blocks use this format.
const RUN_A = 0, RUN_B = 1, GROUP = 50;

export function bunzip2(src, start = 0) {
  let pos = start, buf = 0, have = 0;

  const bits = n => {
    while (have < n) {
      if (pos >= src.length) throw new Error('bzip2: unexpected end of data');
      buf = ((buf << 8) | src[pos++]) >>> 0;
      have += 8;
      if (have > 24) break;
    }
    if (have < n) throw new Error('bzip2: bit request is too large');
    have -= n;
    return (buf >>> have) & ((1 << n) - 1);
  };

  if (src[pos] !== 0x42 || src[pos + 1] !== 0x5a || src[pos + 2] !== 0x68) {
    throw new Error('bzip2: bad signature');
  }
  const level = src[pos + 3] - 0x30;
  if (level < 1 || level > 9) throw new Error('bzip2: bad block size');
  pos += 4;

  const maxBlock = level * 100000;
  const tt = new Uint32Array(maxBlock);
  let out = new Uint8Array(1 << 20), outLen = 0;

  for (;;) {
    const magicHi = bits(24 - 8) * 256 + bits(8);
    const magicLo = bits(16) * 256 + bits(8);
    bits(16); bits(16); // block or stream CRC
    if (magicHi === 0x177245 && magicLo === 0x385090) break;
    if (magicHi !== 0x314159 || magicLo !== 0x265359) throw new Error('bzip2: bad block header');

    if (bits(1)) throw new Error('bzip2: randomized blocks are not supported');
    const origin = bits(12) * 4096 + bits(12);

    const used = bits(16), symbols = [];
    for (let i = 0; i < 16; i++) {
      if (!(used & (0x8000 >> i))) continue;
      const row = bits(16);
      for (let j = 0; j < 16; j++) if (row & (0x8000 >> j)) symbols.push(i * 16 + j);
    }
    const alpha = symbols.length + 2;

    const nTables = bits(3), nSelectors = bits(15);
    if (nTables < 2 || nTables > 6 || nSelectors < 1) throw new Error('bzip2: bad table count');
    const order = [0, 1, 2, 3, 4, 5];
    const selectors = new Uint8Array(nSelectors);
    for (let i = 0; i < nSelectors; i++) {
      let j = 0;
      while (bits(1)) if (++j >= nTables) throw new Error('bzip2: bad selector');
      const v = order[j];
      order.splice(j, 1);
      order.unshift(v);
      selectors[i] = v;
    }

    const tables = [];
    for (let t = 0; t < nTables; t++) {
      const lengths = new Uint8Array(alpha);
      let len = bits(5);
      for (let i = 0; i < alpha; i++) {
        for (;;) {
          if (len < 1 || len > 20) throw new Error('bzip2: bad code length');
          if (!bits(1)) break;
          len += bits(1) ? -1 : 1;
        }
        lengths[i] = len;
      }
      tables.push(makeTable(lengths, alpha));
    }

    // Huffman, run length and move-to-front stages.
    const mtf = Uint8Array.from(symbols);
    const counts = new Uint32Array(256);
    const end = alpha - 1;
    let n = 0, group = 0, left = 0, table = null, run = 0, runBit = 1;

    for (;;) {
      if (left === 0) {
        if (group >= nSelectors) throw new Error('bzip2: selectors are exhausted');
        table = tables[selectors[group++]];
        left = GROUP;
      }
      left--;

      let len = table.min, code = bits(len);
      while (code > table.limit[len]) {
        if (++len > table.max) throw new Error('bzip2: bad Huffman code');
        code = (code << 1) | bits(1);
      }
      const sym = table.perm[code - table.base[len]];

      if (sym === RUN_A || sym === RUN_B) {
        run += runBit << sym;
        runBit <<= 1;
        continue;
      }
      if (run) {
        if (n + run > maxBlock) throw new Error('bzip2: block overflow');
        const b = mtf[0];
        counts[b] += run;
        tt.fill(b, n, n + run);
        n += run;
        run = 0;
        runBit = 1;
      }
      if (sym === end) break;
      if (n >= maxBlock) throw new Error('bzip2: block overflow');
      const at = sym - 1, b = mtf[at];
      mtf.copyWithin(1, 0, at);
      mtf[0] = b;
      counts[b]++;
      tt[n++] = b;
    }
    if (origin >= n) throw new Error('bzip2: bad origin pointer');

    // Inverse Burrows-Wheeler transform.
    let sum = 0;
    for (let i = 0; i < 256; i++) { const c = counts[i]; counts[i] = sum; sum += c; }
    for (let i = 0; i < n; i++) tt[counts[tt[i] & 0xff]++] |= i << 8;

    // Final run length stage: 4 equal bytes, then a repeat count.
    let p = tt[origin] >>> 8, same = 0, last = -1;
    for (let i = 0; i < n; i++) {
      const e = tt[p], b = e & 0xff;
      p = e >>> 8;
      if (outLen + 256 > out.length) {
        const bigger = new Uint8Array(out.length * 2);
        bigger.set(out);
        out = bigger;
      }
      if (same === 4) {
        out.fill(last, outLen, outLen + b);
        outLen += b;
        same = 0;
        last = -1;
      } else {
        same = b === last ? same + 1 : 1;
        last = b;
        out[outLen++] = b;
      }
    }
  }
  return out.subarray(0, outLen);
}

function makeTable(lengths, alpha) {
  let min = 32, max = 0;
  for (const l of lengths) { if (l < min) min = l; if (l > max) max = l; }
  const perm = new Uint16Array(alpha), limit = new Int32Array(22).fill(-1), base = new Int32Array(22);
  let at = 0, code = 0;
  for (let len = min; len <= max; len++) {
    const first = at;
    for (let i = 0; i < alpha; i++) if (lengths[i] === len) perm[at++] = i;
    base[len] = code - first;
    code += at - first;
    limit[len] = code - 1;
    code <<= 1;
  }
  return { min, max, perm, limit, base };
}
