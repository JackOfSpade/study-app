import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  collapseRepeats,
  createBugReports,
  recentLogLines,
} from "../scripts/bug-report-route.mjs";
import { buildClientReport } from "../src/bug-report";

const snapshot = (logs: string) => ({
  url: "http://127.0.0.1:5173/",
  userAgent: "test",
  viewport: "800×600 at 1x",
  view: "question",
  terminalOpen: true,
  connection: "claude-cli: ok",
  status: { save: "Saving study session…" },
  question: {
    title: "Late deliveries",
    provenance: "Claude CLI · Started in 4 earlier runs",
    state: "in-progress",
    prompt: "SECRET-PROMPT",
    messages: [{ kind: "human", author: "You", text: "SECRET-ANSWER" }],
    requests: [{ state: "interrupted", error: "timeout" }],
  },
  logs,
});
const logs = (entries: number) =>
  JSON.stringify({
    runs: [
      {
        id: "run-1",
        started: "2026-11-15",
        entries: Array.from({ length: entries }, (_, at) => ({
          at,
          type: "snapshot",
          data: "x".repeat(200),
        })),
        audit: { events: [{ type: "study-request", at: 1 }] },
      },
    ],
  });

test("the browser report carries hidden provenance and honours the opt-out", () => {
  const full = buildClientReport(snapshot(logs(3)), true);
  assert.match(full, /Started in 4 earlier runs/);
  assert.match(full, /SECRET-PROMPT/);
  assert.match(full, /interrupted \(timeout\)/);
  assert.doesNotMatch(full, /study-request|Lifecycle events|"audit"/);
  assert.match(full, /"id": "run-1"/);
  const lean = buildClientReport(snapshot(logs(3)), false);
  assert.doesNotMatch(lean, /SECRET-PROMPT|SECRET-ANSWER/);
  assert.match(lean, /1 human/);
});

test("oversized diagnostics drop the oldest detail entries", () => {
  const report = buildClientReport(snapshot(logs(2000)), true, 40_000);
  assert.ok(report.length < 60_000);
  assert.match(report, /older omitted for size/);
  assert.match(report, /"at":1999/);
  assert.doesNotMatch(report, /"at":0,/);
  assert.match(buildClientReport(snapshot("{"), true), /could not be read/);
});

test("repeated crash blocks collapse to one copy and a count", () => {
  const block = ["Error: listen EADDRINUSE", "    at x", "Node.js v26"];
  assert.deepEqual(collapseRepeats([...block, ...block, ...block, "ok"]), [
    ...block,
    "… the previous 3 lines repeated 2 more times",
    "ok",
  ]);
  assert.deepEqual(collapseRepeats(["a", "b"]), ["a", "b"]);
});

