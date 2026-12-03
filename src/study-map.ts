import type { KnowBlocks } from "./classroom-intake-view";
import { eligible } from "./curriculum";
import { escapeHtml as esc } from "./html";
import type { Contract, StudyRecord, Roadmap } from "./model";
import {
  peWaitingForTs,
  studyTrackProgress,
  tsTrackProgress,
  type TsTopicProgress,
} from "./study-progress";

type TopicProgress = ReturnType<typeof studyTrackProgress>["topics"][number];
const trackName = (track: string) =>
  track === "PY"
    ? "Python"
    : track === "TS"
      ? "TypeScript"
      : "Product engineering";
const tierName = (tier: number) =>
  `Tier ${tier}${tier === 1 ? " foundations" : ""}`;
const topicStatus = (topic: TopicProgress) => {
  if (topic.passed === topic.total) return "complete";
  if (topic.checkpoints.some((c) => c.status === "recheck")) return "recheck";
  if (topic.checkpoints.some((c) => c.status === "gap")) return "gap";
  if (topic.passed || topic.checkpoints.some((c) => c.status === "partial"))
    return "partial";
  return "unassessed";
};
export const STATUS_ICONS = {
  complete: "✓",
  recheck: "↻",
  gap: "!",
  partial: "◐",
  unassessed: "○",
};
const statusLabels = {
  complete: "Complete",
  recheck: "Needs recheck",
  gap: "Gap to practise",
  partial: "In progress",
  unassessed: "Not yet assessed",
};

/** The "What you know" block and class button inside a topic's panel. */
const knowRowHtml = (key: string, know?: KnowBlocks) =>
  `<div class="study-topic-rating">${know ? know.html(key, "map") : ""}<button type="button" class="study-take-class${know?.recommended(key) ? " is-recommended" : ""}" data-class-topic="${esc(key)}">Take the class</button></div>`;

/** The assessment panel every topic carries; `extra` sits under the class row. */
const panelHtml = (
  panelId: string,
  name: string,
  key: string,
  know: KnowBlocks | undefined,
  extra = "",
) =>
  `<section id="${esc(panelId)}" class="study-topic-assessment-panel" aria-label="AI assessment of ${esc(name)}" hidden>${knowRowHtml(key, know)}${extra}<span class="study-label">AI KNOWLEDGE ASSESSMENT</span><p class="study-topic-assessment-meta study-topic-meta"></p><p class="study-topic-assessment-status study-topic-meta"></p><div class="study-topic-assessment-body study-topic-prose"></div><p class="study-topic-footnote">AI notes may be tentative; checkpoint counts are verified separately.</p></section>`;

/** The card offered while the roadmap has no TypeScript part. */
const ADD_TS_TRACK_CARD = `<section class="study-add-track" aria-labelledby="study-add-track-title"><h2 id="study-add-track-title">Add the TypeScript track</h2><p>TypeScript is taught from scratch, topic by topic, with a class before each check. Product-engineering tasks that need TypeScript wait until it is taught. Nothing changes until you review and adopt it.</p><button type="button" id="study-add-track-review" data-add-track-review>Review the TypeScript track</button></section>`;

const tsLabels = {
  taught: "Taught",
  current: "Up next",
  started: "In progress",
  fresh: "Not started",
} as const;

/** A topic-only diagram. Connectors show curriculum grouping, never prerequisites.
 * `offerTsTrack` adds the "Add the TypeScript track" card while there is no TS part. */
