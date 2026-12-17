// Direct sun at a spot, from the building volumes and public trees around it. Private trees, balconies, roof
// shapes, hills and clouds are left out, so every figure is the sun that is possible.
// Points are metres east and north of the spot; bearings are degrees clockwise from north.

export const M_PER_DEG_LAT = 111132;  // as pipeline/web/sun.py
export const M_PER_DEG_LON = 111320;
export const RADIUS_M = 500;
export const MIN_ALTITUDE = 3;  // degrees: lower sun is mostly hidden anyway
export const STEP_MIN = 5;
export const FACINGS = { N: 0, E: 90, S: 180, W: 270 };
export const DAYS = [["21 December", 12, 21], ["21 March", 3, 21], ["21 September", 9, 21], ["21 June", 6, 21]];
export const DEFAULT_FLOOR = 1;
export const eyeHeight = (floor) => 1.5 + 3.2 * floor;

// the census gives a tree's height and crown width, not where its crown starts: assumed this far up
export const CROWN_BASE = 0.35;
export const inLeaf = (month) => month >= 4 && month <= 10;  // deciduous crowns, roughly, in Milan
export const SEEN_WITHIN_M = 50;  // how near a tree must be to count as one you see from home

const SNAP_M = 8;  // a spot this close to a building is taken to be a home in it
const MAX_WALK_M = 30;  // no outside wall that way within this: the side has no window
const OPEN_AHEAD_M = 4;
const OPEN_ASIDE_M = 1.5;
const rad = (degrees) => (degrees * Math.PI) / 180;
const deg = (radians) => (radians * 180) / Math.PI;

// NOAA's short solar formulas, good to a fraction of a degree
export function sunPosition(time, lat, lon) {
  const t = (time / 86400000 + 2440587.5 - 2451545) / 36525;
  const meanLong = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const anomaly = rad(357.52911 + t * (35999.05029 - t * 0.0001537));
  const eccentricity = 0.016708634 - t * (0.000042037 + t * 0.0000001267);
  const centre = Math.sin(anomaly) * (1.914602 - t * (0.004817 + t * 0.000014))
    + Math.sin(2 * anomaly) * (0.019993 - t * 0.000101) + Math.sin(3 * anomaly) * 0.000289;
  const node = rad(125.04 - 1934.136 * t);
  const apparent = rad(meanLong + centre - 0.00569 - 0.00478 * Math.sin(node));
  const obliquity = rad(23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60
    + 0.00256 * Math.cos(node));
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(apparent));
  const y = Math.tan(obliquity / 2) ** 2;
  const long = rad(meanLong);
  const equationOfTime = 4 * deg(y * Math.sin(2 * long) - 2 * eccentricity * Math.sin(anomaly)
    + 4 * eccentricity * y * Math.sin(anomaly) * Math.cos(2 * long)
    - 0.5 * y * y * Math.sin(4 * long) - 1.25 * eccentricity ** 2 * Math.sin(2 * anomaly));
  const utcMinutes = (time % 86400000) / 60000;
  const hourAngle = rad((utcMinutes + equationOfTime + 4 * lon) / 4 - 180);
  const phi = rad(lat);
  const altitude = Math.asin(Math.sin(phi) * Math.sin(declination)
    + Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle));
  const azimuth = Math.atan2(Math.sin(hourAngle),
    Math.cos(hourAngle) * Math.sin(phi) - Math.tan(declination) * Math.cos(phi));
  return { azimuth: (deg(azimuth) + 180) % 360, altitude: deg(altitude) };
}

// minutes the Milan clock is ahead of UTC on a day
export function clockOffset(noon) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(noon);
  return (Number(parts.find((p) => p.type === "hour").value) - 12) * 60;
}

// the samples of a day with the sun high enough: clock minutes, bearing, altitude
export function sunPath(year, month, day, lat, lon) {
  const midnight = Date.UTC(year, month - 1, day);
  const ahead = clockOffset(midnight + 12 * 3600000);
  const out = [];
  for (let minute = 0; minute < 1440; minute += STEP_MIN) {
    const { azimuth, altitude } = sunPosition(midnight + (minute - ahead) * 60000, lat, lon);
    if (altitude >= MIN_ALTITUDE) out.push({ minute, azimuth, altitude });
  }
  return out;
}

// chunk files -> the volumes within reach of a spot: {h, rings: [[x, y, ...]], roof: [x, y, ...]}
export function around(chunks, lat, lon, radius = RADIUS_M) {
  const east = M_PER_DEG_LON * Math.cos(rad(lat));
  const out = [];
  for (const { origin, volumes } of chunks) {
    const dx = (origin[1] - lon) * M_PER_DEG_LON * Math.cos(rad(origin[0]));
    const dy = (origin[0] - lat) * M_PER_DEG_LAT;
    // the two east scales differ by a hair over a chunk's distance
    const scale = east / (M_PER_DEG_LON * Math.cos(rad(origin[0])));
    const move = (ring) => ring.map((v, i) => (i % 2 ? v / 10 + dy : (v / 10 + dx) * scale));
    for (const [h, rings, roof] of volumes) {
      const moved = rings.map(move);
      const first = moved[0];
      let near = false;
      for (let i = 0; i < first.length && !near; i += 2) near = Math.hypot(first[i], first[i + 1]) <= radius + 100;
      if (near) out.push({ h, rings: moved, roof: roof && move(roof) });
    }
  }
  return out;
}