async function withRoute(
  options: Record<string, unknown>,
  run: (
    post: (body: unknown, type?: string) => Promise<Response>,
  ) => Promise<void>,
) {
  const directory = join(mkdtempSync(join(tmpdir(), "bug-report-")), "out");
  const reports = createBugReports({ directory, ...options });
  const server = createServer(async (req, res) => {
    try {
      if (!(await reports.route(req, res))) res.writeHead(404).end();
    } catch (error) {
      res.writeHead((error as { status?: number }).status ?? 500).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  try {
    await run((body, type = "application/json") =>
      fetch(`http://127.0.0.1:${port}/api/bug-report`, {
        method: "POST",
        headers: { "Content-Type": type },
        body: JSON.stringify(body),
      }),
    );
  } finally {
    server.close();
  }
  return directory;
}

test("saving writes one private file and copies only its path", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "bug-report-logs-"));
  const log = join(scratch, "service.log");
  writeFileSync(log, "boot\nboom\nboom\nboom\n");
  const usageLog = join(scratch, "usage.jsonl");
  writeFileSync(
    usageLog,
    `${JSON.stringify({ at: "t", operation: "generate", outcome: "rejected", durationMs: 1500 })}\nnot json\n`,
  );
  let tick = Date.UTC(2026, 10, 15);
  const directory = await withRoute(
    {
      usageLog,
      logs: [{ title: "Bridge log", path: log }],
      status: () => "connected",
      now: () => tick++,
      limits: { retention: 2 },
    },
    async (post) => {
      const saved = await (
        await post({
          mode: "save",
          description: "It broke",
          client: "## Browser",
        })
      ).json();
      assert.equal(saved.delivery, "file-pointer");
      const markdown = readFileSync(saved.savedPath, "utf8");
      assert.match(markdown, /It broke/);
      assert.match(markdown, /## Browser/);
      assert.match(markdown, /Claude connection: connected/);
      assert.match(markdown, /generate .*rejected .*1\.5/);
      assert.match(markdown, /boom\n… the previous line repeated 2 more times/);
      assert.match(saved.clipboardText, /It broke/);
      assert.ok(saved.clipboardText.includes(saved.savedPath));
      assert.doesNotMatch(saved.clipboardText, /## Browser/);
      for (let i = 0; i < 3; i++)
        await post({ mode: "save", description: "", client: "" });
      const rendered = await (
        await post({ mode: "render", description: "", client: "" })
      ).json();
      assert.match(rendered.markdown, /No description given/);
      assert.equal((await post({ mode: "save" })).status, 400);
      assert.equal(
        (
          await post(
            { mode: "save", description: "", client: "" },
            "text/plain",
          )
        ).status,
        415,
      );
    },
  );
  // Rendering saves nothing, and only the newest two reports are kept.
  assert.equal(readdirSync(directory).length, 2);
});

test("the AI call table reads today's usage rows and lists them by start time", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "bug-report-usage-rows-"));
  const usageLog = join(scratch, "usage.jsonl");
  const row = (over: object) =>
    JSON.stringify({ outcome: "accepted", durationMs: 1000, ...over });
  writeFileSync(
    usageLog,
    [
      // The long assess call began first and ended last, so the log holds it last.
      row({
        at: "2026-11-23T07:59:20.000Z",
        operation: "tutor",
        mode: "terminal-review",
        turn: 11,
      }),
      row({ at: "2026-11-23T07:59:15.000Z", operation: "assess" }),
      row({
        at: "2026-11-23T07:57:18.000Z",
        operation: "tutor",
        mode: "terminal-dialogue",
        turn: 7,
        part: 2,
        ofParts: 3,
      }),
      row({ at: "2026-11-23T07:00:00.000Z", operation: "generate", parts: 3 }),
      row({ at: "2026-11-23T07:30:00.000Z", operation: "generate", parts: 1 }),
      row({
        at: "2026-11-23T07:31:00.000Z",
        operation: "generate",
        stage: "review",
        review: "revised",
        parts: 1,
      }),
      row({
        at: "2026-11-23T06:00:00.000Z",
        operation: "generate",
        parts: null,
      }),
      row({
        at: "2026-11-01T00:00:00.000Z",
        operation: "tutor",
        phase: "old-phase",
        conversationTurn: 4,
      }),
    ].join("\n"),
  );
  await withRoute({ usageLog }, async (post) => {
    const { markdown } = await (
      await post({ mode: "render", description: "", client: "" })
    ).json();
    const rows = (markdown as string)
      .split("\n")
      .filter((line) => line.startsWith("| 2026"));
    assert.deepEqual(
      rows.map((line) => line.split(" | ").slice(0, 4).join(" | ")),
      [
        "| 2026-11-01T00:00:00.000Z | tutor | old-phase | 4",
        "| 2026-11-23T06:00:00.000Z | generate |  | ",
        "| 2026-11-23T07:00:00.000Z | generate | 3 parts | ",
        "| 2026-11-23T07:30:00.000Z | generate | 1 part | ",
        "| 2026-11-23T07:31:00.000Z | generate | review: revised | ",
        "| 2026-11-23T07:57:18.000Z | tutor | terminal-dialogue | 7 (part 2/3)",
        "| 2026-11-23T07:59:15.000Z | assess |  | ",
        "| 2026-11-23T07:59:20.000Z | tutor | terminal-review | 11",
      ],
    );
    assert.match(markdown, /Newest 8 of the usage log; 0 did not end accepted/);
    assert.match(
      markdown,
      /say when each call started; rows are in that order/,
    );
  });
});

