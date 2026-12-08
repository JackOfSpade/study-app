import assert from "node:assert/strict";
import test from "node:test";
import {
  SVG_LIMITS,
  parseSvg,
  safeSvg,
  svgProblem,
  svgText,
} from "../scripts/lib/svg-safe.mjs";

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200"><defs><marker id="a"><path d="M0 0L5 5"/></marker></defs><line x1="0" y1="0" x2="10" y2="10" marker-end="url(#a)"/><text x="5" y="20">Egress</text></svg>';
const inSvg = (inner: string) => `<svg viewBox="0 0 1 1">${inner}</svg>`;

test("the size cap is 16000 characters", () => {
  assert.equal(SVG_LIMITS.chars, 16000);
  assert.ok(Object.isFrozen(SVG_LIMITS));
});

test("only plain, self-contained SVG is accepted", () => {
  assert.equal(safeSvg(SVG), SVG);
  assert.equal(
    safeSvg(`<?xml version="1.0"?>${SVG}`),
    SVG,
    "an XML declaration is dropped",
  );
  assert.equal(safeSvg(`  \n${SVG}\n `), SVG, "outer whitespace is trimmed");
  for (const bad of [
    inSvg("<script>alert(1)</script>"),
    '<svg viewBox="0 0 1 1" onload="x()"></svg>',
    inSvg('<rect onclick = "x()"/>'),
    inSvg('<image href="https://x.example/a.png"/>'),
    inSvg('<a href="https://x.example">x</a>'),
    inSvg('<rect fill="url(https://x.example/#a)"/>'),
    inSvg("<foreignObject><div/></foreignObject>"),
    inSvg("<style>@import url(x)</style>"),
    inSvg("<style>rect{fill:red}</style>"),
    inSvg('<rect fill="url(data:image/svg+xml;base64,AAAA)"/>'),
    inSvg('<a href="javascript:alert(1)">x</a>'),
    inSvg("<![CDATA[x]]>"),
    inSvg("<!-- c -->"),
    '<!DOCTYPE svg><svg viewBox="0 0 1 1"></svg>',
    "<svg><rect/></svg>",
    "not svg",
    "",
    null,
    undefined,
    42,
    {},
    `${SVG}<svg viewBox="0 0 1 1"></svg>`,
    inSvg("<rect/>").replace("</svg>", ""),
  ])
    assert.equal(safeSvg(bad), null, String(bad));
});

test("a label that merely contains the word data is a safe svg, a data URL is not", () => {
  const labelled = SVG.replace("Egress", "Data: egress per hour");
  assert.equal(safeSvg(labelled), labelled);
  assert.equal(
    safeSvg(
      SVG.replace("<line", '<image href="data:image/png;base64,AAAA"/><line'),
    ),
    null,
  );
  assert.equal(
    safeSvg(SVG.replace("<line", '<image href="data:;base64,AAAA"/><line')),
    null,
  );
  assert.equal(
    safeSvg(
      SVG.replace(
        "<text",
        '<text style="fill:url(data:image/svg+xml;base64,AAAA)"',
      ),
    ),
    null,
  );
});

test("the size cap and the viewBox are enforced", () => {
  const room = SVG_LIMITS.chars - inSvg("<text></text>").length;
  const exactly = inSvg(`<text>${"a".repeat(room)}</text>`);
  assert.equal(exactly.length, SVG_LIMITS.chars);
  assert.equal(safeSvg(exactly), exactly);
  assert.equal(safeSvg(exactly.replace("<text>", "<text>a")), null);
  assert.equal(safeSvg('<svg width="10" height="10"><rect/></svg>'), null);
  assert.equal(safeSvg('<svg viewBox="0 0 nope 10"></svg>'), null);
  assert.equal(safeSvg('<svg viewBox="0 0 0 10"></svg>'), null);
});

test("an attribute that is not on the allow-list is refused, style and class included", () => {
  for (const attr of [
    'style="fill:red"',
    'class="x"',
    'href="#a"',
    'xlink:href="#a"',
    'filter="url(#f)"',
    'clip-path="url(#c)"',
    'data-x="1"',
    'aria-label="x"',
    'tabindex="0"',
    'role="img"',
    'xml:space="preserve"',
  ])
    assert.equal(safeSvg(inSvg(`<rect ${attr}/>`)), null, attr);
  assert.equal(
    safeSvg(inSvg('<rect x="1" x="2"/>')),
    null,
    "a repeated attribute",
  );
  assert.equal(safeSvg(inSvg("<rect disabled/>")), null, "no bare attribute");
  assert.equal(
    safeSvg('<svg xmlns="http://evil.example/ns" viewBox="0 0 1 1"></svg>'),
    null,
  );
  assert.ok(
    safeSvg(
      inSvg(
        '<rect x="1" y="2" width="3" height="4" rx="1" fill="#fff" stroke="#000" stroke-width="2" opacity="0.5" transform="rotate(45 5 5)"/>',
      ),
    ),
  );
});

test("a tag outside the list is refused, whatever its case", () => {
  for (const tag of ["use", "image", "a", "switch", "filter", "mask", "SVG"])
    assert.equal(safeSvg(inSvg(`<${tag}/>`)), null, tag);
  assert.equal(
    safeSvg(inSvg("<lineargradient/>")),
    null,
    "SVG names are case-sensitive",
  );
  assert.ok(
    safeSvg(
      inSvg(
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox"><stop offset="0" stop-color="#fff" stop-opacity="1"/></linearGradient></defs><rect fill="url(#g)"/>',
      ),
    ),
  );
});

test("href-like references and url() may only point at a #fragment", () => {
  assert.equal(safeSvg(inSvg('<rect fill="url(#g)"/>')) !== null, true);
  assert.equal(safeSvg(inSvg('<rect fill="url( #g )"/>')) !== null, true);
  assert.equal(safeSvg(inSvg('<rect fill="url(g.svg#a)"/>')), null);
  assert.equal(safeSvg(inSvg('<rect fill="url(//x.example/a)"/>')), null);
});

test("markup that does not nest or close is refused", () => {
  assert.equal(safeSvg(inSvg("<g><rect></g></rect>")), null);
  assert.equal(safeSvg(inSvg("<g><rect/>")), null);
  assert.equal(safeSvg(inSvg("<rect/></g>")), null);
  assert.equal(safeSvg(inSvg('<rect x="1/>')), null);
  assert.equal(safeSvg(inSvg("<text>a &bogus; b</text>")), null);
  assert.equal(safeSvg(inSvg("<text>a & b</text>")), null);
  assert.equal(safeSvg(inSvg("<text>&#0;</text>")), null);
  assert.equal(safeSvg(inSvg("<text>&#xD800;</text>")), null);
  assert.equal(
    safeSvg(inSvg(`${"<g>".repeat(13)}${"</g>".repeat(13)}`)),
    null,
    "too deep",
  );
});

test("parseSvg builds a tree of allow-listed nodes and decodes text", () => {
  const root = parseSvg(
    inSvg(
      '<title>A &amp; B</title><g id="x"><rect x="1" y="2"/><text x="0">1 &lt; 2 &gt; 0 &quot;q&quot; &apos;s&apos; &#65;&#x42;</text></g>',
    ),
  );
  assert.ok(root);
  assert.equal(root.tag, "svg");
  assert.deepEqual(root.attrs, { viewBox: "0 0 1 1" });
  assert.equal(root.children.length, 2);
  const [title, group] = root.children as never as {
    tag: string;
    attrs: Record<string, string>;
    children: unknown[];
  }[];
  assert.equal(title.tag, "title");
  assert.deepEqual(title.children, ["A & B"]);
  assert.deepEqual(group.attrs, { id: "x" });
  const [rect, text] = group.children as (typeof group)[];
  assert.deepEqual(rect, {
    tag: "rect",
    attrs: { x: "1", y: "2" },
    children: [],
  });
  assert.deepEqual(text.children, ["1 < 2 > 0 \"q\" 's' AB"]);
});

test("parseSvg returns null for what safeSvg refuses and keeps no stray text", () => {
  assert.equal(parseSvg("<svg onload=x>"), null);
  assert.equal(parseSvg(inSvg("<script/>")), null);
  assert.equal(parseSvg(inSvg('<rect style="x"/>')), null);
  const root = parseSvg(inSvg("<g>stray<rect/></g>"));
  assert.ok(root);
  const group = root.children[0] as { children: unknown[] };
  assert.equal(
    group.children.length,
    1,
    "text outside text elements is dropped",
  );
});

test("svgText joins title, desc, text and tspan with spaces, nested too", () => {
  const svg = `<svg viewBox="0 0 9 9"><title>Pressure</title><desc>A gauge &amp; a dial</desc><g><text x="1">Low <tspan>mid <tspan>high</tspan></tspan> end</text><text>Second</text></g><rect/></svg>`;
  assert.equal(
    svgText(svg),
    "Pressure A gauge & a dial Low mid high end Second",
  );
  assert.equal(svgText(inSvg("<rect/>")), "");
  assert.equal(svgText(inSvg("<script>x</script>")), "", "unsafe: no text");
  assert.equal(svgText("nonsense"), "");
});

test("an entity-spelled url( to another host is refused on any attribute", () => {
  for (const attr of ["fill", "stroke", "marker-end", "font-family"]) {
    for (const spelled of [
      "url&#40;https://evil.test/a.svg#x&#41;",
      "u&#114;l(https://evil.test/a.svg#x)",
      "&#117;rl(https://evil.test/a.svg#x)",
      "&#x75;rl(//evil.test/a.svg#x)",
    ]) {
      const svg = `<svg viewBox="0 0 10 10"><rect ${attr}="${spelled}" width="5" height="5"/></svg>`;
      assert.equal(parseSvg(svg), null, `${attr} ${spelled}`);
      assert.equal(safeSvg(svg), null);
    }
  }
});

test("an entity-spelled javascript: or data: is refused in a value", () => {
  for (const spelled of ["java&#115;cript:x", "da&#116;a:text/html,x"]) {
    const svg = `<svg viewBox="0 0 10 10"><rect fill="${spelled}" width="5" height="5"/></svg>`;
    assert.equal(parseSvg(svg), null, spelled);
  }
});

test("a local url(#id) written with entities is still accepted", () => {
  const svg =
    '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect fill="url&#40;#g&#41;" width="5" height="5"/></svg>';
  const tree = parseSvg(svg);
  assert.notEqual(tree, null);
});

test("ids must be plain names, so renaming them cannot merge two", () => {
  for (const id of ["a.b", "a b", "a:b", "a#b", "a(b)", "1a", "-a"]) {
    const svg = `<svg viewBox="0 0 10 10"><defs><marker id="${id}" markerWidth="1" markerHeight="1"/></defs></svg>`;
    assert.equal(parseSvg(svg), null, id);
  }
  const ok =
    '<svg viewBox="0 0 10 10"><defs><marker id="a_b-1" markerWidth="1" markerHeight="1"/></defs></svg>';
  assert.notEqual(parseSvg(ok), null);
});

test("a long unterminated url( value is refused in linear time", () => {
  const svg = `<svg viewBox="0 0 10 10"><rect fill="url(${" ".repeat(15000)}" width="5" height="5"/></svg>`;
  const started = performance.now();
  assert.equal(parseSvg(svg), null);
  const many = `<svg viewBox="0 0 10 10"><rect fill="${"url(".repeat(3500)}" width="5" height="5"/></svg>`;
  assert.equal(parseSvg(many), null);
  assert.ok(performance.now() - started < 100, "linear, not quadratic");
});

test("harmless presentation attributes are accepted and kept by parseSvg", () => {
  const cases: [string, string, Record<string, string>][] = [
    [
      '<text x="1" font-style="italic" letter-spacing="2" text-decoration="underline">a</text>',
      "text",
      {
        x: "1",
        "font-style": "italic",
        "letter-spacing": "2",
        "text-decoration": "underline",
      },
    ],
    [
      '<defs><marker id="a" markerUnits="strokeWidth" markerWidth="4" markerHeight="4"/></defs>',
      "marker",
      {
        id: "a",
        markerUnits: "strokeWidth",
        markerWidth: "4",
        markerHeight: "4",
      },
    ],
    [
      '<path d="M0 0L1 1" fill-rule="evenodd" clip-rule="evenodd" stroke-miterlimit="4" stroke-dashoffset="2"/>',
      "path",
      {
        d: "M0 0L1 1",
        "fill-rule": "evenodd",
        "clip-rule": "evenodd",
        "stroke-miterlimit": "4",
        "stroke-dashoffset": "2",
      },
    ],
    [
      '<defs><linearGradient id="g" gradientTransform="rotate(90)"><stop offset="0"/></linearGradient></defs>',
      "linearGradient",
      { id: "g", gradientTransform: "rotate(90)" },
    ],
  ];
  for (const [inner, tag, attrs] of cases) {
    const svg = inSvg(inner);
    assert.equal(safeSvg(svg), svg, inner);
    assert.equal(svgProblem(svg), undefined, inner);
    const root = parseSvg(svg);
    assert.ok(root, inner);
    const find = (node: {
      tag: string;
      attrs: Record<string, string>;
      children: unknown[];
    }): typeof node | undefined =>
      node.tag === tag
        ? node
        : (node.children as (typeof node)[])
            .filter((c) => typeof c !== "string")
            .map(find)
            .find(Boolean);
    assert.deepEqual(find(root as never)?.attrs, attrs, inner);
  }
});

test("style, class, href and event attributes are still refused", () => {
  for (const attr of [
    'style="fill:red"',
    'class="x"',
    'href="#a"',
    'xlink:href="#a"',
    'onclick="x()"',
    'onmouseover="x()"',
  ])
    assert.equal(safeSvg(inSvg(`<rect ${attr}/>`)), null, attr);
  // A value that is not allowed is still refused on a newly allowed name.
  assert.equal(safeSvg(inSvg('<text font-style="a;b">x</text>')), null);
  assert.equal(
    safeSvg(inSvg('<path gradientTransform="url(https://x.example/a)"/>')),
    null,
  );
});

test("svgProblem is undefined exactly when safeSvg accepts the value", () => {
  const corpus: unknown[] = [
    SVG,
    `<?xml version="1.0"?>${SVG}`,
    inSvg("<rect/>"),
    inSvg('<rect style="x"/>'),
    inSvg("<script>alert(1)</script>"),
    inSvg('<rect onclick="x()"/>'),
    inSvg('<image href="https://x.example/a.png"/>'),
    inSvg('<rect fill="url(https://x.example/#a)"/>'),
    inSvg("<!-- c -->"),
    inSvg("<g><rect></g></rect>"),
    inSvg("<text>a &bogus; b</text>"),
    '<svg viewBox="0 0 0 10"></svg>',
    '<svg xmlns="http://evil.example/ns" viewBox="0 0 1 1"></svg>',
    `<svg viewBox="0 0 1 1">${"<g>".repeat(13)}${"</g>".repeat(13)}</svg>`,
    "<svg><rect/></svg>",
    "not svg",
    "",
    null,
    undefined,
    42,
    {},
  ];
  for (const value of corpus) {
    const problem = svgProblem(value);
    if (safeSvg(value) === null) {
      assert.equal(typeof problem, "string", String(value));
      assert.ok(
        problem !== "" && (problem as string).length <= 120,
        `${problem}`,
      );
    } else assert.equal(problem, undefined, String(value));
  }
});

test("svgProblem names the refused attribute or element and nothing else", () => {
  const reason = (value: unknown) => svgProblem(value);
  assert.equal(
    reason(inSvg('<marker markerFoo="strokeWidth"/>')),
    'the attribute "markerFoo" on <marker> is not allowed',
  );
  assert.equal(
    reason(inSvg('<rect class="x"/>')),
    'the attribute "class" on <rect> is not allowed',
  );
  assert.equal(
    reason(inSvg('<rect x="1" x="2"/>')),
    'the attribute "x" on <rect> is given twice',
  );
  assert.equal(
    reason(inSvg('<rect onclick="x()"/>')),
    'the attribute "onclick" is not allowed',
  );
  assert.equal(
    reason(inSvg('<rect href="https://x.example"/>')),
    'the attribute "href" is not allowed',
  );
  assert.equal(reason(inSvg("<image/>")), "the element <image> is not allowed");
  assert.equal(
    reason(inSvg("<style>rect{}</style>")),
    "the element <style> is not allowed",
  );
  assert.equal(
    reason('<svg width="10" height="10"><rect/></svg>'),
    "there is no viewBox",
  );
  assert.equal(
    reason(inSvg(`<text>${"a".repeat(SVG_LIMITS.chars)}</text>`)),
    "it is longer than the limit",
  );
  assert.equal(
    reason(inSvg('<rect fill="url(https://x.example/#a)"/>')),
    "it refers to something outside the figure",
  );
  assert.equal(reason("not svg"), "it is not one well-formed <svg> element");
  assert.equal(
    reason(inSvg("<g><rect></g></rect>")),
    "it is not one well-formed <svg> element",
  );
  assert.equal(
    reason('<svg viewBox="0 0 0 10"></svg>'),
    "the viewBox is not four numbers with a positive width and height",
  );
  assert.equal(
    reason(inSvg(`<${"a".repeat(60)}/>`)),
    `the element <${"a".repeat(40)}> is not allowed`,
  );
});

test("svgProblem never echoes an attribute value or text", () => {
  const planted = [
    inSvg('<rect style="javascript:alert(1)"/>'),
    inSvg('<rect class="javascript:alert(1)"/>'),
    inSvg('<rect href="javascript:alert(1)"/>'),
    inSvg('<rect fill="javascript:alert(1)"/>'),
    inSvg('<rect fill="secretvalue;alert(1)"/>'),
    inSvg('<rect secretname="secretvalue"/>'),
    inSvg("<text>javascript:alert(1)</text><image/>"),
    inSvg('<rect x="1" x="secretvalue"/>'),
  ];
  for (const svg of planted) {
    const problem = svgProblem(svg);
    assert.equal(typeof problem, "string", svg);
    for (const leaked of ["javascript", "alert", "secretvalue"])
      assert.equal((problem as string).includes(leaked), false, `${svg}`);
  }
  // The planted case that names a refused attribute still names it.
  assert.equal(
    svgProblem(inSvg('<rect class="secretvalue"/>')),
    'the attribute "class" on <rect> is not allowed',
  );
});
