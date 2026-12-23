"use client"

import { createParts, usePart, usePrimitive } from "@ui-sdk/react/primitive"
import { useRef, useState, type FormEvent } from "react"
import { addWorkdays, isIsoDate, MAX_HOURS, MIN_HOURS, SCHEDULE_DATE, SCHEDULE_HOURS, timelineColumns } from "../../lib/schedule"
import type { ActionTimelineProps, CellUpdate, OpsColumn } from "../../types/workspace"
import {
  BLOCK_HEIGHT,
  dayLabel,
  describe,
  formatAmount,
  shortDayLabel,
  type Block,
  type Layout,
} from "./timeline-model"
import { layoutOf, timeline, type TimelineView } from "./timeline-primitive"
import "./action-timeline.css"
import { CalendarCheckIcon, MagnifyingGlassMinusIcon, MagnifyingGlassPlusIcon } from "../icons"

const Parts = createParts(timeline, {
  header: "div",
  headerTrack: "div",
  lanes: "div",
  lanesTrack: "div",
  surface: "div",
  world: "div",
  block: "div",
  handle: "span",
  content: "div",
  title: "h2",
  close: "button",
})

function Days({ view }: { view: TimelineView }) {
  const { layout, days } = view
  const width = layout.dayWidth
  return (
    <>
      {days.map((day) => {
        const date = addWorkdays(layout.origin, day)
        const today = day === layout.today
        const monday = ((day % 5) + 5) % 5 === 0
        const label = width >= 110 ? dayLabel(date) : width >= 70 ? dayLabel(date).slice(0, -4) : String(Number(date.slice(8)))
        return (
          <div key={day}>
            {(monday || day === days[0]) && (
              <div
                className="tl-week"
                style={{ left: day * width, width: (5 - (((day % 5) + 5) % 5)) * width }}
              >
                <span>{width >= 70 ? `Week of ${shortDayLabel(addWorkdays(layout.origin, Math.floor(day / 5) * 5))}` : shortDayLabel(date)}</span>
              </div>
            )}
            <div
              className="tl-day"
              data-today={today || undefined}
              data-monday={monday || undefined}
              aria-current={today ? "date" : undefined}
              title={today ? `Today, ${dayLabel(date)}` : dayLabel(date)}
              style={{ left: day * width, width }}
            >
              {label}
              {today && width >= 130 && <b>Today</b>}
            </div>
          </div>
        )
      })}
    </>
  )
}

/** What a block's fields held before the values it shows, from the review or preview map. */
function previousValues(block: Block, view: TimelineView, values: ReadonlyMap<string, string> | undefined, was: string) {
  if (!values) return []
  const fields: [string, string, (value: string) => string][] = [
    [SCHEDULE_DATE, "date", (v) => (isIsoDate(v) ? dayLabel(v) : "not scheduled")],
    [SCHEDULE_HOURS, "hours", (v) => v || "not set"],
  ]
  if (view.layout.laneKey) fields.push([view.layout.laneKey, "lane", (v) => v || "Uncategorized"])
  return fields.flatMap(([key, name, show]) => {
    const value = values.get(`${block.id}:${key}`)
    return value === undefined ? [] : [`${name}${was} ${show(value)}`]
  })
}

function TimelineBlock({ block, view }: { block: Block; view: TimelineView }) {
  const draft = view.draft?.key === block.id ? view.draft : undefined
  const box = draft?.box ?? { x: block.x, y: block.y, width: block.width }
  const now = previousValues(block, view, view.preview, "")
  // A preview hides the review state underneath it.
  const before = now.length ? [] : previousValues(block, view, view.pending, " was")
  const changed = now.length
    ? `Preview. Now: ${now.join(", ")}`
    : before.length
      ? `Proposed change: ${before.join(", ")}`
      : ""
  const name = describe(block, view.layout)
  const narrow = box.width < 70
  return (
    <Parts.Block
      value={block.id}
      className="tl-block"
      style={{ left: box.x + 1, top: box.y, width: Math.max(22, box.width - 2), height: BLOCK_HEIGHT }}
      aria-label={name}
      aria-description={changed || undefined}
      title={changed ? `${name}\n${changed}` : name}
      data-late={block.late ? "" : undefined}
      data-high={block.high ? "" : undefined}
      data-pending={before.length ? "" : undefined}
      data-preview={now.length ? "" : undefined}
      data-narrow={narrow ? "" : undefined}
    >
      <span className="tl-name">{block.customer}</span>
      <span className="tl-meta">
        {block.late > 0 && <span className="tl-late">{block.late}d late</span>}
        <span>{block.amount.replace(/\.00$/, "")}</span>
        {block.high && <span className="tl-high">High</span>}
        <span>{(draft && view.patch.hours) || block.hours}h</span>
      </span>
      <Parts.Handle value={`w:${block.id}`} row={block.id} edge="w" className="tl-handle" />
      <Parts.Handle value={`e:${block.id}`} row={block.id} edge="e" className="tl-handle" />
    </Parts.Block>
  )
}

