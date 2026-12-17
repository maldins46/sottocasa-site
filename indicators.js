// The "Scores" tab: the owner's indicators, made of weighted maps, kept in this browser.
import { t } from "./i18n.js";
import { average, clean, rank, reference, usualDirection, WEIGHTS } from "./score.js";

const KEY = "sottocasa.indicators";
export const PREFIX = "mine:";

/*
 * site: { el, meta, byId, values(layerId) -> column at the profile resolution, column(layerId, resolution),
 *         ids(resolution), usable(layer), favourites(), chosen(), show(id), dropped(id), changed(id),
 *         toast(text, { action, run }), iconButton(icon, label, run) }
 */
export function indicatorsTab(site) {
  const { el, meta, byId } = site;
  const $ = (id) => document.getElementById(id);
  const usableLayers = new Map(meta.layers.filter((l) => l.colour).map((l) => [l.id, l]));
  let list = load();
  let editing = null;  // the id of the indicator open in the editor
  let adding = false;  // the list of maps to add is open
  let deleting = null;  // the id waiting for a second click
  let query = [];  // the words in the search bar
  let fresh = null;  // the score just made, to bring into view

  function load() {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "[]").map((i) => clean(i, usableLayers)).filter(Boolean);
    } catch {
      return [];
    }
  }

  const save = () => localStorage.setItem(KEY, JSON.stringify(list));
  const find = (mapId) => list.find((i) => PREFIX + i.id === mapId);

  // the indicator as the map layer it becomes
  function layer(mapId) {
    const indicator = find(mapId);
    if (!indicator) return null;
    return {
      id: mapId, custom: true, title: indicator.name, unit: "", breaks: [0.2, 0.4, 0.6, 0.8],
      city_only: indicator.parts.some((p) => byId.get(p.layer).city_only),
    };
  }

  // every ingredient is ranked against the small hexagons, so both sizes are coloured alike
  async function references(indicator) {
    return Promise.all(indicator.parts.map(async (p) => reference(Array.from(await site.values(p.layer)))));
  }

  async function values(mapId, resolution) {
    const indicator = find(mapId);
    const sorted = await references(indicator);
    const columns = await Promise.all(indicator.parts.map((p) => site.column(p.layer, resolution)));
    return site.ids(resolution).map((_, i) => average(indicator.parts.map((p, k) =>
      ({ rank: rank(columns[k][i], sorted[k], p.better), weight: p.weight }))));
  }

  // the scores of one spot, with what each ingredient brought; raw(layer) is the spot's own value
  async function at(raw) {
    return Promise.all(list.filter((i) => i.parts.length).map(async (indicator) => {
      const sorted = await references(indicator);
      const parts = indicator.parts.map((p, k) => {
        const of = byId.get(p.layer);
        const value = raw(of);
        return { layer: of, value, weight: p.weight, rank: rank(value, sorted[k], p.better) };
      });
      return { name: indicator.name, total: average(parts), parts };
    }));
  }

  // --- the tab --------------------------------------------------------------

  function button(text, key, run, className = "link") {
    const node = el("button", { type: "button", className, textContent: text });
    node.dataset.key = key;
    node.addEventListener("click", run);
    return node;
  }

  function changed(indicator) {
    save();
    draw();
    site.changed(PREFIX + indicator.id, indicator.parts.length > 0);
  }

  function open(indicator) {
    editing = indicator.id;
    adding = !indicator.parts.length;
    if (indicator.parts.length) site.show(PREFIX + indicator.id);
    draw();
  }

  // with a name typed in the search bar it is that one's, else "Score 3" and the like
  function create() {
    const typed = $("score-search").value.trim().slice(0, 60);
    let n = list.length + 1;
    while (list.some((i) => i.name === t("Score {n}", { n }))) n += 1;
    const indicator = { id: crypto.randomUUID(), name: typed || t("Score {n}", { n }), parts: [] };
    list.push(indicator);
    save();
    $("score-search").value = "";
    query = [];
    fresh = indicator.id;
    site.toast(t("Score “{name}” created", { name: indicator.name }));
    open(indicator);
    if (!typed) $("scores").querySelector('input[name="name"]').select();
  }

  const matches = (indicator) => indicator.id === editing || query.every((word) =>
    [indicator.name, ...indicator.parts.map((p) => byId.get(p.layer).title)].join(" ").toLowerCase().includes(word));

  function card(indicator) {
    const id = PREFIX + indicator.id;
    const words = indicator.parts.map((p) => `${byId.get(p.layer).title} ${p.better === "lower" ? "↓" : "↑"}`);
    const title = button(indicator.name, `title/${id}`, () => (indicator.parts.length ? site.show(id) : open(indicator)),
      "title");
    title.setAttribute("aria-pressed", String(site.chosen() === id));
    const remove = site.iconButton("trash", t("Delete"), () => {
      if (deleting !== indicator.id) {
        deleting = indicator.id;
        setTimeout(() => {
          if (deleting !== indicator.id) return;
          deleting = null;
          draw();
        }, 4000);
        draw();
        return;
      }
      const at = list.indexOf(indicator);
      remove.closest("li").classList.add("leaving");
      setTimeout(() => {
        list = list.filter((i) => i !== indicator);
        deleting = null;
        save();
        draw();
        site.dropped(id);
        site.toast(t("Deleted “{name}”", { name: indicator.name }), { action: t("Undo"), run: () => {
          list.splice(Math.min(at, list.length), 0, indicator);
          save();
          fresh = indicator.id;
          draw();
          if (indicator.parts.length) site.changed(id, true);
        } });
      }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180);
    });
    remove.dataset.key = `delete/${id}`;
    remove.classList.add("delete");
    if (deleting === indicator.id) {
      remove.classList.add("sure");
      remove.textContent = t("Really delete?");
    }
    const edit = site.iconButton("pencil", t("Edit"), () => open(indicator));
    edit.dataset.key = `edit/${id}`;
    const show = () => (indicator.parts.length ? site.show(id) : open(indicator));
    const card = el("li", { className: `card pickable${site.chosen() === id ? " chosen" : ""}` },
      el("div", { className: "titled" }, title, el("div", { className: "actions" }, edit, remove)),
      words.length
        ? el("div", { className: "facts" }, ...words.map((text) => el("span", { textContent: text })))
        : el("div", { className: "muted", textContent: t("Nothing in it yet") }));
    card.dataset.id = indicator.id;
    card.addEventListener("click", ({ target }) => {
      if (!target.closest("button, a, input, label")) show();
    });
    return card;
  }

  function ingredient(indicator, part) {
    const map = byId.get(part.layer);
    const key = `${indicator.id}/${part.layer}`;
    const direction = button(part.better === "lower" ? t("↓ lower is better") : t("↑ higher is better"), `dir/${key}`, () => {
      part.better = part.better === "lower" ? "higher" : "lower";
      changed(indicator);
    }, "direction");
    const shown = el("span", { className: "weight", textContent: String(part.weight) });
    const slider = el("input", { type: "range", min: WEIGHTS[0], max: WEIGHTS.at(-1), step: 1, value: part.weight,
      ariaLabel: t("Weight of {title}", { title: map.title }) });
    slider.dataset.key = `weight/${key}`;
    slider.addEventListener("input", () => { shown.textContent = slider.value; });
    slider.addEventListener("change", () => {  // on release, without drawing the slider anew
      part.weight = Number(slider.value);
      save();
      site.changed(PREFIX + indicator.id, true);
    });
    const weights = el("label", { className: "weighting" }, el("span", { className: "muted", textContent: t("weight") }),
      slider, shown);
    const remove = site.iconButton("close", t("Remove {title}", { title: map.title }), () => {
      indicator.parts = indicator.parts.filter((p) => p !== part);
      changed(indicator);
    });
    remove.dataset.key = `remove/${key}`;
    const off = !site.usable(map) ? el("div", { className: "warning", textContent: t("Set your work to use this.") }) : null;
    return el("li", {},
      el("div", { className: "titled" }, el("span", { textContent: map.title }), remove),
      el("div", { className: "controls" }, direction, weights),
      off);
  }

  // the maps that can still be added: favourites first, then the rest by group
  function picker(indicator) {
    const used = new Set(indicator.parts.map((p) => p.layer));
    const free = [...usableLayers.values()].filter((l) => !used.has(l.id));
    const favourites = site.favourites().map((id) => free.find((l) => l.id === id)).filter(Boolean);
    const sections = [
      [t("★ Favourites"), favourites],
      ...meta.groups.map((name) => [t(name), free.filter((l) => l.group === name && !favourites.includes(l))]),
    ];
    const box = el("div", { className: "picker" }, ...sections.filter(([, maps]) => maps.length).map(([name, maps]) =>
      el("section", {}, el("h2", { className: "group", textContent: name }), ...maps.map((map) => {
        const node = button(site.usable(map) ? map.title : t("{title} (set work first)", { title: map.title }), `add/${map.id}`, () => {
          indicator.parts.push({ layer: map.id, better: usualDirection(map), weight: 3 });
          adding = false;
          changed(indicator);
        }, "choice");
        node.disabled = !site.usable(map);
        return node;
      }))));
    const search = el("input", { type: "search", placeholder: t("Search maps"), ariaLabel: t("Search maps to add") });
    search.addEventListener("input", () => {
      const wanted = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      for (const section of box.children) {
        const choices = [...section.querySelectorAll(".choice")];
        for (const choice of choices) {
          choice.hidden = !wanted.every((word) => choice.textContent.toLowerCase().includes(word));
        }
        section.hidden = choices.every((c) => c.hidden);
      }
    });
    return el("div", {}, el("div", { className: "search" }, search), box);
  }

  function editor(indicator) {
    const name = el("input", { name: "name", value: indicator.name, maxLength: 60, autocomplete: "off" });
    name.addEventListener("change", () => {
      indicator.name = name.value.trim() || indicator.name;
      save();
      site.changed(PREFIX + indicator.id, indicator.parts.length > 0);
      // the list is drawn again only on Done: doing it now would swallow the click that left this field
    });
    const card = el("li", { className: "card editor" },
      el("label", { className: "field" }, t("Name"), name),
      el("ul", { className: "parts" }, ...indicator.parts.map((part) => ingredient(indicator, part))),
      adding || !indicator.parts.length
        ? picker(indicator)
        : button(t("+ Add a map"), `more/${indicator.id}`, () => {
          adding = true;
          draw();
          $("scores").querySelector(".picker").scrollIntoView({ block: "nearest" });
        }),
      el("div", { className: "row" }, button(t("Done"), `done/${indicator.id}`, () => {
        indicator.name = name.value.trim() || indicator.name;
        editing = null;
        save();
        draw();
      }, "primary")));
    card.dataset.id = indicator.id;
    return card;
  }

  function draw() {
    const box = $("scores");
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const shown = list.filter(matches);
    box.replaceChildren(...shown.map((i) => (i.id === editing ? editor(i) : card(i))));
    $("no-scores").hidden = list.length > 0 || query.length > 0;
    $("score-add-row").hidden = query.length === 0 || shown.length > 0;
    $("score-add-row").lastChild.textContent = t("Create “{text}”", { text: $("score-search").value.trim() });
    $("score-count").textContent = !list.length ? "" : query.length
      ? t("{shown} of {n}", { shown: shown.length, n: list.length }) : t("Scores: {n}", { n: list.length });
    if (fresh) {
      const card = box.querySelector(`[data-id="${fresh}"]`);
      fresh = null;
      card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      card?.classList.add("flash");
    }
    if (focused) [...box.querySelectorAll("button, input[type=range]")].find((b) => b.dataset.key === focused)?.focus({ preventScroll: true });
    if (!focused?.startsWith("delete/")) deleting = null;
  }

  $("score-search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    create();
  });
  $("score-add-row").addEventListener("click", create);
  $("score-search").addEventListener("input", () => {
    query = $("score-search").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    draw();
  });
  return { layer, values, at, draw };
}
