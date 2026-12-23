import type { ColumnType } from "./types.js"
import type { RunOptions } from "./settings-types.js"

// Mirrors client/src/types/workflow.ts. Keep the two in sync by hand.

export type NodeKind = "trigger" | "filter" | "model" | "action"

export type ConditionOp =
  | "gt" | "gte" | "lt" | "lte" | "eq" | "neq" | "contains" | "empty" | "not_empty"

export interface Condition {
  columnKey: string
  op: ConditionOp
  /** Ignored by "empty" and "not_empty". Numbers are plain, such as "5000". */
  value: string
}

export type ActionOperation = "flag" | "export" | "slack"

export interface WorkflowNode {
  id: string
  kind: NodeKind
  label: string
  /** Top left corner, in canvas units. */
  x: number
  y: number
  /** Trigger and filter: the rows that pass. Without one, every row passes. */
  condition?: Condition
  /** Model: the instruction for the agent. */
  prompt?: string
  /** Model: labels of the columns it fills, added to the sheet when missing. Without any, it fills every empty cell. */
  outputs?: string[]
  /** Action. "slack" is simulated: nothing is ever sent. */
  operation?: ActionOperation
}

export interface WorkflowEdge {
  from: string
  to: string
}

export interface Workflow {
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
}

export type NewNode = Omit<WorkflowNode, "x" | "y">
export type NodePatch = Partial<Omit<WorkflowNode, "id" | "kind" | "x" | "y">>

export type WorkflowMutation =
  /**
   * `before` splices the node into every edge that enters that node; `after`
   * into every edge that leaves it. With neither, the node is unconnected.
   */
  | { action: "add_node"; node: NewNode; before?: string; after?: string }
  /** The steps on either side are joined up. */
  | { action: "remove_node"; nodeId: string }
  | { action: "connect"; from: string; to: string }
  | { action: "disconnect"; from: string; to: string }
  | { action: "update_node"; nodeId: string; patch: NodePatch }

export interface AgentWorkflowRequest extends RunOptions {
  prompt: string
  workflow: Workflow
  selectedNodeIds: string[]
  columns: { key: string; label: string; type: ColumnType }[]
}

/** Applied in order. */
export type AgentWorkflowResponse = WorkflowMutation[]