/** The dragged block's old place, and where a drop would put it. */
function DragGuides({ view }: { view: TimelineView }) {
  const { draft, layout } = view
  const block = draft && layout.byId.get(draft.key)
  if (!draft || !block) return null
  const { date = block.date, hours = block.hours, lane: value } = view.patch
  const lane = layout.lanes.find((l) => l.value === value) ?? layout.lanes[block.lane]!
  const tip =
    draft.handle === "e"
      ? `${hours}h`
      : draft.handle === "w"
        ? `${dayLabel(date)}, ${hours}h`
        : [dayLabel(date), layout.laneKey && lane.label].filter(Boolean).join(", ")
  return (
    <>
      <div aria-hidden="true" className="tl-ghost" style={{ left: block.x, top: block.y, width: block.width, height: BLOCK_HEIGHT }} />
      {draft.handle === "move" && (
        <div aria-hidden="true" className="tl-drop" style={{ left: draft.box.x, top: lane.top, width: layout.dayWidth, height: lane.height }} />
      )}
      <div aria-hidden="true" className="tl-tip" style={{ left: draft.box.x, top: draft.box.y < 24 ? draft.box.y + BLOCK_HEIGHT + 2 : draft.box.y - 22 }}>
        {tip}
      </div>
    </>
  )
}

function World({ view }: { view: TimelineView }) {
  const { layout, days } = view
  const left = layout.minDay * layout.dayWidth
  const width = (layout.maxDay - layout.minDay) * layout.dayWidth
  return (
    <>
      <div role="presentation" className="tl-bg">
        {days.map((day) => (
          <div
            key={day}
            className="tl-column"
            data-today={day === layout.today || undefined}
            data-monday={((day % 5) + 5) % 5 === 0 || undefined}
            style={{ left: day * layout.dayWidth, width: layout.dayWidth, height: layout.height }}
          />
        ))}
        {layout.lanes.map((lane) => (
          <div key={lane.value} className="tl-rule" style={{ left, width, top: lane.top + lane.height - 1 }} />
        ))}
      </div>
      {view.blocks.map((block) => (
        <TimelineBlock key={block.id} block={block} view={view} />
      ))}
      <DragGuides view={view} />
    </>
  )
}

type Field = { column: OpsColumn; label: string; kind: "text" | "number" }

function fieldsOf(columns: OpsColumn[]): Field[] {
  const roles = timelineColumns(columns)
  const fields: Field[] = []
  const add = (column: OpsColumn | undefined, label: string, kind: Field["kind"]) => {
    if (column && !fields.some((f) => f.column.key === column.key)) fields.push({ column, label, kind })
  }
  add(roles.customer, "Customer", "text")
  add(roles.amount, "Amount", "number")
  add(roles.overdue, "Days Overdue", "number")
  add(roles.followUp, "Follow-Up Action", "text")
  return fields
}

type SaveValues = (id: string, values: { date?: string; hours?: number }, cells: CellUpdate[], event?: Event) => void

function EditForm({ id, layout, columns, save }: { id: string; layout: Layout; columns: OpsColumn[]; save: SaveValues }) {
  // What it opened with, so saving never overwrites a field an agent changed meanwhile.
  const [opened] = useState(() => layout.byId.get(id))
  const [error, setError] = useState<{ field: string; message: string } | null>(null)
  if (!opened) return null
  const fields = fieldsOf(columns)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const text = (name: string) => String(data.get(name) ?? "")
    const fail = (field: string, message: string) => {
      setError({ field, message })
      ;(form.elements.namedItem(field) as HTMLElement | null)?.focus()
    }
    const cells: CellUpdate[] = []
    for (const { column, label, kind } of fields) {
      const value = text(`cell-${column.key}`)
      if (value === (opened.row.cells[column.key] ?? "")) continue
      if (kind === "number" && value.trim() && !Number.isFinite(Number(value.replace(/[$,\s]/g, ""))))
        return fail(`cell-${column.key}`, `${label} must be a number.`)
      cells.push({ rowId: id, columnKey: column.key, value })
    }
    const date = text("date")
    if (!isIsoDate(date)) return fail("date", "Enter a date.")
    const hours = Number(text("hours"))
    if (!text("hours").trim() || !(hours >= MIN_HOURS && hours <= MAX_HOURS) || hours * 2 !== Math.round(hours * 2))
      return fail("hours", `Hours must be ${MIN_HOURS} to ${MAX_HOURS}, in half hours.`)
    save(
      id,
      { date: date === opened.date ? undefined : date, hours: hours === opened.hours ? undefined : hours },
      cells,
      event.nativeEvent
    )
  }

  const invalid = (name: string) =>
    error?.field === name ? { "aria-invalid": true, "aria-describedby": "tl-error" } : {}

  return (
    <form noValidate onSubmit={submit} className="tl-form">
      {fields.map(({ column, label, kind }) => (
        <label key={column.key}>
          <span>{label}</span>
          <input
            name={`cell-${column.key}`}
            defaultValue={opened.row.cells[column.key] ?? ""}
            inputMode={kind === "number" ? "decimal" : undefined}
            autoComplete="off"
            {...invalid(`cell-${column.key}`)}
          />
        </label>
      ))}
      <div className="tl-pair">
        <label>
          <span>Date</span>
          <input type="date" name="date" defaultValue={opened.date} {...invalid("date")} />
        </label>
        <label>
          <span>Hours</span>
          <input type="number" name="hours" min={MIN_HOURS} max={MAX_HOURS} step={0.5} defaultValue={opened.hours} {...invalid("hours")} />
        </label>
      </div>
      {error && (
        <p id="tl-error" role="alert" className="tl-error">
          {error.message}
        </p>
      )}
      <div className="tl-actions">
        <Parts.Close type="button" className="tl-button">
          Cancel
        </Parts.Close>
        <button type="submit" className="tl-button tl-primary">
          Save
        </button>
      </div>
    </form>
  )
}

