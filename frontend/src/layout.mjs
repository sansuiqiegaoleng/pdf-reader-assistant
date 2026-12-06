const storageKey = "pdf-reader-layout";
export function initializeLayout() {
  const workspace = document.querySelector(".workspace");
  const reader = document.getElementById("reader-pane");
  const interaction = document.getElementById("interaction-pane");
  let sizes = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const key of ["side", "reader", "interaction"]) {
      if (Number.isFinite(saved?.[key])) sizes[key] = saved[key];
    }
  } catch {}

  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(sizes)); } catch {}
  }

  function addGrip({ id, panel, key, property, isColumn = false }) {
    const grip = document.getElementById(id);
    const total = () => isColumn ? workspace.clientWidth : workspace.clientHeight;
    const panelSize = () => isColumn ? panel.offsetWidth : panel.offsetHeight;
    const coordinate = (event) => isColumn ? event.clientX : event.clientY;
    const bounds = () => isColumn
      ? [Math.min(265, total() * .37), Math.max(total() - 325, total() * .51)]
      : [Math.min(320, total() * .85), total()];

    function announce() {
      if (!total() || !panelSize()) return;
      const ratio = panelSize() / total();
      const [min, max] = bounds();
      grip.setAttribute("aria-valuemin", Math.round(min / total() * 100));
      grip.setAttribute("aria-valuemax", Math.round(max / total() * 100));
      grip.setAttribute("aria-valuenow", Math.round(ratio * 100));
      grip.setAttribute("aria-valuetext", Math.round(ratio * 100) + "%");
    }

    function apply(value) {
      const available = total();
      if (!available || !grip.getClientRects().length) return;
      if (value === undefined) {
        workspace.style.removeProperty(property);
        delete sizes[key];
      } else {
        const [min, max] = bounds();
        const pixels = Math.max(min, Math.min(value * available, max));
        sizes[key] = pixels / available;
        workspace.style.setProperty(property, `${sizes[key] * 100}%`);
      }
      announce();
    }

    let drag;
    grip.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, start: coordinate(event), size: panelSize() };
      grip.dataset.active = "";
      document.body.dataset.resizing = isColumn ? "column" : "row";
    });
    grip.addEventListener("pointermove", (event) => {
      if (event.pointerId !== drag?.id) return;
      const delta = coordinate(event) - drag.start;
      apply((drag.size + (isColumn ? -delta : delta)) / total());
    });
    const finish = (event) => {
      if (event.pointerId !== drag?.id) return;
      drag = undefined;
      delete grip.dataset.active;
      delete document.body.dataset.resizing;
      save();
    };
    grip.addEventListener("pointerup", finish);
    grip.addEventListener("pointercancel", finish);
    grip.addEventListener("lostpointercapture", finish);
    grip.addEventListener("dblclick", () => { apply(undefined); save(); });
    grip.addEventListener("keydown", (event) => {
      const increase = isColumn ? "ArrowLeft" : "ArrowDown";
      const decrease = isColumn ? "ArrowRight" : "ArrowUp";
      const amount = event.shiftKey ? 75 : 20;
      const [min, max] = bounds();
      const values = { [increase]: panelSize() + amount, [decrease]: panelSize() - amount, Home: min, End: max };
      if (event.key in values && total()) {
        event.preventDefault();
        apply(values[event.key] / total());
        save();
      }
    });

    new ResizeObserver(() => {
      if (sizes[key] !== undefined) apply(sizes[key]);
      else announce();
    }).observe(workspace);
    apply(sizes[key]);
  }

  addGrip({ id: "width-grip", panel: interaction, key: "side", property: "--side-width", isColumn: true });
  addGrip({ id: "reader-height-grip", panel: reader, key: "reader", property: "--reader-height" });
  addGrip({ id: "interaction-height-grip", panel: interaction, key: "interaction", property: "--interaction-height" });
}