export function studyMapHtml(
  g: StudyRecord,
  r: Roadmap,
  issued?: Contract,
  know?: KnowBlocks,
  offerTsTrack = false,
) {
  let current = issued;
  if (!current) {
    try {
      current = eligible(r, g.study);
    } catch {
      /* Gates are a valid state. */
    }
  }
  const currentTopic = current?.objectiveIds[0]?.split(":")[1]?.split(".")[0];
  const currentKey =
    current && currentTopic ? `${current.track}:${currentTopic}` : undefined;
  const tracks = (["PY", "PE"] as const).map((track) => ({
    track,
    ...studyTrackProgress(r, g.study, track),
  }));
  const tiers = [...new Set(tracks.map((t) => t.tier))];
  const ts = r.tracks.TS ? tsTrackProgress(r, g.study) : undefined;
  const locationText = issued
    ? current?.review
      ? `Reviewing Tier ${current.depth}`
      : "Probing now"
    : "Up next";

  const topicNode = (topic: TopicProgress, track: string, tier: number) => {
    const key = `${track}:${topic.id}`;
    const here =
      key === currentKey &&
      topic.checkpoints.some((checkpoint) =>
        current?.objectiveIds.includes(checkpoint.id),
      );
    const status = topicStatus(topic);
    const location = locationText;
    const panelId = `study-assessment-${track}-${topic.id}-D${tier}`;
    const waits =
      track === "PE" ? peWaitingForTs(r, g.study, topic.id, tier) : [];
    const waitsHtml = waits.length
      ? `<p class="study-topic-waits">Some of this waits for TypeScript: ${esc(waits.join(", "))}</p>`
      : "";
    return `<li class="study-map-topic${here ? " is-current" : ""}${status === "complete" ? " is-complete" : ""}" data-topic-key="${esc(key)}" data-status="${status}" data-tier="${tier}" data-passed="${topic.passed}" data-total="${topic.total}"${here ? ' aria-current="step"' : ""}><button type="button" class="study-topic-toggle quiet" tabindex="-1" data-study-topic-toggle aria-expanded="false" aria-controls="${esc(panelId)}" aria-label="${esc(topic.name)}: ${topic.passed} of ${topic.total} verified. ${statusLabels[status]}${here ? `. ${location}` : ""}"><span class="study-node-status" aria-hidden="true" title="${statusLabels[status]}">${STATUS_ICONS[status]}</span><span class="study-topic-label"><span class="study-topic-name">${esc(topic.name)}</span>${here ? `<small class="study-here">${location}</small>` : ""}</span><span class="study-topic-count">${topic.passed} of ${topic.total}${status === "complete" ? "<small>Complete</small>" : ""}</span></button>${panelHtml(panelId, topic.name, key, know, waitsHtml)}</li>`;
  };

  /** A TypeScript topic: a step on the path. Taught topics show their D3
   * progress once every topic is taught; the same panel as any other topic. */
  const tsNode = (topic: TsTopicProgress, allTaught: boolean) => {
    const key = `TS:${topic.id}`;
    const stage = topic.taught
      ? "taught"
      : topic.current
        ? "current"
        : topic.started
          ? "started"
          : "fresh";
    const status =
      stage === "taught"
        ? "complete"
        : stage === "fresh" || stage === "current"
          ? "unassessed"
          : "partial";
    const here = key === currentKey;
    const label = topic.current ? locationText : tsLabels[stage];
    const passed = topic.d1.passed + topic.d2.passed;
    const total = topic.d1.total + topic.d2.total;
    const count = allTaught
      ? `D3 ${topic.d3.passed} of ${topic.d3.total}`
      : `${passed} of ${total}`;
    const detail = allTaught
      ? `Taught. D3: ${topic.d3.passed} of ${topic.d3.total} verified`
      : `${passed} of ${total} taught checkpoints verified`;
    const panelId = `study-assessment-TS-${topic.id}-D1`;
    return `<li class="study-map-topic${here ? " is-current" : ""}${stage === "taught" ? " is-complete" : ""}" data-topic-key="${esc(key)}" data-status="${status}" data-ts-status="${stage}" data-tier="1" data-passed="${passed}" data-total="${total}"${here ? ' aria-current="step"' : ""}><button type="button" class="study-topic-toggle quiet" tabindex="-1" data-study-topic-toggle aria-expanded="false" aria-controls="${esc(panelId)}" aria-label="${esc(topic.name)}: ${esc(detail)}. ${tsLabels[stage]}${topic.current ? `. ${label}` : ""}"><span class="study-node-status" aria-hidden="true" title="${tsLabels[stage]}">${STATUS_ICONS[status]}</span><span class="study-topic-label"><span class="study-topic-name">${esc(topic.name)}</span>${topic.current ? `<small class="study-here">${label}</small>` : ""}</span><span class="study-topic-count">${count}${stage === "taught" ? "<small>Taught</small>" : ""}</span></button>${panelHtml(panelId, topic.name, key, know)}</li>`;
  };
  const tsColumn = ts
    ? `<section class="study-map-track study-map-ts" data-track="TS" aria-label="TypeScript topics"><header class="study-map-track-node"><h3>TypeScript</h3><strong>${ts.topics.filter((t) => t.taught).length} of ${ts.topics.length} taught</strong></header><ul class="study-map-topics">${ts.topics.map((topic) => tsNode(topic, ts.allTaught)).join("")}</ul></section>`
    : "";
  const diagrams = tiers
    .map((tier, index) => {
      const members = tracks.filter((track) => track.tier === tier);
      const total = members.reduce((n, track) => n + track.total, 0);
      const passed = members.reduce((n, track) => n + track.passed, 0);
      const branches = members
        .map(
          (track) =>
            `<section class="study-map-track" data-track="${track.track}" aria-label="${trackName(track.track)} topics"><header class="study-map-track-node"><h3>${trackName(track.track)}</h3><strong>${track.passed} of ${track.total}</strong></header><ul class="study-map-topics">${track.topics.map((topic) => topicNode(topic, track.track, tier)).join("")}</ul>${!track.topics.length ? '<p class="study-map-empty">No ordinary checkpoints required at this tier.</p>' : ""}</section>`,
        )
        .join("");
      const withTs = !!tsColumn && index === tiers.length - 1;
      const columns = members.length + (withTs ? 1 : 0);
      return `<div class="study-map-tier" data-tier="${tier}" data-passed="${passed}" data-total="${total}"><div class="study-map-root"><div><span class="study-label">YOUR SKILL MAP</span><h2>${tierName(tier)}</h2></div><div class="study-map-total"><strong>${passed}<small> of ${total}</small></strong><span>checkpoints verified</span></div><progress value="${passed}" max="${Math.max(1, total)}" aria-label="${tierName(tier)} verified checkpoints"></progress></div><div class="study-map-scroll" data-tier="${tier}" role="region" tabindex="-1" aria-label="${tierName(tier)} topic tree"><span class="study-map-root-stem" aria-hidden="true"></span><div class="study-map-columns${columns === 1 ? " is-single-track" : ""}${columns === 3 ? " has-three-tracks" : ""}">${branches}${withTs ? tsColumn : ""}</div></div></div>`;
    })
    .join("");
  const card = offerTsTrack && !r.tracks.TS ? ADD_TS_TRACK_CARD : "";
  return `<section class="study-skill-map" data-current-marker="${esc(current ? `${issued ? "issued" : "next"}:${current.id}` : "")}" aria-label="Curriculum skill map">${card}${diagrams}<div class="study-map-legend" aria-label="Topic states"><span>✓ Complete</span><span>◐ In progress</span><span>! Gap to practise</span><span>○ Unassessed</span><span>↻ Recheck</span></div></section>`;
}
