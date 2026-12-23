// Reads the GRLevelX color table format that Supercell Wx uses.
export function parsePalette(text) {
  const stops = new Map();
  let rf = [0, 0, 0, 0];
  for (const line of text.split('\n')) {
    const t = [];
    for (const word of line.trim().split(/\s+/)) {
      if (word.includes(';')) break;
      t.push(word);
    }
    if (t.length < 2) continue;
    const color = (at, alpha) => [+t[at], +t[at + 1], +t[at + 2], alpha ? +t[at + 3] : 255];
    switch (t[0].toLowerCase()) {
      case 'rf:': rf = color(1, false); break;
      case 'color:': stops.set(+t[1], [color(2), t.length >= 8 ? color(5) : null]); break;
      case 'solidcolor:': stops.set(+t[1], [color(2), color(2)]); break;
      case 'units:': case 'scale:': break;
      default: if (!line.trim().startsWith('#')) throw new Error(`Palette: unknown line "${line.trim()}"`);
    }
  }
  if (!stops.size) throw new Error('Palette: no colors');
  return { rf, stops: [...stops].sort((a, b) => a[0] - b[0]).map(([key, [from, to]]) => ({ key, from, to })) };
}

export function colorAt(palette, x) {
  const s = palette.stops;
  if (x < s[0].key) return s[0].from;
  for (let i = 1; i < s.length; i++) {
    if (x >= s[i].key) continue;
    const a = s[i - 1], end = a.to ?? s[i].from, f = (x - a.key) / (s[i].key - a.key);
    return a.from.map((c, k) => Math.round(c + (end[k] - c) * f));
  }
  return s[s.length - 1].from;
}

// One RGBA color for each raw level. The GPU reads this as a 256 x 256 texture.
export function buildLookup(palette, product, values, rf) {
  const out = new Uint8Array(65536 * 4), factor = product.factor ?? 1, min = product.min ?? -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isNaN(v) || v < min) continue;
    out.set(colorAt(palette, v * factor), i * 4);
  }
  if (rf >= 0) out.set(palette.rf, rf * 4);
  return out;
}
