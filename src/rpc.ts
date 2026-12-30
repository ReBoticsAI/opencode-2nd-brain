// Second Brain server RPC contract for the OpenCode Desktop GUI.
//
// The definitions are plain JSON Schema objects so the Desktop client can
// discover and call them without importing server-side code. All methods are
// owner-level and return rich JSON objects; expected failures use the shared
// structured error map below.

import { Rpc } from "@opencode/plugin/rpc";

const ERROR_SCHEMA = {
  type: "object",
  properties: { code: { type: "string" }, message: { type: "string" } },
  required: ["code", "message"],
  additionalProperties: false,
} as const;

export const BRAIN_RPC_ERROR_MAP = {
  invalid: ERROR_SCHEMA,
  not_found: ERROR_SCHEMA,
  forbidden: ERROR_SCHEMA,
  conflict: ERROR_SCHEMA,
  failed: ERROR_SCHEMA,
} as const;

const OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: true,
};

function objectSchema(
  properties: Record<string, unknown> = {},
  required: string[] = [],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: true,
    ...extra,
  };
}

function method(input: Record<string, unknown>) {
  return { input, output: OUTPUT_SCHEMA, errors: BRAIN_RPC_ERROR_MAP };
}

const S = { type: "string" } as const;
const B = { type: "boolean" } as const;
const INT = { type: "integer" } as const;

function intRange(minimum?: number, maximum?: number): Record<string, unknown> {
  return {
    type: "integer",
    ...(minimum !== undefined ? { minimum } : {}),
    ...(maximum !== undefined ? { maximum } : {}),
  };
}

function numRange(minimum?: number, maximum?: number): Record<string, unknown> {
  return {
    type: "number",
    ...(minimum !== undefined ? { minimum } : {}),
    ...(maximum !== undefined ? { maximum } : {}),
  };
}

function arrayOf(items: unknown): Record<string, unknown> {
  return { type: "array", items };
}

function anyObject(): Record<string, unknown> {
  return { type: "object", additionalProperties: true };
}

const SENSITIVITY = intRange(1, 4);
const CONFIDENCE = numRange(0, 1);
const IMPORTANCE = intRange(1, 5);
const LIST_LIMIT = intRange(1, 200);
const LIST_OFFSET = intRange(0);
const REVIEW_KIND = { type: "string", enum: ["item", "episode", "page", "wiki_page"] } as const;
const DREAM_TRIGGER = { type: "string", enum: ["idle", "manual", "catch_up", "cli"] } as const;

