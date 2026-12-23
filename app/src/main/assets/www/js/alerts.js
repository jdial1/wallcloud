// Event names, map colors and rank. Rank 0 is the most urgent.
const EVENTS = [
  ['Tornado Warning', '#ff2a2a'], ['Extreme Wind Warning', '#ff7a00'], ['Severe Thunderstorm Warning', '#ffd800'],
  ['Flash Flood Warning', '#19e03c'], ['Snow Squall Warning', '#d08cff'], ['Dust Storm Warning', '#e0a66a'],
  ['Special Marine Warning', '#ff9d3c'], ['Flood Warning', '#1fa45a'], ['Flood Advisory', '#28c7a0'],
  ['Marine Weather Statement', '#c9a37a'], ['Special Weather Statement', '#6fb7ff'],
];
export const EVENT_NAMES = EVENTS.map(e => e[0]);
const INFO = new Map(EVENTS.map(([name, color], rank) => [name, { color, rank }]));

export const SOUND_RANK = 4; // Tornado, wind, thunderstorm, flash flood and snow squall warnings
export const isUrgent = alert => alert.rank <= 1;

// Each update of a warning has a new id. Its VTEC event number stays the same.
function eventKey(p) {
  const vtec = p.parameters.VTEC?.[0];
  return vtec ? vtec.split('.').slice(2, 6).join('.') : p.id;
}

export const byUrgency = (a, b) => a.rank - b.rank || a.ends - b.ends;
export const parseAlerts = features => features.filter(f => f.geometry).map(parseAlert).sort(byUrgency);

const OTHER = { color: '#9aa7b0', rank: 99 }; // events that the map does not show

export function parseAlert(f) {
  const p = f.properties, q = p.parameters, first = k => q[k]?.[0];
  const { color, rank } = INFO.get(p.event) ?? OTHER;
  const emergency = first('tornadoDamageThreat') === 'CATASTROPHIC' ? 'Tornado Emergency'
    : first('flashFloodDamageThreat') === 'CATASTROPHIC' ? 'Flash Flood Emergency' : null;
  const wind = first('maxWindGust'), hail = first('maxHailSize');
  const tags = [
    first('tornadoDetection') && `Tornado: ${first('tornadoDetection').toLowerCase()}`,
    first('tornadoDamageThreat') && `Tornado threat: ${first('tornadoDamageThreat').toLowerCase()}`,
    first('thunderstormDamageThreat') && `Damage threat: ${first('thunderstormDamageThreat').toLowerCase()}`,
    wind && !/^0 /.test(wind) && `Wind: ${wind.toLowerCase()}`,
    hail && !/^0(\.00)?( |$)/.test(hail) && `Hail: ${/in/i.test(hail) ? hail.toLowerCase() : `${hail} in`}`,
    first('flashFloodDetection') && `Flash flood: ${first('flashFloodDetection').toLowerCase()}`,
  ].filter(Boolean);
  return {
    id: p.id, key: eventKey(p), title: emergency ?? p.event, color, rank: emergency ? -1 : rank, tags, area: p.areaDesc,
    ends: Date.parse(p.ends ?? p.expires),
    text: [p.description, p.instruction].filter(Boolean).join('\n\n'),
    geometry: f.geometry,
  };
}

export const isActive = (alert, now) => alert.ends > now;

export function alertsToGeoJson(alerts) {
  // MapLibre draws later features on top, so the most urgent alert goes last.
  return {
    type: 'FeatureCollection',
    features: [...alerts].reverse().map(a => ({ type: 'Feature', properties: { id: a.id, color: a.color }, geometry: a.geometry })),
  };
}

export function alertBounds(geometry) {
  const points = geometry.coordinates.flat(geometry.type === 'MultiPolygon' ? 2 : 1);
  const lon = points.map(p => p[0]), lat = points.map(p => p[1]);
  return [[Math.min(...lon), Math.min(...lat)], [Math.max(...lon), Math.max(...lat)]];
}
