// The city in 3D as the sun leaves it at a chosen day and time: shade on walls, roofs and ground, from the
// buildings and the public trees.
// An own WebGL layer, because MapLibre's extrusions cannot take shadows: buildings are drawn once from the
// sun's side into a depth map, then from the map's side, asking that map what the sun cannot see.
// Points are metres east, north and up from where the buildings were loaded around. Ground is flat.
import { clockOffset, inLeaf, M_PER_DEG_LAT, M_PER_DEG_LON, MIN_ALTITUDE, sunPosition } from "./sun.js";
import { lite, MIN_ZOOM, PHONE, placed, RADIUS_M, treeMesh } from "./trees.js";
import { t } from "./i18n.js";

export { MIN_ZOOM };
const RELOAD_M = 250;
const MAP_PIXELS = PHONE ? 2048 : 4096;  // the depth map's side
// Milan's colours, for the look: no source says what a given building is painted or roofed with. A colour
// listed twice comes up twice as often.
const WALLS = [
  [0.90, 0.76, 0.52], [0.90, 0.76, 0.52],  // the city's ochre, "giallo Milano"
  [0.91, 0.84, 0.66], [0.91, 0.84, 0.66],  // pale yellow
  [0.84, 0.80, 0.73], [0.84, 0.80, 0.73],  // stone
  [0.85, 0.69, 0.60],  // faded brick pink
  [0.78, 0.78, 0.76],  // grey
];
const ROOFS = [  // mostly flat grey, here and there old brown tiles
  [0.68, 0.66, 0.63], [0.68, 0.66, 0.63], [0.74, 0.72, 0.68], [0.74, 0.72, 0.68], [0.62, 0.62, 0.62],
  [0.66, 0.58, 0.53],
];
// the one building known by its place, as [west, south, east, north]: the Duomo, in pale pink Candoglia marble
const DUOMO = { box: [9.1905, 45.46374, 9.19265, 45.46462], wall: [0.96, 0.89, 0.87], roof: [0.90, 0.87, 0.86] };
// drawn a third of the way back to one cream, or the blocks read as patchwork and the names drown
const soften = (colour) => colour.map((v, i) => (2 * v + [0.85, 0.82, 0.77][i]) / 3);
const CITY_M_PER_DEG_LON = M_PER_DEG_LON * Math.cos((45.4642 * Math.PI) / 180);
const SPILL_PIXELS = PHONE ? 1024 : 2048;  // the street light's canvas side: 2 m a pixel is fine for lines 16 m wide and up
// the light of a street as strokes [metres wide, strength], brighter towards its middle
const SPILL = [[40, 0.15], [30, 0.45], [22, 0.8], [16, 1]];
const STRENGTH = { yes: 1, unknown: 0.3 };  // by its OpenStreetMap tag; a street tagged unlit gives none

// towards the sun, as [east, north, up]: null with it too low
export function sunVector(time, lat, lon) {
  const { azimuth, altitude } = sunPosition(time, lat, lon);
  if (altitude < MIN_ALTITUDE) return null;
  const [a, b] = [(azimuth * Math.PI) / 180, (altitude * Math.PI) / 180];
  return [Math.sin(a) * Math.cos(b), Math.cos(a) * Math.cos(b), Math.sin(b)];
}

// a date "2026-12-21" and clock minutes in Milan -> time
export function milanTime(date, minutes) {
  const [year, month, day] = date.split("-").map(Number);
  const midnight = Date.UTC(year, month - 1, day);
  return midnight + (minutes - clockOffset(midnight + 12 * 3600000)) * 60000;
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };

// what the sun sees of the box ±radius by `tall`: a column-major orthographic matrix, nearest = smallest depth
export function lightMatrix(sun, radius, tall) {
  const right = unit(cross([0, 0, 1], sun[2] > 0.999 ? [0, -1, 0] : sun));
  const axes = [right, cross(sun, right), sun];
  const corners = [];
  for (const x of [-radius, radius]) for (const y of [-radius, radius]) for (const z of [0, tall]) corners.push([x, y, z]);
  const rows = axes.map((axis, i) => {
    const seen = corners.map((c) => dot(axis, c));
    const [low, high] = [Math.min(...seen), Math.max(...seen)];
    const scale = (i === 2 ? -2 : 2) / (high - low);
    return [...axis.map((v) => v * scale), (-scale * (low + high)) / 2];
  });
  rows.push([0, 0, 0, 1]);
  return Float32Array.from({ length: 16 }, (_, i) => rows[i % 4][Math.floor(i / 4)]);
}

