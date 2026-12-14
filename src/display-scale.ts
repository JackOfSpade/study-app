/** One display preference for the interface. Old saves
 * have no value; imported preferences must stay within the slider's bounds. */
export function displayScale(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0.75, Math.min(3, value))
    : 1;
}

/** The scale actually applied: CSS media queries ignore zoom, so sizes above
 * 150% are limited to what keeps at least a 720x450 layout in the window. */
export function appliedScale(chosen: number, width: number, height: number) {
  return Math.min(chosen, Math.max(1.5, Math.min(width / 720, height / 450)));
}
