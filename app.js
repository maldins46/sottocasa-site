// The map: places as points and shapes, one hex indicator under them, and the profile of the cell clicked.
// Everything comes from this server.
import * as h3 from "./vendor/h3-js.es.js";
import * as maplibregl from "./vendor/maplibre-gl.mjs";
import * as homes from "./houses.js";
import { lang, locale, t } from "./i18n.js";
import { indicatorsTab, PREFIX } from "./indicators.js";
import * as sun from "./sun.js";
import { lampLight, plainBuilding, shadowLayer } from "./shadows.js";
import { initPwa } from "./pwa.js";
import { initSheet } from "./sheet.js";
import { lite, treeLayer } from "./trees.js";

const COLOURS = ["#fde725", "#5ec962", "#21918c", "#3b528b", "#440154"];
// on the dark map the same scale, with its low end lifted off the near black ground
const DARK_COLOURS = ["#fde725", "#6ece58", "#22a884", "#4478bf", "#8a4da8"];
const SWITCH_ZOOM = 13.5;  // larger hexagons below, smaller above

const $ = (id) => document.getElementById(id);

// names come from OpenStreetMap and other sources: always set as text, never as HTML
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

async function json(path) {
  const answer = await fetch(path);
  if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
  return answer.json();
}

const cache = new Map();
function cached(path) {
  if (!cache.has(path)) cache.set(path, json(path).catch((error) => { cache.delete(path); throw error; }));
  return cache.get(path);
}

function number(value) {
  if (value === null || value === undefined) return t("no data");
  if (typeof value === "boolean") return t(value ? "yes" : "no");
  if (typeof value !== "number") return String(value);
  return value.toLocaleString(locale, { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2 });
}

function formatted(value, unit) {
  if (value === null || value === undefined) return t("no data");
  if (unit === "share") return `${Math.round(value * 100)}%`;
  return unit ? `${number(value)} ${t(unit)}` : number(value);
}

// a score or a rank, from 0 to 1
const two = (value) => value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const meta = await json("data/meta.json");
// map titles, notes and descriptions come with their Italian
if (lang === "it") for (const entry of [...meta.layers, ...meta.overlays]) Object.assign(entry, entry.it);
const byId = new Map(meta.layers.map((l) => [l.id, l]));

// travel times between every pair of hexagons; missing until pipeline.web.travel has run
const travel = await json("data/travel/meta.json").catch(() => null);
const origins = new Map((travel?.cells ?? []).map((cell, i) => [cell, i]));
let houses = homes.load();  // every place, work among them
let work = homes.workOf(houses);
let minutes = null;  // from each origin to the work hexagon, 255 where there is no way
let times;  // every destination's row, one after the other, in one file

async function loadMinutes() {
  minutes = null;
  if (!work || !travel) return;
  const cell = h3.latLngToCell(work.lat, work.lon, travel.resolution);
  if (!origins.has(cell)) return;
  // the whole table, never one destination's part: what is asked for must not tell the host where work is
  times ??= fetch("data/travel/times.bin").then(async (answer) => (answer.ok ? new Uint8Array(await answer.arrayBuffer()) : null));
  const all = await times;
  const first = origins.get(cell) * travel.cells.length;
  if (all) minutes = all.subarray(first, first + travel.cells.length);
}

function toWork(cell) {
  const origin = h3.getResolution(cell) > travel.resolution ? h3.cellToParent(cell, travel.resolution) : cell;
  const found = minutes[origins.get(origin)];
  return found === undefined || found === 255 ? null : found;
}

// --- map ---------------------------------------------------------------------

maplibregl.addProtocol("pmtiles", new pmtiles.Protocol().tile);

const darkTheme = () => document.documentElement.dataset.theme === "dark";  // set by theme.js

// the shadows show the city as the hour lights it, whatever the theme
const themed = () => darkTheme() && !$("shadows").checked;

// the basemap, without the icons of places of no interest for a house; dark in the dark theme and at night
const HIDDEN_PLACES = ["post_office"];
function basemap(flavour = "light") {
  return basemaps.layers("protomaps", basemaps.namedFlavor(flavour), { lang: "it" }).map((layer) => (layer.id === "pois"
    ? { ...layer, filter: ["all", ["!", ["in", ["get", "kind"], ["literal", HIDDEN_PLACES]]], layer.filter] }
    : layer));
}
// absolute, and right wherever the site sits: at the root here, in a folder once published
const base = new URL(".", location.href).href;
const iconsFor = (dark) => `${base}vendor/sprites/${dark ? "dark" : "light"}`;
let darkIcons = themed();  // which set of the basemap's icons is loaded
// the basemap's cut (pipeline/web/basemap.py), a square 15 km each way around the Duomo: west, south, east, north
const AREA = [8.999, 45.329, 9.384, 45.599];
// the world with a circle taken out of it, painted as the park green at the edge: the map ends in a round, soft edge.
// Ten circles from 80% to 100% of the radius, each over the one inside it, add up to a fade from clear to solid.
const FADE_STEPS = 10;
function roundedMask() {
  const [w, s, e, n] = AREA, features = [];
  for (let step = 1; step <= FADE_STEPS; step++) {
    const size = 0.8 + (0.2 * (step - 1)) / (FADE_STEPS - 1), hole = [];
    for (let a = 0; a < 360; a += 3) {
      const t = (a * Math.PI) / 180;
      hole.push([(w + e) / 2 + ((e - w) / 2) * size * Math.cos(t), (s + n) / 2 + ((n - s) / 2) * size * Math.sin(t)]);
    }
    hole.push(hole[0]);
    features.push({ type: "Feature", properties: { a: 1 / (FADE_STEPS - step + 1) },
      geometry: { type: "Polygon", coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]], hole] } });
  }
  return { type: "FeatureCollection", features };
}
// what lies beyond the basemap is painted as the park green around it, so the map fades out instead of stopping
// with the shadows on the land fades into a haze instead: a warm grey by day, a dark one at night
const pageColour = (flavour, dusk = 0) => ($("shadows").checked ? blend("#e4e2de", "#2b2d32", dusk) : basemaps.namedFlavor(flavour).park_b);

// a colour a part of the way from one to another, in any of the forms the basemap's flavours use; else the nearer one
function toRGBA(colour) {
  if (typeof colour !== "string") return null;
  let m = colour.match(/^#([0-9a-f]{3,8})$/i);
  if (m) {
    let h = m[1];
    if (h.length < 6) h = [...h].map((c) => c + c).join("");
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1);
  }
  m = colour.match(/^rgba?\(([^)]+)\)$/i);
  if (m) {
    const [r, g, b, a = 1] = m[1].split(",").map(Number);
    return [r, g, b, a];
  }
  return null;
}
function blend(from, to, k) {
  if (k <= 0 || from === to) return from;
  if (k >= 1) return to;
  if (Array.isArray(from) && Array.isArray(to) && from.length === to.length) return from.map((v, i) => blend(v, to[i], k));
  const [a, b] = [toRGBA(from), toRGBA(to)];
  if (a && b) {
    const m = a.map((v, i) => v + (b[i] - v) * k);
    return `rgba(${Math.round(m[0])}, ${Math.round(m[1])}, ${Math.round(m[2])}, ${m[3].toFixed(3)})`;
  }
  return k < 0.5 ? from : to;
}
// how far the basemap has gone from its day colours to its night ones: 0 with the sun 4 degrees up, 1 at its night
// point, 2 degrees under, in eighths so that moving the slider repaints it a few times, not on every step
const duskOf = (altitude) => Math.round(Math.min(1, Math.max(0, (4 - altitude) / 6)) * 8) / 8;
const WHOLE_CITY = { center: [9.19, 45.465], zoom: 11.3 };
const OPENING_BEARING = 58;  // degrees clockwise from north that are at the top when the site opens
const map = new maplibregl.Map({
  container: "map",
  locale: lang === "it" ? {
    "AttributionControl.ToggleAttribution": "Mostra o nascondi i crediti", "Map.Title": "Mappa",
    "NavigationControl.ResetBearing": "Torna a nord in alto", "NavigationControl.ZoomIn": "Ingrandisci",
    "NavigationControl.ZoomOut": "Riduci", "Popup.Close": "Chiudi",
  } : {},
  center: [9.1916, 45.4642],  // the Duomo, close enough for shadows
  zoom: 15.6,
  pitch: 55,
  bearing: OPENING_BEARING,
  minZoom: 9.5,
  maxZoom: 18,
  maxBounds: [[AREA[0] - 0.02, AREA[1] - 0.015], [AREA[2] + 0.02, AREA[3] + 0.015]],
  style: {
    version: 8,
    glyphs: `${base}vendor/fonts/{fontstack}/{range}.pbf`,
    sprite: iconsFor(themed()),
    sources: {
      protomaps: {
        type: "vector",
        url: `pmtiles://${base}data/basemap.pmtiles`,
        attribution: meta.sources[meta.basemap_source].attribution,
      },
    },
    layers: basemap(themed() ? "dark" : "light"),
  },
});
// a phone draws up to 9 pixels per 3 x 3 of a screen's: past 2 the eye gains little and the shadows lose smoothness
const SHARP = Math.min(window.devicePixelRatio || 1, 2);
if (matchMedia("(max-width: 800px)").matches) map.setPixelRatio(SHARP);
// the basemap's style asks for a "townhall" icon its sprite lacks: town halls take the building's
function townHallIcon() {
  const image = !map.hasImage("townhall") && map.hasImage("building") ? map.getImage("building") : null;
  if (image) map.addImage("townhall", image.data, { pixelRatio: image.pixelRatio ?? 1, sdf: image.sdf ?? false });
}
map.on("styleimagemissing", ({ id }) => { if (id === "townhall") townHallIcon(); });
map.on("styledata", townHallIcon);  // as soon as the sprite is in, before a label asks
map.addControl(new maplibregl.NavigationControl(), "top-right");
map.addControl({  // back out to all of Milan, flat and north up
  onAdd() {
    this.box = document.createElement("div");
    this.box.className = "maplibregl-ctrl maplibregl-ctrl-group";
    this.box.innerHTML = '<button type="button"><span class="maplibregl-ctrl-icon whole-city"></span></button>';
    this.box.firstChild.title = this.box.firstChild.ariaLabel = t("Whole city");
    this.box.firstChild.addEventListener("click", () => map.easeTo({ ...WHOLE_CITY, pitch: 0, bearing: 0 }));
    return this.box;
  },
  onRemove() { this.box.remove(); },
}, "top-right");
map.addControl({  // narrow screens only: About, with the theme in it
  onAdd() {
    this.box = document.createElement("div");
    this.box.className = "maplibregl-ctrl maplibregl-ctrl-group about-ctrl";
    this.box.innerHTML = '<button type="button" aria-haspopup="dialog"><span class="maplibregl-ctrl-icon gear"></span></button>';
    this.box.firstChild.title = this.box.firstChild.ariaLabel = t("About and theme");
    this.box.firstChild.addEventListener("click", () => document.getElementById("about-box").showModal());
    return this.box;
  },
  onRemove() { this.box.remove(); },
}, "top-right");
map.addControl(new maplibregl.ScaleControl(), "bottom-right");  // the legend card is bottom left

