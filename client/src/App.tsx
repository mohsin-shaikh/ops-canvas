import { Button } from "@ui-sdk/react/button"
import {
  createFileInputController,
  FileInput,
  FileInputDropzone,
  FileInputTrigger,
} from "@ui-sdk/react/file-input"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs"
import {
  createToaster,
  Toast,
  ToastAction,
  ToastClose,
  ToastRegion,
  ToastTitle,
} from "@ui-sdk/react/toast"
import { useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { ActionTimeline } from "./components/action-timeline/action-timeline"
import { AgentBar, button, isAgentBarVisible } from "./components/agent-panel/agent-runner"
import { AutomationCanvas } from "./components/automation-canvas/automation-canvas"
import { CommandBar, type PaletteCommand } from "./components/command-palette/command-bar"
import { OpsGrid } from "./components/ops-grid/ops-grid"
import { TemplatePicker } from "./components/template-picker/template-picker"
import {
  createAgentRunner,
  emptyCells,
  idleJob,
  isJobActive,
  selectionTargets,
} from "./lib/agent-actions"
import { parsePaste } from "./lib/clipboard"
import { downloadCsv, parseCsv } from "./lib/csv"
import { createFlowRunner, idleFlow, isFlowActive } from "./lib/flow-runner"
import {
  approveAll,
  canUndo,
  emptyHistory,
  historyKey,
  lastRunId,
  noteUserEdit,
  pending as pendingChanges,
  record,
  undoLast,
  type HistoryState,
} from "./lib/history"
import { sampleSheet } from "./lib/sample-data"
import { applyUpdates, localToday, readValue } from "./lib/schedule"
import { templates, type Template } from "./lib/templates"
import { applyMutations, runOrder, starterFlow } from "./lib/workflow"
import type { Workflow, WorkflowMutation } from "./types/workflow"
import type {
  CellChange,
  CellRef,
  CellUpdate,
  GridSelection,
  OpsColumn,
  OpsGridHandle,
  OpsRow,
  Sheet,
} from "./types/workspace"

type View = "grid" | "timeline" | "automation"

const views: { value: View; label: string }[] = [
  { value: "grid", label: "Smart Grid" },
  { value: "timeline", label: "Action Timeline" },
  { value: "automation", label: "Automation Canvas" },
]

const noSelection: GridSelection = { rowIds: [], cells: [] }

const textField =
  'input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])'
const maxCanvasUndo = 100
/** How long a message with an Undo stays. */
const undoMs = 8000

const rowCount = (n: number) => `${n} ${n === 1 ? "row" : "rows"}`

interface CanvasEntry {
  /** The workflow before the change. */
  workflow: Workflow
  /** When the change was made, to order it against runs. */
  seq: number
  /** The agent command that made it; its changes share one entry. */
  job?: number
}

/** What replacing the sheet throws away, kept so it can be put back. */
interface Snapshot {
  sheet: Sheet
  workflow: Workflow
  history: HistoryState
  touched: boolean
  stack: CanvasEntry[]
  template: string | null
}

export interface AppProps {
  /** Shortest time a flow step stays active. */
  stepMs?: number
  /** Time between the agent's changes to the canvas. */
  mutationMs?: number
}

export function App({ stepMs, mutationMs }: AppProps = {}) {
  const [{ sheet, version }, setDocument] = useState({ sheet: sampleSheet, version: 0 })
  const [selection, setSelection] = useState(noSelection)
  const [view, setView] = useState<View>("grid")
  const [job, setJob] = useState(idleJob)
  const [importError, setImportError] = useState("")
  const [history, setHistory] = useState(emptyHistory)
  const [timelineSelection, setTimelineSelection] = useState<string[]>([])
  const [today, setToday] = useState(localToday)
  const [notice, setNotice] = useState("")
  const [workflow, setWorkflow] = useState(() => starterFlow(sampleSheet))
  const [canvasSelection, setCanvasSelection] = useState<string[]>([])
  const [canvasStack, setCanvasStack] = useState<CanvasEntry[]>([])
  const [flowRun, setFlowRun] = useState(idleFlow)
  const [template, setTemplate] = useState<string | null>(null)
  const templateRef = useRef(template)
  templateRef.current = template
  const [toaster] = useState(() => createToaster())
  const gridRef = useRef<OpsGridHandle>(null)
  const imports = useRef(0)
  // The sheet as of the latest write, which can be ahead of the last render.
  const sheetRef = useRef(sheet)
  const workflowRef = useRef(workflow)
  const stackRef = useRef(canvasStack)
  const jobRef = useRef(job)
  const viewRef = useRef(view)
  viewRef.current = view
  /** Whether the user or the agent has edited the flow. */
  const touched = useRef(false)
  // One clock orders canvas changes against runs on cells.
  const clock = useRef(0)
  const runSeqs = useRef(new Map<string, number>())
  const jobSeq = useRef(0)
  const flowSeq = useRef(0)
  const lastFlowId = useRef<string | null>(null)
  const replaceToast = useRef<string | null>(null)
  // Like sheetRef: current within a tick, ahead of the last render.
  const historyRef = useRef(history)
  const [files] = useState(createFileInputController)
  const [runner] = useState(() =>
    createAgentRunner({
      getGrid: () => gridRef.current,
      getRows: () => sheetRef.current.rows,
      applySchedule: (update) => commitRows([update]),
      onApply: recordRun,
      applyMutation,
      mutationDelayMs: mutationMs,
      onChange: (next) => {
        jobRef.current = next
        setJob(next)
      },
    })
  )
  const [flow] = useState(() =>
    createFlowRunner({
      stepMs,
      getSheet: () => sheetRef.current,
      addColumns,
      write: (change) => {
        commitRows([{ rowId: change.rowId, columnKey: change.columnKey, value: change.newValue }])
        recordRun(change)
      },
      async fill(request) {
        if (!runner.start(request)) return { status: "error", filled: 0, error: "The agent is busy." }
        const { status, filled, error } = await runner.finished()
        return { status: status === "done" || status === "error" ? status : "stopped", filled, error }
      },
      pauseFill: () => runner.pause(),
      resumeFill: () => runner.resume(),
      stopFill: () => runner.stop(),
      download: downloadCsv,
      onChange: setFlowRun,
    })
  )
  useEffect(
    () => () => {
      flow.stop()
      runner.stop()
    },
    [flow, runner]
  )

  useEffect(() => {
    const refresh = () => setToday(localToday())
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(""), 4000)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey)) return
      if (event.shiftKey || event.altKey || event.defaultPrevented) return
      // Text fields keep native undo, except a prompt still as it was submitted.
      const field = (event.target as Element).closest?.(textField)
      if (field && !field.hasAttribute("data-undo-run")) return
      if (undo()) event.preventDefault()
    }
    window.addEventListener("keydown", onKeyDown)
    document.addEventListener("paste", onPaste)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("paste", onPaste)
    }
    // Both only touch refs, setters and the runners, so the first ones stay good.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Writers go through refs, so callbacks held by the runner or a listener never see old state.
  function commitSheet(next: Sheet) {
    sheetRef.current = next
    setDocument((current) => ({ ...current, sheet: next }))
  }

  function commitRows(updates: CellUpdate[]) {
    const rows = applyUpdates(sheetRef.current.rows, updates)
    if (rows !== sheetRef.current.rows) commitSheet({ ...sheetRef.current, rows })
  }

  function addColumns(columns: OpsColumn[]) {
    // The grid must know a column before the agent writes into it.
    flushSync(() =>
      commitSheet({ ...sheetRef.current, columns: [...sheetRef.current.columns, ...columns] })
    )
  }

  function commitHistory(next: HistoryState) {
    historyRef.current = next
    setHistory(next)
  }

  function recordRun(change: CellChange) {
    runSeqs.current.set(change.runId, ++clock.current)
    commitHistory(record(historyRef.current, change))
  }

  function commitWorkflow(next: Workflow) {
    workflowRef.current = next
    setWorkflow(next)
    setCanvasSelection((selected) => {
      const kept = selected.filter((id) => next.nodes.some((node) => node.id === id))
      return kept.length === selected.length ? selected : kept
    })
  }

  function commitStack(next: CanvasEntry[]) {
    stackRef.current = next
    setCanvasStack(next)
  }

  function changeWorkflow(next: Workflow, job?: number) {
    const before = workflowRef.current
    if (next === before) return
    const top = stackRef.current.at(-1)
    const seq = ++clock.current
    commitStack(
      job !== undefined && top?.job === job
        ? [...stackRef.current.slice(0, -1), { ...top, seq }]
        : [...stackRef.current, { workflow: before, seq, job }].slice(-maxCanvasUndo)
    )
    touched.current = true
    commitWorkflow(next)
  }

  function applyMutation(mutation: WorkflowMutation) {
    const before = workflowRef.current
    const next = applyMutations(before, [mutation])
    changeWorkflow(next, jobSeq.current)
    return next !== before
  }

  /** A manual edit from the grid or the timeline. */
  function userEdit(updates: CellUpdate[]) {
    const byId = new Map(sheetRef.current.rows.map((row) => [row.id, row]))
    const changed = updates.filter((update) => {
      const row = byId.get(update.rowId)
      return row && readValue(row, update.columnKey) !== update.value
    })
    let next = historyRef.current
    for (const update of changed) {
      runner.noteUserEdit(update)
      flow.noteUserEdit(update)
      next = noteUserEdit(next, update.rowId, update.columnKey)
    }
    commitHistory(next)
    commitRows(changed)
  }

  function approve() {
    const size = pendingChanges(historyRef.current).size
    if (!size) return
    commitHistory(approveAll(historyRef.current))
    setNotice(`Approved ${size} ${size === 1 ? "change" : "changes"}`)
  }

  /** When the latest run on cells last did something; 0 when there is none. */
  function latestRunSeq() {
    const flowing = flow.runId()
    const id = flowing ?? runner.runId()
    if (id !== null) {
      return Math.max(flowing ? flowSeq.current : jobSeq.current, runSeqs.current.get(id) ?? 0)
    }
    const last = lastRunId(historyRef.current)
    return last ? (runSeqs.current.get(last) ?? 0) : 0
  }

  /** Takes back the latest run on cells. Returns false when there was nothing to do. */
  function undoRun() {
    const flowing = flow.runId()
    const running = flowing ?? runner.runId()
    if (running === null && !canUndo(historyRef.current)) return false
    flow.stop()
    // A canvas command writes no cells, so it carries on.
    const canvasJob = isJobActive(jobRef.current) && jobRef.current.kind === "workflow"
    if (!canvasJob) runner.stop()
    // A job that hasn't written yet is only stopped; earlier runs stay.
    if (running !== null && lastRunId(historyRef.current) !== running) {
      runner.dismiss()
      setNotice(`Stopped the ${flowing ? "flow" : "agent"}. Nothing to undo`)
      return true
    }
    const undone = lastRunId(historyRef.current)
    const byId = new Map(sheetRef.current.rows.map((row) => [row.id, row]))
    const { state, updates } = undoLast(historyRef.current, (rowId, columnKey) => {
      const row = byId.get(rowId)
      return row && readValue(row, columnKey)
    })
    commitHistory(state)
    if (!updates.length && running === null) return false
    commitRows(updates)
    if (!canvasJob) runner.dismiss()
    // Its steps would still say what they changed.
    if (undone === lastFlowId.current) setFlowRun(idleFlow)
    setNotice(`Undid ${updates.length} ${updates.length === 1 ? "change" : "changes"}`)
    return true
  }

  function undoCanvas() {
    const entry = stackRef.current.at(-1)
    if (!entry) return false
    if (jobRef.current.kind === "workflow") runner.dismiss()
    commitStack(stackRef.current.slice(0, -1))
    commitWorkflow(entry.workflow)
    setNotice("Undid canvas change")
    return true
  }

  /** Cmd+Z: on the canvas tab, whichever of a canvas change and a run came last. */
  function undo() {
    if (viewRef.current !== "automation") return undoRun()
    const canvas = stackRef.current.at(-1)?.seq ?? 0
    const runs = latestRunSeq()
    const asking = isJobActive(jobRef.current) && jobRef.current.kind === "workflow"
    // A command that hasn't changed anything yet is only stopped.
    if (asking && jobSeq.current > canvas && jobSeq.current > runs) {
      runner.dismiss()
      setNotice("Stopped the agent. Nothing to undo")
      return true
    }
    if (canvas > runs) return undoCanvas()
    return undoRun() || undoCanvas()
  }

  function stopRuns() {
    flow.stop()
    runner.stop()
  }

  /** Swaps in another sheet, or puts back the one a snapshot holds. */
  function replaceSheet(next: Sheet, restore?: Snapshot, templateId: string | null = null) {
    stopRuns()
    runner.dismiss()
    toaster.dismiss()
    setFlowRun(idleFlow)
    lastFlowId.current = null
    commitHistory(restore?.history ?? emptyHistory)
    if (restore) touched.current = restore.touched
    // A flow nobody has edited follows the sheet's columns.
    const flowNext = restore?.workflow ?? (touched.current ? null : starterFlow(next))
    if (flowNext) {
      commitWorkflow(flowNext)
      commitStack(restore?.stack ?? [])
    }
    setTemplate(restore ? restore.template : templateId)
    setSelection(noSelection)
    setTimelineSelection([])
    setCanvasSelection([])
    setNotice("")
    setImportError("")
    sheetRef.current = next
    setDocument((current) => ({ sheet: next, version: current.version + 1 }))
  }

  /** Replaces the sheet and offers to take that back. */
  function loadSheet(next: Sheet, title: string, templateId: string | null = null) {
    stopRuns()
    const before: Snapshot = {
      sheet: sheetRef.current,
      workflow: workflowRef.current,
      history: historyRef.current,
      touched: touched.current,
      stack: stackRef.current,
      template: templateRef.current,
    }
    replaceSheet(next, undefined, templateId)
    replaceToast.current = toaster(title, {
      duration: undoMs,
      action: { label: "Undo", onAction: () => replaceSheet(before.sheet, before) },
    })
  }

  function loadTemplate({ id, name, sheet }: Template) {
    loadSheet(sheet, `Loaded ${name}`, id)
  }

  function removeRows(ids: Set<string>) {
    const { columns, rows } = sheetRef.current
    let next = historyRef.current
    for (const id of ids)
      for (const column of columns)
        if (pendingChanges(next).has(historyKey(id, column.key)))
          next = noteUserEdit(next, id, column.key)
    commitHistory(next)
    commitSheet({ ...sheetRef.current, rows: rows.filter((row) => !ids.has(row.id)) })
    setSelection((current) => ({
      rowIds: current.rowIds.filter((id) => !ids.has(id)),
      cells: current.cells.filter((cell) => !ids.has(cell.rowId)),
    }))
    setTimelineSelection((current) => current.filter((id) => !ids.has(id)))
  }

  function appendRows(added: OpsRow[]) {
    const sheet = sheetRef.current
    commitSheet({ ...sheet, rows: [...sheet.rows, ...added] })
    // Putting the old sheet back would now lose the pasted rows.
    if (replaceToast.current) toaster.dismiss(replaceToast.current)
    replaceToast.current = null
    const ids = new Set(added.map((row) => row.id))
    toaster(`Pasted ${rowCount(added.length)} from clipboard`, {
      duration: undoMs,
      action: { label: "Undo", onAction: () => removeRows(ids) },
    })
    const column = sheet.columns[0]
    if (!column) return
    const cell = { rowId: added[0]!.id, columnKey: column.key }
    // The grid gets the new rows on the next render.
    requestAnimationFrame(() => {
      gridRef.current?.select([cell])
      gridRef.current?.focusCell(cell)
    })
  }

  function onPaste(event: ClipboardEvent) {
    if (viewRef.current !== "grid" || event.defaultPrevented) return
    if ((event.target as Element).closest?.(textField)) return
    if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return
    const text = event.clipboardData?.getData("text/plain")
    const paste = text ? parsePaste(text, sheetRef.current) : null
    if (!paste) return
    event.preventDefault()
    const rows = paste.mode === "append" ? paste.rows : paste.sheet.rows
    if (!rows.length) toaster("No rows to paste under those headers.")
    else if (flow.runId() !== null || isJobActive(jobRef.current))
      toaster("Stop the agent before pasting.")
    else if (paste.mode === "append") appendRows(paste.rows)
    else loadSheet(paste.sheet, `Pasted ${rowCount(rows.length)} from clipboard as a new table`)
  }

  const targets = selectionTargets(sheet, selection)
  const active = isJobActive(job)
  const pendingAgentCells = pendingChanges(history)
  const undoable = canUndo(history)
  const flowing = isFlowActive(flowRun)
  const selectedBlocks = timelineSelection.length
  const mode = view === "timeline" ? "timeline" : view === "automation" ? "workflow" : "fill"
  const targetCount =
    mode === "timeline"
      ? selectedBlocks || sheet.rows.length
      : mode === "workflow"
        ? workflow.nodes.length
        : view === "grid" || active
          ? targets.length
          : 0
  const barVisible =
    mode !== "fill" ||
    flowing ||
    isAgentBarVisible(job, targetCount) ||
    pendingAgentCells.size > 0 ||
    notice !== ""
  const canUndoCanvas = view === "automation" && canvasStack.length > 0
  const canvasUndoNext = canUndoCanvas && canvasStack.at(-1)!.seq > latestRunSeq()
  // Room for the floating bar, which is taller with its review row.
  const inset = !barVisible
    ? ""
    : pendingAgentCells.size || undoable || canUndoCanvas || notice
      ? "pb-36"
      : "pb-24"
  const runDisabledReason = flowing
    ? undefined
    : active
      ? "Wait for the agent to finish."
      : !runOrder(workflow).length
        ? "Add a trigger to start the flow."
        : !sheet.rows.length
          ? "Add rows to run the flow on."
          : undefined

  async function importFile(file: File) {
    const request = ++imports.current
    try {
      const next = parseCsv(await file.text(), file.name)
      if (request !== imports.current) return
      loadSheet(next, `Loaded ${next.name}`)
      setView("grid")
    } catch (error) {
      if (request !== imports.current) return
      setImportError(error instanceof Error ? error.message : "That file couldn't be read.")
    }
  }

  function inGrid(action: (grid: OpsGridHandle) => void) {
    setView("grid")
    // The grid has no size while its tab is hidden.
    requestAnimationFrame(() => gridRef.current && action(gridRef.current))
  }

  function runFlow() {
    if (flow.runId() !== null) return
    if (runDisabledReason) return setNotice(runDisabledReason)
    // A finished job's counter would read as part of this run.
    runner.dismiss()
    setNotice("")
    flowSeq.current = ++clock.current
    flow.start(workflowRef.current)
    lastFlowId.current = flow.runId()
  }

  function run(prompt: string, cells: CellRef[]) {
    if (flow.runId() !== null) return
    jobSeq.current = ++clock.current
    const { rows, columns } = sheetRef.current
    runner.start({ prompt, rows, columns, targets: cells })
  }

  function runTimeline(prompt: string) {
    if (flow.runId() !== null) return
    jobSeq.current = ++clock.current
    const rows = sheetRef.current.rows
    runner.startTimeline({
      prompt,
      rows,
      columns: sheet.columns,
      today,
      targetRowIds: timelineSelection.length ? timelineSelection : rows.map((row) => row.id),
    })
  }

  function runWorkflow(prompt: string) {
    if (flow.runId() !== null) return
    jobSeq.current = ++clock.current
    runner.startWorkflow({
      prompt,
      workflow: workflowRef.current,
      selectedNodeIds: canvasSelection,
      columns: sheetRef.current.columns.map(({ key, label, type }) => ({ key, label, type })),
    })
  }

  function ask(prompt: string) {
    if (view === "timeline") return runTimeline(prompt)
    if (view === "automation") return runWorkflow(prompt)
    if (targets.length) {
      setView("grid")
      return run(prompt, targets)
    }
    const empty = emptyCells(sheet)
    if (!empty.length) {
      setImportError("Select the cells to fill first. There are no empty cells.")
      return
    }
    inGrid((grid) => grid.select(empty))
    run(prompt, empty)
  }

  const commands: PaletteCommand[] = [
    ...views.map(({ value, label }) => ({
      id: `view-${value}`,
      label: `Go to ${label}`,
      keywords: "switch tab view",
      run: () => setView(value),
    })),
    { id: "upload", label: "Upload CSV", keywords: "import open file", run: () => files.open() },
    { id: "export", label: "Export CSV", keywords: "download save", run: () => downloadCsv(sheet) },
    {
      id: "select-empty",
      label: "Select all empty cells",
      run: () => inGrid((grid) => grid.select(emptyCells(sheet))),
    },
    {
      id: "clear",
      label: "Clear selection",
      run: () => (view === "timeline" ? setTimelineSelection([]) : gridRef.current?.clearSelection()),
    },
    ...(pendingAgentCells.size
      ? [{ id: "approve", label: "Approve all changes", keywords: "accept review", run: approve }]
      : []),
    ...(undoable || active
      ? [{ id: "undo", label: "Undo last run", keywords: "revert agent", run: () => void undoRun() }]
      : []),
    ...(active && !flowing
      ? [
          job.status === "paused"
            ? { id: "resume", label: "Resume agent", run: runner.resume }
            : { id: "pause", label: "Pause agent", run: runner.pause },
        ]
      : []),
    {
      id: "run-flow",
      label: "Run flow",
      keywords: "workflow automation",
      run: () => {
        setView("automation")
        runFlow()
      },
    },
    ...(flowing
      ? [
          flowRun.status === "paused"
            ? { id: "resume-flow", label: "Resume flow", run: flow.resume }
            : { id: "pause-flow", label: "Pause flow", run: flow.pause },
          { id: "stop-flow", label: "Stop flow", run: flow.stop },
        ]
      : []),
    ...templates.map((item) => ({
      id: `template-${item.id}`,
      label: `Load template: ${item.name}`,
      keywords: "demo sample data",
      run: () => loadTemplate(item),
    })),
  ]

  const firstColumn = sheet.columns[0]
  const rowCommands: PaletteCommand[] = firstColumn
    ? sheet.rows.map((row) => ({
        id: `jump-${row.id}`,
        label: `Jump to ${row.cells[firstColumn.key] || "(blank)"}`,
        run: () => inGrid((grid) => grid.focusCell({ rowId: row.id, columnKey: firstColumn.key })),
      }))
    : []

  return (
    <Tabs value={view} onValueChange={(next) => next && setView(next as View)} className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface px-3 py-2">
        <h1 className="text-sm font-semibold">OpsCanvas</h1>
        <span className="max-w-48 truncate text-muted" title={sheet.name}>
          {sheet.name}
        </span>
        <TabsList aria-label="View" className="flex gap-0.5">
          {views.map(({ value, label }) => (
            <TabsTab
              key={value}
              value={value}
              className="h-7 rounded-md px-2.5 whitespace-nowrap text-muted hover:text-ink data-selected:bg-accent-soft data-selected:font-medium data-selected:text-ink"
            >
              {label}
            </TabsTab>
          ))}
        </TabsList>
        <div className="ml-auto flex items-center gap-2">
          <CommandBar
            commands={commands}
            rows={rowCommands}
            onAsk={ask}
            askDisabled={active || flowing}
            className={button}
          />
          <TemplatePicker
            templates={templates}
            current={template}
            onChoose={loadTemplate}
            className={button}
          />
          <FileInput
            controller={files}
            accept=".csv"
            value={[]}
            onValueChange={([file]) => file && void importFile(file)}
            onReject={([rejected]) =>
              rejected && setImportError(`${rejected.file.name} isn't a .csv file.`)
            }
          >
            <FileInputTrigger className={button}>Upload CSV</FileInputTrigger>
            <FileInputDropzone
              target="document"
              className="pointer-events-none fixed inset-0 z-50 hidden items-center justify-center border-2 border-dashed border-accent bg-accent-soft/90 text-base font-medium data-dragging:flex"
            >
              Drop a .csv file to replace this sheet
            </FileInputDropzone>
          </FileInput>
          <Button className={button} onClick={() => downloadCsv(sheet)}>
            Export CSV
          </Button>
        </div>
      </header>

      {importError && (
        <div role="alert" className="flex items-center gap-3 border-b border-line bg-red-50 px-3 py-1.5 text-red-800">
          <span className="flex-1">{importError}</span>
          <Button className={button} onClick={() => setImportError("")}>
            Dismiss error
          </Button>
        </div>
      )}

      <main className="relative min-h-0 flex-1">
        <TabsPanel value="grid" keepMounted className="h-full">
          <div className={`h-full ${inset}`}>
            <OpsGrid
              key={version}
              ref={gridRef}
              className="h-full"
              columns={sheet.columns}
              rows={sheet.rows}
              selection={selection}
              onSelectionChange={setSelection}
              pending={pendingAgentCells}
              // Apply the one change: the grid's rows can lag behind a schedule write.
              onRowsChange={(_rows, update, source) =>
                source === "user" ? userEdit([update]) : commitRows([update])
              }
            />
          </div>
        </TabsPanel>
        <TabsPanel value="timeline" className="h-full">
          <div className={`h-full ${inset}`}>
            <ActionTimeline
              key={version}
              className="h-full"
              columns={sheet.columns}
              rows={sheet.rows}
              today={today}
              selection={timelineSelection}
              onSelectionChange={setTimelineSelection}
              onChange={userEdit}
              pending={pendingAgentCells}
            />
          </div>
        </TabsPanel>
        <TabsPanel value="automation" className="h-full">
          <div className={`h-full ${inset}`}>
            <AutomationCanvas
              key={version}
              className="h-full"
              workflow={workflow}
              columns={sheet.columns}
              selection={canvasSelection}
              onSelectionChange={setCanvasSelection}
              onChange={(next) => changeWorkflow(next)}
              run={flowRun}
              runDisabledReason={runDisabledReason}
              onRun={runFlow}
              onPause={flow.pause}
              onResume={flow.resume}
              onStop={flow.stop}
            />
          </div>
        </TabsPanel>
        <AgentBar
          job={job}
          mode={mode}
          visible={barVisible}
          targetCount={targetCount}
          selectedCount={mode === "workflow" ? canvasSelection.length : selectedBlocks}
          pendingCount={pendingAgentCells.size}
          canUndo={undoable}
          notice={notice}
          flow={flowRun}
          showFlow={view !== "automation"}
          canUndoCanvas={canUndoCanvas}
          canvasUndoNext={canvasUndoNext}
          onUndoCanvas={() => void undoCanvas()}
          onPauseFlow={flow.pause}
          onResumeFlow={flow.resume}
          onStopFlow={flow.stop}
          onApproveAll={approve}
          onUndo={() => void undoRun()}
          onRun={(prompt) =>
            mode === "timeline"
              ? runTimeline(prompt)
              : mode === "workflow"
                ? runWorkflow(prompt)
                : run(prompt, targets)
          }
          onPause={runner.pause}
          onResume={runner.resume}
          onStop={runner.stop}
          onDismiss={runner.dismiss}
        />
      </main>

      {/* Bottom left, clear of the agent bar, the header menus and the zoom buttons. */}
      <ToastRegion toaster={toaster} side="bottom" align="start" className="toasts">
        {() => (
          <Toast className="flex items-center gap-2 rounded-lg border border-line bg-surface py-2 pr-2 pl-3 shadow-lg">
            <ToastTitle className="flex-1" />
            <ToastAction className={button} />
            <ToastClose className={button} aria-label="Dismiss notification">
              <span aria-hidden="true">✕</span>
            </ToastClose>
          </Toast>
        )}
      </ToastRegion>
    </Tabs>
  )
}
