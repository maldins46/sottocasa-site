// The site in English or Italian. The English text is the key: with no Italian for it, it is shown as it is.
// The choice stays in this browser, and changing it reloads the page. Map titles and descriptions come with
// their Italian in meta.json (pipeline/web/italian.py).
import { IT, IT_HTML } from "./it.js";

const KEY = "sottocasa.lang";

// the owner's choice, or else the browser's language
export function pick(stored, preferred) {
  if (stored === "en" || stored === "it") return stored;
  return /^it\b/i.test(preferred ?? "") ? "it" : "en";
}

export const lang = typeof document === "undefined"
  ? "en" : pick(localStorage.getItem(KEY), navigator.languages?.[0] ?? navigator.language);
export const locale = lang === "it" ? "it-IT" : "en-GB";

export function t(english, vars = {}) {
  const text = lang === "it" ? IT[english] ?? english : english;
  return text.replace(/\{(\w+)\}/g, (whole, name) => vars[name] ?? whole);
}

const ATTRIBUTES = ["placeholder", "aria-label", "title"];

// once, before anything is drawn: the text of index.html, and the language buttons
export function translatePage() {
  document.documentElement.lang = lang;
  for (const input of document.querySelectorAll('input[name="lang"]')) {
    input.checked = input.value === lang;
    input.addEventListener("change", () => {
      localStorage.setItem(KEY, input.value);
      location.reload();
    });
  }
  if (lang === "en") return;
  // data-i18n: the element's own words, not those of the elements inside it
  for (const node of document.querySelectorAll("[data-i18n]")) {
    for (const child of node.childNodes) {
      const words = child.nodeType === Node.TEXT_NODE ? child.textContent.trim() : "";
      if (words) child.textContent = child.textContent.replace(words, t(words));
    }
  }
  for (const node of document.querySelectorAll("[data-i18n-attr]")) {
    for (const name of ATTRIBUTES) {
      if (node.hasAttribute(name)) node.setAttribute(name, t(node.getAttribute(name)));
    }
  }
  // whole paragraphs with links in them: our own text, from it.js
  for (const node of document.querySelectorAll("[data-i18n-html]")) {
    node.innerHTML = IT_HTML[node.dataset.i18nHtml] ?? node.innerHTML;
  }
}
