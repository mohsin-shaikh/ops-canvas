import type { FlowRun } from "../types/workflow"
import type { CellRef, Sheet } from "../types/workspace"
import type { ChatEntry, ChatLink, ChatOutcome } from "../types/chat"
import type { RunnerJob } from "./agent-actions"
import { SCHEDULE_DATE, SCHEDULE_HOURS } from "./schedule"

/** Older entries drop off past this many. */
export const maxEntries = 100

const isSchedule = (key: string) => key === SCHEDULE_DATE || key === SCHEDULE_HOURS

const count = (n: number, word: string, plural = `${word}s`) => `${n} ${n === 1 ? word : plural}`

const cellId = (cell: CellRef) => JSON.stringify([cell.rowId, cell.columnKey])

/**
 * Adds a working entry. A known id is a retry: that entry goes back to working with no
 * text or outcome, and keeps its cells, nodes and place in the log.
 */
export function startEntry(
  entries: ChatEntry[],
  entry: Pick<ChatEntry, "id" | "prompt" | "kind" | "dry">
): ChatEntry[] {
  const index = entries.findIndex((item) => item.id === entry.id)
  const existing = entries[index]
  if (!existing) {
    const added: ChatEntry = { ...entry, status: "working", text: "", cells: [], nodeIds: [] }
    return [...entries, added].slice(-maxEntries)
  }
  const next: ChatEntry = { ...existing, ...entry, status: "working", text: "" }
  delete next.outcome
  return entries.map((item, i) => (i === index ? next : item))
}

/** Records cells the entry changed or previewed. Each cell is kept once. */
export function touchCells(entries: ChatEntry[], id: string, cells: CellRef[]): ChatEntry[] {
  const index = entries.findIndex((item) => item.id === id)
  const current = entries[index]
  if (!current || !cells.length) return entries
  // A set costs more to build than one look through the list, so only a batch gets one.
  const only = cells.length === 1 ? cells[0] : undefined
  if (only && current.cells.some((cell) => cell.rowId === only.rowId && cell.columnKey === only.columnKey))
    return entries
  const known = new Set(cells.length > 1 ? current.cells.map(cellId) : [])
  const added: CellRef[] = []
  for (const cell of cells) {
    const key = cellId(cell)
    if (known.has(key)) continue
    known.add(key)
    added.push({ rowId: cell.rowId, columnKey: cell.columnKey })
  }
  if (!added.length) return entries
  const next: ChatEntry = { ...current, cells: [...current.cells, ...added] }
  return entries.map((item, i) => (i === index ? next : item))
}

/** Records canvas steps the entry added or changed. Each id is kept once. */
export function touchNodes(entries: ChatEntry[], id: string, nodeIds: string[]): ChatEntry[] {
  const index = entries.findIndex((item) => item.id === id)
  const current = entries[index]
  if (!current || !nodeIds.length) return entries
  const added = [...new Set(nodeIds)].filter((nodeId) => !current.nodeIds.includes(nodeId))
  if (!added.length) return entries
  const next: ChatEntry = { ...current, nodeIds: [...current.nodeIds, ...added] }
  return entries.map((item, i) => (i === index ? next : item))
}

/** Ends a working entry. Anything else, including an entry already ended, is left alone. */
export function finishEntry(
  entries: ChatEntry[],
  id: string,
  status: "done" | "stopped" | "error",
  text: string
): ChatEntry[] {
  const index = entries.findIndex((item) => item.id === id)
  const current = entries[index]
  if (!current || current.status !== "working") return entries
  const next: ChatEntry = { ...current, status, text }
  return entries.map((item, i) => (i === index ? next : item))
}

/** Sets the outcome on the listed entries. Returns the same array when none of them change. */
export function setOutcome(entries: ChatEntry[], ids: readonly string[], outcome: ChatOutcome): ChatEntry[] {
  const wanted = new Set(ids)
  const changes = entries.some((entry) => wanted.has(entry.id) && entry.outcome !== outcome)
  if (!changes) return entries
  return entries.map((entry) => (wanted.has(entry.id) && entry.outcome !== outcome ? { ...entry, outcome } : entry))
}

function distinctRows(cells: CellRef[]) {
  return new Set(cells.map((cell) => cell.rowId)).size
}