// chunk files -> the public trees within reach of a spot: {x, y, h, r, evergreen}
export function treesAround(chunks, lat, lon, radius = RADIUS_M) {
  const out = [];
  const east = M_PER_DEG_LON * Math.cos(rad(lat));
  for (const { origin, trees = [] } of chunks) {
    const dx = (origin[1] - lon) * M_PER_DEG_LON * Math.cos(rad(origin[0]));
    const dy = (origin[0] - lat) * M_PER_DEG_LAT;
    const scale = east / (M_PER_DEG_LON * Math.cos(rad(origin[0])));
    for (let i = 0; i < trees.length; i += 5) {
      const [x, y] = [(trees[i] / 10 + dx) * scale, trees[i + 1] / 10 + dy];
      if (Math.hypot(x, y) <= radius) out.push({ x, y, h: trees[i + 2] / 10, r: trees[i + 3] / 10, evergreen: trees[i + 4] === 1 });
    }
  }
  return out;
}

// whether a ray from (x, y, z) towards the sun passes through a crown, taken as an upright cylinder
export function throughCrown(trees, [x, y], z, azimuth, altitude) {
  const [dx, dy] = [Math.sin(rad(azimuth)), Math.cos(rad(azimuth))];
  const rise = Math.tan(rad(altitude));
  return trees.some((tree) => {
    const [ex, ey] = [tree.x - x, tree.y - y];
    const perpendicular = ex * dy - ey * dx;
    if (Math.abs(perpendicular) >= tree.r) return false;
    const along = ex * dx + ey * dy;
    const half = Math.sqrt(tree.r ** 2 - perpendicular ** 2);
    if (along + half <= 0) return false;  // behind
    return z + rise * Math.max(0, along - half) < tree.h && z + rise * (along + half) > tree.h * CROWN_BASE;
  });
}

function* edges({ rings }) {
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length;
      yield [ring[i], ring[i + 1], ring[j], ring[j + 1]];
    }
  }
}

function contains(volume, x, y) {
  let inside = false;
  for (const [ax, ay, bx, by] of edges(volume)) {
    if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) inside = !inside;
  }
  return inside;
}

// for each degree of bearing, the steepest rise to a roof, as height over distance
export function horizon(volumes, x, y, z) {
  const out = new Float64Array(360);
  for (const volume of volumes) {
    const above = volume.h - z;
    if (above <= 0) continue;
    for (const [px, py, qx, qy] of edges(volume)) {
      const [ax, ay, ex, ey] = [px - x, py - y, qx - px, qy - py];
      const along = Math.max(0, Math.min(1, -(ax * ex + ay * ey) / (ex * ex + ey * ey || 1)));
      if (Math.hypot(ax + along * ex, ay + along * ey) > RADIUS_M) continue;
      const from = deg(Math.atan2(ax, ay));
      let span = deg(Math.atan2(ax + ex, ay + ey)) - from;
      span -= 360 * Math.round(span / 360);
      const [low, high] = span < 0 ? [from + span, from] : [from, from + span];
      // every degree the wall touches, not only the ones towards its corners
      for (let bin = Math.floor(low); bin <= Math.floor(high); bin++) {
        const bearing = rad(Math.max(low, Math.min(high, bin + 0.5)));
        const [dx, dy] = [Math.sin(bearing), Math.cos(bearing)];
        const across = dx * ey - dy * ex;
        let distance = Math.abs(across) > 1e-9 ? (ax * ey - ay * ex) / across : Math.hypot(ax, ay);
        distance = Math.max(distance, 0.1);
        const index = ((bin % 360) + 360) % 360;
        out[index] = Math.max(out[index], above / distance);
      }
    }
  }
  return out;
}

// the point of the building the spot stands in or right next to, and how tall the building is there
export function home(volumes) {
  let found = volumes.filter((v) => contains(v, 0, 0));
  let point = [0, 0];
  if (!found.length) {
    let best = SNAP_M;
    for (const volume of volumes) {
      for (const [ax, ay, bx, by] of edges(volume)) {
        const [ex, ey] = [bx - ax, by - ay];
        const along = Math.max(0, Math.min(1, -(ax * ex + ay * ey) / (ex * ex + ey * ey || 1)));
        const [cx, cy] = [ax + along * ex, ay + along * ey];
        const distance = Math.hypot(cx, cy);
        if (distance >= best) continue;
        // half a metre past the wall, into the building
        const inward = [1, -1].map((side) => {
          const length = Math.hypot(ex, ey) || 1;
          return [cx - (side * ey * 0.5) / length, cy + (side * ex * 0.5) / length];
        }).find(([x, y]) => contains(volume, x, y));
        if (!inward) continue;
        [best, point] = [distance, inward];
      }
    }
    found = best < SNAP_M ? volumes.filter((v) => contains(v, ...point)) : [];
  }
  return { point, height: found.length ? Math.max(...found.map((v) => v.h)) : null };
}

