import assert from "node:assert/strict";
import test from "node:test";
import { createClassroom } from "../src/classroom";
import type { ClassroomTopic } from "../src/classroom-types";

const topic = {
  track: "dsa",
  id: "queues",
  name: "Queues",
  depth: 2,
  objectives: [{ id: "q1", description: "Explain FIFO." }],
} as unknown as ClassroomTopic;

class FakeEl {
  children: any[] = [];
  className = "";
  textContent = "";
  hidden = false;
  listeners: Record<string, () => void> = {};
  append(...c: any[]) {
    this.children.push(...c);
  }
  appendChild(c: any) {
    this.children.push(c);
    return c;
  }
  replaceChildren(...c: any[]) {
    this.children = c;
  }
  setAttribute() {}
  addEventListener(type: string, run: () => void) {
    this.listeners[type] = run;
  }
}

/** A classroom over a fake page, on a topic that holds no class yet. */
function classroomWith() {
  const rows = new Map<string, any>();
  const logs: { type: string; data: unknown }[] = [];
  const previous = (globalThis as any).document;
  (globalThis as any).document = { createElement: () => new FakeEl() };
  const classroom = createClassroom({
    container: new FakeEl() as any,
    // The request that writes a class never answers here.
    request: ((_op: string, _payload: any, options?: any) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The request was aborted", "AbortError")),
        );
      })) as any,
    capabilities: () => ["classroom"],
    curriculum: () => "CURRICULUM",
    store: {
      deck: async (key: string) => rows.get(key),
      putDeck: async (record: any) => void rows.set(record.key, record),
      methodsTried: async () => [],
      deletePicturesFor: async () => undefined,
      loadPictures: async () => new Map(),
    } as any,
    intake: {
      note: () => ({ state: "failed", conversation: [] }),
      canRead: () => false,
    } as any,
    voice: { status: async () => ({ available: false }) } as any,
    reducedMotion: () => true,
    log: (type: string, data?: unknown) => void logs.push({ type, data }),
    onClose: () => {},
  } as any);
  const settle = async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return {
    classroom,
    logs,
    settle,
    restore: () => {
      classroom.close();
      (globalThis as any).document = previous;
    },
  };
}

// The playing class needs a real page (src/classroom-view.ts), so its
// description and its ready, slide and player entries are not reached here.
test("a class being prepared is described for a bug report, and its opening and closing are logged", async () => {
  const run = classroomWith();
  try {
    assert.equal(run.classroom.describe(), undefined);
    void run.classroom.open(topic);
    await run.settle();
    assert.deepEqual(run.classroom.describe(), {
      topic: "dsa:queues",
      name: "Queues",
      depth: 2,
      stage: "preparing",
    });
    assert.deepEqual(run.logs[0], {
      type: "classroom-opened",
      data: { topic: "dsa:queues", depth: 2 },
    });
    run.classroom.close();
    assert.deepEqual(run.logs.at(-1), {
      type: "classroom-closed",
      data: { topic: "dsa:queues", stage: "preparing" },
    });
    assert.equal(run.classroom.describe(), undefined);
    // Closing twice logs once.
    run.classroom.close();
    assert.equal(
      run.logs.filter((l) => l.type === "classroom-closed").length,
      1,
    );
  } finally {
    run.restore();
  }
});