const FAVOURITES = "Favourites";
let favourites = homes.loadFavourites();
let chosen = null;  // the map on the hexagons; null is the plain map
let endShadows = () => {};  // asking for a map leaves the shadows
const described = new Set();  // "section/id" of rows showing their description: a favourite is listed twice
const folded = new Set(meta.groups);  // every visit starts with only the favourites open

const cells = new Map();  // resolution -> ids, in the order of the value arrays

function outline(cell, id) {
  return { type: "Feature", id, properties: {}, geometry: { type: "Polygon", coordinates: [h3.cellToBoundary(cell, true)] } };
}

const coloursOf = (layer) => {
  const scale = darkTheme() ? DARK_COLOURS : COLOURS;
  return layer.custom ? [...scale].reverse() : scale;
};
const noData = () => (darkTheme() ? "#61646c" : "#b9b9b9");

function paint(layer) {
  const value = ["feature-state", "v"];
  const colours = coloursOf(layer);
  const steps = ["step", value, colours[0]];
  layer.breaks.forEach((limit, i) => steps.push(limit, colours[i + 1]));
  return ["case", ["==", value, null], noData(), steps];
}

async function addHexes() {
  const below = map.getStyle().layers.find((l) => l.type === "symbol")?.id;  // street names stay on top
  for (const resolution of meta.resolutions) {
    const ids = await cached(`data/r${resolution}/cells.json`);
    cells.set(resolution, ids);
    map.addSource(`r${resolution}`, { type: "geojson", data: { type: "FeatureCollection", features: ids.map(outline) } });
    const coarse = resolution === Math.min(...meta.resolutions);
    map.addLayer({
      id: `r${resolution}`,
      type: "fill",
      source: `r${resolution}`,
      ...(coarse ? { maxzoom: SWITCH_ZOOM } : { minzoom: SWITCH_ZOOM }),
      paint: { "fill-color": noData(), "fill-opacity": 0.45, "fill-outline-color": "rgba(0,0,0,0)" },
    }, below);
  }
  map.addSource("mask", { type: "geojson", data: roundedMask() });
  map.addLayer({ id: "mask", type: "fill", source: "mask", paint: { "fill-color": pageColour(themed() ? "dark" : "light"), "fill-opacity": ["get", "a"], "fill-antialias": false } });
  map.addSource("boundary", { type: "geojson", data: "data/boundary.geojson" });
  map.addLayer({
    id: "boundary", type: "line", source: "boundary",
    paint: { "line-color": "#333", "line-width": 1.5, "line-dasharray": [3, 2] },
  });
  map.addSource("picked", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "picked", type: "line", source: "picked", paint: { "line-color": "#d81b60", "line-width": 3 } });
}

async function valuesOf(layer, resolution) {
  if (layer.custom) return scores.values(layer.id, resolution);
  if (!layer.travel) return cached(`data/r${resolution}/${layer.id}.json`);
  return cells.get(resolution).map((cell) => (minutes ? toWork(cell) : null));
}

const PLAIN_BUILDING = "#d6bd8c";  // the ochre the shadows draw them in, so zooming out does not turn them grey
const DARK_BUILDING = "#4b4f59";
let night = false;  // the shadows are on and the sun is down
let sunHeight = null;  // degrees, while the shadows are on
let lamps = 0;  // how far the street lamps have come on
let dusk = 0;  // and how far the basemap has darkened towards it, from 0 to 1
let painted = `${themed() ? 1 : 0}/false`;  // the basemap's flavour, and whether its names are lifted
let asks = 0;  // only the last map asked for gets drawn
let current = null;  // the layer on the hexagons and its values at the profile resolution

function colourBuildings() {
  if (!map.getLayer("buildings-3d")) return;
  const on = current && $("hexes").checked;
  if (on) {
    const ids = cells.get(meta.profile_resolution);
    current.values.forEach((v, i) => map.setFeatureState({ source: "buildings", sourceLayer: "t", id: ids[i] }, { v }));
  }
  map.setPaintProperty("buildings-3d", "fill-extrusion-color",
    on ? paint(current.layer) : sunHeight !== null ? plainBuilding(sunHeight) : themed() ? DARK_BUILDING : PLAIN_BUILDING);
}

// the same basemap layers in the other flavour's colours, and what was added on top to match
function colourMap() {
  const dark = night || themed() || dusk >= 0.5;  // the icons
  // the dark flavour's grey names are lost on coloured hexagons: white on a black edge there
  const lifted = dark && current !== null && $("hexes").checked;
  if (dark !== darkIcons) {
    darkIcons = dark;
    map.setSprite(iconsFor(dark));
  }
  if (map.getLayer("lighting-casing")) map.setPaintProperty("lighting-casing", "line-opacity", dark ? 1 : 0);
  const shade = night ? 1 : themed() ? 1 : dusk;  // 0 the light flavour, 1 the dark one, between the two blended
  const flavour = `${shade}/${lifted}`;
  if (flavour !== painted) {
    painted = flavour;
    const [day, dim] = shade > 0 && shade < 1 ? [basemap("light"), basemap("dark")] : [basemap(shade ? "dark" : "light")];
    for (const layer of day) {
      if (!map.getLayer(layer.id)) continue;
      if (dim) {
        const other = dim.find((l) => l.id === layer.id);
        if (other) layer.paint = Object.fromEntries(Object.entries(layer.paint ?? {}).map(([name, value]) => [name, blend(value, other.paint?.[name] ?? value, shade)]));
      }
      const names = lifted && layer.type === "symbol" && layer.layout?.["text-field"]
        ? { "text-color": "#fff", "text-halo-color": "#000", "text-halo-width": 1.4 } : {};
      for (const [name, value] of Object.entries({ ...layer.paint, ...names })) map.setPaintProperty(layer.id, name, value);
    }
  }
  for (const resolution of meta.resolutions) {
    if (!map.getLayer(`r${resolution}`)) continue;
    // see-through enough to tell where one is, more so close up
    map.setPaintProperty(`r${resolution}`, "fill-opacity", ["interpolate", ["linear"], ["zoom"], 12, dark ? 0.55 : 0.45, 15, 0.3]);
    if (current) map.setPaintProperty(`r${resolution}`, "fill-color", paint(current.layer));
  }
  if (map.getLayer("mask")) map.setPaintProperty("mask", "fill-color", pageColour(dark ? "dark" : "light", shade));
  if (map.getLayer("boundary")) map.setPaintProperty("boundary", "line-color", dark ? "#c9ccd3" : "#333");
  colourBuildings();
}

// Street lamps for the shadows after dark, from the lighting tagged in OpenStreetMap. A street with no tag is
// unknown, not dark: it glows faintly. One tagged unlit stays black.
// the warm cream of a pale wall in the sun
const LAMPS = [
  { lit: "yes", part: "halo", colour: "#f0d9a4", opacity: 0.4, width: [12, 5, 18, 34], blur: [12, 4, 18, 26] },
  { lit: "yes", part: "core", colour: "#fbeac0", opacity: 0.65, width: [12, 0.6, 18, 3], blur: [12, 0.3, 18, 2] },
  { lit: "unknown", part: "halo", colour: "#d8c499", opacity: 0.14, width: [12, 2, 18, 16], blur: [12, 2, 18, 14] },
];
const lampId = (lamp) => `glow-${lamp.lit}-${lamp.part}`;

function showLamps(strength) {
  const on = strength > 0;
  if (!places.has("lighting") || lite("glow")) return;  // no lighting tiles were built
  if (on && !map.getSource("night-lighting")) {
    map.addSource("night-lighting", tiles("lighting"));  // its own, apart from the one ticked under Places
    const zoomed = ([z1, a, z2, b]) => ["interpolate", ["exponential", 1.6], ["zoom"], z1, a, z2, b];
    const below = map.getLayer("buildings-3d") ? "buildings-3d" : map.getStyle().layers.find((l) => l.type === "symbol")?.id;
    for (const lamp of LAMPS) {
      map.addLayer({ id: lampId(lamp), type: "line", source: "night-lighting", "source-layer": "t",
        filter: ["==", ["get", "lit"], lamp.lit], layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": lamp.colour, "line-opacity": lamp.opacity, "line-width": zoomed(lamp.width),
          "line-blur": zoomed(lamp.blur) } }, below);
    }
  }
  for (const lamp of LAMPS) {
    if (!map.getLayer(lampId(lamp))) continue;
    map.setLayoutProperty(lampId(lamp), "visibility", on ? "visible" : "none");
    map.setPaintProperty(lampId(lamp), "line-opacity", lamp.opacity * strength);
  }
}

// The Comune's green surfaces, verges included, on the ground of the lit city: under the lamps and shadows.
function showGreen(on) {
  if (!places.has("managed_green") || lite("green")) return;  // no green tiles were built
  if (on && !map.getLayer("lit-green")) {
    map.addSource("lit-green", tiles("managed_green"));  // its own, apart from the one ticked under Places
    const below = [lampId(LAMPS[0]), "buildings-3d"].find((id) => map.getLayer(id));
    map.addLayer({ id: "lit-green", type: "fill", source: "lit-green", "source-layer": "t",
      paint: { "fill-color": "#7cb342" } }, below);
  }
  if (!map.getLayer("lit-green")) return;
  map.setLayoutProperty("lit-green", "visibility", on ? "visible" : "none");
  map.setPaintProperty("lit-green", "fill-opacity", night ? 0.1 : 0.35);
}

function setNight(on, altitude = 90) {
  const shadows = $("shadows").checked;
  const [wasDusk, wasLamps, wasHeight] = [dusk, lamps, sunHeight];
  dusk = on || shadows ? duskOf(altitude) : 0;
  lamps = shadows ? lampLight(altitude) : 0;  // they come on through the dusk, not all at once at its end
  sunHeight = shadows ? Math.round(altitude) : null;  // the plain buildings take the colour of the hour
  if (on === night && dusk === wasDusk && lamps === wasLamps) return sunHeight === wasHeight ? undefined : colourBuildings();
  night = on;
  colourMap();
  showLamps(lamps);
  if (map.getLayer("lit-green")) showGreen(shadows);
}

