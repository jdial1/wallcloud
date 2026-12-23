// One map pane. It owns a product, a source, a tilt and its list of frames.
// All panes share the site, the map position and the time.
import { PRODUCTS, level3Codes, hasLevel2 } from './products.js';
import { listFrames } from './net.js';
import { createMap } from './map.js';
import { loadSweep } from './decoder.js';

const MINUTE = 60000, SLOW_MS = 250, LATE = 2 * MINUTE;

export class Pane {
  // shared: { site, available, archiveEnd, minutes, tilts, tiltAngles }
  // events: { status(pane, text, note, error), changed(pane), ... } and the map handlers
  constructor(config, shared, events) {
    this.product = PRODUCTS.find(p => p.id === config.product);
    this.group = config.group;
    this.code = config.code;
    this.tilt = config.tilt;
    this.shared = shared;
    this.events = events;
    this.frames = [];
    this.index = -1;
    this.shown = null;       // { product, sweep, colors }
    this.generation = 0;     // changes when the frame list belongs to a new selection
    this.element = Object.assign(document.createElement('div'), { className: 'pane' });
    this.canvas = Object.assign(document.createElement('div'), { className: 'pane-map' });
    this.tag = Object.assign(document.createElement('span'), { className: 'pane-tag' });
    this.element.append(this.canvas, this.tag);
  }

  config() {
    return { product: this.product.id, group: this.group, code: this.code, tilt: this.tilt };
  }

  async init(sites, view, attribution, handlers) {
    this.view = await createMap(this.canvas, sites, view, attribution, handlers);
  }

  destroy() {
    this.generation++;
    this.view.map.remove();
    this.element.remove();
  }

  usable(product) {
    return this.group === 'L2' ? hasLevel2(product, this.shared.site)
      : level3Codes(product, this.shared.site, this.shared.available).length > 0;
  }

  // Keeps the tilt position when the product changes, if the new product has it.
  fit() {
    if (!this.usable(this.product)) this.product = PRODUCTS.find(p => this.usable(p)) ?? this.product;
    if (this.group === 'L3') {
      const codes = level3Codes(this.product, this.shared.site, this.shared.available);
      if (!codes.includes(this.code)) this.code = codes.find(c => c[1] === this.code[1]) ?? codes[0];
    }
  }

  clear() {
    this.shown = null;
    this.view.radar.show(null);
    this.events.changed(this);
  }

  status(text, note = '', error = false) {
    this.events.status(this, text, note, error);
  }

  // Starts a new selection.
  async reload(time = null) {
    this.generation++;
    this.frames = [];
    this.index = -1;
    // An old picture must not stay below the color bar of a different product.
    if (this.shown && this.shown.product !== this.product) this.clear();
    this.status('Load', this.product.name);
    await this.refresh(time);
  }

  // Gets the frame list. A null time means "show the newest frame".
  async refresh(time = null) {
    const mine = this.generation, { site, archiveEnd, minutes } = this.shared;
    const to = archiveEnd ?? Date.now();
    let list;
    try {
      list = await listFrames(this.group, site, this.code, to - minutes * MINUTE, to);
    } catch (e) {
      if (mine !== this.generation) return;
      if (!this.frames.length) this.clear(); // the picture belongs to an old selection
      this.status(e.message, 'Check the connection', true);
      return;
    }
    if (mine !== this.generation) return;
    if (!list.length) {
      this.frames = [];
      this.clear();
      this.status(`No ${this.product.name.toLowerCase()} from ${site.id}`, archiveEnd ? 'at this time' : `in the last ${minutes} min`, true);
      return;
    }
    const current = this.frames[this.index]?.key;
    this.frames = list;
    const next = time === null ? list.length - 1 : this.indexAt(time);
    if (list[next].key === current && this.shown) {
      this.index = next;
      this.events.changed(this);
    } else {
      await this.show(next);
    }
  }

  // The last frame that started before a time.
  indexAt(time) {
    let i = this.frames.length - 1;
    while (i > 0 && this.frames[i].time > time + LATE) i--;
    return i;
  }

  load(entry) {
    return loadSweep(this, entry);
  }

  async show(i) {
    const mine = this.generation, entry = this.frames[i];
    this.index = i;
    const slow = setTimeout(() => this.status('Load', this.product.name), SLOW_MS);
    try {
      const frame = await this.load(entry);
      if (mine !== this.generation || this.frames[this.index]?.key !== entry.key) return;
      this.shown = frame;
      this.view.radar.show(frame);
      this.events.changed(this);
    } catch (e) {
      if (mine !== this.generation) return;
      this.clear();
      this.status(e.message, '', true);
    } finally {
      clearTimeout(slow);
    }
  }
}
