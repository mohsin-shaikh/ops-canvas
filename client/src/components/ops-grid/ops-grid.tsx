"use client"

import { createParts, usePart, usePrimitive } from "@ui-sdk/react/primitive"
import { forwardRef, memo, useImperativeHandle, useRef, type CSSProperties } from "react"
import type { GridSelection, OpsColumn, OpsGridHandle, OpsGridProps, OpsRow } from "../../types/workspace"
import { HEADER, ROW_HEADER, ROW_HEIGHT, cellKey, opsGrid, parseKey } from "./ops-grid-primitive"
import "./ops-grid.css"
import { CurrencyDollarIcon, HashIcon, TextTIcon, ToggleLeftIcon, type Icon } from "../icons"

const Parts = createParts(opsGrid, {
  head: "div",
  body: "div",
  row: "div",
  cell: "div",
  toggle: "button",
  input: "input",
})

const ROW_HEADER_WIDTH = 56
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })

function format(value: string, type: OpsColumn["type"]) {
  if (type !== "currency" || value.trim() === "") return value
  const number = Number(value)
  return Number.isFinite(number) ? usd.format(number) : value
}

/** Keeps the key array's identity across the controlled round trip, so range anchors survive. */
function useSelectedKeys(selection: GridSelection) {
  const ref = useRef<string[]>([])
  const next = selection.cells.map((cell) => cellKey(cell.rowId, cell.columnKey))
  const same = next.length === ref.current.length && next.every((key, i) => key === ref.current[i])
  if (!same) ref.current = next
  return ref.current
}

function toSelection(keys: string[], rows: OpsRow[], columns: OpsColumn[]): GridSelection {
  const known = new Set(columns.map((column) => column.key))
  const ids = new Set(rows.map((row) => row.id))
  const cells = keys.map(parseKey).filter((c) => ids.has(c.rowId) && known.has(c.columnKey))
  const picked = new Set(cells.map((cell) => cell.rowId))
  return { cells, rowIds: rows.filter((row) => picked.has(row.id)).map((row) => row.id) }
}

/** "Was: x" or "Was empty", with `word` for "Was". */
function earlier(word: "Was" | "Now", value: string, type: OpsColumn["type"]) {
  if (value === "") return `${word} empty`
  return `${word}: ${type === "boolean" ? (value === "true" ? "Yes" : "No") : format(value, type)}`
}

interface DataCellProps {
  row: OpsRow
  column: OpsColumn
  label: string
  /** Set while an agent change awaits review. */
  before?: string
  /** Set while the cell shows a proposed value: what the sheet holds. */
  now?: string
}

const typeIcons: Record<OpsColumn["type"], Icon> = {
  text: TextTIcon,
  number: HashIcon,
  currency: CurrencyDollarIcon,
  boolean: ToggleLeftIcon,
}

function TypeIcon({ type }: { type: OpsColumn["type"] }) {
  const Glyph = typeIcons[type]
  return <Glyph size={14} />
}

// Memoized so one agent write rerenders one cell; the parts follow grid state themselves.
const DataCell = memo(function DataCell({ row, column, label, before, now }: DataCellProps) {
  const key = cellKey(row.id, column.key)
  const value = row.cells[column.key] ?? ""
  const numeric = column.type === "number" || column.type === "currency"
  const shown = format(value, column.type)
  const proposed = now === undefined ? undefined : `Preview. ${earlier("Now", now, column.type)}`
  // A preview hides the review state underneath it.
  const was = proposed || before === undefined ? undefined : earlier("Was", before, column.type)
  const note = proposed ?? was
  return (
    <Parts.Cell
      value={key}
      row={row.id}
      column={column.key}
      className={`ops-cell ${numeric ? "justify-end tabular-nums" : ""}`}
      style={{ width: column.width }}
      title={note}
      data-pending={was ? "" : undefined}
      data-preview={proposed ? "" : undefined}
    >
      {(state) =>
        state.editing ? (
          <Parts.Input
            aria-label={`${column.label}, ${label}`}
            className={`ops-input ${numeric ? "text-right tabular-nums" : ""}`}
            spellCheck={false}
            autoComplete="off"
          />
        ) : (
          <>
            {column.type === "boolean" ? (
              <Parts.Toggle
                value={key}
                checked={value === "true"}
                aria-label={`${column.label}, ${label}`}
                className="ops-switch"
              >
                <span aria-hidden="true" />
              </Parts.Toggle>
            ) : (
              <span className="truncate" title={note ? undefined : shown || undefined}>
                {shown}
              </span>
            )}
            {was && <span className="sr-only">, changed by agent. {was}</span>}
            {proposed && <span className="sr-only">, {proposed}</span>}
          </>
        )
      }
    </Parts.Cell>
  )
})

