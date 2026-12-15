export interface PanelOffset {
  x: number;
  y: number;
}
export interface PanelBox {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Viewport {
  width: number;
  height: number;
}

export const KEEP_VISIBLE = 48;
export const KEY_STEP = 20;

const limit = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), Math.max(low, high));

/**
 * Clamps a translate offset so at least `keep` px of the panel's header stay
 * inside the viewport. `box` is the panel's rectangle with no offset applied.
 */
export function clampPanelOffset(
  offset: PanelOffset,
  box: PanelBox,
  viewport: Viewport,
  keep = KEEP_VISIBLE,
): PanelOffset {
  const keepX = Math.min(keep, box.width);
  const keepY = Math.min(keep, box.height);
  return {
    x: limit(
      offset.x,
      keepX - (box.left + box.width),
      viewport.width - keepX - box.left,
    ),
    y: limit(offset.y, -box.top, viewport.height - keepY - box.top),
  };
}

let remembered: PanelOffset = { x: 0, y: 0 };

/** Makes `panel` draggable by `handle`; returns a function that re-clamps. */
export function mountDragPanel(panel: HTMLElement, handle: HTMLElement) {
  let offset = remembered;
  let start: { px: number; py: number; ox: number; oy: number } | null = null;
  let suppressClick = false;

  handle.tabIndex = 0;
  handle.setAttribute(
    "aria-label",
    "Move the report panel, drag or use Alt plus arrow keys",
  );
  handle.style.touchAction = "none";
  handle.style.cursor = "grab";

  const apply = () => {
    panel.style.transform = `translate(${offset.x}px, ${offset.y}px)`;
  };
  const reclamp = () => {
    const rect = panel.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const box = {
      left: rect.left - offset.x,
      top: rect.top - offset.y,
      width: rect.width,
      height: rect.height,
    };
    offset = clampPanelOffset(offset, box, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    remembered = offset;
    apply();
  };
  const moveTo = (x: number, y: number) => {
    offset = { x, y };
    reclamp();
  };

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    start = {
      px: event.clientX,
      py: event.clientY,
      ox: offset.x,
      oy: offset.y,
    };
    suppressClick = true;
    handle.setPointerCapture?.(event.pointerId);
    handle.style.cursor = "grabbing";
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!start) return;
    moveTo(
      start.ox + event.clientX - start.px,
      start.oy + event.clientY - start.py,
    );
  });
  const end = (event: PointerEvent) => {
    if (!start) return;
    start = null;
    handle.style.cursor = "grab";
    try {
      handle.releasePointerCapture?.(event.pointerId);
    } catch {}
    // The click that follows a drag must not reach the backdrop handler.
    setTimeout(() => {
      suppressClick = false;
    }, 0);
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("keydown", (event) => {
    if (!event.altKey) return;
    const step: Record<string, [number, number]> = {
      ArrowLeft: [-KEY_STEP, 0],
      ArrowRight: [KEY_STEP, 0],
      ArrowUp: [0, -KEY_STEP],
      ArrowDown: [0, KEY_STEP],
    };
    const move = step[event.key];
    if (!move) return;
    event.preventDefault();
    moveTo(offset.x + move[0], offset.y + move[1]);
  });
  window.addEventListener("resize", () => {
    if (panel.isConnected && (panel as HTMLDialogElement).open) reclamp();
  });
  apply();

  return { reclamp, wasDragged: () => suppressClick };
}
