/** Free-form SVG figures kept to a plain, self-contained subset. */
export declare const SVG_LIMITS: Readonly<{ chars: number }>;

export interface SvgNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<SvgNode | string>;
}

/** The SVG (any XML declaration removed) when it is plain, self-contained and
 * parsable, else null. */
export declare function safeSvg(value: unknown): string | null;

/** The restricted SVG as a tree of allow-listed nodes (text entity-decoded),
 * or null when it is not safe or not parsable. */
export declare function parseSvg(svg: string): SvgNode | null;

/** Undefined when safeSvg accepts the value, else one short reason naming the
 * first element or attribute refused (never a value or text). */
export declare function svgProblem(value: unknown): string | undefined;

/** The plain text of title, desc, text and tspan, joined with spaces. */
export declare function svgText(svg: string): string;