// The colour of the light by the height of the sun, in degrees: what a sunlit wall is multiplied by, and a
// shaded one. Chosen by eye, from the orange of a low sun to a near white summer noon.
const SKY = [
  [-4, [1.14, 0.74, 0.48], [0.27, 0.29, 0.37]],  // the blue hour: what is left of the day is the sky's, dim and cool, not violet
  [0, [1.14, 0.74, 0.48], [0.42, 0.44, 0.54]],
  [3, [1.12, 0.82, 0.57], [0.50, 0.51, 0.60]],
  [10, [1.11, 0.95, 0.74], [0.53, 0.55, 0.65]],
  [25, [1.06, 1.00, 0.89], [0.57, 0.60, 0.69]],
  [65, [1.03, 1.02, 0.99], [0.63, 0.66, 0.73]],
];
export const NIGHT_BELOW = -2;  // degrees: the map itself goes dark
// how far the street lamps have come on, from 0 with the sun 2 degrees up to 1 at 2 under, in eighths
export const lampLight = (altitude) => Math.round(Math.min(1, Math.max(0, (2 - altitude) / 4)) * 8) / 8;

// sunlit and shade are those two colours; day runs from 0, night, to 1, with the dusk in between
export function daylight(altitude) {
  const high = SKY.findIndex(([at]) => at >= altitude);
  const [a, b] = high === -1 ? [SKY.at(-1), SKY.at(-1)] : [SKY[Math.max(0, high - 1)], SKY[high]];
  const part = b[0] === a[0] ? 0 : Math.min(1, Math.max(0, (altitude - a[0]) / (b[0] - a[0])));
  const between = (i) => a[i].map((v, k) => v + (b[i][k] - v) * part);
  const dusk = Math.min(1, Math.max(0, (altitude + 4) / 8));  // full day from 4 degrees: the darker night must not dim a winter afternoon
  return { sunlit: between(1), shade: between(2), day: dusk * dusk * (3 - 2 * dusk) };
}

// What a block of the city looks like at this sun height with no shadows drawn: the walls' average colour in
// the light of the hour, as the shader would make it, for the plain 3D buildings seen from too far for shadows.
const AVERAGE_WALL = [0.861, 0.796, 0.689];
const NIGHT_WALL = [0.082, 0.088, 0.115];
export function plainBuilding(altitude) {
  const { sunlit, shade, day } = daylight(altitude);
  const sunny = altitude > 0 ? 0.75 : 0;  // from far off, most of what is seen is lit when the sun is up
  const out = AVERAGE_WALL.map((wall, i) => {
    const lit = wall * (sunny * sunlit[i] + (1 - sunny) * shade[i]);
    return Math.min(1, NIGHT_WALL[i] + (lit - NIGHT_WALL[i]) * day);
  });
  return `rgb(${out.map((v) => Math.round(v * 255)).join(", ")})`;
}

// The colour of every corner mesh() makes, as [r, g, b, ...]. A building is told by where its outline starts,
// so it keeps its colour however the map around it is loaded again.
export function colours(volumes, { lat, lon }) {
  const out = [];
  for (const { rings, roof = [] } of volumes) {
    const x = Math.round((lon * CITY_M_PER_DEG_LON + rings[0][0]) / 3);
    const y = Math.round((lat * M_PER_DEG_LAT + rings[0][1]) / 3);
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    const middle = [0, 1].map((k) => rings[0].reduce((sum, v, i) => (i % 2 === k ? sum + v : sum), 0) / (rings[0].length / 2));
    const [east, north] = [lon + middle[0] / (M_PER_DEG_LON * Math.cos((lat * Math.PI) / 180)), lat + middle[1] / M_PER_DEG_LAT];
    const [w, s, e, n] = DUOMO.box;
    const [top, side] = east > w && east < e && north > s && north < n ? [DUOMO.roof, DUOMO.wall]
      : [ROOFS[(h >>> 8) % ROOFS.length], WALLS[(h >>> 20) % WALLS.length]].map(soften);
    for (let i = 0; i < roof.length; i += 2) out.push(...top);
    for (const ring of rings) for (let i = 0; i < (ring.length / 2) * 6; i += 1) out.push(...side);
  }
  return Float32Array.from(out);
}

