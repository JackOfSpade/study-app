# The board

One drawing system for the whole app: the tutor's whiteboard beside a question, the figure a question
starts with, learner drawings sent as answers, and figures in lessons. Drawings are data, never markup:
the model and the learner produce typed elements, the shared schema validates them, and trusted code
in the browser draws them.

## Where it shows

- **Question view.** A board panel sits in the question pane, under the question. It is hidden while
  the board is empty. The tutor changes it through edits; the conversation stays text only, with one
  short marker line where a reply changed the board ("Board: added the exiting tRNA"). The panel can
  step back through earlier versions, and reveals a reply's stepped elements one step at a time.
  Clicking an element puts a reference such as `[board:msg-3 "No session cookie"]` into the message
  box, so the learner can ask about exactly that part.
- **Learner answers.** The composer has a Draw button. It opens the editor with the current board
  underneath (locked) and the learner's own layer on top. A message can carry text, a drawing, or
  both; text can also be written into the drawing itself. A sent drawing shows in the conversation as
  a thumbnail of the learner's layer over the board it was drawn on; clicking it opens it large.
- **Questions that ask for a drawing.** A generated question may name parts that must be answered with
  a drawing (`drawingParts`), and may come with a starting figure (`board`). Otherwise the learner
  chooses text, drawing or both.
- **Lessons.** A lesson figure is a `board` block. The old grid `diagram` block is no longer offered
  to the model; diagrams in lessons saved earlier are converted to board elements when drawn.

## Canvas and elements

The canvas is 960 × 600 units (SVG viewBox `0 0 960 600`). Coordinates are finite numbers rounded to
one decimal and kept within −40..1000 horizontally and −40..640 vertically.

Every element has:

| Field          | Rule                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `id`           | `^[a-z][a-z0-9-]{0,39}(\.[a-z0-9-]{1,40}){0,3}$`, unique on the board. A dot makes a child: removing `a` removes `a.b` too. |
| `type`         | `rect`, `ellipse`, `line`, `path`, `polygon`, `text`, `connector`, `callout`                                                |
| `step?`        | integer 1..12: the reveal step within the change that added it                                                              |
| `emphasis?`    | `highlight` (accent outline), `dim` (faded), `cross` (a red cross over it, for "this does not happen")                      |
| `fill?`        | a colour (below); default `none` for lines/paths, the shape's colour tint otherwise                                         |
| `stroke?`      | a colour; default `ink`                                                                                                     |
| `strokeWidth?` | 0.5..12, default 1.5                                                                                                        |
| `dash?`        | boolean                                                                                                                     |
| `opacity?`     | 0.1..1                                                                                                                      |
| `author`       | `tutor`, `question` or `learner`, set by the app, never taken from model or learner input                                   |

Colours: a palette name, which follows the light or dark theme (`gray`, `purple`, `teal`, `coral`,
`pink`, `blue`, `green`, `amber`, `red`, `ink`), `none`, or a literal `#rrggbb` (drawn as given).

By type:

- `rect`: `x`, `y`, `w` > 0, `h` > 0, `rx?` 0..60, `label?`
- `ellipse`: `cx`, `cy`, `rx` > 0, `ry` > 0, `label?` (a circle has equal radii)
- `line`: `x1`, `y1`, `x2`, `y2`, `arrow?` (`none` default, `end`, `start`, `both`), `label?`
- `path`: `d` (SVG path data, commands `MmLlHhVvCcSsQqTtAaZz` and numbers only, at most 4000 characters), `arrow?`
- `polygon`: `points` (3..200 `[x, y]` pairs), `closed?` (default true; false draws an open polyline), `label?`
- `text`: `x`, `y`, `text` (1..200 characters), `size?` (`s` 12, `m` 14 default, `l` 18), `anchor?` (`start` default, `middle`, `end`), `bold?`, `color?`
- `connector`: `from`, `to` (ids of other elements), `label?`, `arrow?` (default `end`), `curve?` (−1..1, 0 straight). The app draws it between the two elements' edges and keeps it attached when they move.
- `callout`: `target` (an element id), `text` (1..80). The app places the text in clear space near the target with a leader line, so labels do not collide.

