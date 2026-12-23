export type ColumnType = "text" | "number" | "currency" | "boolean"

export interface OpsColumn {
  key: string
  label: string
  type: ColumnType
  width: number
}

/** Cell values are always strings; booleans are "true" | "false" | "". */
export interface OpsRow {
  id: string
  cells: Record<string, string>
  /** Working day, YYYY-MM-DD. Unset rows get a default from resolveSchedule(). */
  scheduledDate?: string
  durationHours?: number
}

export interface Sheet {
  name: string
  columns: OpsColumn[]
  rows: OpsRow[]
}

export interface CellRef {
  rowId: string
  columnKey: string
}

export interface CellUpdate extends CellRef {
  value: string
}

export type EditSource = "user" | "agent"

export interface GridSelection {
  rowIds: string[]
  cells: CellRef[]
}

export interface OpsGridHandle {
  /** Writes one cell through the primitive's createChange. */
  applyUpdate(update: CellUpdate): void
  /** Replaces the selection through the primitive's selection API. */
  select(cells: CellRef[]): void
  clearSelection(): void
  focusCell(cell: CellRef): void
}

export interface OpsGridProps {
  columns: OpsColumn[]
  rows: OpsRow[]
  selection: GridSelection
  onRowsChange(rows: OpsRow[], update: CellUpdate, source: EditSource): void
  onSelectionChange(selection: GridSelection): void
  /** Agent changes awaiting review: `${rowId}:${columnKey}` -> the value before them. */
  pending?: ReadonlyMap<string, string>
  /** Cells showing a dry run's proposed value: `${rowId}:${columnKey}` -> what the sheet holds. */
  preview?: ReadonlyMap<string, string>
  className?: string
}

export interface AgentFillRequest {
  prompt: string
  rows: OpsRow[]
  targetRowIds: string[]
  targetColumnKeys: string[]
  /** Labels and types of the target columns, so values fit the column. */
  columns?: { key: string; label: string; type: ColumnType }[]
}

/** One applied agent write. columnKey can also be SCHEDULE_DATE or SCHEDULE_HOURS (lib/schedule.ts). */
export interface CellChange extends CellRef {
  runId: string
  oldValue: string
  newValue: string
}

export type AgentJobStatus = "idle" | "thinking" | "running" | "paused" | "done" | "error"

export interface AgentJob {
  status: AgentJobStatus
  filled: number
  total: number
  error?: string
}

export interface ActionTimelineProps {
  columns: OpsColumn[]
  rows: OpsRow[]
  /** Local date, YYYY-MM-DD. */
  today: string
  selection: string[]
  onSelectionChange(rowIds: string[]): void
  /** User edits. A drag that changes day and lane arrives as one call. */
  onChange(updates: CellUpdate[]): void
  pending?: ReadonlyMap<string, string>
  /** As on the grid. */
  preview?: ReadonlyMap<string, string>
  className?: string
}

export interface AgentTimelineRequest {
  prompt: string
  today: string
  /** Rows with their schedule resolved. */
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
