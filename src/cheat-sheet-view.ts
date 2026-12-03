import type { CheatSheet } from "../scripts/lib/cheat-sheet-schema.mjs";
import { escapeHtml } from "./html";

const list = (items: string[]) =>
  `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`;

/** A cheat sheet as HTML. Every string is escaped; a code sketch goes in
 * `<pre><code>` escaped too. */
export function cheatSheetHtml(sheet: CheatSheet): string {
  const parts = [
    `<article class="cheat-sheet"><h2>${escapeHtml(sheet.title)}</h2>`,
    `<h3>Key ideas</h3>${list(sheet.keyIdeas)}`,
  ];
  if (sheet.patterns.length)
    parts.push(
      `<h3>Patterns</h3>`,
      ...sheet.patterns.map(
        (p) =>
          `<section class="cheat-sheet-pattern"><h4>${escapeHtml(p.name)}</h4><p>${escapeHtml(p.whenToUse)}</p>${
            p.sketch !== undefined
              ? `<pre><code>${escapeHtml(p.sketch)}</code></pre>`
              : ""
          }</section>`,
      ),
    );
  if (sheet.mistakes.length)
    parts.push(
      `<h3>Easy to get wrong</h3><ul class="cheat-sheet-mistakes">${sheet.mistakes
        .map(
          (m) =>
            `<li><span class="cheat-sheet-was">${escapeHtml(m.was)}</span> <span class="cheat-sheet-rule">${escapeHtml(m.rule)}</span></li>`,
        )
        .join("")}</ul>`,
    );
  if (sheet.compare?.length)
    parts.push(
      `<h3>Telling them apart</h3><table class="cheat-sheet-compare"><tbody>${sheet.compare
        .map(
          (c) =>
            `<tr><td>${escapeHtml(c.a)}</td><td>${escapeHtml(c.b)}</td><td>${escapeHtml(c.howToTell)}</td></tr>`,
        )
        .join("")}</tbody></table>`,
    );
  parts.push("</article>");
  return parts.join("");
}
