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
  className?: string
}

export interface AgentFillRequest {
  prompt: string
  rows: OpsRow[]
  targetRowIds: string[]
  targetColumnKeys: string[]
}

export type AgentJobStatus = "idle" | "thinking" | "running" | "paused" | "done" | "error"

export interface AgentJob {
  status: AgentJobStatus
  filled: number
  total: number
  error?: string
}
