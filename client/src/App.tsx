import { Button } from "@ui-sdk/react/button"
import {
  createFileInputController,
  FileInput,
  FileInputDropzone,
  FileInputTrigger,
} from "@ui-sdk/react/file-input"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs"
import { useEffect, useRef, useState } from "react"
import { ActionTimeline } from "./components/action-timeline/action-timeline"
import { AgentBar, button, isAgentBarVisible } from "./components/agent-panel/agent-runner"
import { CommandBar, type PaletteCommand } from "./components/command-palette/command-bar"
import { OpsGrid } from "./components/ops-grid/ops-grid"
import {
  createAgentRunner,
  emptyCells,
  idleJob,
  isJobActive,
  selectionTargets,
} from "./lib/agent-actions"
import { downloadCsv, parseCsv } from "./lib/csv"
import {
  approveAll,
  canUndo,
  emptyHistory,
  lastRunId,
  noteUserEdit,
  pending as pendingChanges,
  record,
  undoLast,
  type HistoryState,
} from "./lib/history"
import { sampleSheet } from "./lib/sample-data"
import { applyUpdates, localToday, readValue } from "./lib/schedule"
import type { CellRef, CellUpdate, GridSelection, OpsGridHandle } from "./types/workspace"

type View = "grid" | "timeline" | "automation"

const views: { value: View; label: string }[] = [
  { value: "grid", label: "Smart Grid" },
  { value: "timeline", label: "Action Timeline" },
  { value: "automation", label: "Automation Canvas" },
]

const noSelection: GridSelection = { rowIds: [], cells: [] }

