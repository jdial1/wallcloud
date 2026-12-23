// A MapLibre custom layer. The GPU finds the range and azimuth of each pixel,
// then reads the raw gate from a texture. Gates stay sharp at every zoom level.
import { rangeAndAzimuth, maxSlantKm } from './sweep.js';

const GRID = 64, STRIDE = 16, CACHE = 40;

const VERTEX = `#version 300 es
layout(location=0) in vec2 offset;
layout(location=1) in vec2 ground;
uniform mat4 matrix;
out vec2 km;
void main() { km = ground; gl_Position = matrix * vec4(offset, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
in vec2 km;
uniform usampler2D gates;
uniform usampler2D rows;
uniform sampler2D colors;
uniform vec2 elevation;   // cos, sin
uniform vec2 range;       // first gate edge, gate length (km)
uniform float opacity;
out vec4 color;
const float RE43 = 8494.678;
void main() {
  float g = length(km), a = g / RE43;
  float slant = g * (1.0 - a * a / 6.0) / (elevation.x * (1.0 - a * a * 0.5) - elevation.y * a);
  int gate = int(floor((slant - range.x) / range.y));
  ivec2 size = textureSize(gates, 0);
  if (gate < 0 || gate >= size.x) discard;
  float az = degrees(atan(km.x, km.y));
  if (az < 0.0) az += 360.0;
  uint row = texelFetch(rows, ivec2(min(int(az * 10.0), 3599), 0), 0).r;
  if (row == 65535u) discard;
  uint raw = texelFetch(gates, ivec2(gate, int(row)), 0).r;
  vec4 c = texelFetch(colors, ivec2(int(raw & 255u), int(raw >> 8)), 0);
  float alpha = c.a * opacity;
  if (alpha == 0.0) discard;
  color = vec4(c.rgb * alpha, alpha);
}`;

const mercX = lon => (lon + 180) / 360;
const mercY = lat => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
const latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;

export class RadarLayer {
  constructor() {
    this.id = 'radar';
    this.type = 'custom';
    this.renderingMode = '2d';
    this.opacity = 0.85;
    this.frame = null;            // { sweep, colors }
    this.textures = new Map();    // frame -> GPU textures
    this.mesh = null;
  }

  onAdd(map, gl) {
    this.map = map;
    const compile = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = this.program = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    this.uniform = Object.fromEntries(['matrix', 'gates', 'rows', 'colors', 'elevation', 'range', 'opacity']
      .map(n => [n, gl.getUniformLocation(p, n)]));
    this.vao = gl.createVertexArray();
    this.vertices = gl.createBuffer();
    this.indices = gl.createBuffer();
    // Android can drop the GPU context in the background. MapLibre then calls onAdd again.
    this.textures.clear();
    this.mesh = null;
  }

  show(frame) {
    this.frame = frame;
    this.map?.triggerRepaint();
  }

  setOpacity(v) {
    this.opacity = v;
    this.map?.triggerRepaint();
  }

  // The mesh carries exact ground distances. This avoids trigonometry on the GPU,
  // where phone precision is poor.
  buildMesh(gl, sweep) {
    const km = maxSlantKm(sweep), key = `${sweep.lat},${sweep.lon},${km}`;
    if (this.mesh?.key === key) return;
    const x0 = mercX(sweep.lon), y0 = mercY(sweep.lat);
    const farLat = Math.abs(sweep.lat) + km / 110;
    const half = km / (40030 * Math.cos(farLat * Math.PI / 180));
    const v = new Float32Array((GRID + 1) ** 2 * 4), idx = new Uint16Array(GRID * GRID * 6);
    let n = 0, m = 0;
    for (let j = 0; j <= GRID; j++) {
      for (let i = 0; i <= GRID; i++) {
        const dx = (i / GRID * 2 - 1) * half, dy = (j / GRID * 2 - 1) * half;
        const p = rangeAndAzimuth(sweep.lat, sweep.lon, latOf(y0 + dy), sweep.lon + dx * 360);
        const a = p.az * Math.PI / 180;
        v.set([dx, dy, p.km * Math.sin(a), p.km * Math.cos(a)], n);
        n += 4;
        if (i === GRID || j === GRID) continue;
        const k = j * (GRID + 1) + i;
        idx.set([k, k + 1, k + GRID + 1, k + 1, k + GRID + 2, k + GRID + 1], m);
        m += 6;
      }
    }
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, 8);
    gl.bindVertexArray(null);
    this.mesh = { key, x0, y0, count: m };
  }

  upload(gl, frame) {
    let t = this.textures.get(frame);
    if (t) return t;
    const make = (internal, w, h, format, type, data) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.NEAREST);
      for (const w2 of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, w2, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
      return tex;
    };
    const { sweep, colors } = frame;
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    t = [
      make(gl.R16UI, sweep.gates, sweep.radials, gl.RED_INTEGER, gl.UNSIGNED_SHORT, sweep.data),
      make(gl.R16UI, sweep.lookup.length, 1, gl.RED_INTEGER, gl.UNSIGNED_SHORT, sweep.lookup),
      make(gl.RGBA8, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, colors),
    ];
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.textures.set(frame, t);
    if (this.textures.size > CACHE) {
      const [oldest, tex] = this.textures.entries().next().value;
      tex.forEach(x => gl.deleteTexture(x));
      this.textures.delete(oldest);
    }
    return t;
  }

  render(gl, args) {
    if (!this.frame) return;
    const { sweep } = this.frame, u = this.uniform;
    this.buildMesh(gl, sweep);
    const textures = this.upload(gl, this.frame);

    // Move the origin to the radar in 64-bit math, then give the GPU 32-bit numbers.
    const m = Float64Array.from(args.defaultProjectionData.mainMatrix), { x0, y0 } = this.mesh;
    for (let i = 0; i < 4; i++) m[12 + i] += m[i] * x0 + m[4 + i] * y0;

    const e = sweep.elevation * Math.PI / 180;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(u.matrix, false, Float32Array.from(m));
    gl.uniform2f(u.elevation, Math.cos(e), Math.sin(e));
    gl.uniform2f(u.range, sweep.firstKm, sweep.gateKm);
    gl.uniform1f(u.opacity, this.opacity);
    [u.gates, u.rows, u.colors].forEach((loc, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, textures[i]);
      gl.uniform1i(loc, i);
    });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.mesh.count, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }
}
