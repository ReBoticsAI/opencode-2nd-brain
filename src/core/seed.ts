import type { Pool } from "pg";
import { withTransaction } from "./db.ts";

interface ScopeSeed {
  slug: string;
  name: string;
  description: string;
  sensitivity: number;
  exportable: boolean;
}

interface AgentSeed {
  id: string;
  name: string;
  kind: "owner" | "agent" | "service";
  notes: string;
}

interface GrantSeed {
  agent: string;
  scope: string;
  read: boolean;
  write: boolean;
  review?: boolean;
  maxSensitivity?: number;
}

export const SEED_SCOPES: ScopeSeed[] = [
  {
    slug: "core",
    name: "Core",
    description: "Stable profile: identity basics, communication style, working preferences.",
    sensitivity: 2,
    exportable: false,
  },
  {
    slug: "work",
    name: "Work",
    description: "Projects, code decisions, lessons, research and operational knowledge.",
    sensitivity: 2,
    exportable: true,
  },
  {
    slug: "research",
    name: "Research",
    description: "Reading notes, sources, investigations and synthesized research pages.",
    sensitivity: 2,
    exportable: true,
  },
  {
    slug: "personal",
    name: "Personal",
    description: "Personal life, household, relationships and private context for assistants.",
    sensitivity: 3,
    exportable: false,
  },
  {
    slug: "finance",
    name: "Finance",
    description: "Accounts, budgets, taxes and financial details. Highly restricted.",
    sensitivity: 4,
    exportable: false,
  },
  {
    slug: "health",
    name: "Health",
    description: "Medical and health details. Highly restricted.",
    sensitivity: 4,
    exportable: false,
  },
  {
    slug: "owner-only",
    name: "Owner only",
    description: "Eyes-only notes. Never granted to agents.",
    sensitivity: 4,
    exportable: false,
  },
];

export const SEED_AGENTS: AgentSeed[] = [
  { id: "owner", name: "Owner (human)", kind: "owner", notes: "Full access via CLI." },
  { id: "build", name: "Build", kind: "agent", notes: "OpenCode default coding agent." },
  { id: "plan", name: "Plan", kind: "agent", notes: "OpenCode planning agent." },
  { id: "general", name: "General", kind: "agent", notes: "OpenCode general subagent." },
  { id: "explore", name: "Explore", kind: "agent", notes: "OpenCode read-only exploration subagent." },
  { id: "researcher", name: "Researcher", kind: "agent", notes: "Research-focused agent." },
  {
    id: "assistant",
    name: "Assistant",
    kind: "agent",
    notes: "Personal agent acting on the owner's behalf; access to personal scopes.",
  },
];

export const SEED_GRANTS: GrantSeed[] = [
  { agent: "build", scope: "work", read: true, write: true, maxSensitivity: 2 },
  { agent: "build", scope: "research", read: true, write: false, maxSensitivity: 2 },
  { agent: "plan", scope: "work", read: true, write: true, maxSensitivity: 2 },
  { agent: "plan", scope: "research", read: true, write: false, maxSensitivity: 2 },
  { agent: "general", scope: "work", read: true, write: true, maxSensitivity: 2 },
  { agent: "general", scope: "research", read: true, write: false, maxSensitivity: 2 },
  { agent: "explore", scope: "work", read: true, write: false, maxSensitivity: 2 },
  { agent: "explore", scope: "research", read: true, write: false, maxSensitivity: 2 },
  { agent: "researcher", scope: "research", read: true, write: true, maxSensitivity: 2 },
  { agent: "researcher", scope: "work", read: true, write: false, maxSensitivity: 2 },
  { agent: "assistant", scope: "core", read: true, write: false, maxSensitivity: 2 },
  { agent: "assistant", scope: "personal", read: true, write: true, review: true, maxSensitivity: 3 },
  { agent: "assistant", scope: "work", read: true, write: false, maxSensitivity: 2 },
  { agent: "assistant", scope: "research", read: true, write: false, maxSensitivity: 2 },
];

export interface SeedResult {
  scopesInserted: number;
  agentsInserted: number;
  grantsInserted: number;
}

export async function seedDefaults(pool: Pool): Promise<SeedResult> {
  return withTransaction(pool, async (client) => {
    let scopesInserted = 0;
    for (const scope of SEED_SCOPES) {
      const result = await client.query(
        `INSERT INTO scopes (slug, name, description, default_sensitivity, exportable)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (slug) DO NOTHING`,
        [scope.slug, scope.name, scope.description, scope.sensitivity, scope.exportable],
      );
      scopesInserted += result.rowCount ?? 0;
    }

    let agentsInserted = 0;
    for (const agent of SEED_AGENTS) {
      const result = await client.query(
        `INSERT INTO agents (id, name, kind, notes)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO NOTHING`,
        [agent.id, agent.name, agent.kind, agent.notes],
      );
      agentsInserted += result.rowCount ?? 0;
    }

    let grantsInserted = 0;
    for (const grant of SEED_GRANTS) {
      const result = await client.query(
        `INSERT INTO grants (agent_id, scope_id, can_read, can_write, require_review, max_sensitivity)
         SELECT $1, s.id, $3, $4, $5, $6 FROM scopes s WHERE s.slug = $2
         ON CONFLICT (agent_id, scope_id) DO NOTHING`,
        [
          grant.agent,
          grant.scope,
          grant.read,
          grant.write,
          grant.review ?? false,
          grant.maxSensitivity ?? 4,
        ],
      );
      grantsInserted += result.rowCount ?? 0;
    }

    return { scopesInserted, agentsInserted, grantsInserted };
  });
}
