// The public trees drawn in 3D: one low-poly trunk and crown, repeated at each tree. Deciduous crowns are
// bare out of leaf. Used by web/shadows.js, and by its own layer beside the plain 3D buildings.
import { CROWN_BASE, inLeaf, M_PER_DEG_LAT } from "./sun.js";

const MERCATOR_M_PER_DEG = 111319.49;  // as web/shadows.js
const SIDES = 7;

// the model, as [x, y, z, nx, ny, nz, part]: radius 1, height 0..1 of the tree's own; part 0 trunk, 1 crown
export function model() {
  const out = [];
  const ring = (radius, z) => Array.from({ length: SIDES }, (_, i) => {
    const a = (2 * Math.PI * i) / SIDES;
    return [radius * Math.cos(a), radius * Math.sin(a), z];
  });
  const band = (low, high, part) => {
    for (let i = 0; i < SIDES; i++) {
      const j = (i + 1) % SIDES;
      for (const [a, b, c] of [[low[i], low[j], high[j]], [low[i], high[j], high[i]]]) {
        const [u, v] = [b.map((n, k) => n - a[k]), c.map((n, k) => n - a[k])];
        const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const length = Math.hypot(...normal);
        if (!length) continue;  // at a pole the two corners are one
        for (const point of [a, b, c]) out.push(...point, ...normal.map((n) => n / length), part);
      }
    }
  };
  band(ring(0.12, 0), ring(0.1, CROWN_BASE), 0);
  const tall = 1 - CROWN_BASE;
  const shape = [[0, 0], [0.8, 0.15], [1, 0.45], [0.75, 0.78], [0, 1]];  // radius, height within the crown
  const rings = shape.map(([r, z]) => ring(r, CROWN_BASE + z * tall));
  for (let i = 1; i < rings.length; i++) band(rings[i - 1], rings[i], 1);
  return Float32Array.from(out);
}

// trees {x, y, h, r, evergreen} -> [x, y, h, r, evergreen, ...]
export function instances(trees) {
  return Float32Array.from(trees.flatMap((t) => [t.x, t.y, t.h, t.r, t.evergreen ? 1 : 0]));
}

const VERTEX = `#version 300 es
in vec3 position; in vec3 normal; in float part;
in vec4 tree; in float evergreen;
uniform mat4 view;
uniform float leaves;
out vec3 n; out float kind; out float ever;
void main() {
  float bare = (1.0 - leaves) * (1.0 - evergreen) * part;  // a crown out of leaf: thinner
  float radius = tree.w * (1.0 - 0.45 * bare);
  n = normal; kind = part + bare; ever = evergreen;
  gl_Position = view * vec4(tree.xy + position.xy * radius, position.z * tree.z, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 n; in float kind; in float ever;
uniform vec3 sun, sunlit, shaded;
uniform float day;
uniform bool sunup;
out vec4 colour;
void main() {
  vec3 leaf = mix(vec3(0.45, 0.62, 0.30), vec3(0.25, 0.45, 0.29), ever);
  vec3 base = kind < 0.5 ? vec3(0.45, 0.36, 0.27) : kind > 1.5 ? vec3(0.57, 0.49, 0.40) : leaf;
  vec3 unit = normalize(n);
  vec3 light_ = base * shaded * (1.0 + 0.12 * unit.z);
  if (sunup) light_ = mix(light_, base * (0.9 + 0.22 * max(dot(unit, sun), 0.0)) * sunlit, smoothstep(-0.1, 0.5, dot(unit, sun)));
  colour = vec4(mix(vec3(0.11, 0.15, 0.17), light_, day), 1.0);
}`;

const DEPTH = [`#version 300 es
in vec3 position; in float part;
in vec4 tree; in float evergreen;
uniform mat4 light;
uniform float leaves;
void main() {
  // a trunk or a bare crown casts no shade worth drawing: put it outside the box
  float casts = part * max(leaves, evergreen);
  vec4 at = light * vec4(tree.xy + position.xy * tree.w, position.z * tree.z, 1.0);
  gl_Position = casts > 0.5 ? at : vec4(2.0, 2.0, 2.0, 1.0);
}`, `#version 300 es
precision highp float; void main() {}`];

const ATTRIBUTES = ["position", "normal", "part", "tree", "evergreen"];

function program(gl, vertex, fragment) {
  const out = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(out, shader);
  }
  ATTRIBUTES.forEach((name, i) => gl.bindAttribLocation(out, i, name));
  gl.linkProgram(out);
  if (!gl.getProgramParameter(out, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(out));
  return out;
}

