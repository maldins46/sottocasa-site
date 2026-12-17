// The house list, the work point and the favourite maps: kept in this browser only. Listing links are typed in, never fetched.
import { index, locate, nearest, NotFound } from "./locate.js";

const KEY = "sottocasa.houses";
const WORK = "sottocasa.work";
const FAVOURITES = "sottocasa.favourites";

export function valid(house) {
  return house !== null && typeof house === "object" && typeof house.address === "string"
    && Number.isFinite(house.lat) && Number.isFinite(house.lon);
}

// only web links: anything else (javascript:, data:) is dropped
export function webLink(text) {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

const amount = (value) => (Number(value) > 0 ? Number(value) : null);
// optional: null when not given, and 0 is the ground floor
const level = (value) => (value !== "" && value !== null && value !== undefined
  && Number.isInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null);
const side = (value) => (["N", "E", "S", "W"].includes(value) ? value : null);

export function clean(house) {
  return {
    id: typeof house.id === "string" ? house.id : crypto.randomUUID(),
    address: house.address,
    lat: house.lat,
    lon: house.lon,
    price: amount(house.price),
    m2: amount(house.m2),
    url: webLink(house.url ?? ""),
    floor: level(house.floor),
    facing: side(house.facing),
    work: house.work === true,
  };
}

// only one place is work: the first one flagged
export function workOf(places) {
  return places.find((place) => place.work) ?? null;
}

// the list with the work flag on that place alone, or on none (id null)
export function markWork(places, id) {
  return places.map((place) => ({ ...place, work: place.id === id }));
}

// before there was one list, work was kept apart: it joins the list, unless a place is already work
export function withLegacyWork(places, legacy) {
  if (!valid(legacy) || workOf(places)) return places;
  return [...places, clean({ address: legacy.address, lat: legacy.lat, lon: legacy.lon, work: true })];
}

function readWork() {
  try {
    const work = JSON.parse(localStorage.getItem(WORK));
    return valid(work) ? work : null;
  } catch {
    return null;
  }
}

export function load() {
  let places;
  try {
    places = JSON.parse(localStorage.getItem(KEY) ?? "[]").filter(valid).map(clean);
  } catch {
    return [];
  }
  if (localStorage.getItem(WORK) !== null) {
    places = withLegacyWork(places, readWork());
    save(places);
    localStorage.removeItem(WORK);
  }
  return places;
}

export function save(houses) {
  localStorage.setItem(KEY, JSON.stringify(houses));
}

export function perM2({ price, m2 }) {
  return price && m2 ? price / m2 : null;
}

export function against(value, low, high) {
  if (value === null) return null;
  if (low === null || low === undefined || high === null || high === undefined) return "no range";
  if (value < low) return "below range";
  return value > high ? "above range" : "within range";
}

function loadNames(key) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]").filter((name) => typeof name === "string");
  } catch {
    return [];
  }
}

export const loadFavourites = () => loadNames(FAVOURITES);
export const saveFavourites = (ids) => localStorage.setItem(FAVOURITES, JSON.stringify(ids));

let streets = null;
async function known() {
  if (!streets) {
    const answer = await fetch("data/civic.json");
    if (!answer.ok) throw new NotFound("address list missing: rebuild the site");
    streets = index(await answer.json());
  }
  return streets;
}

export async function find(address) {
  return locate(address, await known());
}

export async function addressAt({ lat, lon }) {
  try {
    return nearest(lat, lon, await known());
  } catch {
    return null;
  }
}
