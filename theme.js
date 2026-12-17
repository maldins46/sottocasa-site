// Light, dark or as the system has it. Loaded in the head, before anything is drawn, so that a dark page
// never flashes light. The choice stays in this browser; "themechange" tells the map.
(() => {
  const KEY = "sottocasa.theme";
  const system = matchMedia("(prefers-color-scheme: dark)");
  let choice = localStorage.getItem(KEY) ?? "system";

  function apply() {
    const theme = choice === "light" || choice === "dark" ? choice : system.matches ? "dark" : "light";
    if (document.documentElement.dataset.theme === theme) return;
    document.documentElement.dataset.theme = theme;
    // the browser's and the installed app's bars take the page's own colour: one tag, set to the chosen theme
    const [bar, ...extra] = document.querySelectorAll('meta[name="theme-color"]');
    for (const tag of extra) tag.remove();
    bar?.removeAttribute("media");
    bar?.setAttribute("content", theme === "dark" ? "#1c1e23" : "#ffffff");
    dispatchEvent(new Event("themechange"));
  }

  apply();
  system.addEventListener("change", apply);
  addEventListener("DOMContentLoaded", () => {
    for (const input of document.querySelectorAll('input[name="theme"]')) {
      input.checked = input.value === choice;
      input.addEventListener("change", () => {
        choice = input.value;
        localStorage.setItem(KEY, choice);
        apply();
      });
    }
  });
})();
