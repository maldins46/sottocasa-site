// The site as an app: the offline copy (sw.js) and a one-time hint on how to install it.
// Everything stays in this browser. On localhost the offline copy is off unless the address has ?sw, so that
// changes made while working show at once.
const HINT = "sottocasa.installHint";
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

export function initPwa({ toast, t, narrow }) {
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  if ("serviceWorker" in navigator && (!local || location.search.includes("sw"))) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  addEventListener("offline", () => toast(t("You are offline: showing what was saved.")));
  addEventListener("online", () => toast(t("Back online.")));

  if (standalone() || localStorage.getItem(HINT)) return;
  let prompt = null;
  addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    prompt = event;
  });
  // a few seconds in, once and on a phone: Android can install on the spot, an iPhone is told where the button is
  setTimeout(() => {
    if (!narrow() || localStorage.getItem(HINT)) return;
    const iphone = /iphone|ipad/i.test(navigator.userAgent);
    if (prompt) {
      toast(t("Install Sottocasa as an app?"), { action: t("Install"), run: () => prompt.prompt() });
    } else if (iphone) {
      toast(t("To install: tap Share, then Add to Home Screen."));
    } else return;
    localStorage.setItem(HINT, "1");
  }, 8000);
}
