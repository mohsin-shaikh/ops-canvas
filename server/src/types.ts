// Mirrors client/src/types/workspace.ts. Keep the two in sync by hand.

/** Cell values are always strings; booleans are "true" | "false" | "". */
export interface OpsRow {
  id: string
  cells: Record<string, string>
}

export interface CellUpdate {
  rowId: string
  columnKey: string
  value: string
}

export interface AgentFillRequest {
  prompt: string
  rows: OpsRow[]
  targetRowIds: string[]
  targetColumnKeys: string[]
}
