import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildEnvironmentCases,
  OPERATION,
} from "../scripts/ai-capture/build-environment-cases";
import { verifyEnvironmentPayload } from "../src/environment-review";
import { finalRequirements } from "../src/final-requirements";
import type { Roadmap } from "../src/model";

const CURRICULUM = "public/curriculum.json";
const digest = () =>
  createHash("sha256").update(readFileSync(CURRICULUM)).digest("hex");

test("buildEnvironmentCases captures valid review-environment payloads", async () => {
  const before = digest();
  const r = JSON.parse(readFileSync(CURRICULUM, "utf8")) as Roadmap;
  const { cases, notes } = await buildEnvironmentCases(r);
  assert.equal(digest(), before, "the pinned curriculum is never written");

  assert.ok(cases.length >= 12 && cases.length <= 16);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  assert.deepEqual(Object.keys(notes).sort(), cases.map((c) => c.id).sort());
  const envs = finalRequirements(r, "PE").filter(
    (d) => d.kind === "environment",
  );
  for (const d of envs)
    assert.ok(
      cases.some((c) => c.id === `env-clean-${d.name}`),
      `a clean case for ${d.id}`,
    );

  for (const c of cases) {
    assert.equal(c.operation, OPERATION);
    assert.ok(notes[c.id].expect.length > 0, `${c.id} has an expect note`);
    const p = c.payload;
    // The app's own integrity check on the captured packet.
    await verifyEnvironmentPayload(p);
    const d = envs.find((v) => v.id === p.definition.id);
    assert.ok(d, `${c.id} names a pinned ENV item`);
    assert.equal(p.definition.scope, d.scope);
    assert.equal(p.observation.sourceScope, d.scope);
    assert.equal(p.sourceHash, r.sourceHash);
    assert.equal(p.observation.profile, "live");
    assert.equal(p.provider, "claude-cli", "the provider a live review sends");
    assert.equal(p.observation.status, "pending-review");
    assert.equal(p.observation.execution, undefined);
    assert.ok(p.requestId.startsWith("environment-review-"));
    assert.match(p.instruction, /A statement alone is reported-exposure/);
  }

  // A tampered output fails the same check.
  const tampered = structuredClone(
    cases.find((c) => c.payload.observation.suppliedOutput)!.payload,
  );
  tampered.observation.suppliedOutput!.text += " edited";
  await assert.rejects(verifyEnvironmentPayload(tampered), /integrity/);

  const statementOnly = cases.find((c) => c.id === "env-statement-only")!;
  assert.equal(statementOnly.payload.observation.suppliedOutput, undefined);
});
