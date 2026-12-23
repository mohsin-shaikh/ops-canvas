import type { RunOptions } from "./settings-types.js"

export type ColumnType = "text" | "number" | "currency" | "boolean"

// Mirrors client/src/types/workspace.ts. Keep the two in sync by hand.

/** Cell values are always strings; booleans are "true" | "false" | "". */
export interface OpsRow {
  id: string
  cells: Record<string, string>
  scheduledDate?: string
  durationHours?: number
}

export interface CellUpdate {
  rowId: string
  columnKey: string
  value: string
}

export interface AgentFillRequest extends RunOptions {
  prompt: string
  rows: OpsRow[]
  targetRowIds: string[]
  targetColumnKeys: string[]
  /** Labels and types of the target columns, so values fit the column. */
  columns?: { key: string; label: string; type: ColumnType }[]
}

export interface AgentTimelineRequest extends RunOptions {
  prompt: string
  /** The user's local date, YYYY-MM-DD. */
  today: string
  rows: (OpsRow & { scheduledDate: string; durationHours: number })[]
  targetRowIds: string[]
  columns?: { key: string; label: string; type: ColumnType }[]
}

export interface TimelineUpdate {
  rowId: string
  scheduledDate?: string
  durationHours?: number
  category?: string
}