function summary(job: RunnerJob, entry: ChatEntry, withSuffixes: boolean) {
  let text: string
  if (job.kind !== "workflow" && job.kind !== "settings" && !entry.cells.length) {
    // The agent may well have answered, with the values that were there already.
    const things = job.kind === "timeline" ? "follow-ups" : "cells"
    text = entry.dry ? `No ${things} would change.` : `No ${things} changed.`
  } else if (job.kind === "fill") {
    const verb = entry.dry ? "Previewed" : "Filled"
    text = `${verb} ${count(entry.cells.length, "cell")} in ${count(distinctRows(entry.cells), "row")}.`
  } else if (job.kind === "timeline") {
    const rows = count(distinctRows(entry.cells), "follow-up", "follow-ups")
    text = entry.dry ? `Previewed changes to ${rows}.` : `Changed ${rows}.`
  } else if (job.kind === "workflow") {
    text = `Made ${count(job.filled, "change")} to the flow.`
  } else {
    text = "Changed the settings."
  }
  if (withSuffixes) {
    if (job.missing) text += ` ${job.missing} got no value.`
    if (job.skipped) text += ` ${job.skipped} skipped because you edited ${job.skipped === 1 ? "it" : "them"}.`
  }
  return text
}

/** The sentence that ends a fill, timeline, canvas or settings job. */
export function jobText(job: RunnerJob, entry: ChatEntry): string {
  if (job.status === "error") return job.error || "The job failed."
  if (job.note) return job.note
  if (job.status === "idle") {
    return job.filled ? `Stopped. ${summary(job, entry, false)}` : "Stopped before anything changed."
  }
  return summary(job, entry, true)
}

/** The sentence that ends a flow run. */
export function flowText(run: FlowRun, entry: ChatEntry): string {
  if (run.status === "error") return run.error || "The flow failed."
  const cells = entry.cells.length
    ? ` ${entry.dry ? "Previewed" : "Filled"} ${count(entry.cells.length, "cell")}.`
    : ""
  if (run.status === "done") return `Ran ${count(run.total, "step")}.${cells}`
  return `Stopped after ${run.done} of ${count(run.total, "step")}.${cells}`
}

/**
 * The places an entry can "Show": its cells by column, schedule changes as one timeline link,
 * and its canvas steps. Anything that no longer exists is left out. A flow ends with the whole canvas.
 */
export function linksFor(
  entry: ChatEntry,
  sheet: Pick<Sheet, "columns" | "rows">,
  nodeIds: ReadonlySet<string>
): ChatLink[] {
  const rowIds = new Set(sheet.rows.map((row) => row.id))
  const columnKeys = new Set(sheet.columns.map((column) => column.key))
  const byColumn = new Map<string, CellRef[]>()
  const timelineRows = new Set<string>()

  for (const cell of entry.cells) {
    if (!rowIds.has(cell.rowId)) continue
    if (isSchedule(cell.columnKey)) timelineRows.add(cell.rowId)
    else if (columnKeys.has(cell.columnKey)) {
      const list = byColumn.get(cell.columnKey)
      if (list) list.push(cell)
      else byColumn.set(cell.columnKey, [cell])
    }
  }

  const links: ChatLink[] = []
  for (const column of sheet.columns) {
    const cells = byColumn.get(column.key)
    if (!cells) continue
    links.push({
      id: `cell:${column.key}`,
      label: column.label,
      detail: count(cells.length, "cell"),
      target: { view: "grid", cells },
    })
  }
  if (timelineRows.size) {
    links.push({
      id: "timeline",
      label: "Action Timeline",
      detail: count(timelineRows.size, "follow-up", "follow-ups"),
      target: { view: "timeline", rowIds: [...timelineRows] },
    })
  }

  if (entry.kind === "flow") {
    const all = [...nodeIds]
    if (all.length) {
      links.push({ id: "automation", label: "Automation Canvas", detail: "Flow", target: { view: "automation", nodeIds: all } })
    }
  } else {
    const steps = entry.nodeIds.filter((id) => nodeIds.has(id))
    if (steps.length) {
      links.push({
        id: "automation",
        label: "Automation Canvas",
        detail: count(steps.length, "step"),
        target: { view: "automation", nodeIds: steps },
      })
    }
  }
  return links
}