`label` (1..80 characters) is drawn by the app inside a shape (wrapped) or beside a line. All text is
drawn through `textContent`; no element field ever becomes markup.

## Changes

The board's history is a list of changes; the current board is the result of replaying them. A change
is `{ ops, summary? }` (`summary` 1..120 characters, shown in the conversation marker). Operations:

- `{ op: "add", elements: [...] }`: new ids only.
- `{ op: "update", id, set: {...} }`: changes fields of an existing element; never `id`, `type` or `author`.
- `{ op: "remove", ids: [...] }`: removes each id with its children, and any connector or callout left pointing at a removed element.
- `{ op: "clear" }`: empties the board; only as the first op of a change (the tutor's "redraw").
- `{ op: "sequence", id, parties: [{ id, label }] (2..6), messages: [{ id?, from, to, label?, style? }] (1..16), x?, y?, w?, h? }`: a sequence diagram laid out by the app. `style` is `solid` (default), `dashed` or `blocked` (red, crossed: "this request fails"). Ids it creates: `<id>`, `<id>.party-<party id>`, `<id>.life-<party id>`, `<id>.msg-<message id or 1-based index>`.
- `{ op: "boxes", id, nodes: [{ id, label, col 0..5, row 0..5, tone? }], edges: [{ from, to, label? }], x?, y?, w?, h? }`: boxes on a grid joined by arrows, laid out by the app (`tone`: `plain`, `accent`, `good`, `bad`). Ids: `<id>.<node id>` and `<id>.edge-<n>`.
- `{ op: "bars", id, rows?: [{ id, label, spans: [{ id?, start, end, label?, tone? }] (1..8) }] (0..10), axis?: { from?, to?, step?, label? }, marks?: [{ at, label?, tone? }] (0..4), x?, y?, w?, h? }`: values on one shared scale, placed by the app (a timeline, a schedule, a bar comparison, or marks alone for a number line). The model writes only values; the app turns them into positions, so a hand-computed coordinate can never misplace one. The axis defaults to 0 (or the least value) up to the greatest, with round ticks (1, 2 or 5 times a power of ten) whose labels never touch; a span or mark outside an explicit axis is a problem. A span's label sits inside the bar when it fits on one line, else beside it in the row's clear space, else above it. Ids: `<id>` (an invisible frame), `<id>.grid-<n>`, `<id>.axis`, `<id>.tick-<n>`, `<id>.axis-label`, `<id>.row-<row id>`, `<id>.<span id, else row id-n>` (its outside label `.label`), `<id>.mark-<n>` (its label `.label`).

Macros compile into ordinary elements when applied, so later changes can update or remove any part
of them by id. Limits: at most 60 ops per change, 400 elements on a board, 300 elements in one
learner drawing, 80,000 characters of serialized elements per board or drawing.

Validation (`scripts/lib/board-schema.mjs`, shared by the relay and the app) reports every problem in
a change. The relay rejects a tutor reply whose `board` has problems so the model can correct it; the
app, which validates again, drops a change that still has problems and keeps the reply's text, so a
bad drawing never costs the learner a reply.

## Stored data

- `Problem.board?`: the question's starting change (`author: "question"`). `Problem.drawingParts?`:
  1-based part numbers that must be answered with a drawing (a question shown whole is part 1).
- `Encounter.board?: { changes: { version, source: "question" | "tutor", messageId?, summary?, ops }[] }`:
  the change log; version 0 is the question's own board when it has one. Older saves have none.
- `Message.drawing?: { base: number, elements }`: a learner drawing and the board version it was
  drawn over (`-1` for a blank canvas). Its history artifact holds the message text followed by the
  drawing's text description, so the tutor transcript and the assessment see what was drawn.
- `Message.drawingImage?: { sha256, mediaType: "image/png", width, height }`: a reference to the
  picture of that drawing (the learner's layer over the board it was drawn on, rendered at 1200 × 750).
  The PNG itself lives only in this browser's `study-drawings` IndexedDB database (object store
  `images`, keyed by sha256; see `src/drawing-images.ts`). It is never part of the save, of a saved
  request or of `payloadJson`. If the picture cannot be rendered or stored, the message is sent
  without a reference. The picture is drawn in the app's system font stack.
- The `study-drawings` store holds only pictures some question still needs: those of a question that
  is still open, whose assessment has not been applied, or that has a tutor request waiting or to
  resend. On load and whenever an assessment settles, every other picture is deleted, except one
  saved in the last 10 minutes (a send may still be attaching it). A finished question still shows
  its drawings, which are drawn from their saved elements, not from the picture. The store therefore
  grows with open work, not with every drawing ever sent.

## What the model is sent and returns

- `tutor` requests carry `board`: the current elements with their ids (outside the cached system
  prompt, since it changes). Learner messages carry `drawing` plus `drawingText`, a description the
  app derives: each learner element with its type, position, colour and text, and its relations to
  the board (inside, overlapping, encircling, pointing from/to, near).
- The pictures of the latest 3 drawings referenced in the request's messages go with each `tutor`
  request as a top-level `attachments` field (`{ sha256, mediaType: "image/png", data }`, base64),
  beside the payload and never inside it. They are read from the `study-drawings` store when the
  request is sent, so a retry attaches them again; one missing from this browser is skipped. The
  relay verifies that each attachment's sha256 matches the bytes and a `drawingImage.sha256` in the
  payload's messages. The text description is still sent for every drawing.
- An `assess` request attaches the pictures of up to 6 drawn answers in its evidence packet the same
  way (the relay checks them against `packet.tutor`). The assessment is told that only the learner's
  own marks are their work: what the tutor or the question drew underneath is help or given material.
- A `terminal-dialogue` reply may add `board: { ops, summary? }` after `text`. The tutor draws when a
  picture explains better than words (flows between parties, structure, where things are), edits the
  existing board instead of redrawing it, uses `clear` only when the old drawing is in the way, and
  never draws what it may not say: a cross or a highlight can give an answer away as plainly as text.
  It may ask for a drawing whenever drawing would show understanding better than prose, and on a part
  in `drawingParts` it does not accept an answer without a drawing.
- `generate` may return `board` (one change, add/sequence/boxes only) and `drawingParts`.

## Free-form SVG figure

The typed board cannot draw everything: a chart, a map, anatomy, a physics
setup. For those a classroom slide may carry an `svg` figure:
`{ kind: "svg", alt, caption?, shows, svg? }`. Prefer a board figure whenever
it can show the idea.

- The deck author writes only `alt` (what the picture shows, for screen
  readers) and `shows` (what the figure must contain: its parts, labels and
  numbers). It never writes SVG.
- A separate drawing pass reads `shows` and fills in `svg` later. Until then the
  figure is pending: it is valid, and the slide shows nothing for it.
- Whatever is drawn must pass `safeSvg` (`scripts/lib/svg-safe.mjs`). A figure
  that does not is dropped like any other invalid optional block, with its
  `[[show N]]` mark removed and later marks renumbered (`dropSlideBlock`).

Safety rules. Only plain, self-contained SVG is accepted: one `<svg>` with a
`viewBox`, at most 16,000 characters, using only these elements: svg, g, rect,
circle, ellipse, line, polyline, polygon, path, text, tspan, defs, marker,
linearGradient, stop, title, desc. Only presentation and geometry attributes are
allowed (positions, sizes, `d`, `points`, `transform`, fill and stroke
properties, font properties, marker and gradient settings, `id`); `style`,
`class`, links and every event handler are refused. Scripts, images, filters,
`foreignObject`, `<style>`, `@import`, `data:` and `javascript:` URLs, and any
`url(...)` that is not a `#fragment` are refused. `parseSvg` reads the accepted
subset into a small tree, and the lesson renderer builds the figure from that
tree node by node; the SVG text is never inserted as markup.

On screen the drawing sits on a white rounded card so the colours the model
chose stay readable in dark mode. The figure's accessible name is `alt`. The
words inside the drawing (`svgText`: title, desc, text and tspan) go to screen
readers as a hidden text version and to the teacher with `alt` and the caption
as what is on screen.

## Limitation

Pictures stay in this browser, so on another device, after clearing site data, or once a picture has
been pruned, the tutor and the assessment get the text description only.
