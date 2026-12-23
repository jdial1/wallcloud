// Alert tones. The app makes them, so it needs no audio files.
import { rangeAndAzimuth } from './sweep.js';

const RADAR_KM = 230, HOME_KM = 40, LOUD = 0.35;
const TORNADO = [[960, 0.28], [720, 0.28]], OTHER = [[660, 0.16], [880, 0.3]];
let audio = null;

export function playTone(urgent) {
  audio ??= new AudioContext();
  audio.resume();
  const notes = urgent ? Array(6).fill(TORNADO).flat() : [...OTHER, [0, 0.25], ...OTHER];
  let t = audio.currentTime + 0.05;
  for (const [frequency, seconds] of notes) {
    if (frequency) {
      const tone = audio.createOscillator(), gain = audio.createGain();
      tone.type = urgent ? 'square' : 'triangle';
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(urgent ? LOUD * 0.6 : LOUD, t + 0.015);
      gain.gain.setValueAtTime(urgent ? LOUD * 0.6 : LOUD, t + seconds - 0.03);
      gain.gain.linearRampToValueAtTime(0, t + seconds);
      tone.connect(gain).connect(audio.destination);
      tone.start(t);
      tone.stop(t + seconds);
    }
    t += seconds;
  }
}

function inside(ring, lon, lat) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, y1] = ring[i], [x2, y2] = ring[j];
    if ((y1 > lat) !== (y2 > lat) && lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1) hit = !hit;
  }
  return hit;
}

// Distance from a point to a polygon. 0 means inside.
export function distanceKm(geometry, lon, lat) {
  const polygons = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];
  const squeeze = Math.cos(lat * Math.PI / 180);
  let best = Infinity;
  for (const [ring] of polygons) {
    if (inside(ring, lon, lat)) return 0;
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
      const dx = (bx - ax) * squeeze, dy = by - ay, px = (lon - ax) * squeeze, py = lat - ay;
      const f = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, rangeAndAzimuth(lat, lon, ay + (by - ay) * f, ax + (bx - ax) * f).km);
    }
  }
  return best;
}

// mode: 'home' uses the phone position, 'radar' uses the radar position.
export const inArea = (alert, mode, position) =>
  distanceKm(alert.geometry, position[0], position[1]) <= (mode === 'home' ? HOME_KM : RADAR_KM);
