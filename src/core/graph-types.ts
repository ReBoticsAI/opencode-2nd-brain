// Shared edge label constants and typed graph coordinates.
// Memory edge labels are the fixed user-facing relation types stored on edges.type.
// Ontology labels use a reserved "ontology_" prefix so memory-only traversals can
// exclude them by exact label filters.

export const MEMORY_EDGE_TYPES = [
  "relates_to",
  "part_of",
  "depends_on",
  "supports",
  "contradicts",
  "supersedes",
  "derived_from",
  "mentions",
  "about",
] as const;

export type MemoryEdgeType = (typeof MEMORY_EDGE_TYPES)[number];

export const ONTOLOGY_LINK_RELATIONS = [
  "rationale",
  "decision",
  "pitfall",
  "example",
  "source",
  "wiki",
] as const;

export const ONTOLOGY_RELATION_EDGE_TYPES = [
  "ontology_has_attribute",
  "ontology_depends_on_term",
  "ontology_depends_on_join",
  "ontology_uses_join",
] as const;

export const ONTOLOGY_LINK_EDGE_TYPES: readonly string[] = ONTOLOGY_LINK_RELATIONS.map(
  (relation) => `ontology_link_${relation}`,
);

export const ONTOLOGY_EDGE_TYPES = [
  ...ONTOLOGY_RELATION_EDGE_TYPES,
  ...ONTOLOGY_LINK_EDGE_TYPES,
] as const;

export const ALL_GRAPH_EDGE_TYPES = [
  ...MEMORY_EDGE_TYPES,
  ...ONTOLOGY_EDGE_TYPES,
] as const;

export type GraphNodeTable = "items" | "pages" | "ontology_graph_nodes";

export const GRAPH_NODE_TABLE_NAMES: Record<GraphNodeTable, string> = {
  items: "public.items",
  pages: "public.pages",
  ontology_graph_nodes: "public.ontology_graph_nodes",
};

export interface TypedGraphStart {
  table: GraphNodeTable;
  id: string;
}

export interface OntologyAwareGraphRow {
  nodeTable: GraphNodeTable;
  nodeId: string;
  depth: number;
  edgeLabels: string[];
}

export interface TypedGraphPathRow {
  step: number;
  nodeTable: GraphNodeTable;
  nodeId: string;
  edgeLabel: string | null;
}

export function normalizeGraphNodeTableName(value: unknown): GraphNodeTable | null {
  const raw = String(value ?? "").trim();
  const name = raw.includes(".") ? raw.slice(raw.lastIndexOf(".") + 1) : raw;
  if (name === "items" || name === "pages" || name === "ontology_graph_nodes") return name;
  return null;
}

export function isOntologyEdgeLabel(label: string): boolean {
  return (ONTOLOGY_EDGE_TYPES as readonly string[]).includes(label);
}