// trees beside the plain 3D buildings; the shadows draw their own
const plainTrees = treeLayer({
  map, mercator: maplibregl.MercatorCoordinate,
  treesIn: async (lat, lon, radius) => (await sceneAround(lat, lon, radius))?.trees,
});

function showBuildings(on) {
  if (on && !map.getSource("buildings")) {
    map.addSource("buildings", { ...tiles("buildings"), promoteId: { t: "c" } });  // coloured by hex cell
    map.addLayer({
      id: "buildings-3d", type: "fill-extrusion", source: "buildings", "source-layer": "t", minzoom: 13,
      paint: { "fill-extrusion-height": ["coalesce", ["get", "h"], 0], "fill-extrusion-color": PLAIN_BUILDING,
        "fill-extrusion-opacity": 0.92 },
    }, map.getStyle().layers.find((l) => l.type === "symbol")?.id);
  }
  map.setLayoutProperty("buildings-3d", "visibility", on ? "visible" : "none");
  plainTrees.show(on);
  colourBuildings();
  map.easeTo(on ? { pitch: 55, zoom: Math.max(map.getZoom(), 14.5) } : { pitch: 0, bearing: 0 });
}

async function show(id) {
  const ask = ++asks;
  const layer = id.startsWith(PREFIX) ? scores.layer(id) : byId.get(id);
  const values = await Promise.all(meta.resolutions.map((r) => valuesOf(layer, r)));
  if (ask !== asks) return;  // another map was asked for while this one loaded
  meta.resolutions.forEach((resolution, i) => {
    values[i].forEach((v, index) => map.setFeatureState({ source: `r${resolution}`, id: index }, { v }));
    map.setPaintProperty(`r${resolution}`, "fill-color", paint(layer));
  });
  current = { layer, values: values[meta.resolutions.indexOf(meta.profile_resolution)] };
  colourMap();
  legend(layer);
}

// --- places ------------------------------------------------------------------

const places = new Map(meta.overlays.map((o) => [o.id, o]));
const ticked = new Set();
const LAYERS_OF = {
  point: ["dot", "name"], area: ["fill", "line"], line: ["line"], "tiles-area": ["fill"], "tiles-line": ["line"],
};
// unlit streets are drawn black, which needs a light edge to be seen on the dark map
const partsOf = (o) => (o.id === "lighting" ? ["casing", ...LAYERS_OF[o.kind]] : LAYERS_OF[o.kind]);
const layerIds = (o) => partsOf(o).map((part) => `${o.id}-${part}`);

// layer name "t", as pipeline/web/tiles.py writes it
const tiles = (name) => ({ type: "vector", url: `pmtiles://${base}data/tiles/${name}.pmtiles` });

function addPlace(o) {
  const source = `place-${o.id}`;
  if (o.kind.startsWith("tiles")) {
    map.addSource(source, tiles(o.id));
    const from = { source, "source-layer": "t" };
    if (o.kind === "tiles-area") {
      map.addLayer({ id: `${o.id}-fill`, type: "fill", ...from, paint: { "fill-color": o.colour, "fill-opacity": 0.55 } });
    } else {
      if (o.id === "lighting") {
        map.addLayer({ id: `${o.id}-casing`, type: "line", ...from, filter: ["==", ["get", "lit"], "no"], paint: {
          "line-color": "#d5d8de", "line-opacity": themed() || night ? 1 : 0,
          "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.6, 16, 6],
        } });
      }
      map.addLayer({ id: `${o.id}-line`, type: "line", ...from, paint: {
        "line-color": ["match", ["get", "lit"], "yes", "#f9a825", "no", "#111111", "#8a8a8a"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, 0.6, 16, 3],
      } });
    }
    return;
  }
  map.addSource(source, { type: "geojson", data: `data/overlays/${o.id}.geojson` });
  if (o.kind === "area") {
    const outlineOnly = /^(area_|omi_)/.test(o.id);  // large zones would hide everything under them
    map.addLayer({ id: `${o.id}-fill`, type: "fill", source,
      paint: { "fill-color": o.colour, "fill-opacity": outlineOnly ? 0.04 : 0.45 } });
    map.addLayer({ id: `${o.id}-line`, type: "line", source, paint: { "line-color": o.colour, "line-width": 2 } });
    return;
  }
  if (o.kind === "line") {
    map.addLayer({ id: `${o.id}-line`, type: "line", source, layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": o.colour, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 13, 2.5, 16, 5] } });
    return;
  }
  map.addLayer({ id: `${o.id}-dot`, type: "circle", source, paint: {
    "circle-color": o.colour,
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 13, 4.5, 16, 8],
    "circle-stroke-color": "#fff",
    "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 10, 0.5, 15, 2],
  } });
  map.addLayer({ id: `${o.id}-name`, type: "symbol", source, minzoom: 15,
    layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12,
      "text-offset": [0, 0.9], "text-anchor": "top", "text-optional": true },
    paint: { "text-color": "#111", "text-halo-color": "#fff", "text-halo-width": 1.5 } });
}

function setPlace(id, on) {
  const o = places.get(id);
  if (on) ticked.add(id);
  else ticked.delete(id);
  if (!map.getSource(`place-${id}`)) addPlace(o);
  for (const layer of layerIds(o)) map.setLayoutProperty(layer, "visibility", on ? "visible" : "none");
  // points stay above shapes, whatever the order they were ticked in
  for (const other of meta.overlays.filter((p) => p.kind === "point" && map.getSource(`place-${p.id}`))) {
    for (const layer of layerIds(other)) map.moveLayer(layer);
  }
  map.moveLayer("picked");
  about();
}

// the ticked place under the cursor; points win over the shapes below them
function placeAt(at) {
  const clickable = [...ticked].map((id) => places.get(id))
    .filter((o) => !/^(area_|omi_)/.test(o.id) || o.id === "omi_zones")
    .filter((o) => !o.kind.startsWith("tiles"))
    .map((o) => `${o.id}-${{ point: "dot", line: "line", area: "fill" }[o.kind]}`);
  const hit = clickable.length ? map.queryRenderedFeatures(at, { layers: clickable })[0] : undefined;
  return hit ? { overlay: places.get(hit.source.slice("place-".length)), ...hit.properties } : null;
}

function popup(lngLat, { overlay, name, detail }) {
  const under = [name ? overlay.title : null, detail].filter(Boolean).join(" · ");
  const text = el("div", {}, el("strong", { textContent: name ?? overlay.title }),
    el("div", { className: "muted", textContent: under }));
  new maplibregl.Popup().setLngLat(lngLat).setDOMContent(text).addTo(map);
}

// --- sidebar and legend ------------------------------------------------------

function swatch(colour) {
  const node = el("span", { className: "swatch" });
  node.style.background = colour;
  return node;
}

// the colour key sits on the map; what the layer means is in the sidebar
function legend(layer) {
  const short = (v) => (layer.unit === "share" ? `${Math.round(v * 100)}%` : number(v));
  const ramp = coloursOf(layer).map((colour, i) => {
    const step = el("span", {
      title: i === 0 ? t("under {value}", { value: short(layer.breaks[0]) })
        : i === 4 ? t("{value} or more", { value: short(layer.breaks[3]) })
        : t("{from} to {to}", { from: short(layer.breaks[i - 1]), to: short(layer.breaks[i]) }),
    });
    step.style.background = colour;
    return step;
  });
  fade($("legend"));
  $("legend").replaceChildren(
    el("h2", { textContent: layer.title }),
    el("div", { className: "ramp" }, ...ramp),
    el("div", { className: "ticks" }, ...layer.breaks.map((v) => el("span", { textContent: short(v) }))),
    el("div", { className: "legend-foot" },
      el("span", {}, swatch(noData()), t("no data")),
      el("span", { textContent: [layer.custom ? t("higher is better") : layer.unit === "share" ? "" : t(layer.unit),
        layer.city_only ? t("city only") : ""].filter(Boolean).join(" · ") })),
  );
}

// what a map means, shown under its row
function info(layer) {
  return [
    el("p", { textContent: `${layer.description[0].toUpperCase()}${layer.description.slice(1)}` }),
    el("p", {
      textContent: layer.city_only
        ? t("City only: nothing is known in the 2 km ring outside the dashed boundary.")
        : t("Outside the dashed boundary (2 km ring) coverage is partial."),
    }),
    ...(layer.note ? [el("p", { textContent: layer.note })] : []),
    ...(layer.id.startsWith("omi_") ? [el("p", { textContent: t("OMI semester: {semester}.", { semester: meta.omi_semester }) })] : []),
    el("p", { className: "source", textContent: t("Sources: {sources}", { sources: credits(layer.sources) }) }),
  ];
}

// --- the list of maps ---------------------------------------------------------

const sectionOf = (id) => (favourites.includes(id) ? FAVOURITES : byId.get(id).group);

function choose(id) {
  endShadows();
  chosen = id;
  showHexes(Boolean(id));
  markRows();
  scores.draw();
  if (id) return show(id);
  asks += 1;  // a map still loading is no longer wanted
  current = null;
  colourMap();
}

// A click on a title shows the map and opens its description alone; on the map already in view it closes it.
function clickTitle(id, key, row) {
  const inView = id === chosen && $("hexes").checked;  // not under the shadows
  if (inView && described.has(key)) {
    described.delete(key);
    markRows();
    return;
  }
  described.clear();
  described.add(key);
  holdStill(row);
  if (inView) markRows();
  else choose(id);
}

