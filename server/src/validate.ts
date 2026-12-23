import type { ColumnType, OpsRow } from "./types.js"

const COLUMN_TYPES: readonly ColumnType[] = ["text", "number", "currency", "boolean"]

export type ColumnSpec = { key: string; label: string; type: ColumnType }

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

export function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string")
}

function isColumnType(v: unknown): v is ColumnType {
  return typeof v === "string" && (COLUMN_TYPES as readonly string[]).includes(v)
}

/** Checks rows (string id, object of string cells). Returns the rows, or a readable error. */
export function parseRows(rows: unknown): OpsRow[] | string {
  if (!Array.isArray(rows)) return "rows must be an array."
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!isRecord(row) || typeof row.id !== "string") return `rows[${i}] must have a string id.`
    if (!isRecord(row.cells)) return `rows[${i}].cells must be an object.`
    for (const [key, value] of Object.entries(row.cells)) {
      if (typeof value !== "string") return `rows[${i}].cells.${key} must be a string.`
    }
  }
  return rows as OpsRow[]
}

/** Optional column list. undefined when absent; a readable error string when invalid. */
export function parseColumns(columns: unknown): ColumnSpec[] | undefined | string {
  if (columns === undefined) return undefined
  if (!Array.isArray(columns)) return "columns must be an array when given."
  const parsed: ColumnSpec[] = []
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i]
    if (!isRecord(col)) return `columns[${i}] must be an object.`
    if (typeof col.key !== "string") return `columns[${i}].key must be a string.`
    if (typeof col.label !== "string") return `columns[${i}].label must be a string.`
    if (!isColumnType(col.type)) {
      return `columns[${i}].type must be one of "text", "number", "currency" or "boolean".`
    }
    parsed.push({ key: col.key, label: col.label, type: col.type })
  }
  return parsed
}
