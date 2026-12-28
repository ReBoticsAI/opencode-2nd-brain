// Pure prompt helpers for OpenCode `/init` integration and the
// `/second-brain-init` slash command. No IO here so tests stay deterministic.

const INIT_PROMPT_START = "Create or update `AGENTS.md` for this repository.";
const INIT_PROMPT_SIGNATURE = "Would an agent likely miss this without help?";
export const SECOND_BRAIN_INIT_MARKER = "<!-- second-brain-init:v1 -->";

const INIT_APPENDIX = `${SECOND_BRAIN_INIT_MARKER}

## Second Brain setup (required)

The global \`brain\` plugin, \`second-brain\` and \`ontology\` skills, session briefing, and \`~/.config/opencode/AGENTS.md\` are already loaded in every session. Do not duplicate the global memory policy here.

While creating or updating \`AGENTS.md\`, add a concise \`## Second Brain\` section:

- List the project's authoritative locations for details (repo paths/docs, database tables/schemas, services/dashboards, report directories) so future sessions point there instead of copying them into memory.
- If the project has governed business definitions or metrics in Second Brain's Ontology layer, point to them via the certified term ids/versions or the ontology source slug instead of copying definitions into memory. Agents read them with \`tools.brain.ontology_sources\` / \`ontology_search\` / \`ontology_describe\` / \`ontology_query\`; only certified terms are usable, and ontology edits/certification are owner-only.
- Retire legacy repo memory files if present (for example \`.opencode/memory/MEMORY.md\` or \`MEMORY.md\`): say not to append and to use Second Brain for durable knowledge.
- In full-auto mode, memory writes briefly queue as pending_review for autonomous Council review; do not wait for owner approval or duplicate writes unless tool output says owner review (owner-routing rule or policy exclusion).
- Add only project-specific memory rules. Keep the boundary explicit: Second Brain stores what was learned, decided, tried and why, plus pointers, not copies of app data, code, configs, logs, full reports or secrets.

After writing \`AGENTS.md\`, initialize Second Brain project memory:

1. Call \`tools.brain.context\` with the project name/topic; if it returns nothing, try \`tools.brain.search\` or \`tools.brain.recent\`.
2. If this project has no project memory yet, save one concise \`project\` item in scope \`work\` with purpose, current state and pointers. If similar memory exists, use \`tools.brain.revise\` only for stale or missing pointer facts; never duplicate.
3. Do not store raw data, code/config dumps, logs, full reports or secrets.
4. Finish with \`tools.brain.handoff\` when substantial work was done, and report the memory item id(s).
`;

export function buildSecondBrainInitPrompt(args = ""): string {
  const focus = args.trim() ? `\nUser focus/notes: ${args.trim()}\n` : "";
  return `Initialize Second Brain wiring for this project.${focus}
1. Inspect the repo enough to understand its purpose and authoritative detail locations: README/manifests, docs, config, existing AGENTS.md/CLAUDE.md and any legacy repo memory files (for example .opencode/memory/MEMORY.md, MEMORY.md).
2. Create or update the project root AGENTS.md with a concise \`## Second Brain\` section (preserve existing project guidance). It should only contain project-specific wiring:
   - Use the global brain tools via Code Mode: tools.brain.context/search/get/graph/recent/remember/revise/link/handoff plus the governed ontology tools tools.brain.ontology_sources/search/describe/query; load the second-brain and ontology skills for details.
   - Point to where this project keeps authoritative details (repo paths/docs, database tables/schemas, services/dashboards, reports) instead of copying them into memory.
   - If a legacy repo memory file exists, mark it retired and say not to append to it when Second Brain is available.
   - State the boundary: durable memory is what we learned, decided, tried and why, plus pointers; not copies of app data, code, configs, logs, full reports or secrets.
   Do not duplicate the global memory workflow/policy.
3. Query Second Brain about this project with tools.brain.context (retry simpler keywords/search or recent if empty). If no project memory exists, save one concise project item in scope work with purpose, current state and pointers. If related memory exists, revise only stale/missing pointer facts; do not duplicate.
4. Finish with tools.brain.handoff if substantial work was done. Report what changed in AGENTS.md and the memory item ids.`;
}

/**
 * Detect OpenCode's built-in `/init` prompt (guided AGENTS.md setup) and append
 * Second Brain wiring instructions. Any other prompt is returned unchanged.
 */
export function augmentInitPrompt(text: string): string {
  if (typeof text !== "string") return text;
  if (text.includes(SECOND_BRAIN_INIT_MARKER)) return text;
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(INIT_PROMPT_START) || !trimmed.includes(INIT_PROMPT_SIGNATURE)) {
    return text;
  }
  return `${text.trimEnd()}\n\n${INIT_APPENDIX}`;
}