// what draws the trees in one WebGL context: fill() them, then draw() from the map or depth() from the sun
export function treeMesh(gl) {
  const [seen, cast] = [program(gl, VERTEX, FRAGMENT), program(gl, ...DEPTH)];
  const array = gl.createVertexArray();
  const [shape, places] = [gl.createBuffer(), gl.createBuffer()];
  const corners = model();
  let count = 0;
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, shape);
  gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
  for (const [index, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 1, 24]]) {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 28, offset);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, places);
  for (const [index, size, offset] of [[3, 4, 0], [4, 1, 16]]) {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 20, offset);
    gl.vertexAttribDivisor(index, 1);
  }
  gl.bindVertexArray(null);

  const run = (which, uniforms) => {
    if (!count) return;
    gl.useProgram(which);
    for (const [name, value] of Object.entries(uniforms)) {
      const at = gl.getUniformLocation(which, name);
      if (name === "view" || name === "light") gl.uniformMatrix4fv(at, false, value);
      else if (name === "sunup") gl.uniform1i(at, value);
      else if (Array.isArray(value)) gl.uniform3fv(at, value);
      else gl.uniform1f(at, value);
    }
    gl.bindVertexArray(array);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, corners.length / 7, count);
    gl.bindVertexArray(null);
  };
  return {
    fill(trees) {
      gl.bindBuffer(gl.ARRAY_BUFFER, places);
      gl.bufferData(gl.ARRAY_BUFFER, instances(trees), gl.STATIC_DRAW);
      count = trees.length;
    },
    depth: (light, leaves) => run(cast, { light, leaves }),
    draw: (uniforms) => run(seen, uniforms),
  };
}

// metres east and north of a place -> the map's clip space
export function placed(mercator, mainMatrix, lat, lon) {
  const origin = mercator.fromLngLat([lon, lat]);
  const m = origin.meterInMercatorCoordinateUnits();
  const north = (m * MERCATOR_M_PER_DEG) / M_PER_DEG_LAT;
  const move = [m, 0, 0, 0, 0, -north, 0, 0, 0, 0, m, 0, origin.x, origin.y, 0, 1];
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += mainMatrix[k * 4 + r] * move[c * 4 + k];
  return Float32Array.from(out);
}

// a phone: less is loaded and drawn, and the depth map is smaller (web/shadows.js)
export const PHONE = typeof matchMedia === "function" && matchMedia("(max-width: 800px)").matches;
// ?lite switches parts of the night and shadow drawing off, to find what a phone struggles with:
// ?lite or ?lite=all every part, or a list such as ?lite=glow,green. Parts: glow, green, spill, trees.
const LITE = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("lite");
export const lite = (part) => LITE !== null && (LITE === "" || LITE === "all" || LITE.split(",").includes(part));
export const RADIUS_M = PHONE ? [700, 1100] : [700, 1800];  // loaded around the centre of the view, as web/shadows.js
export const MIN_ZOOM = 15;

// The trees beside MapLibre's own extrusions: no shadows, and today's leaves.
// treesIn(lat, lon, radius) -> trees in metres around that point.
export function treeLayer({ map, mercator, treesIn }) {
  let on = false;
  let loaded = null;  // {lat, lon, radius, trees}
  let mesh, gl;
  let asked = 0;
  const layer = {
    id: "trees", type: "custom", renderingMode: "3d",
    onAdd(_, context) {
      gl = context;
      mesh = treeMesh(gl);
      if (loaded) mesh.fill(loaded.trees);
    },
    render(_, { defaultProjectionData }) {
      if (!loaded || map.getZoom() < MIN_ZOOM) return;
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      mesh.draw({
        view: placed(mercator, defaultProjectionData.mainMatrix, loaded.lat, loaded.lon),
        leaves: inLeaf(new Date().getMonth() + 1) ? 1 : 0,
        sun: [0, 0, 1], sunlit: [1, 1, 1], shaded: [0.9, 0.9, 0.9], day: 1, sunup: 1,
      });
    },
  };

  async function refresh() {
    const ask = ++asked;
    if (!on || map.getZoom() < MIN_ZOOM) return;
    const centre = map.getCenter();
    const radius = Math.max(RADIUS_M[0], Math.min(RADIUS_M[1], centre.distanceTo(map.getBounds().getNorthEast())));
    if (loaded && radius <= loaded.radius + 1 && centre.distanceTo({ lng: loaded.lon, lat: loaded.lat }) < 250) return;
    let trees;
    try {
      trees = await treesIn(centre.lat, centre.lng, radius);
    } catch {
      return;  // the next move asks again
    }
    if (ask !== asked || !on || !trees) return;
    loaded = { lat: centre.lat, lon: centre.lng, radius, trees };
    mesh?.fill(trees);
    map.triggerRepaint();
  }

  map.on("moveend", (event) => { if (!event.auto) refresh(); });
  return {
    show(state) {
      on = state;
      if (on && !map.getLayer("trees")) map.addLayer(layer, map.getStyle().layers.find((l) => l.type === "symbol")?.id);
      if (map.getLayer("trees")) map.setLayoutProperty("trees", "visibility", on ? "visible" : "none");
      refresh();
    },
  };
}
