import type { ColumnType, OpsColumn } from "./workspace"

// Mirrored in server/src/workflow-types.ts. Keep the two in sync by hand.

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

export interface AgentWorkflowRequest {
  prompt: string
  workflow: Workflow
  selectedNodeIds: string[]
  columns: { key: string; label: string; type: ColumnType }[]
}

/** Applied in order. */
export type AgentWorkflowResponse = WorkflowMutation[]

export type FlowStepStatus = "waiting" | "active" | "done" | "error"

export interface FlowStep {
  status: FlowStepStatus
  rowsIn?: number
  rowsOut?: number
  /** One short line, such as "Filled 8 cells" or the error. */
  detail?: string
}

export interface FlowRun {
  status: "idle" | "running" | "paused" | "done" | "error"
  /** Steps finished. */
  done: number
  total: number
  /** By node id. Nodes no trigger reaches have no entry. */
  steps: Record<string, FlowStep>
  error?: string
}

export interface AutomationCanvasProps {
  workflow: Workflow
  columns: OpsColumn[]
  selection: string[]
  onSelectionChange(nodeIds: string[]): void
  /** A user edit. One call per finished gesture. */
  onChange(workflow: Workflow): void
  run: FlowRun
  /** Why the flow can't start now. */
  runDisabledReason?: string
  onRun(): void
  onPause(): void
  onResume(): void
  onStop(): void
  className?: string
}