// volumes {h, rings, roof} -> triangles as [x, y, z, nx, ny, nz, ...]
export function mesh(volumes) {
  let size = 0;
  for (const { rings, roof = [] } of volumes) size += rings.reduce((n, r) => n + (r.length / 2) * 36, 0) + (roof.length / 2) * 6;
  const out = new Float32Array(size);
  let at = 0;
  const put = (x, y, z, nx, ny, nz) => {
    out[at++] = x; out[at++] = y; out[at++] = z; out[at++] = nx; out[at++] = ny; out[at++] = nz;
  };
  for (const { h, rings, roof = [] } of volumes) {
    for (let i = 0; i < roof.length; i += 2) put(roof[i], roof[i + 1], h, 0, 0, 1);
    rings.forEach((ring, index) => {
      let area = 0;
      for (let i = 0; i < ring.length; i += 2) {
        const j = (i + 2) % ring.length;
        area += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
      }
      // walls face away from the building: outwards on its outline, into the hole on a courtyard
      const side = (area > 0) === (index === 0) ? 1 : -1;
      for (let i = 0; i < ring.length; i += 2) {
        const j = (i + 2) % ring.length;
        const [ax, ay, bx, by] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
        const length = Math.hypot(bx - ax, by - ay) || 1;
        const [nx, ny] = [(side * (by - ay)) / length, (-side * (bx - ax)) / length];
        for (const [x, y, z] of [[ax, ay, 0], [bx, by, 0], [bx, by, h], [ax, ay, 0], [bx, by, h], [ax, ay, h]]) {
          put(x, y, z, nx, ny, 0);
        }
      }
    });
  }
  return out;
}

const VERTEX = `#version 300 es
in vec3 position; in vec3 normal; in vec3 base;
uniform mat4 view, light;
out vec3 n; out vec3 lit; out vec3 at; out vec3 wall;
void main() {
  n = normal;
  wall = base;
  at = position;
  // looked up half a metre off the surface, so that a face does not shade itself
  lit = (light * vec4(position + normal * 0.6, 1.0)).xyz * 0.5 + 0.5;
  gl_Position = view * vec4(position, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float; precision highp sampler2DShadow;
in vec3 n; in vec3 lit; in vec3 at; in vec3 wall;
uniform sampler2DShadow depth;
uniform sampler2D streets;  // the light on the ground, ±radius around the origin, north at the top
uniform vec3 sun, sunlit, shaded;
uniform float radius, day;
uniform bool ground, sunup;
uniform float lamps;  // how far the street lamps have come on
out vec4 colour;
void main() {
  float inside = step(0.0, lit.x) * step(lit.x, 1.0) * step(0.0, lit.y) * step(lit.y, 1.0);
  float shine = sunup ? mix(1.0, texture(depth, lit), inside) : 1.0;
  if (ground) {
    // the cast shadow, greyed blue, and over it the dark coming on at dusk
    float cast_ = 0.36 * (1.0 - shine) * day;
    float dim = 0.3 * (1.0 - day);  // the map beneath darkens itself
    colour = vec4(vec3(0.19, 0.22, 0.32) * cast_ * (1.0 - dim) + vec3(0.04, 0.05, 0.09) * dim,
      cast_ + dim - cast_ * dim);
    return;
  }
  bool roof = n.z > 0.5;
  float side = roof ? 1.08 : 1.0 - 0.08 * abs(n.x);
  vec3 light_ = wall * shaded * side;
  if (sunup) {
    float facing = dot(n, sun);
    shine *= smoothstep(0.0, 0.08, facing);
    light_ = mix(light_, wall * (0.9 + 0.22 * max(facing, 0.0)) * sunlit, shine);
  }
  vec3 dark = vec3(0.082, 0.088, 0.115) * (roof ? 1.15 : 1.0 - 0.15 * abs(n.x));
  if (!sunup) {
    // a wall takes the light lying a few metres in front of it, less the higher up
    vec2 front = at.xy + n.xy * 4.0;
    float spill = roof ? 0.0 : texture(streets, vec2(front.x + radius, radius - front.y) / (2.0 * radius)).r;
    dark = mix(dark, vec3(0.96, 0.85, 0.61), spill * exp(-at.z / 12.0) * 0.9 * lamps);
  }
  colour = vec4(mix(dark, light_, day), 1.0);
}`;

