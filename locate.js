// Address -> position, from the Comune's civic numbers, without leaving the browser.
// A port of parse() and locate() in pipeline/addresses.py: tests/locate.test.mjs keeps the two alike.

export class NotFound extends Error {}

// the Comune writes street names all in capitals
const capitals = (name) => name.toLowerCase().replace(/(^|[\s\-'’.(])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase());

export function words(text) {
  const plain = String(text).normalize("NFKD").replace(/[^\x00-\x7F]/g, "").toUpperCase();
  return new Set(plain.match(/[A-Z0-9]+/g) ?? []);
}

export function parse(address) {
  const text = address.trim().replace(/[,\s]*(\b\d{5}\b)?[,\s]*\bmilan[o]?\b\s*(\(?MI\)?)?\s*$/i, "");
  const match = text.match(/^(.*?)[\s,]+(?:n\.?\s*)?(\d+)\s*[/\- ]?\s*([A-Za-z]{0,3}\d{0,2})$/i);
  if (!match) throw new NotFound("no street number");
  return { street: words(match[1]), number: match[2], suffix: match[3].toUpperCase() };
}

const within = (a, b) => [...a].every((word) => b.has(word));
const same = (a, b) => a.size === b.size && within(a, b);

// civic: [[type, name, [[number, full number, lat, lon], ...]], ...]
export function index(civic) {
  const known = new Map();
  for (const [type, name, rows] of civic) {
    const kind = words(type);
    const named = words(name);
    known.set(`${[...kind].sort()}|${[...named].sort()}`, { kind, name: named, rows, label: `${type} ${capitals(name)}` });
  }
  return [...known.values()];
}

export function locate(address, streets) {
  const { street, number, suffix } = parse(address);
  // exact name with its type, exact name alone, then every given word within one name
  const tries = [
    ({ kind, name }) => same(street, new Set([...kind, ...name])),
    ({ name }) => same(street, name),
    ({ kind, name }) => {
      const rest = [...street].filter((word) => !kind.has(word));
      return rest.length > 0 && rest.every((word) => name.has(word));
    },
  ];
  let found = [];
  for (const fits of tries) {
    found = streets.filter(fits);
    if (found.length) break;
  }
  if (!found.length) throw new NotFound("street not found");
  if (found.length > 1) throw new NotFound("several streets match: write the full name, with Via, Viale, Piazza...");
  const rows = found[0].rows.filter((row) => row[0] === number);
  if (!rows.length) throw new NotFound("street found, number not found");
  const row = rows.find((r) => r[1].toUpperCase() === number + suffix)
    ?? [...rows].sort((a, b) => a[1].length - b[1].length)[0];
  return { lat: row[2], lon: row[3] };
}

// the civic number closest to a point, as an address locate() reads back; null if none is near
export function nearest(lat, lon, streets, metres = 80) {
  const shrink = Math.cos(lat * Math.PI / 180);
  let best = (metres / 111320) ** 2;  // metres per degree of latitude
  let found = null;
  for (const { label, rows } of streets) {
    for (const [number, full, y, x] of rows) {
      const away = (y - lat) ** 2 + ((x - lon) * shrink) ** 2;
      if (away < best) [best, found] = [away, `${label} ${full || number}`];
    }
  }
  return found;
}
