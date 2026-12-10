import { withoutUndrawnAssessment } from "../scripts/lib/board-answer.mjs";
import { isProvider } from "./model";
import { bridgeRequest, isInterruption, status } from "./bridge-client";
import { evidencePacket, syncLearningView } from "./curriculum";
import { drawingAttachments, pictureRefs } from "./drawing-images";
import { applyLearningAssessment, encounterKey } from "./learner";
import { isHumanWork } from "./learning-model";
import type {
  Assessment,
  Encounter,
  Provider,
  StudyRecord,
  Roadmap,
} from "./model";
import { studyEvent } from "./study-events";

const connected = (g: StudyRecord) =>
  g.study.profile === "live" && status().mode !== "development";
const latestHumanSequence = (e: Encounter) =>
  e.history.reduce(
    (latest, h) =>
      h.author === "human" &&
      ["edit", "reasoning", "test", "defense", "execution"].includes(h.kind)
        ? Math.max(latest, h.seq)
        : latest,
    0,
  );

/** Grade a finished question, then report to diagnostics how that settled. */
export async function assess(
  g: StudyRecord,
  e: Encounter,
  r: Roadmap,
  cutoff?: number,
  retry = false,
) {
  // The record this cutoff settles, and its status before this call.
  const ref: Settled = {};
  try {
    await runAssessment(g, e, r, cutoff, retry, ref);
  } finally {
    const a = ref.a;
    if (a && a.status !== "pending" && (retry || a.status !== ref.before))
      studyEvent("assessment-settled", {
        encounter: e.id,
        assessment: a.id,
        status: a.status,
        visitOutcome: a.visitOutcome ?? null,
        findings: a.findings.length,
        retry,
        // Why a reply was refused: the app's own rule text, never the work.
        ...(ref.reason ? { reason: ref.reason } : {}),
      });
  }
}
type Settled = {
  a?: Assessment;
  before?: Assessment["status"];
  reason?: string;
};
/** Characters of a refusal's reason kept in the diagnostics entry. */
const REASON_LIMIT = 200;
/** An assessment reviews one immutable cutoff, even across reloads and retries. */
async function runAssessment(
  g: StudyRecord,
  e: Encounter,
  r: Roadmap,
  cutoff = e.submissions.find((s) => s.id === e.accepted)?.seq ??
    latestHumanSequence(e),
  retry = false,
  ref: Settled = {},
) {
  const acceptedCutoff = cutoff;
  cutoff = e.history.reduce(
    (latest, h) => (h.seq <= cutoff ? Math.max(latest, h.seq) : latest),
    0,
  );
  if (e.problem?.contract.practice) return;
  const study = g.study,
    id = `assessment-${encounterKey(e)}-${cutoff}`,
    prior = study.assessments.find((a) => a.id === id);
  ref.a = prior;
  ref.before = prior?.status;
  if (
    prior &&
    (prior.status === "applied" || !retry || prior.status === "pending")
  )
    return;
  const a: Assessment = prior ?? {
    id,
    encounter: e.id,
    sourceVersion:
      study.profile === "live" ? (study.learner?.version ?? 0) : study.version,
    evidenceCutoffSequence: cutoff,
    findings: [],
    status: "pending",
    provenance: status().mode,
  };
  ref.a = a;
  if (!prior) study.assessments.push(a);
  else a.status = "pending";
  delete a.resume;
  // Whether a reply arrived for the request as it still stands.
  let replied = false;
  try {
    const external = study.learner?.attempts.find(
      (v) =>
        v.encounter === encounterKey(e) && v.status === "externally-resolved",
    );
    if (
      external &&
      !e.history.some(
        (h) =>
          isHumanWork(h) &&
          !external.externalResolution!.assessedHumanSequences.includes(
            h.seq,
          ) &&
          h.seq <= cutoff,
      ) &&
      !e.executions?.some(
        (j) =>
          j.author === "human" &&
          j.status === "finished" &&
          j.receipt?.executed,
      )
    ) {
      a.status = "review-required";
      a.provenance =
        "Attempt resolved in the imported roadmap. Local work is retained; completing it adds no duplicate academic assessment or visit.";
      return;
    }
    if (!e.problem) {
      a.status = "review-required";
      a.provenance =
        "No persisted human learning task was issued. No academic credit.";
      return;
    }
    if (!isProvider(e.problem.provenance) || study.profile !== "live") {
      a.status = "review-required";
      a.provenance = "Development simulation cannot award academic credit.";
      return;
    }
    const learner = study.learner;
    if (!learner)
      throw Error("Live learner ledger is missing; refusing to reset progress");
    const provenance = e.problem.provenance;
    const provider: Provider = connected(g)
      ? "claude-cli"
      : provenance === "chatgpt-handoff" || provenance === "claude-cli"
        ? provenance
        : "study-mode";
    a.request ??= {
      provider,
      payloadJson: JSON.stringify({
        requestId: id,
        packet: evidencePacket(e, r, cutoff, learner, acceptedCutoff),
      }),
    };
    const saved = a.request,
      payload = JSON.parse(saved.payloadJson);
    // Capture the original evidence even when no provider is reachable. A
    // later retry must not replace a partial answer with work done afterward.
    if (!connected(g)) {
      a.status = "review-required";
      a.provenance =
        "Live assessment connection unavailable; work and request identity retained for retry.";
      // Only the connection is missing: sent by itself once it is back.
      a.resume = true;
      return;
    }
    const checkSnapshot = () => {
      if (
        g.study !== study ||
        study.learner !== learner ||
        !study.assessments.includes(a) ||
        !connected(g) ||
        status().mode !== saved.provider ||
        (g.encounters[e.id] !== e && !study.archives.includes(e))
      )
        throw Error(
          "Assessment provider or learning state changed during review",
        );
      if (
        payload.requestId !== id ||
        payload.packet?.encounter !== e.id ||
        payload.packet?.evidenceCutoffSequence !== cutoff ||
        payload.packet?.sourceHash !== r.sourceHash ||
        JSON.stringify(payload.packet?.problem) !== JSON.stringify(e.problem)
      )
        throw Error(
          "Saved assessment no longer matches its captured task and cutoff",
        );
    };
    checkSnapshot();
    // Pictures of the drawn answers travel beside the frozen packet, never in
    // it; one missing from this browser is skipped (its description is in the
    // packet anyway). Only a packet with drawn answers waits for them, so a
    // request without any still starts at once.
    const attachments = pictureRefs(payload.packet?.tutor, 6).length
      ? await drawingAttachments(payload.packet?.tutor, 6)
      : [];
    if (attachments.length) checkSnapshot();
    const response = await bridgeRequest<
      Pick<
        Assessment,
        | "findings"
        | "historicalMappings"
        | "visitOutcome"
        | "scopeReviews"
        | "helpAttributions"
      >
    >(
      "assess",
      // Same request id and packet; the count alone makes the relay ask again.
      saved.refused ? { ...payload, refusedReplies: saved.refused } : payload,
      attachments.length ? { attachments } : undefined,
    );
    checkSnapshot();
    replied = true;
    a.findings = withoutUndrawnAssessment(payload, response).findings;
    a.historicalMappings = response.historicalMappings;
    a.visitOutcome = response.visitOutcome;
    a.scopeReviews = response.scopeReviews;
    a.helpAttributions = response.helpAttributions;
    a.provenance = saved.provider;
    applyLearningAssessment(r, learner, e, a, undefined, saved.provider);
    syncLearningView(study);
    // The applied receipt and existing encounter keep the evidence; release
    // duplicate curriculum/context copies once this request cannot be retried.
    delete a.request;
  } catch (err) {
    a.status = "review-required";
    a.provenance = `Assessment unresolved: ${String(err)}`;
    ref.reason = String(err).slice(0, REASON_LIMIT);
    // A reload or a lost relay decided nothing; a refused reply waits for
    // the learner's own retry.
    a.resume = isInterruption(err);
    // The reply itself was refused: asking again must reach Claude, so the
    // next retry is told apart from this one. A cut-off request, or one whose
    // state changed underneath it, is resent unchanged.
    if (replied && !a.resume && a.request) {
      a.request.refused = (a.request.refused ?? 0) + 1;
    }
  }
}
