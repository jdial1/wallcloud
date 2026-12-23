import * as maplibregl from '../vendor/maplibre-gl.mjs';
import { RadarLayer } from './radar-layer.js';
import { alertsToGeoJson } from './alerts.js';
import { stormsToGeoJson } from './storms.js';
import { proxiedPlacefile } from './net.js';

const TILES = 'https://tiles.openfreemap.org/planet';
const FONT = ['Roboto', 'sans-serif'], FONT_BOLD = ['Roboto Bold', 'sans-serif'];
const EMPTY = { type: 'FeatureCollection', features: [] };
const halo = { 'text-halo-color': '#0b1015', 'text-halo-width': 1.6 };
const roads = (id, classes, minzoom, color, width) => ({
  id, type: 'line', source: 'base', 'source-layer': 'transportation', minzoom,
  filter: ['in', ['get', 'class'], ['literal', classes]],
  paint: { 'line-color': color, 'line-opacity': 0.65, 'line-width': ['interpolate', ['linear'], ['zoom'], ...width] },
});
const places = (id, classes, minzoom, maxzoom, size, color) => ({
  id, type: 'symbol', source: 'base', 'source-layer': 'place', minzoom, maxzoom,
  filter: ['in', ['get', 'class'], ['literal', classes]],
  layout: { 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']], 'text-font': FONT, 'text-size': size,
    'symbol-sort-key': ['get', 'rank'], 'text-padding': 6, 'text-max-width': 7 },
  paint: { 'text-color': color, ...halo },
});

const kind = name => ['==', ['get', 'kind'], name];
const inZoom = name => ['all', kind(name), ['>=', ['zoom'], ['get', 'minzoom']]];
const symbolBase = { 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'text-allow-overlap': true, 'text-ignore-placement': true };
const placefileLayers = [
  { id: 'pf-polygon', type: 'fill', source: 'placefiles', filter: inZoom('polygon'), paint: { 'fill-color': ['get', 'color'] } },
  { id: 'pf-line', type: 'line', source: 'placefiles', filter: inZoom('line'), layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] } },
  { id: 'pf-icon', type: 'symbol', source: 'placefiles', filter: inZoom('icon'),
    layout: { ...symbolBase, 'icon-image': ['get', 'icon'], 'icon-rotate': ['get', 'angle'], 'icon-offset': ['get', 'offset'] } },
  { id: 'pf-text', type: 'symbol', source: 'placefiles', filter: inZoom('text'),
    layout: { ...symbolBase, 'text-field': ['get', 'text'], 'text-font': FONT, 'text-size': ['get', 'size'], 'text-offset': ['get', 'offset'], 'text-max-width': 40 },
    paint: { 'text-color': ['get', 'color'], ...halo } },
];
const stormLayers = [
  { id: 'storm-past', type: 'line', source: 'storms', filter: kind('past'), paint: { 'line-color': '#ffffff', 'line-opacity': 0.55, 'line-width': 1.4 } },
  { id: 'storm-forecast-case', type: 'line', source: 'storms', filter: kind('forecast'), paint: { 'line-color': '#000', 'line-width': 4 } },
  { id: 'storm-forecast', type: 'line', source: 'storms', filter: kind('forecast'), paint: { 'line-color': '#ffffff', 'line-width': 2 } },
  { id: 'storm-step', type: 'circle', source: 'storms', filter: kind('step'), paint: { 'circle-radius': 3, 'circle-color': '#ffffff', 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } },
  { id: 'storm-cell', type: 'circle', source: 'storms', filter: kind('cell'), paint: { 'circle-radius': 5, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } },
  { id: 'storm-label', type: 'symbol', source: 'storms', minzoom: 6.5, filter: kind('cell'),
    layout: { 'text-field': ['get', 'id'], 'text-font': FONT_BOLD, 'text-size': 12, 'text-offset': [0, -0.9], 'text-anchor': 'bottom' },
    paint: { 'text-color': '#ffffff', ...halo } },
];