export const OpsGrid = forwardRef<OpsGridHandle, OpsGridProps>(function OpsGrid(
  { columns, rows, selection, onRowsChange, onSelectionChange, pending, preview, className },
  ref
) {
  const selected = useSelectedKeys(selection)
  const grid = usePrimitive(opsGrid, {
    columns,
    rows,
    selected,
    onRowsChange: (next, details) => onRowsChange(next, details.update, details.editSource),
    onSelectedChange: (keys) => onSelectionChange(toSelection(keys, rows, columns)),
  })

  useImperativeHandle(
    ref,
    () => ({
      applyUpdate: (update) => grid.api.applyUpdate(update),
      select: (cells) => grid.api.select(cells),
      clearSelection: () => grid.api.clearSelection(),
      focusCell: (cell) => grid.api.focusCell(cell),
    }),
    [grid]
  )

  const width = ROW_HEADER_WIDTH + columns.reduce((sum, column) => sum + column.width, 0)
  const rowStyle: CSSProperties = { width, height: ROW_HEIGHT }

  return usePart(
    grid,
    "root",
    {},
    {
      "aria-label": "Sheet",
      className: `ops-grid relative h-full overflow-auto bg-surface text-ink ${className ?? ""}`,
      children: (
        <>
          <Parts.Head className="ops-row ops-head" style={rowStyle}>
            <Parts.Cell
              value={cellKey(HEADER, ROW_HEADER)}
              row={HEADER}
              column={ROW_HEADER}
              aria-label="Select all cells"
              className="ops-cell ops-rowheader justify-center"
              style={{ width: ROW_HEADER_WIDTH }}
            >
              #
            </Parts.Cell>
            {columns.map((column) => (
              <Parts.Cell
                key={column.key}
                value={cellKey(HEADER, column.key)}
                row={HEADER}
                column={column.key}
                className={`ops-cell gap-1.5 font-medium text-muted ${
                  column.type === "number" || column.type === "currency" ? "justify-end" : ""
                }`}
                style={{ width: column.width }}
              >
                <TypeIcon type={column.type} />
                <span className="truncate" title={column.label}>
                  {column.label}
                </span>
              </Parts.Cell>
            ))}
          </Parts.Head>
          <Parts.Body className="relative" style={(state) => ({ height: state.size, width })}>
            {(state) =>
              state.items.map((item) => {
                const row = rows[item.index]
                if (!row) return null
                const label = row.cells[columns[0]?.key ?? ""] || `row ${item.index + 1}`
                return (
                  <Parts.Row
                    key={row.id}
                    value={row.id}
                    index={item.index}
                    className="ops-row absolute left-0"
                    style={{ ...rowStyle, top: item.index * ROW_HEIGHT }}
                  >
                    <Parts.Cell
                      value={cellKey(row.id, ROW_HEADER)}
                      row={row.id}
                      column={ROW_HEADER}
                      aria-label={`Select row ${item.index + 1}, ${label}`}
                      className="ops-cell ops-rowheader gap-2 text-muted tabular-nums"
                      style={{ width: ROW_HEADER_WIDTH }}
                    >
                      {(cell) => (
                        <>
                          <span aria-hidden="true" className="ops-check" data-checked={cell.selected || undefined} />
                          <span aria-hidden="true">{item.index + 1}</span>
                        </>
                      )}
                    </Parts.Cell>
                    {columns.map((column) => (
                      <DataCell
                        key={column.key}
                        row={row}
                        column={column}
                        label={label}
                        before={pending?.get(`${row.id}:${column.key}`)}
                        now={preview?.get(`${row.id}:${column.key}`)}
                      />
                    ))}
                  </Parts.Row>
                )
              })
            }
          </Parts.Body>
        </>
      ),
    },
    "div"
  )
})