export const BrainRpc = Rpc.define({
  id: "brain",
  methods: {
    // -- server / overview ---------------------------------------------------
    meta: method(objectSchema()),
    health: method(objectSchema()),
    "update.status": method(
      objectSchema({
        force: B,
      }),
    ),
    "update.apply": method(
      objectSchema({
        confirm: B,
      }),
    ),
    overview: method(
      objectSchema({
        days: intRange(1, 3650),
      }),
    ),

    // -- items ---------------------------------------------------------------
    "items.list": method(
      objectSchema({
        q: S,
        query: S,
        scope: S,
        scopes: arrayOf(S),
        kind: S,
        kinds: arrayOf(S),
        status: S,
        verified: B,
        sensitivity: SENSITIVITY,
        limit: LIST_LIMIT,
        offset: LIST_OFFSET,
      }),
    ),
    "items.get": method(
      objectSchema({
        id: S,
        idOrSlug: S,
      }),
    ),
    "items.remember": method(
      objectSchema(
        {
          kind: S,
          title: S,
          body: S,
          summary: S,
          scope: S,
          sensitivity: SENSITIVITY,
          confidence: CONFIDENCE,
          importance: IMPORTANCE,
          attributes: anyObject(),
          aliases: arrayOf(S),
          links: arrayOf(
            objectSchema(
              {
                toId: S,
                type: S,
                note: S,
              },
              ["toId"],
            ),
          ),
        },
        ["kind", "title", "scope"],
      ),
    ),
    "items.revise": method(
      objectSchema(
        {
          id: S,
          title: S,
          body: S,
          summary: S,
          sensitivity: SENSITIVITY,
          confidence: CONFIDENCE,
          importance: IMPORTANCE,
          attributes: anyObject(),
          aliases: arrayOf(S),
          reason: S,
          validFrom: S,
          validTo: S,
        },
        ["id"],
      ),
    ),
    "items.retract": method(
      objectSchema(
        {
          id: S,
          reason: S,
        },
        ["id"],
      ),
    ),
    "items.verify": method(
      objectSchema(
        {
          id: S,
          verified: B,
        },
        ["id"],
      ),
    ),
    "items.unverify": method(
      objectSchema(
        {
          id: S,
          verified: B,
        },
        ["id"],
      ),
    ),

    // -- pages ---------------------------------------------------------------
    "pages.list": method(
      objectSchema({
        q: S,
        query: S,
        scope: S,
        status: S,
        limit: LIST_LIMIT,
        offset: LIST_OFFSET,
      }),
    ),
    "pages.get": method(
      objectSchema({
        id: S,
        slug: S,
        idOrSlug: S,
      }),
    ),
    "pages.save": method(
      objectSchema(
        {
          slug: S,
          title: S,
          body: S,
          scope: S,
          sensitivity: SENSITIVITY,
          compiledFrom: {},
          aliases: arrayOf(S),
        },
        ["title", "body", "scope"],
      ),
    ),
    "pages.verify": method(
      objectSchema({
        id: S,
        slug: S,
        idOrSlug: S,
      }),
    ),
    "pages.unverify": method(
      objectSchema({
        id: S,
        slug: S,
        idOrSlug: S,
      }),
    ),

    // -- sources -------------------------------------------------------------
    "sources.list": method(
      objectSchema({
        scope: S,
        q: S,
        query: S,
        limit: LIST_LIMIT,
        offset: LIST_OFFSET,
      }),
    ),
    "sources.get": method(
      objectSchema(
        {
          id: S,
        },
        ["id"],
      ),
    ),
    "sources.add": method(
      objectSchema(
        {
          title: S,
          text: S,
          body: S,
          scope: S,
          kind: S,
          uri: S,
          sensitivity: SENSITIVITY,
          metadata: anyObject(),
        },
        ["title", "scope"],
      ),
    ),

    // -- episodes ------------------------------------------------------------
    "episodes.list": method(
      objectSchema({
        q: S,
        query: S,
        scope: S,
        scopes: arrayOf(S),
        status: S,
        limit: LIST_LIMIT,
        offset: LIST_OFFSET,
      }),
    ),
    "episodes.get": method(
      objectSchema(
        {
          id: S,
        },
        ["id"],
      ),
    ),

    // -- review --------------------------------------------------------------
    "review.list": method(
      objectSchema({
        scope: S,
        kind: REVIEW_KIND,
      }),
    ),
    "review.show": method(
      objectSchema(
        {
          kind: REVIEW_KIND,
          id: S,
        },
        ["kind", "id"],
      ),
    ),
    "review.approve": method(
      objectSchema(
        {
          kind: REVIEW_KIND,
          id: S,
        },
        ["kind", "id"],
      ),
    ),
    "review.reject": method(
      objectSchema(
        {
          kind: REVIEW_KIND,
          id: S,
          reason: S,
        },
        ["kind", "id"],
      ),
    ),
    "polish.list": method(
      objectSchema({
        targetKind: S,
        targetId: S,
        status: S,
        limit: LIST_LIMIT,
      }),
    ),
    "polish.show": method(objectSchema({ id: S }, ["id"])),
    "review.resolveCouncilSummary": method(
      objectSchema(
        {
          id: S,
          decision: { type: "string", enum: ["approve", "reject"] },
          reason: S,
        },
        ["id", "decision"],
      ),
    ),
    "review.bulkDecide": method(
      objectSchema(
        {
          decision: { type: "string", enum: ["approve", "reject"] },
          entries: arrayOf(anyObject()),
          reason: S,
        },
        ["decision", "entries"],
      ),
    ),

    "review.revise": method(
      objectSchema(
        {
          kind: REVIEW_KIND,
          id: S,
          title: S,
          summary: S,
          body: S,
          sensitivity: SENSITIVITY,
          confidence: CONFIDENCE,
          importance: IMPORTANCE,
          attributes: anyObject(),
          metadata: anyObject(),
          aliases: arrayOf(S),
          reason: S,
        },
        ["id"],
      ),
    ),

    // -- graph ---------------------------------------------------------------
    "graph.data": method(
      objectSchema({
        scope: S,
        scopes: arrayOf(S),
        kind: S,
        kinds: arrayOf(S),
        nodeType: S,
        nodeTypes: arrayOf(S),
        includeOntology: B,
        edgeTypes: arrayOf(S),
        edgeType: S,
        status: S,
        limit: intRange(1, 1000),
      }),
    ),
    "graph.explore": method(
      objectSchema({
        id: S,
        fromId: S,
        from: S,
        depth: intRange(1, 5),
        includeOntology: B,
        edgeTypes: arrayOf(S),
        edgeType: S,
        limit: intRange(1, 25),
      }),
    ),
    "graph.path": method(
      objectSchema({
        fromId: S,
        from: S,
        toId: S,
        to: S,
        maxDepth: intRange(1, 12),
        includeOntology: B,
        edgeTypes: arrayOf(S),
        edgeType: S,
      }),
    ),

    // -- audit ---------------------------------------------------------------
    "audit.list": method(
      objectSchema({
        agentId: S,
        agent: S,
        action: S,
        allowed: B,
        limit: LIST_LIMIT,
        offset: LIST_OFFSET,
      }),
    ),

    // -- grants --------------------------------------------------------------
    "grants.list": method(objectSchema()),
    "grants.grant": method(
      objectSchema({
        agentId: S,
        agent: S,
        scopeSlug: S,
        scope: S,
        canRead: B,
        read: B,
        canWrite: B,
        write: B,
        requireReview: B,
        review: B,
        maxSensitivity: SENSITIVITY,
      }),
    ),
    "grants.revoke": method(
      objectSchema({
        agentId: S,
        agent: S,
        scopeSlug: S,
        scope: S,
      }),
    ),

    // -- telemetry -----------------------------------------------------------
    "telemetry.summary": method(
      objectSchema({
        days: intRange(1, 3650),
        project: S,
        agent: S,
        sourceId: S,
      }),
    ),
    "telemetry.sessions": method(
      objectSchema({
        days: intRange(1, 3650),
        project: S,
        agent: S,
        sourceId: S,
        limit: LIST_LIMIT,
        offset: LIST_OFFSET,
      }),
    ),
    "telemetry.sync": method(
      objectSchema({
        days: intRange(1, 3650),
        db: S,
        opencodeDbPath: S,
        sourceId: S,
        force: B,
      }),
    ),
    "telemetry.sources": method(objectSchema()),
    "telemetry.impact": method(
      objectSchema({
        days: intRange(1, 3650),
        agent: S,
        project: S,
        sourceId: S,
      }),
    ),
    "telemetry.sessionScore": method(
      objectSchema({ sessionId: S }, ["sessionId"]),
    ),
    "telemetry.feedback": method(
      objectSchema(
        {
          sessionId: S,
          turnId: S,
          verdict: { type: "string", enum: ["helped", "not_helped"] },
          note: S,
        },
        ["sessionId", "verdict"],
      ),
    ),
    "telemetry.calls": method(
      objectSchema({
        days: intRange(1, 365),
        feature: S,
        provider: S,
        model: S,
        councilRunId: S,
        groupBy: { type: "string", enum: ["feature", "model", "provider"] },
        limit: LIST_LIMIT,
      }),
    ),

    // -- dreams --------------------------------------------------------------
    "dreams.status": method(objectSchema()),
    "dreams.list": method(
      objectSchema({
        status: S,
        limit: LIST_LIMIT,
        offset: LIST_OFFSET,
      }),
    ),
    "dreams.queue": method(
      objectSchema(
        {
          sessionId: S,
          trigger: DREAM_TRIGGER,
          allowDuplicate: B,
          opencodeDbPath: S,
          db: S,
        },
        ["sessionId"],
      ),
    ),
    "dreams.runNow": method(
      objectSchema({
        id: S,
        runId: S,
        sessionId: S,
        limit: intRange(1, 500),
        days: intRange(1, 3650),
        all: B,
        archived: B,
        dryRun: B,
        opencodeDbPath: S,
        db: S,
      }),
    ),
    "dreams.cancel": method(
      objectSchema(
        {
          id: S,
        },
        ["id"],
      ),
    ),
    "dreams.config": method(
      objectSchema({
        enabled: B,
        idleMs: INT,
        model: S,
        agent: S,
        concurrency: INT,
        retentionDays: INT,
        timeoutMs: INT,
        pollMs: INT,
      }),
    ),

    // -- model providers ------------------------------------------------------
    "models.status": method(objectSchema()),
    "models.test": method(
      objectSchema(
        {
          role: S,
          provider: S,
          model: S,
          customUrl: S,
          customModel: S,
          customApiKeyEnv: S,
          customApiKey: S,
        },
        ["role"],
      ),
    ),
    "models.config": method(
      objectSchema({
        embeddingsProvider: S,
        embeddingsModel: S,
        embeddingsLocalUrl: S,
        embeddingsLocalModel: S,
        embeddingsGoUrl: S,
        embeddingsGoModel: S,
        embeddingsCustomUrl: S,
        embeddingsCustomModel: S,
        embeddingsCustomApiKeyEnv: S,
        embeddingsCustomApiKey: S,
        decisionsProvider: S,
        decisionsModel: S,
        decisionsLocalUrl: S,
        decisionsLocalModel: S,
        decisionsGoUrl: S,
        decisionsGoModel: S,
      }),
    ),
    "models.reembedEmbeddings": method(objectSchema({ confirm: B }, ["confirm"])),

    // -- council -------------------------------------------------------------
    "council.status": method(objectSchema()),
    "council.runs.list": method(
      objectSchema({
        status: S,
        finalAction: S,
        sourceKind: S,
        limit: LIST_LIMIT,
        offset: LIST_OFFSET,
      }),
    ),
    "council.run.show": method(objectSchema({ id: S }, ["id"])),
    "council.run.start": method(
      objectSchema(
        {
          targetKind: { type: "string", enum: ["item", "episode", "wiki_page"] },
          targetId: S,
          mode: { type: "string", enum: ["shadow", "auto"] },
        },
        ["targetKind", "targetId"],
      ),
    ),
    "council.retry": method(objectSchema({ id: S }, ["id"])),
    "council.cancel": method(objectSchema({ id: S }, ["id"])),
    "council.restore": method(objectSchema({ runId: S }, ["runId"])),
    "council.resetCircuit": method(objectSchema()),
    "council.retryDeferred": method(objectSchema({ all: B })),
    "council.exceptions": method(objectSchema()),
    "council.reconsider": method(objectSchema()),
    "council.calibration": method(objectSchema({ days: intRange(1, 3650) })),
    "council.curate": method(objectSchema({ runId: S }, ["runId"])),
    "council.revisions.list": method(
      objectSchema({
        status: S,
        targetKind: S,
        targetId: S,
        councilRunId: S,
        limit: LIST_LIMIT,
      }),
    ),
    "council.revision.show": method(objectSchema({ id: S }, ["id"])),
    "council.revision.cancel": method(objectSchema({ id: S }, ["id"])),
    "council.revision.request": method(objectSchema({ runId: S }, ["runId"])),
    "council.revision.fresh": method(
      objectSchema(
        {
          targetKind: {
            type: "string",
            enum: ["item", "episode", "ontology_term", "ontology_sql_attribute", "ontology_join", "wiki_page"],
          },
          targetId: S,
          runId: S,
        },
        ["targetKind", "targetId"],
      ),
    ),
    "council.config": method(
      objectSchema({
        enabled: B,
        mode: { type: "string", enum: ["shadow", "auto"] },
        seats: anyObject(),
        triageEnabled: B,
        auto: anyObject(),
        curation: anyObject(),
        revision: anyObject(),
        ownerPolish: anyObject(),
        ownerRouting: anyObject(),
        resilience: anyObject(),
        reconsideration: anyObject(),
        maxConcurrency: intRange(1, 2),
        seatTimeoutMs: intRange(30000, 600000),
        runTimeoutMs: intRange(60000, 1800000),
        evidenceMaxChars: intRange(2000, 80000),
        sweepMs: intRange(5000, 600000),
      }),
    ),

    // -- notifications -------------------------------------------------------
    "notifications.list": method(
      objectSchema({
        limit: LIST_LIMIT,
        unreadOnly: B,
        includeRead: B,
      }),
    ),
    "notifications.markRead": method(
      objectSchema({
        id: S,
        all: B,
      }),
    ),
    "notifications.markAllRead": method(objectSchema()),
    "notifications.dismiss": method(
      objectSchema(
        {
          id: S,
        },
        ["id"],
      ),
    ),

    // -- ontology ------------------------------------------------------------
    "ontology.overview": method(objectSchema()),
    "ontology.sources.list": method(objectSchema()),
    "ontology.source.test": method(objectSchema({ slug: S }, ["slug"])),
    "ontology.source.update": method(
      objectSchema(
        {
          slug: S,
          name: S,
          description: S,
          allowedSchemas: arrayOf(S),
          scope: S,
          sensitivity: SENSITIVITY,
          status: S,
        },
        ["slug"],
      ),
    ),
    "ontology.introspect": method(objectSchema({ slug: S }, ["slug"])),
    "ontology.profile": method(
      objectSchema(
        {
          slug: S,
          tables: arrayOf(S),
          sampleValues: B,
          maxTables: intRange(1, 200),
        },
        ["slug"],
      ),
    ),
    "ontology.compile.start": method(
      objectSchema(
        {
          slug: S,
          entityIds: arrayOf(S),
          force: B,
          dryRun: B,
        },
        ["slug"],
      ),
    ),
    "ontology.compile.status": method(objectSchema({ runId: S })),
    "ontology.schedule.status": method(objectSchema()),
    "ontology.schedule.run": method(objectSchema({ force: B, forceCompile: B })),
    "ontology.entities.list": method(
      objectSchema({
        source: S,
        query: S,
        status: S,
        limit: intRange(1, 500),
        offset: LIST_OFFSET,
      }),
    ),
    "ontology.entity.get": method(objectSchema({ id: S }, ["id"])),
    "ontology.terms.list": method(
      objectSchema({
        source: S,
        status: S,
        kind: S,
        query: S,
        limit: intRange(1, 300),
        offset: LIST_OFFSET,
      }),
    ),
    "ontology.term.get": method(objectSchema({ id: S }, ["id"])),
    "ontology.graph": method(
      objectSchema({
        id: S,
        term: S,
        source: S,
        depth: intRange(1, 4),
        limit: intRange(1, 80),
      }),
    ),
    "ontology.term.save": method(
      objectSchema(
        {
          id: S,
          sourceId: S,
          source: S,
          slug: S,
          name: S,
          aliases: arrayOf(S),
          kind: S,
          definition: S,
          scope: S,
          sensitivity: SENSITIVITY,
          columns: arrayOf(anyObject()),
          generationStatus: S,
        },
        ["name"],
      ),
    ),
    "ontology.term.certify": method(objectSchema({ id: S }, ["id"])),
    "ontology.term.reject": method(objectSchema({ id: S, reason: S }, ["id"])),
    "ontology.term.deprecate": method(objectSchema({ id: S, reason: S }, ["id"])),
    "ontology.sqlAttributes.list": method(objectSchema({ termId: S, status: S })),
    "ontology.sqlAttribute.save": method(
      objectSchema(
        {
          id: S,
          termId: S,
          name: S,
          slug: S,
          description: S,
          sqlExpression: S,
          returnType: S,
          dependsOnTerms: arrayOf(S),
          dependsOnJoins: arrayOf(S),
        },
        ["termId", "name", "sqlExpression"],
      ),
    ),
    "ontology.sqlAttribute.certify": method(objectSchema({ id: S }, ["id"])),
    "ontology.sqlAttribute.reject": method(objectSchema({ id: S }, ["id"])),
    "ontology.sqlAttribute.deprecate": method(objectSchema({ id: S }, ["id"])),
    "ontology.joins.list": method(
      objectSchema({
        source: S,
        status: S,
        limit: intRange(1, 500),
        offset: LIST_OFFSET,
      }),
    ),
    "ontology.join.save": method(
      objectSchema(
        {
          id: S,
          sourceId: S,
          source: S,
          leftEntityId: S,
          leftColumns: arrayOf(S),
          rightEntityId: S,
          rightColumns: arrayOf(S),
          joinType: S,
          description: S,
          isDefault: B,
        },
        ["leftEntityId", "leftColumns", "rightEntityId", "rightColumns"],
      ),
    ),
    "ontology.join.certify": method(objectSchema({ id: S }, ["id"])),
    "ontology.join.reject": method(objectSchema({ id: S }, ["id"])),
    "ontology.join.deprecate": method(objectSchema({ id: S }, ["id"])),
    "ontology.bulkReview": method(
      objectSchema(
        {
          action: { type: "string", enum: ["certify", "reject"] },
          termIds: arrayOf(S),
          joinIds: arrayOf(S),
          attributeIds: arrayOf(S),
          reason: S,
        },
        ["action"],
      ),
    ),
    "ontology.links.list": method(
      objectSchema({ ontologyKind: S, ontologyId: S }, ["ontologyKind", "ontologyId"]),
    ),
    "ontology.link.add": method(
      objectSchema(
        {
          ontologyKind: S,
          ontologyId: S,
          targetKind: S,
          targetId: S,
          relation: S,
          note: S,
        },
        ["ontologyKind", "ontologyId", "targetKind", "targetId"],
      ),
    ),
    "ontology.link.remove": method(objectSchema({ id: S }, ["id"])),
    "ontology.search": method(
      objectSchema({
        query: S,
        source: S,
        kinds: arrayOf(S),
        limit: intRange(1, 20),
        includeDrafts: B,
      }),
    ),
    "ontology.query": method(
      objectSchema(
        {
          source: S,
          sql: S,
          terms: arrayOf(S),
          maxRows: intRange(1, 200),
          question: S,
        },
        ["source", "sql"],
      ),
    ),
    "ontology.history.list": method(
      objectSchema({
        source: S,
        status: S,
        limit: intRange(1, 200),
        offset: LIST_OFFSET,
      }),
    ),
  },
  events: {},
});

export type BrainRpcDefinition = typeof BrainRpc;
