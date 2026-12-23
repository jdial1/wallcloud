// Level 3 codes are listed from the lowest tilt to the highest.
export const PRODUCTS = [
  { id: 'REF', name: 'Reflectivity', palette: 'DR', unit: 'dBZ', digits: 1, ticks: [0, 10, 20, 30, 40, 50, 60, 70],
    l2: 'REF', l3: ['N0B', 'NAB', 'N1B', 'NBB', 'N2B', 'N3B'], tdwr: ['TZ0', 'TZ1', 'TZ2'] },
  { id: 'VEL', name: 'Velocity', palette: 'DV', unit: 'kt', digits: 0, ticks: [-60, -40, -20, 0, 20, 40, 60],
    l2: 'VEL', l3: ['N0G', 'NAG', 'N1G', 'NBU', 'N2U', 'N3U'], tdwr: ['TV0', 'TV1', 'TV2'] },
  { id: 'SRM', name: 'Storm relative velocity', palette: 'SRV', unit: 'kt', digits: 0, ticks: [-60, -30, 0, 30, 60],
    l3: ['N0S', 'N1S', 'N2S', 'N3S'] },
  { id: 'CC', name: 'Correlation coefficient', palette: 'CC', unit: '', digits: 2, factor: 100,
    ticks: [0.2, 0.45, 0.6, 0.75, 0.85, 0.95, 1.05], l2: 'RHO', l3: ['N0C', 'NAC', 'N1C', 'NBC', 'N2C', 'N3C'] },
  { id: 'ZDR', name: 'Differential reflectivity', palette: 'ZDR', unit: 'dB', digits: 1, ticks: [-6, -3, 0, 3, 6],
    l2: 'ZDR', l3: ['N0X', 'NAX', 'N1X', 'NBX', 'N2X', 'N3X'] },
  { id: 'KDP', name: 'Specific differential phase', palette: 'KDP', unit: '°/km', digits: 1, ticks: [-2, 0, 1, 2, 3, 5, 7],
    l3: ['N0K', 'NAK', 'N1K', 'NBK', 'N2K', 'N3K'] },
  { id: 'PHI', name: 'Differential phase', palette: 'KDP2', unit: '°', digits: 0, ticks: [0, 30, 60, 90, 120, 180], l2: 'PHI' },
  { id: 'SW', name: 'Spectrum width', palette: 'SW', unit: 'kt', digits: 0, ticks: [0, 4, 8, 12, 16, 20], l2: 'SW ', l3: ['NSW'] },
  { id: 'HC', name: 'Precipitation type', palette: 'HC', classes: true, l3: ['N0H', 'NAH', 'N1H', 'NBH', 'N2H', 'N3H'] },
  { id: 'VIL', name: 'Vertically integrated liquid', palette: 'VIL', unit: 'kg/m²', digits: 1, min: 0.1,
    ticks: [0.1, 15, 30, 45, 60, 75], l3: ['DVL'], tdwr: ['DVL'] },
  { id: 'ET', name: 'Echo tops', palette: 'ET', unit: 'kft', digits: 0, min: 1, ticks: [5, 20, 35, 50, 65, 75],
    l3: ['EET'], tdwr: ['EET'] },
  { id: 'R1', name: 'Rain, 1 hour', palette: 'STP', unit: 'in', digits: 2, min: 0.01, ticks: [0.01, 1, 2, 3, 4, 6, 8], l3: ['DAA'] },
  { id: 'R3', name: 'Rain, 3 hours', palette: 'STP', unit: 'in', digits: 2, min: 0.01, ticks: [0.01, 1, 2, 3, 4, 6, 8], l3: ['DU3'] },
  { id: 'RT', name: 'Rain, storm total', palette: 'STP', unit: 'in', digits: 2, min: 0.01, ticks: [0.01, 1, 2, 3, 4, 6, 8], l3: ['DTA'] },
];

export const PRECIPITATION = {
  10: ['BI', 'Biological'], 20: ['GC', 'Ground clutter'], 30: ['IC', 'Ice crystals'], 40: ['DS', 'Dry snow'],
  50: ['WS', 'Wet snow'], 60: ['RA', 'Light or moderate rain'], 70: ['HR', 'Heavy rain'], 80: ['BD', 'Big drops'],
  90: ['GR', 'Graupel'], 100: ['HA', 'Hail'], 110: ['LH', 'Large hail'], 120: ['GH', 'Giant hail'], 140: ['UK', 'Unknown'],
};

export const isTdwr = site => site.type === 'tdwr';

// The codes that a site can show for a product. Level 2 has no TDWR data.
export function level3Codes(product, site, available) {
  const codes = (isTdwr(site) ? product.tdwr : product.l3) ?? [];
  return codes.filter(c => available.has(c));
}

export const hasLevel2 = (product, site) => !!product.l2 && !isTdwr(site);