// where a window on that side looks out from: the first place past the home with open space around it, or
// null. Slots narrower than this are cracks between the volumes of one building, not somewhere to look out on.
export function outside(volumes, [x, y], z, bearing) {
  const taller = volumes.filter((v) => v.h > z);
  const [dx, dy] = [Math.sin(rad(bearing)), Math.cos(rad(bearing))];
  const free = (ahead, aside) => !taller.some((v) => contains(v, x + dx * ahead + dy * aside, y + dy * ahead - dx * aside));
  const open = (walked) => {
    for (let ahead = walked; ahead <= walked + OPEN_AHEAD_M; ahead += 0.5) {
      if (!free(ahead, 0) || !free(ahead, -OPEN_ASIDE_M) || !free(ahead, OPEN_ASIDE_M)) return false;
    }
    return true;
  };
  for (let walked = 0; walked <= MAX_WALK_M; walked += 0.5) {
    if (!open(walked)) continue;
    const out = walked ? walked + 1 : 0;  // a metre off the wall
    return [x + dx * out, y + dy * out];
  }
  return null;
}

// whether the straight line between two points crosses a wall of these volumes
function walled(volumes, [x, y], [tx, ty]) {
  const [dx, dy] = [tx - x, ty - y];
  return volumes.some((volume) => {
    for (const [ax, ay, bx, by] of edges(volume)) {
      const [ex, ey] = [bx - ax, by - ay];
      const across = dx * ey - dy * ex;
      if (!across) continue;
      const out = ((ax - x) * ey - (ay - y) * ex) / across;  // how far along the line, and along the wall
      const along = ((ax - x) * dy - (ay - y) * dx) / across;
      if (out > 0 && out < 1 && along >= 0 && along <= 1) return true;
    }
    return false;
  });
}

// how many trees are in sight from the places a home looks out from
export function treesSeen(volumes, trees, views, z) {
  const taller = volumes.filter((v) => v.h > z);
  return trees.filter((tree) => views.some(({ at, facing }) => {
    const [dx, dy] = [tree.x - at[0], tree.y - at[1]];
    if (Math.hypot(dx, dy) > SEEN_WITHIN_M) return false;
    if (facing !== null && dx * Math.sin(rad(facing)) + dy * Math.cos(rad(facing)) <= 0) return false;
    return !walled(taller, at, [tree.x, tree.y]);
  })).length;
}

// [[start, end], ...] in clock minutes, from the samples that are lit
function intervals(minutes) {
  const out = [];
  for (const minute of minutes) {
    const last = out.at(-1);
    if (last && last[1] === minute) last[1] = minute + STEP_MIN;
    else out.push([minute, minute + STEP_MIN]);
  }
  return out;
}

// floor and facing may be missing: the first floor is assumed, and any side counts.
// A day's hours and intervals are what the buildings leave; treeHours of them come through tree crowns.
export function report(volumes, { lat, lon, floor = null, facing = null, year, days = DAYS, trees = [] }) {
  const z = eyeHeight(floor ?? DEFAULT_FLOOR);
  const { point, height } = home(volumes);
  const sides = facing ? [facing] : Object.keys(FACINGS);
  let views;
  if (height === null || height <= z) {
    views = [{ at: point, facing: facing ? FACINGS[facing] : null }];
  } else {
    views = sides.map((side) => ({ at: outside(volumes, point, z, FACINGS[side]), facing: FACINGS[side] }))
      .filter((view) => view.at);
  }
  for (const view of views) view.horizon = horizon(volumes, ...view.at, z);
  const faces = (view, { azimuth, altitude }) => (view.facing === null
    || Math.abs(((azimuth - view.facing + 540) % 360) - 180) < 90)
    && Math.tan(rad(altitude)) > view.horizon[Math.floor(azimuth) % 360];
  return {
    z,
    height,
    tooHigh: height !== null && z > height,
    walled: views.length === 0,
    treesSeen: treesSeen(volumes, trees, views, z),
    days: days.map(([label, month, day]) => {
      const casting = inLeaf(month) ? trees : trees.filter((tree) => tree.evergreen);
      const lit = sunPath(year, month, day, lat, lon)
        .map((sample) => ({ ...sample, from: views.filter((view) => faces(view, sample)) }))
        .filter((sample) => sample.from.length);
      const shaded = lit.filter(({ azimuth, altitude, from }) =>
        from.every((view) => throughCrown(casting, view.at, z, azimuth, altitude)));
      const minutes = lit.map((s) => s.minute);
      return {
        label,
        hours: (minutes.length * STEP_MIN) / 60,
        treeHours: (shaded.length * STEP_MIN) / 60,
        intervals: intervals(minutes),
      };
    }),
  };
}

// for reading: breaks this short are joined over (the hours still leave them out)
export function joined(spans, gap = 10) {
  const out = [];
  for (const [start, end] of spans) {
    if (out.length && start - out.at(-1)[1] <= gap) out.at(-1)[1] = end;
    else out.push([start, end]);
  }
  return out;
}

export const clock = (minute) => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