function holdStill(node) {
  const scroller = $("side-body");
  const top = node.getBoundingClientRect().top;
  const until = performance.now() + 300;  // longer than the transition in style.css
  const step = () => {
    scroller.scrollTop += node.getBoundingClientRect().top - top;
    if (performance.now() < until) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function markRows() {
  $("plain-row").classList.toggle("chosen", chosen === null);
  $("plain").setAttribute("aria-pressed", String(chosen === null));
  for (const item of $("layers").querySelectorAll("li")) {
    const open = described.has(item.dataset.key);
    item.classList.toggle("chosen", item.dataset.id === chosen);
    item.classList.toggle("open", open);
    const title = item.querySelector(".map-row");
    title.setAttribute("aria-pressed", String(item.dataset.id === chosen));
    title.setAttribute("aria-expanded", String(open));
  }
}

function star(layer, section) {
  const on = favourites.includes(layer.id);
  const label = on ? t("Remove from favourites: {title}", { title: layer.title })
    : t("Add to favourites: {title}", { title: layer.title });
  const node = el("button", { type: "button", className: "star", textContent: on ? "★" : "☆", title: label });
  node.setAttribute("aria-label", label);
  node.setAttribute("aria-pressed", String(on));
  node.dataset.key = `${section}/${layer.id}/star`;
  node.addEventListener("click", () => {
    // keep what is under the pointer in place while the favourites above grow or shrink
    const scroller = $("side-body");
    const key = `${section}/${layer.id}`;
    const at = () => $("layers").querySelector(`[data-key="${CSS.escape(key)}"]`)?.getBoundingClientRect().top;
    const before = at();
    favourites = on ? favourites.filter((id) => id !== layer.id) : [...favourites, layer.id];
    homes.saveFavourites(favourites);
    toast(t(on ? "Removed from favourites: {title}" : "Added to favourites: {title}", { title: layer.title }));
    if (on) described.delete(`${FAVOURITES}/${layer.id}`);
    drawLayers();
    const after = at();
    if (before !== undefined && after !== undefined) scroller.scrollTop += after - before;
  });
  return node;
}

function mapRow(layer, section) {
  const key = `${section}/${layer.id}`;
  const off = layer.travel && !minutes;
  const title = el("button", { type: "button", className: "map-row", disabled: off,
    textContent: off ? t("{title} (set work first)", { title: layer.title }) : layer.title });
  title.dataset.key = key;
  const item = el("li", {},
    el("div", { className: "map-line" }, title, star(layer, section)),
    el("div", { className: "drawer" }, el("div", {}, el("div", { className: "about-map" }, ...info(layer)))));
  Object.assign(item.dataset, { key, id: layer.id, words: layer.title.toLowerCase() });
  title.addEventListener("click", () => clickTitle(layer.id, key, title));
  return item;
}

function drawLayers() {
  const box = $("layers");
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const colourable = meta.layers.filter((l) => l.colour);
  const sections = [
    [FAVOURITES, favourites.map((id) => colourable.find((l) => l.id === id)).filter(Boolean)],
    ...meta.groups.map((name) => [name, colourable.filter((l) => l.group === name)]),
  ];
  box.replaceChildren(...sections.filter(([, rows]) => rows.length).map(([name, rows]) => {
    const heading = el("button", { type: "button", className: "fold", textContent: t(name) });
    heading.dataset.key = `fold/${name}`;
    const section = el("section", {}, el("h2", { className: "group" }, heading),
      el("div", { className: "folder" }, el("div", {}, el("ul", { className: "maps" }, ...rows.map((layer) => mapRow(layer, name))))));
    section.dataset.name = name;
    heading.addEventListener("click", () => {
      if (!folded.delete(name)) folded.add(name);
      search();
    });
    return section;
  }));
  markRows();
  search();
  if (focused) [...box.querySelectorAll("button")].find((b) => b.dataset.key === focused)?.focus({ preventScroll: true });
}

// show what the search box asks for; while searching, closed groups open
function search() {
  const wanted = $("search").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let found = 0;
  for (const section of $("layers").children) {
    let shown = 0;
    for (const item of section.querySelectorAll("li")) {
      item.hidden = !wanted.every((word) => item.dataset.words.includes(word));
      if (!item.hidden) shown += 1;
    }
    const open = wanted.length > 0 || !folded.has(section.dataset.name);
    section.hidden = !shown;
    section.querySelector(".folder").classList.toggle("shown", open);
    section.querySelector(".fold").setAttribute("aria-expanded", String(open));
    found += shown;
  }
  $("no-match").hidden = found > 0;
}

// bring a map chosen elsewhere into view
function reveal(id) {
  const section = sectionOf(id);
  $("search").value = "";
  folded.delete(section);
  const key = `${section}/${id}`;
  described.clear();
  described.add(key);
  markRows();
  $("layers").classList.add("still");  // the row has to be in its place before it can be scrolled to
  search();
  $("layers").querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
  requestAnimationFrame(() => $("layers").classList.remove("still"));
}

function credits(ids) {
  const found = ids.map((id) => meta.sources[id]).map((s) => `${s.attribution} (${s.licence ?? t("licence not stated")})`);
  return [...new Set(found)].join("; ");
}

function about() {
  const used = [
    ...meta.layers.filter((l) => !l.travel || minutes).flatMap((l) => l.sources),
    ...[...ticked].flatMap((id) => places.get(id).sources),
    meta.basemap_source,
  ];
  const notes = [...ticked].map((id) => places.get(id)).filter((o) => o.note);
  $("about").replaceChildren(
    ...notes.map((o) => el("p", { textContent: `${o.title}: ${o.note}` })),
    el("p", { textContent: t("Data snapshot {snapshot}. Empty means no data, never zero.", { snapshot: meta.snapshot }) }),
    el("p", { textContent: t("Sources: {sources}", { sources: credits(used) }) }),
  );
  $("clear-places").disabled = !ticked.size;
  $("places-count").textContent = ticked.size ? t("{n} shown", { n: ticked.size }) : t("Nothing shown");
}

const TABS = ["colour", "places", "houses", "scores"];
// the new pane slides in from the side its tab is on (not when the tab is already the one shown)
function tab(name) {
  const from = TABS.find((other) => !$(`pane-${other}`).hidden);
  if (from && from !== name && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const side = TABS.indexOf(name) > TABS.indexOf(from) ? 1 : -1;
    $(`pane-${name}`).animate(
      [{ opacity: 0, transform: `translateX(${28 * side}px)` }, { opacity: 1, transform: "none" }],
      { duration: 240, easing: "cubic-bezier(.2,.8,.3,1)" },
    );
  }
  for (const other of TABS) {
    $(`tab-${other}`).setAttribute("aria-selected", String(other === name));
    $(`pane-${other}`).hidden = other !== name;
  }
}

// the chips the search box asks for, and the groups that still have one
function searchPlaces() {
  const wanted = $("places-search").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let found = 0;
  for (const chips of $("places").querySelectorAll(".chips")) {
    let shown = 0;
    for (const chip of chips.children) {
      chip.hidden = !wanted.every((word) => chip.textContent.toLowerCase().includes(word));
      if (!chip.hidden) shown += 1;
    }
    chips.hidden = chips.previousElementSibling.hidden = !shown;
    found += shown;
  }
  $("places-no-match").hidden = found > 0;
}

const scores = indicatorsTab({
  el, meta, byId,
  values: (id) => valuesOf(byId.get(id), meta.profile_resolution),
  column: (id, resolution) => valuesOf(byId.get(id), resolution),
  ids: (resolution) => cells.get(resolution),
  usable: (layer) => !layer.travel || Boolean(minutes),
  favourites: () => favourites,
  chosen: () => chosen,
  show: (id) => choose(id),
  toast,
  iconButton,
  dropped: (id) => {
    if (chosen === id) choose(null);
    refreshSpots();
  },
  changed: (id, filled) => {
    if (!filled) {
      if (chosen === id) choose(null);
    } else if (chosen === id) show(id);  // not choose(): that redraws the list under the pointer
    else choose(id);
    refreshSpots();
  },
});

// houses and the open panel carry the scores too
function refreshSpots() {
  drawHouses();
  if (opened && !$("panel").hidden) open(...opened);
}

function sidebar() {
  for (const name of TABS) {
    $(`tab-${name}`).addEventListener("click", () => {
      if (!narrow()) return tab(name);
      // the tabs are the sheet's handle: the one already open closes it
      const open = $("side").classList.contains("closed") || $(`pane-${name}`).hidden;
      tab(name);
      if (open) {
        closePanel();
        foldCard(true);
      }
      collapse(!open);
    });
  }
  $("tab-scores").addEventListener("click", () => scores.draw());  // favourites may have changed

  for (const name of meta.groups) {
    const chips = meta.overlays.filter((o) => o.group === name).map((o) => {
      const input = el("input", { type: "checkbox", value: o.id, disabled: true });  // until the map is ready
      input.addEventListener("change", () => setPlace(o.id, input.checked));
      const dot = el("span", { className: o.kind.endsWith("area") ? "dot area" : o.kind === "line" ? "dot line" : "dot" });
      dot.style.background = o.colour;
      return el("label", { className: "chip" }, input, dot, o.title);
    });
    if (chips.length) $("places").append(el("h2", { textContent: t(name) }), el("div", { className: "chips" }, ...chips));
  }
  $("search").addEventListener("input", search);
  $("places-search").addEventListener("input", searchPlaces);
  drawLayers();
  $("clear-places").addEventListener("click", () => {
    for (const input of $("places").querySelectorAll("input:checked")) {
      input.checked = false;
      setPlace(input.value, false);
    }
  });
  about();
}

function showHexes(on) {
  $("legend").hidden = !on;
  for (const resolution of meta.resolutions) {
    if (map.getLayer(`r${resolution}`)) map.setLayoutProperty(`r${resolution}`, "visibility", on ? "visible" : "none");
  }
  colourMap();
}

// --- profile -----------------------------------------------------------------

async function profile(cell) {
  const parent = h3.cellToParent(cell, meta.chunk_resolution);
  let chunk;
  try {
    chunk = await cached(`data/profiles/${parent}.json`);
  } catch {
    return null;
  }
  const row = chunk.cells[cell];
  if (!row) return null;
  const values = Object.fromEntries(chunk.columns.map((name, i) => [name, row[i]]));
  // undefined without a work point, null if work cannot be reached from here
  return { values, commute: minutes ? toWork(cell) : undefined };
}

function table(head, rows) {
  return el("table", {},
    ...(head ? [el("thead", {}, el("tr", {}, ...head.map((text) => el("th", { textContent: text }))))] : []),
    el("tbody", {}, ...rows));
}

// the nearest places the panel lists; near-duplicates (bar and pub within "bar, pub or club") are left out
const NEAREST = [
  ["Transport", ["metro", "rail", "tram_stop", "bus_stop", "bikemi", "carsharing", "bike_lane"]],
  ["Daily needs", ["supermarket", "discount", "fullsize", "express", "convenience", "park"]],
  ["Health", ["pharmacy", "gp", "clinic", "hospital"]],
  ["Schools", ["nursery", "preschool", "primary", "middle", "high", "school_any"]],
  ["Night and surroundings", ["nightlife", "nightclub", "regeneration"]],
];

// many sources write names all in capitals, or all in lower case
function tidy(name) {
  if (!name || (name !== name.toUpperCase() && name !== name.toLowerCase())) return name ?? "";
  return name.toLowerCase().replace(/(^|[\s\-'’./("])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase());
}

const known = (value) => value !== null && value !== undefined;

function tile(label, value, unit, under, wide) {
  return el("div", { className: wide ? "tile wide" : "tile" },
    el("div", { className: "label", textContent: label }),
    el("div", { className: "value" }, value, unit ? el("small", { textContent: unit }) : null),
    under ? el("div", { className: "muted one-line", textContent: under, title: under }) : null);
}

function summary(values, commute) {
  const walk = (category, label) => {
    const minutes = values[`${category}_min`];
    return known(minutes)
      ? tile(label, String(Math.round(minutes)), t("min walk"), tidy(values[`${category}_nearest`]))
      : tile(label, "–", "", t("no data"));
  };
  const [low, high] = [values.omi_sale_min, values.omi_sale_max];
  return keyed("tiles", el("div", { className: "tiles" },
    walk("metro", t("Metro")),
    walk("supermarket", t("Supermarket")),
    walk("park", t("Park")),
    commute === undefined ? walk("tram_stop", t("Tram stop"))
      : known(commute) ? tile(t("To work"), String(commute), "min", t("by transit and on foot"))
      : tile(t("To work"), "–", "", t("no way within 2 hours")),
    known(low)
      ? tile(t("OMI sale range"), `${number(low)} – ${number(high)}`, "€/m²",
        t("Zone {zone}, {semester}", { zone: values.omi_zone, semester: meta.omi_semester }), true)
      : tile(t("OMI sale range"), "–", "", t("no range here"), true)));
}

function placeRow(category, values) {
  const counts = [5, 10, 15].map((b) => number(values[`${category}_n${b}`]));
  const name = tidy(values[`${category}_nearest`]);
  return keyed(`place:${category}`, el("div", { className: "place", title: `${name}\n${t("Within 5 / 10 / 15 min: {counts}", { counts: counts.join(" / ") })}` },
    el("div", { className: "what" },
      el("div", { textContent: t(meta.walks[category]) }),
      el("div", { className: "muted one-line", textContent: name })),
    el("div", { className: "when" },
      el("div", { textContent: t("{n} min", { n: Math.round(values[`${category}_min`]) }) }),
      el("div", { className: "muted", textContent: t("{n} in 10", { n: counts[1] }) }))));
}

function figure(layer, value) {
  const bar = layer.unit === "share" && known(value) && value >= 0 ? el("div", {}) : null;
  if (bar) bar.style.width = `${Math.min(value, 1) * 100}%`;
  return keyed(`figure:${layer.id}`, el("div", { className: "figure", title: layer.description },
    el("div", { className: "head" },
      el("span", { textContent: layer.title }),
      el("span", { textContent: formatted(value, layer.unit) })),
    bar ? el("div", { className: "meter" }, bar) : null));
}

// The panel stays as it was left when another spot is shown: the same sections open, the same rows in view.
const folds = new Map();  // section -> open, as last set by hand

function keyed(key, node) {
  node.dataset.key = key;
  return node;
}

function section(key, open, className, ...children) {
  const node = el("details", { className, open: folds.get(key) ?? open }, ...children);
  node.addEventListener("toggle", () => folds.set(key, node.open));
  return keyed(key, node);
}

const folding = (name, open, rows, label) =>
  section(`fold:${name}`, open, "section", el("summary", { textContent: label }), ...rows);

// What the eye is on: the blocks and figure rows starting above the middle of the panel, nearest first, with
// how far below its top each one is. Place rows do not count: they change order from spot to spot.
function inView() {
  const panel = $("panel");
  if (panel.hidden || !panel.scrollTop) return [];
  const { top, height } = panel.getBoundingClientRect();
  return [...$("profile").querySelectorAll("[data-key]:not([data-key^='place:'])")]
    .filter((node) => node.checkVisibility() && node.getBoundingClientRect().top <= top + height / 2)
    .map((node) => ({ key: node.dataset.key, offset: node.getBoundingClientRect().top - top }))
    .reverse();
}

// put the first of those that this spot also has back where it was
function backTo(seen) {
  const panel = $("panel");
  const top = panel.getBoundingClientRect().top;
  const rows = new Map([...$("profile").querySelectorAll("[data-key]")].map((node) => [node.dataset.key, node]));
  const found = seen.find(({ key }) => rows.get(key)?.checkVisibility());
  if (found) panel.scrollTop += rows.get(found.key).getBoundingClientRect().top - top - found.offset;
  else panel.scrollTop = 0;
}

// --- sun ---------------------------------------------------------------------

const YEAR = new Date().getFullYear();
const NEAR_EDGE_M = 500;  // buildings are known inside the city only

// the buildings and public trees within reach of a spot, or null if the site has none built yet
async function sceneAround(lat, lon, radius = sun.RADIUS_M) {
  let index;
  try {
    index = await cached("data/sun/index.json");
  } catch {
    return null;
  }
  const known = new Set(index.cells);
  // a ring of cells adds some 750 m of reach
  const ring = Math.max(1, Math.ceil(radius / 750));
  const cells = h3.gridDisk(h3.latLngToCell(lat, lon, index.resolution), ring).filter((c) => known.has(c));
  const chunks = await Promise.all(cells.map((c) => cached(`data/sun/${c}.json`)));
  return { volumes: sun.around(chunks, lat, lon, radius), trees: sun.treesAround(chunks, lat, lon, radius) };
}

async function nearCityLine(lat, lon) {
  const { geometry } = await cached("data/boundary.geojson");
  const rings = geometry.type === "Polygon" ? geometry.coordinates : geometry.coordinates.flat();
  const east = sun.M_PER_DEG_LON * Math.cos((lat * Math.PI) / 180);
  return rings.some((ring) => ring.some(([x, y]) =>
    Math.hypot((x - lon) * east, (y - lat) * sun.M_PER_DEG_LAT) < NEAR_EDGE_M));
}

const hoursText = (hours) => (hours ? `${number(Math.round(hours * 10) / 10)} h` : t("none"));

function chooser(label, options, value, changed) {
  const select = el("select", {}, ...options.map(([v, text]) => el("option", { value: v, textContent: text })));
  select.value = value;
  select.addEventListener("change", () => changed(select.value));
  return el("label", { className: "field" }, label, select);
}

// The 3-30-300 rule of thumb for greenery at home: 3 trees in sight, 30% tree canopy around, a park within
// 300 m, here about 4 minutes' walk. Only public trees are known, so the first two can only be too low. The
// canopy gets no verdict: with public trees alone hardly any spot reaches 30%, so its rank says more.
const PARK_MINUTES = 4;

function rule(seen, canopy, park) {
  const row = (title, value, verdict) => el("div", { className: "figure" }, el("div", { className: "head" },
    el("span", { textContent: title }),
    el("span", { textContent: known(value) ? `${value} · ${verdict}` : t("no data") })));
  const met = (yes) => t(yes ? "met" : "not met");
  const below = meta.canopy_percentiles.filter((p) => p < canopy).length;
  return [
    row(t("3 trees in sight"), seen, met(seen >= 3)),
    row(t("Tree canopy (rule: 30%)"), known(canopy) ? formatted(canopy, "share") : canopy,
      t("above {n}% of the city", { n: Math.min(99, below) })),
    row(t("Park within 300 m"), known(park) ? t("{n} min walk", { n: Math.round(park) }) : park,
      met(Math.round(park) <= PARK_MINUTES)),
  ];
}

// floor and facing are saved with a house; on any other spot they last until the next one is shown
// Returns the Sun block and, inside the city, the one on greenery, which depends on the floor and side too.
function sunSection({ lat, lon, inCity, scene, edge }, house, { tree_canopy_share: canopy, park_min: park }) {
  const chosen = { floor: house?.floor ?? null, facing: house?.facing ?? null };
  const body = el("div", {});
  const note = (text) => el("p", { className: "muted", textContent: text });
  const green = el("div", {});
  const draw = () => {
    const found = sun.report(scene.volumes, { lat, lon, year: YEAR, trees: scene.trees, ...chosen });
    green.replaceChildren(...rule(found.treesSeen, canopy, park),
      note(t("Public trees only, within 50 m for the first: courtyards and gardens are not counted. Park of any size.")));
    body.replaceChildren(...[
      ...found.days.map((day) => {
        const spans = sun.joined(day.intervals).map(([a, b]) => `${sun.clock(a)}–${sun.clock(b)}`).join(", ") || t("no direct sun");
        return el("div", { className: "figure" },
          el("div", { className: "head" },
            el("span", { textContent: t(day.label) }), el("span", { textContent: hoursText(day.hours) })),
          el("div", { className: "muted one-line", textContent: spans, title: spans }),
          day.treeHours ? note(t("Of which {hours} through tree crowns.", { hours: hoursText(day.treeHours) })) : null);
      }),
      found.walled ? note(chosen.facing ? t("No outside wall found on that side.") : t("No outside wall found on any side.")) : null,
      chosen.facing ? null : note(t("Any side: sun reaching at least one side of the building, the best case.")),
      found.tooHigh ? note(t("The building here is about {n} m: lower than this floor.", { n: Math.round(found.height) })) : null,
      found.height === null ? note(t("No building at this spot: seen from open ground.")) : null,
      edge ? note(t("Near the city line: buildings beyond it are unknown, so sun may be overstated.")) : null,
      note(t("Possible direct sun: private trees, balconies and clouds are not counted.")),
    ].filter(Boolean));
  };
  const change = (field) => (value) => {
    chosen[field] = value === "" ? null : field === "floor" ? Number(value) : value;
    if (house) {
      Object.assign(house, chosen);
      homes.save(houses);
      drawHouses();
    }
    draw();
  };
  let content;
  if (!inCity || scene === null) {
    content = [note(inCity ? t("Building outlines are not built yet: run `uv run python -m pipeline.web`.")
      : t("No building data outside the city."))];
  } else {
    const floors = [["", t("{floor} (assumed)", { floor: sun.DEFAULT_FLOOR })],
      ...Array.from({ length: 31 }, (_, i) => [String(i), i ? String(i) : t("ground")])];
    const facings = [["", t("any side")], ["N", t("north")], ["E", t("east")], ["S", t("south")], ["W", t("west")]];
    draw();
    content = [el("div", { className: "pair" },
      chooser(t("Floor"), floors, String(chosen.floor ?? ""), change("floor")),
      chooser(t("Windows face"), facings, chosen.facing ?? "", change("facing"))), body];
  }
  return {
    sun: section("sun", false, "section", el("summary", { textContent: t("Sun") }), ...content),
    green: inCity && scene !== null
      ? section("trees", false, "section", el("summary", { textContent: t("Trees and green") }), green) : null,
  };
}

async function sunAt(lat, lon, inCity) {
  const scene = inCity ? await sceneAround(lat, lon) : null;
  return { lat, lon, inCity, scene, edge: inCity && await nearCityLine(lat, lon) };
}

// --- rotation ----------------------------------------------------------------

const TURN_DEGREES_PER_S = 2;
let turning = 0;  // the animation frame asked for, while the map turns
let touched = false;

function rotate(on) {
  $("rotate").setAttribute("aria-pressed", String(on));
  cancelAnimationFrame(turning);
  turning = 0;
  if (!on) return;
  let last;
  const step = (now) => {
    // marked as its own, so that the shadows do not look for new buildings on every frame
    if (last !== undefined) map.setBearing(map.getBearing() + (TURN_DEGREES_PER_S * Math.min(now - last, 100)) / 1000, { auto: true });
    last = now;
    turning = requestAnimationFrame(step);
  };
  turning = requestAnimationFrame(step);
}

// Day and time do not: watching the shadows move while the city turns is the point.
// Using anything else stops it, before the control acts: a turning map would cut a flight to a house short.
for (const type of ["pointerdown", "keydown", "wheel"]) {
  document.addEventListener(type, (event) => {
    if (event.target.closest?.("#rotate, #shadow-controls")) return;
    touched = true;
    if (turning) rotate(false);
  }, { capture: true, passive: true });
}

// The map shows hexagons, shadows or neither, flat or in 3D. Shadows need the 3D buildings and would drown
// under the hexagons, so they come with 3D, with no choice of flat; leaving them for a map goes back to flat.
function viewControls() {
  const shadows = shadowLayer({
    map, mercator: maplibregl.MercatorCoordinate, sceneIn: sceneAround,
    streets: () => (map.getSource("night-lighting") ? map.querySourceFeatures("night-lighting", { sourceLayer: "t" }) : []),
    say: (text) => { $("shadow-note").textContent = text; },
    dark: setNight,
    drawing: (own) => {
      if (map.getLayer("buildings-3d")) {
        map.setLayoutProperty("buildings-3d", "visibility", !own && $("buildings").checked ? "visible" : "none");
        plainTrees.show(!own && $("buildings").checked);
      }
    },
  });
  const [date, time, toggle] = [$("shadow-date"), $("shadow-time"), $("shadows")];
  date.value = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
  // and the hour it is now, on Milan's clock, to the slider's ten minutes
  const [hour, minute] = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" })
    .format(new Date()).split(":").map(Number);
  time.value = hour * 60 + minute - (minute % 10);
  const changed = () => {
    $("shadow-clock").textContent = sun.clock(Number(time.value));
    if (date.value) shadows.set({ date: date.value, minutes: Number(time.value) });
  };
  date.addEventListener("change", changed);
  time.addEventListener("input", changed);
  let lit = false;  // the shadows are on
  const depth = (three) => {
    $(three ? "buildings" : "flat").checked = true;
    showBuildings(three);
  };
  $("hexes").addEventListener("change", () => endShadows());
  $("shadows").addEventListener("change", () => {
    lit = true;
    showHexes(false);
    depth(true);
    $("depth-row").hidden = true;
    $("shadow-controls").hidden = false;
    changed();
    shadows.show(true);
    showGreen(true);
  });
  $("flat").addEventListener("change", () => showBuildings(false));
  $("buildings").addEventListener("change", () => showBuildings(true));
  $("shadows").disabled = false;
  $("buildings").disabled = false;
  endShadows = () => {
    if (!lit) return;
    lit = false;
    $("shadow-controls").hidden = true;
    $("depth-row").hidden = false;
    shadows.show(false);
    showGreen(false);
    $("hexes").checked = true;
    depth(false);
    showHexes(chosen !== null);
    map.easeTo({ ...WHOLE_CITY, pitch: 0, bearing: 0 });  // maps are read across the city
  };
}

function render({ values, commute: toHere }, marks, house, sunlight) {
  const commute = house?.work ? undefined : toHere;  // the time from work to itself says nothing
  const seen = inView();
  const out = [el("h2", { textContent: house ? house.address : t("This spot") })];
  if (house) out.push(...houseFigures(house, values));
  if (!values.in_city) {
    out.push(el("p", { className: "warning", textContent: t("Outside the city: partial coverage. School levels here are not comparable with the city's.") }));
  }
  out.push(summary(values, commute));
  out.push(...marks.map(scoreRows));
  if (known(commute)) out.push(el("p", { className: "muted", textContent: t("Time to work: rail times are approximate.") }));

  let listed = 0;
  for (const [name, categories] of NEAREST) {
    // "any school" repeats the levels inside the city; outside, levels are often unknown
    const rows = categories
      .filter((c) => known(values[`${c}_min`]) && !(c === "school_any" && values.in_city))
      .sort((a, b) => values[`${a}_min`] - values[`${b}_min`])
      .map((c) => placeRow(c, values));
    listed += rows.length;
    if (rows.length) out.push(folding(name, true, rows, t(name)));
  }
  if (!listed) out.push(el("p", { className: "muted", textContent: t("No walking data: this cell is too far from any path.") }));

  const walking = new Set(Object.keys(meta.walks).map((c) => `${c}_min`));
  const { sun: sunBlock, green } = sunSection(sunlight, house, values);
  out.push(sunBlock, ...(green ? [green] : []));
  for (const group of meta.groups) {
    const rows = meta.layers
      .filter((l) => l.group === group && !l.travel && !walking.has(l.id))
      .map((l) => figure(l, values[l.id]));
    if (rows.length) out.push(folding(`${group}: figures`, false, rows, t("{group}: figures", { group: t(group) })));
  }
  out.push(el("p", { className: "muted", textContent: t("Hover a row for more. OMI semester {semester}; snapshot {snapshot}.",
    { semester: meta.omi_semester, snapshot: meta.snapshot }) }));
  $("profile").replaceChildren(...out);
  backTo(seen);
}

const narrow = () => matchMedia("(max-width: 800px)").matches;
const sheet = initSheet({
  side: $("side"), grip: $("grip"), tabs: $("tabs"), narrow,
  // pulled open by hand, it is a menu again: a spot's panel and the open card make way, as for a tab
  onChange: (name, before) => {
    haptic(8);
    if (before === "peek" && name !== "peek") {
      closePanel();
      foldCard(true);
    }
  },
});

// narrow screens only: the side bar is a sheet there, and closed it is just its tabs
function collapse(closed) {
  if (closed) sheet.snap("peek");
  else if (sheet.current() === "peek") sheet.snap("half");  // already half or full: it stays
}

// the card grows out of its button and shrinks back into it: it is held at its foot, left, where the button is
function foldCard(folded) {
  const card = $("card");
  if (card.classList.contains("folded") === folded) return;
  const shape = () => {
    const { width, height } = card.getBoundingClientRect();
    return { width: `${width}px`, height: `${height}px`, padding: getComputedStyle(card).padding, overflow: "hidden" };
  };
  const from = shape();  // midway, if it is still moving
  for (const moving of card.getAnimations()) if (moving.id === "fold") moving.cancel();
  card.classList.toggle("folded", folded);
  $("card-toggle").setAttribute("aria-expanded", String(!folded));
  if (!narrow() || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  card.animate([from, shape()], { id: "fold", duration: 220, easing: "ease" });
}

function closePanel() {
  $("panel").hidden = true;
  asked = null;
  opened = null;
  markSelected();
  if (map.getSource("picked")) pick(null);
}

// the panel lies over the map: a spot it would cover, as it comes in, is brought back into sight
function openPanel(lat, lon) {
  const panel = $("panel");
  const came = panel.hidden;
  panel.hidden = false;
  if (narrow()) {
    collapse(true);  // one sheet at a time
    foldCard(true);
  }
  if (!came || map.isMoving()) return;
  const box = map.getContainer().getBoundingClientRect();
  const at = map.project([lon, lat]);
  // offsets, not the bounding box: the panel is still sliding
  const over = narrow() ? box.top + at.y - panel.offsetTop + 80 : box.left + at.x - panel.offsetLeft + 80;
  if (over > 0) map.panBy(narrow() ? [0, over] : [over, 0]);
}

function pick(cell) {
  map.getSource("picked").setData(cell
    ? { type: "FeatureCollection", features: [outline(cell, 0)] }
    : { type: "FeatureCollection", features: [] });
}

const scoresOf = ({ values, commute }) => scores.at((layer) => (layer.travel ? commute ?? null : values[layer.id]));

// a score on the colour it has on the map, where an indicator's hexagons step at every fifth
function scoreBadge(total) {
  if (total === null) return el("strong", { textContent: t("no data") });
  const step = [0.2, 0.4, 0.6, 0.8].filter((edge) => total >= edge).length;
  const badge = el("strong", { className: "badge", textContent: two(total) });
  // the map's colour for this step, softened towards the card
  badge.style.background = `color-mix(in srgb, ${coloursOf({ custom: true })[step]} 42%, var(--surface))`;
  return badge;
}

// one of the owner's indicators at a spot, with what each ingredient brought
function scoreRows({ name, total, parts }) {
  const line = ({ layer, value, rank, weight }) => {
    const bar = el("div", {});
    bar.style.width = `${(rank ?? 0) * 100}%`;
    return keyed(`score:${name}:${layer.id}`, el("div", { className: "figure" },
      el("div", { className: "head" },
        el("span", { textContent: t("{title} (weight {weight})", { title: layer.title, weight }) }),
        el("span", { textContent: `${formatted(layer.unit === "min" && known(value) ? Math.round(value) : value ?? null, layer.unit)} → ${rank === null ? t("no data") : two(rank)}` })),
      el("div", { className: "meter" }, bar)));
  };
  return section(`score:${name}`, true, "section score",
    el("summary", {}, el("span", { textContent: name }),
      scoreBadge(total)),
    ...parts.map(line));
}

let asked = null;
let opened = null;  // what the panel shows, to draw it again when work changes
async function open(lat, lon, house) {
  opened = [lat, lon, house];
  const cell = h3.latLngToCell(lat, lon, meta.profile_resolution);
  asked = cell;
  const found = await profile(cell);
  const marks = found ? await scoresOf(found) : [];
  const sunlight = found ? await sunAt(lat, lon, found.values.in_city) : null;
  if (asked !== cell) return;
  openPanel(lat, lon);
  markSelected();
  pick(found && cell);
  fade($("profile"));
  if (found) render(found, marks, house, sunlight);
  else $("profile").replaceChildren(el("p", { textContent: t("Outside the study area.") }));
}

let picking = null;  // what the next click places: a place
function pickFor(what) {
  picking = what;
  $("stage").classList.toggle("picking", Boolean(what));
  $("pick-bar").hidden = !what;
  if (what) {
    $("pick-what").textContent = t("Tap the map where the place is.");
    if (narrow()) {
      collapse(true);  // the map has to be seen to be tapped
      closePanel();
    }
  }
}

async function clicked({ lngLat, point }) {
  if (picking) {
    pickFor(null);
    const at = { lat: lngLat.lat, lon: lngLat.lng };
    if (!await addHouse(at) && narrow()) collapse(false);  // say why it was not saved
    return;
  }
  const place = placeAt(point);
  if (place) popup(lngLat, place);
  else await open(lngLat.lat, lngLat.lng);
}

// --- my houses ---------------------------------------------------------------

let editing = null;  // the id of the place whose card is open to change
let query = [];  // the words in the search bar
const pins = [];
// a short message over the map; with an action it stays longer, for a click on it
let toastTimer;
// content that is replaced comes in softly (the class restarts its animation)
function fade(node) {
  node.classList.remove("fade");
  void node.offsetWidth;
  node.classList.add("fade");
}

// a tick under the finger where the phone can give one (not iPhones: Safari has no vibration)
const haptic = (ms = 10) => {
  if (navigator.userActivation?.hasBeenActive && !matchMedia("(prefers-reduced-motion: reduce)").matches) navigator.vibrate?.(ms);
};

function toast(text, { action, run } = {}) {
  const box = $("toast");
  clearTimeout(toastTimer);
  if (!text) return box.classList.remove("show");
  haptic();
  const button = action ? el("button", { type: "button", textContent: action }) : null;
  button?.addEventListener("click", () => {
    box.classList.remove("show");
    run();
  });
  box.replaceChildren(...[el("span", { textContent: text }), button].filter(Boolean));
  box.classList.add("show");
  toastTimer = setTimeout(() => box.classList.remove("show"), action || text.length > 60 ? 6500 : 3200);
}
const say = (text) => toast(text);

function houseFigures(house, values) {
  const each = homes.perM2(house);
  const [low, high] = [values.omi_sale_min, values.omi_sale_max];
  const rows = [
    [t("Price"), house.price ? `${number(house.price)} €` : t("not given")],
    [t("Surface"), house.m2 ? `${number(house.m2)} m²` : t("not given")],
    [t("Price per m²"), each ? `${number(each)} €/m²` : t("not given")],
    [t("OMI sale range"), low ? `${number(low)} – ${number(high)} €/m²` : t("no range here")],
    ...(each ? [[t("Against OMI"), t(homes.against(each, low, high))]] : []),
  ].map(([name, text]) => el("tr", {}, el("th", { textContent: name }), el("td", { className: "value", textContent: text })));
  const link = house.url
    ? el("p", {}, el("a", { href: house.url, target: "_blank", rel: "noopener noreferrer", textContent: t("Open the listing") }))
    : null;
  return [table(null, rows), low ? el("p", { className: "muted", textContent: rangeMeaning(values) }) : null, link]
    .filter(Boolean);
}

// which homes the range is about, and whether it mixes zones (a cell's range is weighted by area)
function rangeMeaning(values) {
  const zone = meta.omi_zones[values.omi_zone];
  const own = zone && Math.abs(zone.sale_min - values.omi_sale_min) < 1 && Math.abs(zone.sale_max - values.omi_sale_max) < 1;
  return [
    t("OMI {semester}, \"Abitazioni civili\" (ordinary homes), per m² of gross floor area.", { semester: meta.omi_semester }),
    zone?.condition ? t("Zone {zone}, condition \"{condition}\".", { zone: values.omi_zone, condition: zone.condition })
      : t("Zone {zone}.", { zone: values.omi_zone }),
    own ? "" : t("This spot touches more than one zone, so the range is a blend of them."),
    t("A quotation range, not sale prices; other types and conditions differ."),
  ].filter(Boolean).join(" ");
}

// drawn in the colour of the text around them
const ICONS = {
  house: '<path d="M3 11 12 3.5 21 11"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5h4v5"/>',
  pin: '<path d="M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11Z"/><circle cx="12" cy="10" r="2.5"/>',
  pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  crosshair: '<circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  upload: '<path d="M12 16V5M7 9l5-5 5 5M5 20h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  work: '<rect x="3" y="7.5" width="18" height="12.5" rx="2"/><path d="M8.5 7.5V5.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v2"/><path d="M3 13h18"/>',
};

function icon(name) {
  const box = el("span", { className: `badge-icon ${name}`, ariaHidden: "true" });
  box.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return box;
}

// a house or the work on the map
const marker = (name, title) => el("div", { className: `pin ${name}`, title }, icon(name));

const svg = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// a round button with just its icon: the words are for screen readers and for the pointer to rest on
function iconButton(name, label, run, pressed) {
  const node = el("button", { type: "button", className: "icon-btn", title: label });
  node.setAttribute("aria-label", label);
  if (pressed !== undefined) node.setAttribute("aria-pressed", String(pressed));
  node.innerHTML = svg(name);
  node.addEventListener("click", () => run(node));
  return node;
}

function iconLink(name, label, href) {
  const node = el("a", { className: "icon-btn", href, target: "_blank", rel: "noopener noreferrer", title: label });
  node.setAttribute("aria-label", label);
  node.innerHTML = svg(name);
  return node;
}

function visit(house) {
  // on a narrow screen the panel will cover the lower part: the place goes to the middle of what stays in sight
  const covered = narrow() ? innerHeight * 0.46 + sheet.peek() : 0;  // the panel (46dvh) and the sheet's peek
  map.flyTo({ center: [house.lon, house.lat], zoom: Math.max(map.getZoom(), 15), offset: [0, -covered / 2] });
  open(house.lat, house.lon, house);
}

// Kept by what it depends on: the list is redrawn often, and working out each house again is slow.
const winters = new Map();

// the figure with what it assumes, so that two houses are not compared blindly
async function winterSun({ lat, lon, floor, facing }) {
  const key = [lat, lon, floor, facing].join();
  if (winters.has(key)) return winters.get(key);
  const scene = await sceneAround(lat, lon);
  if (scene === null) return null;
  const { hours, treeHours } = sun.report(scene.volumes,
    { lat, lon, floor, facing, year: YEAR, days: [sun.DAYS[0]], trees: scene.trees }).days[0];
  const side = { N: t("north"), E: t("east"), S: t("south"), W: t("west") }[facing] ?? t("any side");
  const level = floor === null ? t("floor {n} assumed", { n: sun.DEFAULT_FLOOR })
    : floor ? t("floor {n}", { n: floor }) : t("ground floor");
  const shown = treeHours
    ? t("{hours}, {through} of it through trees", { hours: hoursText(hours), through: hoursText(treeHours) })
    : hoursText(hours);
  winters.set(key, t("Winter sun: {hours} ({level}, {side})", { hours: shown, level, side }));
  return winters.get(key);
}

// Two parts: the pins on the map, which are always every place, and the list, which the search bar narrows down.
let drawn = 0;  // the latest list being drawn: a slower, earlier one gives way to it
let fresh = null;  // the place just added, to bring into view

function drawPins() {
  pins.splice(0).forEach((pin) => pin.remove());
  for (const house of houses) {
    const dot = marker(house.work ? "work" : "house", house.work ? t("Work: {address}", { address: house.address }) : house.address);
    dot.addEventListener("click", (event) => {
      event.stopPropagation();
      open(house.lat, house.lon, house);
    });
    pins.push(new maplibregl.Marker({ element: dot }).setLngLat([house.lon, house.lat]).addTo(map));
  }
}

const matching = (house) => query.every((word) =>
  [house.address, house.price, house.m2].join(" ").toLowerCase().includes(word));

function editor(house) {
  const field = (label, name, type, extra = {}) => el("label", { className: "field" }, label,
    el("input", { name, type, value: house[name] ?? "", autocomplete: "off", ...extra }));
  const form = el("form", { className: "edit" },
    field(t("Address"), "address", "text", { placeholder: t("Street and number") }),
    el("div", { className: "pair" }, field(t("Price €"), "price", "number", { min: 0, step: "any" }),
      field("m²", "m2", "number", { min: 0, step: "any" })),
    field(t("Listing link"), "url", "url"),
    el("label", { className: "switch" }, el("input", { type: "checkbox", name: "work", checked: Boolean(house.work) }),
      el("span", { className: "track" }), t("This is my work")),
    el("div", { className: "row" },
      el("button", { type: "submit", className: "primary", textContent: t("Save") }),
      el("button", { type: "button", className: "link", textContent: t("Cancel") })));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveEdit(house, form);
  });
  form.lastChild.lastChild.addEventListener("click", () => {
    editing = null;
    say("");
    drawList();
  });
  return form;
}

function deleteButton(house) {
  const node = iconButton("trash", t("Delete"), () => {
    if (!node.classList.contains("sure")) {
      node.classList.add("sure");
      node.textContent = t("Really delete?");
      setTimeout(() => {
        if (!node.isConnected) return;
        node.classList.remove("sure");
        node.innerHTML = svg("trash");
      }, 4000);
      return;
    }
    node.closest("li").classList.add("leaving");
    setTimeout(() => {
      houses = houses.filter((h) => h.id !== house.id);
      homes.save(houses);
      work = homes.workOf(houses);
      (house.work ? showWork() : drawHouses());
      toast(t("Deleted “{address}”", { address: house.address }), { action: t("Undo"), run: () => {
        houses = [...houses, house];
        homes.save(houses);
        work = homes.workOf(houses);
        fresh = house.id;
        showWork();
      } });
    }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180);
  });
  node.classList.add("delete");
  return node;
}

async function placeCard(house) {
  const title = el("button", { type: "button", className: "title", textContent: house.address, title: t("Show on the map") });
  title.addEventListener("click", () => visit(house));
  const card = el("li", { className: house.work ? "card is-work" : "card" });
  card.dataset.id = house.id;
  const put = (...parts) => card.append(...parts.filter(Boolean));
  // the round mark on the left is the switch for "my work": press it to make this place the work, or a home again
  const mark = el("button", { type: "button", className: "mark" });
  mark.dataset.tip = house.work ? t("Not work any more") : t("Use as work");  // a bubble on hover (style.css), not the browser's slow title
  mark.setAttribute("aria-label", mark.dataset.tip);
  mark.setAttribute("aria-pressed", String(Boolean(house.work)));
  mark.append(icon(house.work ? "work" : "house"));
  mark.addEventListener("click", () => toggleWork(house));
  const head = el("div", { className: "titled" }, mark, title);
  if (editing === house.id) {
    put(head, editor(house));
    return card;
  }
  // the quick actions sit on the title's row; tapping the title or the card shows the place on the map
  head.append(el("div", { className: "actions" },
    iconButton("pencil", t("Edit"), () => {
      editing = house.id;
      say("");
      drawList();
    }),
    house.url ? iconLink("external", t("Open the listing"), house.url) : null,
    deleteButton(house)));
  card.classList.add("pickable");
  card.addEventListener("click", ({ target }) => {
    if (!target.closest("button, a, input, label")) visit(house);
  });
  const found = await profile(h3.latLngToCell(house.lat, house.lon, meta.profile_resolution));
  const each = homes.perM2(house);
  const verdict = each && found ? homes.against(each, found.values.omi_sale_min, found.values.omi_sale_max) : null;
  const price = house.price ? `${number(house.price)} €` : null;
  const figures = [
    house.m2 ? `${number(house.m2)} m²` : null,
    each ? `${number(each)} €/m²` : null,
  ].filter(Boolean).join(" · ");
  const marks = found ? await scoresOf(found) : [];
  const winter = found?.values.in_city ? await winterSun(house) : null;
  const facts = [
    { "below range": t("Below OMI range"), "within range": t("Within OMI range"), "above range": t("Above OMI range") }[verdict],
    !house.work && found && known(found.commute) ? t("{n} min to work", { n: found.commute }) : null,
    winter,
  ].filter(Boolean);
  const scored = marks.filter((m) => m.total !== null);
  put(head,
    price || figures ? el("div", { className: "figures" }, price ? el("strong", { textContent: price }) : null,
      figures ? el("span", { className: "muted", textContent: figures }) : null) : null,
    facts.length || scored.length ? el("div", { className: "facts" }, ...facts.map((text) => el("span", { textContent: text })),
      ...scored.map((m) => el("span", { textContent: `${m.name} ` }, scoreBadge(m.total)))) : null);
  return card;
}

async function drawList() {
  const mine = ++drawn;
  const shown = [...houses].sort((a, b) => Number(b.work ?? false) - Number(a.work ?? false)).filter(matching);
  const rows = await Promise.all(shown.map(placeCard));
  if (mine !== drawn) return;
  $("house-list").replaceChildren(...rows);
  markSelected();
  $("no-houses").hidden = houses.length > 0 || query.length > 0;
  $("house-add-row").hidden = query.length === 0 || rows.length > 0;
  $("house-add-row").lastChild.textContent = t("Add “{text}”", { text: $("house-search").value.trim() });
  $("house-add").disabled = query.length === 0;
  $("house-count").textContent = !houses.length ? "" : query.length
    ? t("{shown} of {n}", { shown: rows.length, n: houses.length }) : t("Places: {n}", { n: houses.length });
  if (fresh) {
    const card = $("house-list").querySelector(`[data-id="${fresh}"]`);
    fresh = null;
    card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    card?.classList.add("flash");
  }
}

// the card of the place the panel shows is lit in the accent colour
function markSelected() {
  const id = opened?.[2]?.id;
  for (const card of $("house-list").children) card.classList.toggle("selected", card.dataset.id === id);
}

function drawHouses() {
  drawPins();
  return drawList();
}

// save what the card's form says: at the new address if it changed
async function saveEdit(house, form) {
  const { work: wanted, ...typed } = Object.fromEntries(new FormData(form));  // the switch is there only when on
  const makeWork = Boolean(wanted);
  const address = typed.address.trim() || house.address;
  let position = house;
  try {
    if (address !== house.address) position = await homes.find(address);
    if (makeWork && travel && !origins.has(h3.latLngToCell(position.lat, position.lon, travel.resolution))) {
      throw new Error("outside the travel times");
    }
  } catch (error) {
    say(t("Not saved: {why}.", { why: t(error.message) }));
    return;
  }
  const next = homes.clean({ ...house, ...typed, address, lat: position.lat, lon: position.lon });
  houses = houses.map((h) => (h.id === house.id ? next : h));
  if (makeWork !== Boolean(house.work)) houses = homes.markWork(houses, makeWork ? house.id : null);
  homes.save(houses);
  const saved = houses.find((h) => h.id === house.id);
  work = homes.workOf(houses);
  editing = null;
  say(t("Saved."));
  if (opened?.[2]?.id === house.id) opened[2] = saved;
  if (saved.work || house.work) await showWork();
  else await drawHouses();
  if (position !== house) visit(saved);
}

// the place a typed address leads to, or else the picked point: it joins the list
async function addHouse(position) {
  const typed = position ? "" : $("house-search").value.trim();
  try {
    if (!position) {
      if (!typed) throw new Error("write an address, or use Pick on map");
      position = await homes.find(typed);
    }
  } catch (error) {
    say(t("Not saved: {why}. You can also use Pick on map.", { why: t(error.message) }));
    return false;
  }
  const address = typed || await homes.addressAt(position) || t("Point picked on the map");
  const house = homes.clean({ address, lat: position.lat, lon: position.lon });
  houses = [...houses, house];
  homes.save(houses);
  $("house-search").value = "";
  query = [];
  fresh = house.id;
  say(t("Saved."));
  await drawHouses();
  visit(house);
  return true;
}

// one place is work: the minutes to it colour the map
async function toggleWork(house) {
  if (!house.work && travel && !origins.has(h3.latLngToCell(house.lat, house.lon, travel.resolution))) {
    say(t("Not set: that point is outside the area the travel times cover."));
    return;
  }
  houses = homes.markWork(houses, house.work ? null : house.id);
  homes.save(houses);
  work = homes.workOf(houses);
  say("");
  await showWork();
  if (work && minutes) {
    await choose("commute_min");
    reveal("commute_min");
    say(t("The map now shows the time to work."));
  }
}

function houseEvents() {
  for (const node of document.querySelectorAll("[data-icon]")) node.innerHTML = svg(node.dataset.icon);
  $("house-search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!$("house-add").disabled) addHouse();
  });
  $("house-search").addEventListener("input", () => {
    query = $("house-search").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    say("");
    drawList();
  });
  $("house-add-row").addEventListener("click", () => addHouse());
  $("house-pick").addEventListener("click", () => {
    pickFor("house");
    say(t("Click the map where the place is."));
  });
  $("export").addEventListener("click", () => {
    const link = el("a", { download: "sottocasa-houses.json" });
    link.href = URL.createObjectURL(new Blob([JSON.stringify(houses, null, 2)], { type: "application/json" }));
    link.click();
    URL.revokeObjectURL(link.href);
    say(t("List exported."));
  });
  $("import").addEventListener("change", async () => {
    const file = $("import").files[0];
    if (!file) return;
    try {
      const read = JSON.parse(await file.text()).filter(homes.valid).map(homes.clean);
      const ids = new Set(read.map((h) => h.id));
      houses = [...houses.filter((h) => !ids.has(h.id)), ...read];
      const flagged = homes.workOf(read) ?? homes.workOf(houses);
      houses = homes.markWork(houses, flagged?.id ?? null);
      homes.save(houses);
      say(t("{n} place(s) imported.", { n: read.length }));
      work = homes.workOf(houses);
      await showWork();
    } catch {
      say(t("That file is not a house list."));
    }
    $("import").value = "";
  });
}

// --- work --------------------------------------------------------------------

// everything that depends on where work is
async function showWork() {
  await loadMinutes();
  drawLayers();
  if (chosen === "commute_min") await choose(minutes ? chosen : null);
  else if (chosen?.startsWith(PREFIX)) await show(chosen);
  scores.draw();
  if (!travel) say(t("Travel times are not computed yet: run `uv run python -m pipeline.web.travel`, then reload."));
  about();
  await drawHouses();
  if (opened) {
    const [lat, lon, house] = opened;
    await open(lat, lon, house && houses.find((h) => h.id === house.id));
  }
}

$("close").addEventListener("click", closePanel);
// the divider under a sticky header shows only once something has scrolled beneath it
for (const [scroller, host] of [[$("side-body"), $("side-body")], [$("panel"), $("panel")]]) {
  scroller.addEventListener("scroll", () => host.classList.toggle("scrolled", scroller.scrollTop > 0), { passive: true });
}
$("pick-cancel").addEventListener("click", () => {
  pickFor(null);
  say("");
  if (narrow()) collapse(false);
});

// at once: it has to open while the map is still loading
for (const id of ["about-open", "brand-top"]) $(id).addEventListener("click", () => $("about-box").showModal());
$("card-toggle").addEventListener("click", () => foldCard(!$("card").classList.contains("folded")));
// a narrow screen has no foot to the side bar: language and theme are chosen in About there
const prefs = $("prefs");
const slim = matchMedia("(max-width: 800px)");
const placePrefs = () => (slim.matches ? $("about").before(prefs) : $("side-foot").append(prefs));
slim.addEventListener("change", placePrefs);
placePrefs();
// the map's credit goes up among the buttons on a narrow screen, where a bar at the foot would push the card up
const credit = map.getContainer().querySelector(".maplibregl-ctrl-attrib");
// there it starts folded to its button. The classes are MapLibre's own: set early, they keep it from opening itself
const placeCredit = () => {
  map.getContainer().querySelector(`.maplibregl-ctrl-${slim.matches ? "top" : "bottom"}-right`).append(credit);
  credit.classList.add("maplibregl-compact");
  credit.classList.toggle("maplibregl-compact-show", !slim.matches);
  credit.setAttribute("open", "");
};
slim.addEventListener("change", placeCredit);
placeCredit();
$("about-box").addEventListener("click", ({ target }) => {
  if (target === $("about-box")) target.close();
});

sidebar();
initPwa({ toast, t, narrow });
// a shortcut of the installed app opens on its tab (?tab=houses)
const wanted = new URLSearchParams(location.search).get("tab");
if (TABS.includes(wanted)) {
  tab(wanted);
  if (narrow()) collapse(false);
}
await map.once("load");
await addHexes();
addEventListener("themechange", () => {
  colourMap();
  if (current) legend(current.layer);
  refreshSpots();
});
map.on("click", clicked);
showHexes(false);
viewControls();
$("plain").addEventListener("click", () => {
  described.clear();
  choose(null);
});
$("shadows").click();  // the site opens on the city in 3D with its shadows
$("rotate").addEventListener("click", () => rotate($("rotate").getAttribute("aria-pressed") !== "true"));
$("rotate").disabled = false;
houseEvents();
await showWork();
for (const input of $("places").querySelectorAll("input")) input.disabled = false;
document.body.dataset.ready = "true";
// show the map once it has drawn its first full view (or after 6 s): not tile by tile over an empty page
await Promise.race([new Promise((done) => map.once("idle", done)), new Promise((done) => setTimeout(done, 6000))]);
document.body.dataset.shown = "true";
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const start = () => { if (!touched) rotate(true); };
  // after the opening tilt, which with many houses saved is over before this line is reached
  if (map.isMoving()) map.once("moveend", start);
  else start();
}