test("a usage log line that is valid JSON but not a row never fails the report", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "bug-report-usage-"));
  const usageLog = join(scratch, "usage.jsonl");
  writeFileSync(
    usageLog,
    `null\n7\n[1]\n${JSON.stringify({ at: "t", operation: "tutor", outcome: "accepted", durationMs: 2500 })}\n`,
  );
  await withRoute({ usageLog }, async (post) => {
    const response = await post({
      mode: "render",
      description: "",
      client: "",
    });
    assert.equal(response.status, 200);
    const { markdown } = await response.json();
    assert.match(markdown, /Newest 1 of the usage log; 0 did not end accepted/);
    assert.match(markdown, /tutor .*accepted .*2\.5/);
  });
});

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;

test("service-log lines are kept by age, and a fresh unstamped crash is never hidden", () => {
  const now = Date.UTC(2026, 11, 9, 8);
  const lines = [
    "Production copy: http://127.0.0.1:5173",
    "2026-11-15T10:00:00.000Z old start",
    "Error: listen EADDRINUSE",
    "    at old stack",
    "2026-12-08T09:00:00.000Z recent start",
    "    recent continuation",
    "2026-12-09T07:59:00.000Z newest",
  ];
  assert.deepEqual(recentLogLines(lines, now, WEEK, now), {
    kept: lines.slice(4),
    omitted: 4,
    undated: 0,
  });
  // The newest stamped line is old, but the file changed just now: the
  // unstamped lines after it may be a crash happening now, so they stay.
  const crashed = [
    "2026-11-15T10:00:00.000Z old start",
    "    old continuation",
    "2026-11-20T10:00:00.000Z old again",
    "libc++abi: terminating",
    "Error: listen EADDRINUSE",
  ];
  assert.deepEqual(recentLogLines(crashed, now, WEEK, now - 1000), {
    kept: crashed.slice(3),
    omitted: 3,
    undated: 2,
  });
  // The same file untouched for a month: those lines are old too.
  assert.deepEqual(recentLogLines(crashed, now, WEEK, now - 30 * DAY), {
    kept: [],
    omitted: 5,
    undated: 0,
  });
  assert.deepEqual(recentLogLines(crashed, now, WEEK, undefined).kept, []);
  // A stamp that cannot be read is no stamp: it never throws, and the line
  // shares the age of the stamped line above it.
  const odd = [
    "2026-12-09T07:00:00.000Z fresh",
    "2026-99-99T99:99:99.000Z unreadable stamp",
    "2026-11-01T00:00:00.000Z old",
    "2026-99-99T99:99:99.000Z unreadable under old",
  ];
  assert.deepEqual(recentLogLines(odd, now, WEEK, now - 30 * DAY).kept, [
    odd[0],
    odd[1],
  ]);
  // No stamps at all: kept whole while the file is recent, as before.
  const bare = ["boot", "boom"];
  assert.deepEqual(recentLogLines(bare, now, WEEK, now), {
    kept: bare,
    omitted: 0,
    undated: 2,
  });
  assert.deepEqual(recentLogLines([], now, WEEK, now), {
    kept: [],
    omitted: 0,
    undated: 0,
  });
});

