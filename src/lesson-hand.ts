/** The order of the cards on the home, and dragging them into it. The order is
 * a view preference of this browser: it is kept in localStorage, never in the
 * learner's record. */

const STORE = "study-lesson-order";

/** `items` in the saved order; ones it does not know keep their place after. */
export function orderBy<T>(
  items: T[],
  slot: (item: T) => string,
  saved: readonly string[] = [],
): T[] {
  const at = (item: T) => {
    const i = saved.indexOf(slot(item));
    return i < 0 ? saved.length : i;
  };
  return [...items].sort((a, b) => at(a) - at(b));
}

export function loadOrder(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(value)
      ? value.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

export function saveOrder(order: string[]) {
  try {
    localStorage.setItem(STORE, JSON.stringify(order));
  } catch {
    // The order then lasts until the page is closed.
  }
}

const SLOT = "[data-lesson-slot]";
const CONTROL = "button, a, input, textarea";

/** Lets the cards inside `root` be rearranged, by dragging or with the arrow
 * keys on a focused card. A mouse drags from anywhere on a card; a finger
 * drags from its grip, so the page still scrolls. `onOrder` gets the new order
 * of slots. `dragging()` is true while a card is in the air: the caller must
 * not rewrite the cards then. */
export function attachHandDrag(
  root: HTMLElement,
  onOrder: (order: string[]) => void,
) {
  let card: HTMLElement | undefined;
  let lifted = false;
  let start = { x: 0, y: 0, left: 0, top: 0 };
  let initial: Element[] = [];

  const slots = (hand: Element) =>
    [...hand.querySelectorAll<HTMLElement>(`:scope > ${SLOT}`)].map(
      (node) => node.dataset.lessonSlot!,
    );

  /** Moves `node` to `target`'s place among its siblings. */
  const take = (node: HTMLElement, target: HTMLElement) => {
    const after = node.compareDocumentPosition(target) & 4;
    target.parentElement!.insertBefore(
      node,
      after ? target.nextSibling : target,
    );
  };

  function finish(keep: boolean) {
    const node = card;
    card = undefined;
    if (!node) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", escape, true);
    if (!lifted) return;
    lifted = false;
    node.classList.remove("is-dragging");
    node.style.translate = "";
    const hand = node.parentElement;
    if (!hand) return;
    if (!keep) hand.prepend(...initial);
    // Also after a cancel: the caller held back its rewrites meanwhile.
    onOrder(slots(hand));
  }

  function move(event: PointerEvent) {
    const node = card;
    if (!node) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!lifted) {
      if (Math.hypot(dx, dy) < 6) return;
      lifted = true;
      node.classList.add("is-dragging");
    }
    event.preventDefault();
    const over = document
      .elementsFromPoint(event.clientX, event.clientY)
      .map((el) => el.closest<HTMLElement>(SLOT))
      .find(
        (el) => el && el !== node && el.parentElement === node.parentElement,
      );
    if (over) take(node, over);
    // Its place in the row may just have changed: stay under the pointer.
    node.style.translate = `${dx + start.left - node.offsetLeft}px ${dy + start.top - node.offsetTop}px`;
  }
  const up = () => finish(true);
  const cancel = () => finish(false);
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !lifted) return;
    event.stopPropagation();
    finish(false);
  };

  root.addEventListener("pointerdown", (event) => {
    const target = event.target;
    if (card || event.button !== 0 || !(target instanceof Element)) return;
    const node = target.closest<HTMLElement>(SLOT);
    if (!node || target.closest(CONTROL)) return;
    if (event.pointerType !== "mouse" && !target.closest(".lesson-grip"))
      return;
    event.preventDefault();
    card = node;
    node.focus({ preventScroll: true });
    start = {
      x: event.clientX,
      y: event.clientY,
      left: node.offsetLeft,
      top: node.offsetTop,
    };
    initial = [...node.parentElement!.children];
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
  });

  root.addEventListener("keydown", (event) => {
    const node = event.target;
    if (!(node instanceof HTMLElement) || !node.matches(SLOT)) return;
    const step =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    const hand = node.parentElement!;
    const all = [...hand.querySelectorAll<HTMLElement>(`:scope > ${SLOT}`)];
    const other = all[all.indexOf(node) + step];
    if (!other) return;
    take(node, other);
    node.focus({ preventScroll: true });
    onOrder(slots(hand));
  });

  return { dragging: () => lifted };
}