const style = sites => ({
  version: 8,
  sources: {
    base: { type: 'vector', url: TILES },
    counties: { type: 'geojson', data: new URL('data/counties.json', location).href },
    states: { type: 'geojson', data: new URL('data/states.json', location).href, attribution: 'U.S. Census Bureau' },
    alerts: { type: 'geojson', data: EMPTY },
    storms: { type: 'geojson', data: EMPTY },
    placefiles: { type: 'geojson', data: EMPTY },
    sites: {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: sites.map(s => ({
        type: 'Feature', properties: { id: s.id, tdwr: s.type === 'tdwr' }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) },
    },
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#10161c' } },
    { id: 'water', type: 'fill', source: 'base', 'source-layer': 'water', paint: { 'fill-color': '#0a2233' } },
    { id: 'counties', type: 'line', source: 'counties', minzoom: 5, paint: { 'line-color': '#7c8b97', 'line-opacity': 0.45, 'line-width': 0.8 } },
    roads('roads-local', ['secondary', 'tertiary'], 9.5, '#75818b', [9, 0.4, 14, 1.6]),
    roads('roads-minor', ['minor', 'service'], 12.5, '#5f6b75', [12, 0.4, 16, 2]),
    roads('roads-main', ['trunk', 'primary'], 7.5, '#a3957c', [7, 0.5, 14, 2.4]),
    roads('roads-motorway', ['motorway'], 5, '#cbb07a', [5, 0.6, 14, 3.2]),
    { id: 'states', type: 'line', source: 'states', paint: { 'line-color': '#c9d2d8', 'line-opacity': 0.8, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.7, 9, 1.8] } },
    { id: 'alert-fill', type: 'fill', source: 'alerts', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.06 } },
    { id: 'alert-case', type: 'line', source: 'alerts', layout: { 'line-join': 'round' }, paint: { 'line-color': '#000', 'line-width': 5 } },
    { id: 'alert-line', type: 'line', source: 'alerts', layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 2.4 } },
    ...placefileLayers,
    ...stormLayers,
    places('towns', ['town'], 8, 24, 12, '#c6ced3'),
    places('villages', ['village', 'hamlet', 'suburb'], 10.5, 24, 11, '#a9b3ba'),
    places('cities', ['city'], 4, 24, ['interpolate', ['linear'], ['zoom'], 4, 11, 10, 16], '#f1f3ef'),
    ...[['sites', false, 0], ['sites-tdwr', true, 7]].flatMap(([id, tdwr, minzoom]) => [
      { id, type: 'circle', source: 'sites', minzoom, filter: ['==', ['get', 'tdwr'], tdwr],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2.5, 7, 5], 'circle-color': '#0b1015', 'circle-stroke-color': tdwr ? '#9aa7b0' : '#f3ead6', 'circle-stroke-width': 1.6 } },
      { id: `${id}-label`, type: 'symbol', source: 'sites', minzoom: Math.max(minzoom, 5.5), filter: ['==', ['get', 'tdwr'], tdwr],
        layout: { 'text-field': ['get', 'id'], 'text-font': FONT_BOLD, 'text-size': 11, 'text-offset': [0, 0.9], 'text-anchor': 'top' },
        paint: { 'text-color': '#f3ead6', ...halo } },
    ]),
  ],
});

const TAP = 14; // finger tolerance in pixels

export async function createMap(container, sites, view, attribution, handlers) {
  const map = new maplibregl.Map({
    container, style: style(sites), center: view.center, zoom: view.zoom, minZoom: 2.5, maxZoom: 16,
    dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false,
  });
  map.touchZoomRotate.disableRotation();
  if (attribution) map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
  const radar = new RadarLayer();
  await new Promise(done => map.once('style.load', done));
  map.addLayer(radar, 'counties');

  const marker = className => {
    const element = document.createElement('div');
    element.className = className;
    return new maplibregl.Marker({ element });
  };
  const cross = marker('cross'), pin = marker('pin');

  map.on('click', e => {
    const { x, y } = e.point;
    const box = [[x - TAP, y - TAP], [x + TAP, y + TAP]];
    const site = map.queryRenderedFeatures(box, { layers: ['sites', 'sites-tdwr'] })[0];
    if (site) handlers.site(site.properties.id, e.lngLat);
    else handlers.probe(e.lngLat);
  });
  map.on('move', () => handlers.move(map));
  map.on('moveend', () => handlers.settle({ center: map.getCenter().toArray(), zoom: map.getZoom() }));

  let pictures = 0;
  const setVisible = (ids, on) => ids.forEach(l => map.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none'));
  const at = (lngLat, layers, tolerance) => {
    const { x, y } = map.project(lngLat);
    return map.queryRenderedFeatures([[x - tolerance, y - tolerance], [x + tolerance, y + tolerance]], { layers }).map(f => f.properties);
  };

  return {
    map, radar,
    setAlerts: alerts => map.getSource('alerts').setData(alertsToGeoJson(alerts)),
    showAlerts: on => setVisible(['alert-fill', 'alert-case', 'alert-line'], on),
    alertIdsAt: lngLat => at(lngLat, ['alert-fill'], 0).map(p => p.id),
    setStorms: storms => map.getSource('storms').setData(stormsToGeoJson(storms)),
    stormIdsAt: lngLat => [...new Set(at(lngLat, ['storm-cell'], TAP).map(p => p.id))],
    setPlacefiles({ features, images, icons }) {
      for (const [id, image] of icons) if (!map.hasImage(id)) map.addImage(id, image);
      for (; pictures > 0; pictures--) {
        map.removeLayer(`pf-image-${pictures}`);
        map.removeSource(`pf-image-${pictures}`);
      }
      for (const { src, corners } of images) {
        const id = `pf-image-${++pictures}`;
        map.addSource(id, { type: 'image', url: proxiedPlacefile(src), coordinates: corners });
        map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } }, 'pf-polygon');
      }
      map.getSource('placefiles').setData({ type: 'FeatureCollection', features });
    },
    placefileTextAt: lngLat => [...new Set(at(lngLat, placefileLayers.map(l => l.id), TAP).map(p => p.hover).filter(Boolean))],
    setCross: lngLat => lngLat ? cross.setLngLat(lngLat).addTo(map) : cross.remove(),
    setPin: lngLat => pin.setLngLat(lngLat).addTo(map),
  };
}