test("a report leaves old log lines out before folding repeats and says how many", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "bug-report-age-"));
  const now = Date.UTC(2026, 11, 9, 8);
  const write = (name: string, lines: string[], changed = now) => {
    const path = join(scratch, name);
    writeFileSync(path, `${lines.join("\n")}\n`);
    utimesSync(path, new Date(changed), new Date(changed));
    return path;
  };
  // An old crash loop folds to a few lines; without the age limit it would
  // sit inside the newest 120 lines of every report.
  const loop = Array.from({ length: 40 }, () => [
    "Error: listen EADDRINUSE: OLD-CRASH",
    "    at Server.listen",
  ]).flat();
  const mixed = write("mixed.log", [
    "UNDATED-BANNER",
    "2026-11-15T10:00:00.000Z OLD-START",
    ...loop,
    "2026-12-09T07:00:00.000Z RECENT-START",
    "    RECENT-CONTINUATION",
  ]);
  const crashing = write("crashing.log", [
    "2026-11-15T10:00:00.000Z OLD-START",
    "FRESH-CRASH",
    "FRESH-CRASH",
    "FRESH-CRASH",
  ]);
  const silent = write(
    "silent.log",
    ["2026-11-15T10:00:00.000Z OLD-START", "OLD-TRAILING"],
    now - 20 * DAY,
  );
  const current = write("current.log", [
    "2026-12-09T07:00:00.000Z ONLY-RECENT",
  ]);
  await withRoute(
    {
      logs: [
        { title: "Mixed log", path: mixed },
        { title: "Crashing log", path: crashing },
        { title: "Silent log", path: silent },
        { title: "Current log", path: current },
        { title: "Missing log", path: join(scratch, "none.log") },
      ],
      now: () => now,
    },
    async (post) => {
      const { markdown } = await (
        await post({ mode: "render", description: "", client: "" })
      ).json();
      assert.doesNotMatch(markdown, /OLD-|UNDATED-BANNER/);
      assert.ok(
        markdown.includes(
          "## Mixed log\n\n_82 older lines omitted (more than 7 days old, or undated lines that sit with them)._\n\n````text\n2026-12-09T07:00:00.000Z RECENT-START\n    RECENT-CONTINUATION\n````\n",
        ),
      );
      assert.ok(
        markdown.includes(
          "## Crashing log\n\n_1 older line omitted (more than 7 days old, or undated lines that sit with them). The file changed in the last 7 days, so the 3 undated lines at its end are kept, whatever their own age._\n\n````text\nFRESH-CRASH\n… the previous line repeated 2 more times\n````\n",
        ),
      );
      assert.ok(
        markdown.includes(
          "## Silent log\n\n_Nothing logged in the last 7 days; 2 older lines omitted._\n",
        ),
      );
      // With nothing to leave out, a section reads exactly as it always did.
      assert.ok(
        markdown.includes(
          "## Current log\n\n````text\n2026-12-09T07:00:00.000Z ONLY-RECENT\n````\n",
        ),
      );
      assert.ok(markdown.includes("## Missing log\n\n_Empty or missing._\n"));
    },
  );
});

test("a listening session that ended normally is not counted against the log", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "bug-report-listen-"));
  const usageLog = join(scratch, "usage.jsonl");
  writeFileSync(
    usageLog,
    ["closed", "idle", "replaced", "shutdown", "upstream"]
      .map((outcome, i) =>
        JSON.stringify({
          at: `2026-12-01T00:00:0${i}.000Z`,
          operation: "voice-listen",
          outcome,
          durationMs: 1000,
        }),
      )
      .concat(
        JSON.stringify({
          at: "2026-12-01T00:00:09.000Z",
          operation: "tutor",
          outcome: "closed",
        }),
      )
      .join("\n"),
  );
  await withRoute({ usageLog }, async (post) => {
    const { markdown } = await (
      await post({ mode: "render", description: "", client: "" })
    ).json();
    // The failed session and the one "closed" row that is not a session.
    assert.match(markdown, /Newest 6 of the usage log; 2 did not end accepted/);
  });
});