export function ActionTimeline({
  columns,
  rows,
  today,
  selection,
  onSelectionChange,
  onChange,
  pending,
  preview,
  className,
}: ActionTimelineProps) {
  const handle = usePrimitive(timeline, {
    columns,
    rows,
    today,
    selected: selection,
    pending,
    preview,
    onRowsChange: (_next, details) => onChange(details.updates),
    onSelectedChange: (ids) => onSelectionChange(ids),
  })
  // Each open is a fresh form, even for the block that was open before.
  const opens = useRef({ open: false, payload: null as unknown, count: 0 })

  return usePart(
    handle,
    "root",
    {},
    {
      className: `tl ${className ?? ""}`,
      children: !rows.length ? (
        <p className="tl-empty">No rows to schedule. Add rows in the Smart Grid or import a CSV.</p>
      ) : (
        <>
          <div className="tl-toolbar">
            <button type="button" className="tl-button" onClick={() => handle.api.today()}>
              <CalendarCheckIcon size={14} />
              Today
            </button>
            <button type="button" className="tl-button tl-square" aria-label="Zoom out" onClick={() => handle.api.zoomBy(0.8)}>
              <MagnifyingGlassMinusIcon size={14} />
            </button>
            <button type="button" className="tl-button tl-square" aria-label="Zoom in" onClick={() => handle.api.zoomBy(1.25)}>
              <MagnifyingGlassPlusIcon size={14} />
            </button>
            <ul className="tl-legend" aria-label="Legend">
              <li data-kind="late">Overdue (days late)</li>
              <li data-kind="high">High value, over {formatAmount("5000")}</li>
              {pending?.size ? <li data-kind="pending">Proposed change</li> : null}
              {preview?.size ? <li data-kind="preview">Preview</li> : null}
            </ul>
          </div>
          <div className="tl-grid">
            <div className="tl-corner" />
            <Parts.Header className="tl-header">
              {(state) => (
                <Parts.HeaderTrack className="tl-track">
                  <Days view={state.view} />
                </Parts.HeaderTrack>
              )}
            </Parts.Header>
            <Parts.Lanes className="tl-lanes">
              {(state) => (
                <Parts.LanesTrack className="tl-track">
                  {state.view.layout.lanes.map((lane) => (
                    <div key={lane.value} className="tl-lane" title={lane.label} style={{ top: lane.top, height: lane.height }}>
                      <span>{lane.label}</span>
                    </div>
                  ))}
                </Parts.LanesTrack>
              )}
            </Parts.Lanes>
            <Parts.Surface className="tl-surface">
              <Parts.World aria-label="Timeline blocks" className="tl-world">
                {(state) => (
                  <div role="presentation" data-still={state.view.still || undefined}>
                    <World view={state.view} />
                  </div>
                )}
              </Parts.World>
            </Parts.Surface>
          </div>
          <Parts.Content
            className="tl-popover"
            side="bottom"
            align="start"
            finalFocus={() => {
              const id = handle.state.payload
              return typeof id === "string" ? document.querySelector<HTMLElement>(`[data-slot="action-timeline-block"][data-value="${CSS.escape(id)}"]`) : null
            }}
          >
            {(state) => {
              const id = state.payload as string
              const seen = opens.current
              if ((state.open && !seen.open) || (state.open && seen.payload !== id)) seen.count++
              seen.open = state.open
              seen.payload = id
              const layout = layoutOf(handle.state)
              return (
                <>
                  <Parts.Title className="tl-title">{layout.byId.get(id)?.customer ?? "Quick edit"}</Parts.Title>
                  <EditForm key={`${seen.count}:${id}`} id={id} layout={layout} columns={columns} save={handle.api.save} />
                </>
              )
            }}
          </Parts.Content>
        </>
      ),
    },
    "div"
  )
}
