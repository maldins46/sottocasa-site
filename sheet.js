// The side bar as a bottom sheet on a narrow screen: three heights (peek: just the tabs, half, full), dragged by
// the handle or the tabs. The height is one CSS variable, --sheet-h, which the card also follows; on a wide screen
// the variable is not set at all. Pointer events, so a mouse in a narrow window drags too.
const SNAPS = ["peek", "half", "full"];
const MOVE = 6;  // px before a press on the tabs counts as a drag, so taps still select a tab
const FLING = 0.5;  // px/ms

export function initSheet({ side, grip, tabs, narrow, onChange = () => {} }) {
  const root = document.documentElement;
  let current = "peek";
  let swallow = false;  // the click that ends a drag must not pick a tab

  const peekPx = () => grip.offsetHeight + tabs.offsetHeight + parseFloat(getComputedStyle(side).paddingBottom);
  const heights = () => {
    const room = document.body.clientHeight;
    const peek = peekPx();
    const half = Math.max(peek + 120, Math.round(room * 0.5));
    return { peek, half, full: Math.max(half + 80, Math.round(room * 0.92)) };
  };

  function show(px) {
    root.style.setProperty("--sheet-h", `${Math.round(px)}px`);
  }

  function snap(name) {
    const before = current;
    current = name;
    if (!narrow()) return;
    show(heights()[name]);
    side.classList.toggle("closed", name === "peek");
    document.body.classList.toggle("sheet-full", name === "full");
    grip.setAttribute("aria-valuenow", String(SNAPS.indexOf(name)));
    if (before !== name) onChange(name, before);
  }

  // the variable goes when the screen turns wide, and comes back with the sheet where it was
  function fit() {
    if (!narrow()) {
      root.style.removeProperty("--sheet-h");
      document.body.classList.remove("sheet-full", "dragging");
      return;
    }
    show(heights()[current]);
    document.body.classList.toggle("sheet-full", current === "full");
  }
  addEventListener("resize", fit);
  visualViewport?.addEventListener("resize", fit);
  fit();

  let drag = null;
  function down(event) {
    if (!narrow() || (event.pointerType === "mouse" && event.button !== 0)) return;
    drag = { id: event.pointerId, y: event.clientY, start: side.offsetHeight, from: current, moved: false, last: [[event.clientY, event.timeStamp]], on: event.currentTarget };
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const dy = drag.y - event.clientY;
    if (!drag.moved) {
      if (Math.abs(dy) < MOVE) return;
      drag.moved = true;
      document.body.classList.add("dragging");
      side.classList.remove("closed");  // its body must show while it grows out of the peek
    }
    const { peek, full } = heights();
    show(Math.min(full, Math.max(peek, drag.start + dy)));
    drag.last.push([event.clientY, event.timeStamp]);
    if (drag.last.length > 4) drag.last.shift();
  }
  function up(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const { moved, from, last, on } = drag;
    drag = null;
    if (!moved) {
      if (on === grip) snap(current === "peek" ? "half" : "peek");  // a tap on the handle
      return;
    }
    swallow = true;
    setTimeout(() => (swallow = false), 60);
    document.body.classList.remove("dragging");
    const [y0, t0] = last[0];
    const [y1, t1] = last[last.length - 1];
    const speed = (y0 - y1) / Math.max(1, t1 - t0);  // up is positive
    const h = heights();
    const now = side.offsetHeight;
    let target = SNAPS.reduce((best, name) => (Math.abs(h[name] - now) < Math.abs(h[best] - now) ? name : best));
    if (Math.abs(speed) > FLING) {
      const step = SNAPS.indexOf(from) + (speed > 0 ? 1 : -1);
      target = SNAPS[Math.min(2, Math.max(0, step))];
    }
    snap(target);  // `current` is still where the drag began, so a change is reported
  }
  // moves and the end are heard on the window: a mouse leaves the thin handle at the first move
  for (const part of [grip, tabs]) part.addEventListener("pointerdown", down);
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
  addEventListener("pointercancel", up);
  tabs.addEventListener("click", (event) => {
    if (swallow) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
  }, true);

  grip.addEventListener("keydown", (event) => {
    const step = { ArrowUp: 1, ArrowDown: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    snap(SNAPS[Math.min(2, Math.max(0, SNAPS.indexOf(current) + step))]);
  });

  return { snap, current: () => current, peek: peekPx };
}