export function App() {
  const [{ sheet, version }, setDocument] = useState({ sheet: sampleSheet, version: 0 })
  const [selection, setSelection] = useState(noSelection)
  const [view, setView] = useState<View>("grid")
  const [job, setJob] = useState(idleJob)
  const [importError, setImportError] = useState("")
  const [history, setHistory] = useState(emptyHistory)
  const [timelineSelection, setTimelineSelection] = useState<string[]>([])
  const [today, setToday] = useState(localToday)
  const [notice, setNotice] = useState("")
  const gridRef = useRef<OpsGridHandle>(null)
  const imports = useRef(0)
  // Rows as of the latest write, which can be ahead of the last render.
  const rowsRef = useRef(sheet.rows)
  // Like rowsRef: current within a tick, ahead of the last render.
  const historyRef = useRef(history)
  const [files] = useState(createFileInputController)
  const [runner] = useState(() =>
    createAgentRunner({
      getGrid: () => gridRef.current,
      getRows: () => rowsRef.current,
      applySchedule: (update) => commitRows([update]),
      onApply: (change) => commitHistory(record(historyRef.current, change)),
      onChange: setJob,
    })
  )
  useEffect(() => () => runner.stop(), [runner])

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
      const field = (event.target as Element).closest?.(
        'input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])'
      )
      if (field && !field.hasAttribute("data-undo-run")) return
      if (undo()) event.preventDefault()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
    // undo only touches refs, setters and the runner, so the first one stays good.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Writers go through refs, so callbacks held by the runner or a listener never see old state.
  function commitRows(updates: CellUpdate[]) {
    const rows = applyUpdates(rowsRef.current, updates)
    if (rows === rowsRef.current) return
    rowsRef.current = rows
    setDocument((current) => ({ ...current, sheet: { ...current.sheet, rows } }))
  }

  function commitHistory(next: HistoryState) {
    historyRef.current = next
    setHistory(next)
  }

  /** A manual edit from the grid or the timeline. */
  function userEdit(updates: CellUpdate[]) {
    const byId = new Map(rowsRef.current.map((row) => [row.id, row]))
    const changed = updates.filter((update) => {
      const row = byId.get(update.rowId)
      return row && readValue(row, update.columnKey) !== update.value
    })
    let next = historyRef.current
    for (const update of changed) {
      runner.noteUserEdit(update)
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

  /** Returns false when there was nothing to do. */
  function undo() {
    const running = runner.runId()
    if (running === null && !canUndo(historyRef.current)) return false
    runner.stop()
    // A job that hasn't written yet is only stopped; earlier runs stay.
    if (running !== null && lastRunId(historyRef.current) !== running) {
      runner.dismiss()
      setNotice("Stopped the agent. Nothing to undo")
      return true
    }
    const byId = new Map(rowsRef.current.map((row) => [row.id, row]))
    const { state, updates } = undoLast(historyRef.current, (rowId, columnKey) => {
      const row = byId.get(rowId)
      return row && readValue(row, columnKey)
    })
    commitHistory(state)
    if (!updates.length && running === null) return false
    commitRows(updates)
    runner.dismiss()
    setNotice(`Undid ${updates.length} ${updates.length === 1 ? "change" : "changes"}`)
    return true
  }

  const targets = selectionTargets(sheet, selection)
  const active = isJobActive(job)
  const pendingAgentCells = pendingChanges(history)
  const undoable = canUndo(history)
  const selectedBlocks = timelineSelection.length
  const mode = view === "timeline" ? "timeline" : "fill"
  const targetCount =
    mode === "timeline"
      ? selectedBlocks || sheet.rows.length
      : view === "grid" || active
        ? targets.length
        : 0
  const barVisible =
    mode === "timeline" ||
    isAgentBarVisible(job, targetCount) ||
    pendingAgentCells.size > 0 ||
    notice !== ""
  // Room for the floating bar, which is taller with its review row.
  const inset = !barVisible ? "" : pendingAgentCells.size || undoable || notice ? "pb-36" : "pb-24"

  async function importFile(file: File) {
    const request = ++imports.current
    try {
      const next = parseCsv(await file.text(), file.name)
      if (request !== imports.current) return
      runner.dismiss()
      commitHistory(emptyHistory)
      setSelection(noSelection)
      setTimelineSelection([])
      setNotice("")
      setImportError("")
      rowsRef.current = next.rows
      setDocument((current) => ({ sheet: next, version: current.version + 1 }))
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

  function run(prompt: string, cells: CellRef[]) {
    runner.start({ prompt, rows: rowsRef.current, columns: sheet.columns, targets: cells })
  }

  function runTimeline(prompt: string) {
    const rows = rowsRef.current
    runner.startTimeline({
      prompt,
      rows,
      columns: sheet.columns,
      today,
      targetRowIds: timelineSelection.length ? timelineSelection : rows.map((row) => row.id),
    })
  }

  function ask(prompt: string) {
    if (view === "timeline") return runTimeline(prompt)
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
      ? [{ id: "undo", label: "Undo last run", keywords: "revert agent", run: () => void undo() }]
      : []),
    ...(active
      ? [
          job.status === "paused"
            ? { id: "resume", label: "Resume agent", run: runner.resume }
            : { id: "pause", label: "Pause agent", run: runner.pause },
        ]
      : []),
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
            askDisabled={active}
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
        {/* Planned: workflow nodes and the connections between them. */}
        <TabsPanel value="automation" className="p-6">
          <h2 className="text-sm font-semibold">Automation Canvas is not built yet</h2>
          <p className="mt-1 max-w-prose text-muted">
            It will let you connect workflow steps into rules that run on your rows.
          </p>
        </TabsPanel>
        <AgentBar
          job={job}
          mode={mode}
          visible={barVisible}
          targetCount={targetCount}
          selectedCount={selectedBlocks}
          pendingCount={pendingAgentCells.size}
          canUndo={undoable}
          notice={notice}
          onApproveAll={approve}
          onUndo={() => void undo()}
          onRun={(prompt) => (mode === "timeline" ? runTimeline(prompt) : run(prompt, targets))}
          onPause={runner.pause}
          onResume={runner.resume}
          onStop={runner.stop}
          onDismiss={runner.dismiss}
        />
      </main>
    </Tabs>
  )
}
