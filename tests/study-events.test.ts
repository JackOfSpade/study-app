import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as settle } from "node:timers/promises";
import test from "node:test";
import { preparePracticeRooms } from "./helpers/practice-questions";
import { checkBridge, send } from "../src/ai";
import type { Roadmap } from "../src/model";
import { save } from "../src/persistence";
import { watchStudyEvents } from "../src/study-events";
import { createRecord } from "./helpers/record";
const r: Roadmap = JSON.parse(readFileSync("public/curriculum.json", "utf8"));

type Logged = { type: string; data: Record<string, unknown> };
/** Collects what the study flow reports while `run` executes. */
async function watching(run: (events: Logged[]) => Promise<void>) {
  const events: Logged[] = [];
  watchStudyEvents((type, data) => events.push({ type, data }));
  try {
    await run(events);
  } finally {
    watchStudyEvents(undefined);
  }
}

test("a reply, a failed reply and a completion are each reported without the learner's words", () =>
  watching(async (events) => {
    const original = globalThis.fetch;
    let connected = false;
    let respond = async (): Promise<Response> =>
      Response.json({ text: "What changes?", complete: false });
    globalThis.fetch = async (url) =>
      String(url) === "/api/status"
        ? Response.json({
            mode: connected ? "claude-cli" : "development",
            label: "Synthetic",
            detail: "No real AI",
            capabilities: connected ? ["tutor"] : [],
          })
        : respond();
    try {
      await checkBridge();
      const g = createRecord(r);
      preparePracticeRooms(g, r);
      const e = g.encounters["question-0"];
      e.mode = "solo";
      e.owner = "human";
      connected = true;
      await checkBridge();

      await send(g, e, "SECRET first answer", r);
      respond = async () => Response.json({ error: "outage" }, { status: 503 });
      await send(g, e, "SECRET second answer", r);
      respond = async () =>
        Response.json({ text: "Solved: all covered.", complete: true });
      await send(g, e, "SECRET final answer", r);
      await settle();

      const jobs = e.tutorRequests!;
      assert.deepEqual(
        events.map((x) => x.type).filter((t) => t !== "assessment-settled"),
        [
          "tutor-reply",
          "tutor-reply-failed",
          "question-completed",
          "tutor-reply",
        ],
      );
      assert.deepEqual(events[0].data, {
        encounter: e.id,
        request: jobs[0].id,
        complete: false,
      });
      assert.equal(events[1].data.request, jobs[1].id);
      assert.equal(typeof events[1].data.error, "string");
      assert.deepEqual(events[2].data, {
        encounter: e.id,
        submission: e.accepted,
      });
      assert.equal(events[3].data.complete, true);
      assert.doesNotMatch(JSON.stringify(events), /SECRET|Solved/);
    } finally {
      connected = false;
      await checkBridge();
      globalThis.fetch = original;
    }
  }));

test("a save that no longer fits the fallback copy is reported once, and again when it fits", () =>
  watching(async (events) => {
    let quota = 0;
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: {
        open() {
          const req = {} as IDBOpenDBRequest;
          queueMicrotask(() => req.onerror?.call(req, new Event("error")));
          return req;
        },
      },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: (_key: string, value: string) => {
          if (value.length > quota)
            throw new DOMException("Synthetic quota", "QuotaExceededError");
        },
      },
    });
    const g = createRecord(r);
    // The fallback copy refuses the save; IndexedDB is down too, so the save
    // itself fails, which is the caller's to report.
    await assert.rejects(save(g));
    await assert.rejects(save(g));
    quota = Infinity;
    await save(g);
    assert.deepEqual(
      events.map((x) => x.type),
      ["save-fallback-copy-failed", "save-fallback-copy-restored"],
    );
    assert.equal(typeof events[0].data.chars, "number");
    assert.match(String(events[0].data.error), /Synthetic quota/);
    assert.deepEqual(Object.keys(events[1].data), ["chars"]);
  }));

test("the report of a save too large for the fallback copy says where its size sits, in numbers only", () =>
  watching(async (events) => {
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: {
        open() {
          const req = {} as IDBOpenDBRequest;
          queueMicrotask(() => req.onerror?.call(req, new Event("error")));
          return req;
        },
      },
    });
    let quota = Infinity;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: (_key: string, value: string) => {
          if (value.length > quota)
            throw new DOMException("Synthetic quota", "QuotaExceededError");
        },
      },
    });
    const g = createRecord(r);
    preparePracticeRooms(g, r);
    // Start from a copy that fits, whatever an earlier test left behind.
    await save(g);
    events.length = 0;
    const [e, archived] = Object.values(g.encounters);
    e.tutor.push({ kind: "human", text: "SECRET words" } as never);
    e.tutorRequests = [
      {
        id: "job",
        provider: "claude-cli",
        payloadJson: JSON.stringify({ prompt: "SECRET prompt" }),
        questionSequence: 1,
        state: "applied",
      },
    ];
    delete g.encounters[archived.id];
    g.study.archives.push(archived);
    (g as unknown as Record<string, unknown>).legacyField = "SECRET legacy";
    quota = 0;
    await assert.rejects(save(g));
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "save-fallback-copy-failed");
    assert.deepEqual(Object.keys(events[0].data), [
      "chars",
      "error",
      "committed",
      "journalHeld",
      "sizes",
    ]);
    // Flags only: they say why the journal could not be written.
    assert.equal(typeof events[0].data.committed, "boolean");
    assert.equal(typeof events[0].data.journalHeld, "boolean");
    const sizes = events[0].data.sizes as Record<string, number>;
    assert.ok(Object.values(sizes).every((n) => Number.isSafeInteger(n)));
    assert.ok(Object.keys(sizes).length < 80);
    assert.doesNotMatch(JSON.stringify(events), /SECRET/);
    assert.equal(sizes["record.study"], JSON.stringify(g.study).length);
    assert.equal(
      sizes["record.encounters"],
      JSON.stringify(g.encounters).length,
    );
    assert.equal(sizes["record.legacyField"], '"SECRET legacy"'.length);
    assert.equal(
      sizes["study.archives"],
      JSON.stringify(g.study.archives).length,
    );
    assert.equal(sizes["encounters.count"], Object.keys(g.encounters).length);
    assert.equal(sizes["archives.count"], 1);
    const live = Object.values(g.encounters);
    const total = (field: "tutor" | "tutorRequests" | "problem") =>
      live.reduce((n, x) => n + (JSON.stringify(x[field])?.length ?? 0), 0);
    assert.equal(sizes["encounters.tutor"], total("tutor"));
    assert.equal(sizes["encounters.tutorRequests"], total("tutorRequests"));
    assert.equal(sizes["encounters.problem"], total("problem"));
    assert.equal(
      sizes["archives.problem"],
      JSON.stringify(archived.problem).length,
    );
    assert.equal(
      sizes["archives.history"],
      JSON.stringify(archived.history).length,
    );
    // Reported once per page load: the next failing save measures nothing.
    await assert.rejects(save(g));
    assert.equal(events.length, 1);
  }));