const ONLY_DEPTH = [`#version 300 es
in vec3 position; uniform mat4 light;
void main() { gl_Position = light * vec4(position, 1.0); }`, `#version 300 es
precision highp float; void main() {}`];

function program(gl, vertex, fragment) {
  const out = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(out, shader);
  }
  gl.bindAttribLocation(out, 0, "position");
  gl.bindAttribLocation(out, 1, "normal");
  gl.bindAttribLocation(out, 2, "base");
  gl.linkProgram(out);
  if (!gl.getProgramParameter(out, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(out));
  return out;
}

function vertices(gl) {
  const array = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (const [index, offset] of [[0, 0], [1, 12]]) {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, 3, gl.FLOAT, false, 24, offset);
  }
  gl.bindVertexArray(null);
  return { array, buffer, count: 0 };
}

function fill(gl, target, data) {
  gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  target.count = data.length / 6;
}

// sceneIn(lat, lon, radius) -> {volumes, trees} in metres around that point, or null if none are built.
// drawing(bool) says whether this layer now stands in for the plain 3D buildings; dark(bool, altitude) whether it is night, and how high the sun is.
export function shadowLayer({ map, mercator, sceneIn, streets, say, drawing, dark }) {
  let on = false;
  let when = null;  // {date, minutes}
  let loaded = null;  // {lat, lon, radius, tall, volumes, trees}
  let sun = null;
  let altitude = 90;  // of the sun, in degrees
  let asked = 0;
  let stale = true;  // the depth map needs drawing again
  let gl, main, depthOnly, buildings, paints, ground, depth, frame, spill, trees;
  const leaves = () => (inLeaf(Number(when.date.split("-")[1])) ? 1 : 0);
  // the light of the streets, painted here and handed to the walls as a texture
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SPILL_PIXELS;
  const paint = canvas.getContext("2d");
  let painted = null;  // the buildings' origin it was painted around
  let due = true;  // streets may have arrived since
  let last = 0;
  let waiting = null;

  // Painted over what is there, brightest winning, so that a street whose tile has left the view stays lit.
  function spillLight() {
    const now = performance.now();
    if (painted === loaded && !due) return;
    if (painted === loaded && map.isMoving()) return;  // streets just in wait for the map to stop: painting them costs a frame each
    if (painted === loaded && now - last < 500) {  // too soon: come back, or the streets just in are never painted
      waiting ??= setTimeout(() => { waiting = null; map.triggerRepaint(); }, 500);
      return;
    }
    if (painted !== loaded) {
      paint.globalCompositeOperation = "source-over";
      paint.fillStyle = "#000";
      paint.fillRect(0, 0, SPILL_PIXELS, SPILL_PIXELS);
    }
    [painted, due, last] = [loaded, false, now];
    const scale = SPILL_PIXELS / (2 * loaded.radius);
    const east = M_PER_DEG_LON * Math.cos((loaded.lat * Math.PI) / 180);
    const paths = { yes: new Path2D(), unknown: new Path2D() };
    const found = streets();
    for (const { properties, geometry } of found) {
      const path = paths[properties.lit];
      if (!path) continue;
      for (const line of geometry.type === "MultiLineString" ? geometry.coordinates : [geometry.coordinates]) {
        line.forEach(([lon, lat], i) => path[i ? "lineTo" : "moveTo"](
          ((lon - loaded.lon) * east + loaded.radius) * scale,
          (loaded.radius - (lat - loaded.lat) * M_PER_DEG_LAT) * scale));
      }
    }
    paint.globalCompositeOperation = "lighten";
    paint.lineCap = paint.lineJoin = "round";
    for (const [kind, path] of Object.entries(paths)) {
      for (const [width, strength] of SPILL) {
        const value = Math.round(255 * strength * STRENGTH[kind]);
        paint.strokeStyle = `rgb(${value}, ${value}, ${value})`;
        paint.lineWidth = width * scale;
        paint.stroke(path);
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, spill);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  }

  const layer = {
    id: "shadows", type: "custom", renderingMode: "3d",
    onAdd(_, context) {
      gl = context;
      main = program(gl, VERTEX, FRAGMENT);
      depthOnly = program(gl, ...ONLY_DEPTH);
      [buildings, ground] = [vertices(gl), vertices(gl)];
      trees = treeMesh(gl);
      paints = gl.createBuffer();
      gl.bindVertexArray(buildings.array);
      gl.bindBuffer(gl.ARRAY_BUFFER, paints);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      depth = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, depth);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, MAP_PIXELS, MAP_PIXELS);
      for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
      spill = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, spill);
      for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
      painted = null;
      frame = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      upload();
    },
    prerender() {
      if (!sun && loaded && !lite("spill")) spillLight();
      if (!stale || !sun || !loaded) return;
      stale = false;
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.viewport(0, 0, MAP_PIXELS, MAP_PIXELS);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.STENCIL_TEST);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthRange(0, 1);
      gl.depthMask(true);
      gl.clearDepth(1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(2, 4);
      gl.useProgram(depthOnly);
      gl.uniformMatrix4fv(gl.getUniformLocation(depthOnly, "light"), false, lightMatrix(sun, loaded.radius, loaded.tall));
      gl.bindVertexArray(buildings.array);
      gl.drawArrays(gl.TRIANGLES, 0, buildings.count);
      gl.bindVertexArray(null);
      if (!lite("trees")) trees.depth(lightMatrix(sun, loaded.radius, loaded.tall), leaves());
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    },
    render(_, { defaultProjectionData }) {
      if (!when || !loaded) return;
      const view = placed(mercator, defaultProjectionData.mainMatrix, loaded.lat, loaded.lon);
      gl.useProgram(main);
      const at = (name) => gl.getUniformLocation(main, name);
      gl.uniformMatrix4fv(at("view"), false, view);
      const sky = daylight(altitude);
      gl.uniform1i(at("sunup"), sun ? 1 : 0);
      gl.uniform1f(at("day"), sky.day);
      gl.uniform1f(at("lamps"), lampLight(altitude));
      gl.uniform3fv(at("sunlit"), sky.sunlit);
      gl.uniform3fv(at("shaded"), sky.shade);
      if (sun) {
        gl.uniformMatrix4fv(at("light"), false, lightMatrix(sun, loaded.radius, loaded.tall));
        gl.uniform3fv(at("sun"), sun);
      }
      gl.uniform1f(at("radius"), loaded.radius);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, spill);
      gl.uniform1i(at("streets"), 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, depth);
      gl.uniform1i(at("depth"), 0);
      gl.disable(gl.CULL_FACE);

      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.uniform1i(at("ground"), 0);
      gl.bindVertexArray(buildings.array);
      gl.drawArrays(gl.TRIANGLES, 0, buildings.count);
      if (!lite("trees")) trees.draw({ view, leaves: leaves(), sun: sun ?? [0, 0, 1], sunlit: sky.sunlit, shaded: sky.shade, day: sky.day,
        sunup: sun ? 1 : 0 });
      gl.useProgram(main);

      if (altitude < NIGHT_BELOW) {  // the map itself has gone dark
        gl.bindVertexArray(null);
        return;
      }
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1i(at("ground"), 1);
      gl.bindVertexArray(ground.array);
      gl.drawArrays(gl.TRIANGLES, 0, ground.count);
      gl.bindVertexArray(null);
      gl.depthMask(true);
    },
  };

  function upload() {
    if (!gl || !loaded) return;
    fill(gl, buildings, mesh(loaded.volumes));
    gl.bindBuffer(gl.ARRAY_BUFFER, paints);
    gl.bufferData(gl.ARRAY_BUFFER, colours(loaded.volumes, loaded), gl.STATIC_DRAW);
    const r = loaded.radius;
    fill(gl, ground, new Float32Array([[-r, -r], [r, -r], [r, r], [-r, -r], [r, r], [-r, r]]
      .flatMap(([x, y]) => [x, y, 0, 0, 0, 1])));
    trees.fill(loaded.trees);
    stale = true;
  }

  // show this layer if there is something to show, else leave the plain buildings
  function apply() {
    const ready = Boolean(on && loaded && when && map.getZoom() >= MIN_ZOOM);
    if (ready && !map.getLayer("shadows")) {
      map.addLayer(layer, map.getStyle().layers.find((l) => l.type === "symbol")?.id);
    }
    if (map.getLayer("shadows")) map.setLayoutProperty("shadows", "visibility", ready ? "visible" : "none");
    drawing(ready);
    dark(Boolean(on && when && altitude < NIGHT_BELOW), on && when ? altitude : 90);
    map.triggerRepaint();
  }

  function time() {
    if (!when) return;
    const { lat, lng } = map.getCenter();
    sun = sunVector(milanTime(when.date, when.minutes), lat, lng);
    ({ altitude } = sunPosition(milanTime(when.date, when.minutes), lat, lng));
    stale = true;
    if (map.getZoom() < MIN_ZOOM) say(t("Zoom in to see shadows."));
    else if (!sun && altitude >= NIGHT_BELOW) say(t("Dusk: the sun is too low to cast shadows worth drawing."));
    else if (!sun) say(t("The sun is down. Streets glow where OpenStreetMap tags them lit, faintly where it says nothing, and light the walls beside them."));
    else say(t("Shade from city buildings and public trees; private trees are not counted."));
    apply();
  }

  // the view moved: take other buildings if these no longer cover it
  async function refresh() {
    if (!on) return;
    const ask = ++asked;
    if (map.getZoom() >= MIN_ZOOM) {
      const centre = map.getCenter();
      const bounds = map.getBounds();
      const corner = bounds.getNorthEast();
      const radius = Math.max(RADIUS_M[0], Math.min(RADIUS_M[1], centre.distanceTo(corner)));
      const covered = loaded && radius <= loaded.radius + 1
        && centre.distanceTo({ lng: loaded.lon, lat: loaded.lat }) < RELOAD_M;
      if (!covered) {
        let scene;
        try {
          scene = await sceneIn(centre.lat, centre.lng, radius);
        } catch {
          say(t("Could not load the buildings: move the map to try again."));
          return;
        }
        if (ask !== asked || !on) return;
        if (scene === null || scene.volumes.some((v) => !v.roof)) {
          say(t("Building outlines are not built yet: run `uv run python -m pipeline.web`."));
          return;
        }
        const tall = [...scene.volumes, ...scene.trees].reduce((most, v) => Math.max(most, v.h), 10);
        loaded = { lat: centre.lat, lon: centre.lng, radius, tall, ...scene };
        upload();
      }
    }
    time();
  }

  map.on("moveend", (event) => {
    due = true;
    map.triggerRepaint();
    if (!event.auto) refresh();
  });
  map.on("sourcedata", (event) => {
    if (event.sourceId !== "night-lighting" || !event.tile) return;
    due = true;
    map.triggerRepaint();
  });

  return {
    show(state) {
      on = state;
      if (!on) {
        apply();
        return;
      }
      map.easeTo({ pitch: 55, zoom: Math.max(map.getZoom(), MIN_ZOOM + 0.6) });  // moveend draws
    },
    set(next) {
      when = next;
      if (on) time();
    },
  };
}
