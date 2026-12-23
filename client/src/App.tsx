import { Button } from "@ui-sdk/react/button"
import {
  createFileInputController,
  FileInput,
  FileInputDropzone,
  FileInputTrigger,
} from "@ui-sdk/react/file-input"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs"
import { useEffect, useRef, useState } from "react"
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
import { sampleSheet } from "./lib/sample-data"
import type { CellRef, GridSelection, OpsGridHandle } from "./types/workspace"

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
  const gridRef = useRef<OpsGridHandle>(null)
  const imports = useRef(0)
  // Rows as of the latest write, which can be ahead of the last render.
  const rowsRef = useRef(sheet.rows)
  const [files] = useState(createFileInputController)
  const [runner] = useState(() =>
    createAgentRunner({
      getGrid: () => gridRef.current,
      getRows: () => rowsRef.current,
      onChange: setJob,
    })
  )
  useEffect(() => () => runner.stop(), [runner])

  const targets = selectionTargets(sheet, selection)
  const active = isJobActive(job)

  async function importFile(file: File) {
    const request = ++imports.current
    try {
      const next = parseCsv(await file.text(), file.name)
      if (request !== imports.current) return
      runner.reset()
      setSelection(noSelection)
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

  function ask(prompt: string) {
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
    { id: "clear", label: "Clear selection", run: () => gridRef.current?.clearSelection() },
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
          <div className={`h-full ${isAgentBarVisible(job, targets.length) ? "pb-24" : ""}`}>
            <OpsGrid
              key={version}
              ref={gridRef}
              className="h-full"
              columns={sheet.columns}
              rows={sheet.rows}
              selection={selection}
              onSelectionChange={setSelection}
              onRowsChange={(rows, update, source) => {
                rowsRef.current = rows
                if (source === "user") runner.noteUserEdit(update)
                setDocument((current) => ({ ...current, sheet: { ...current.sheet, rows } }))
              }}
            />
          </div>
        </TabsPanel>
        {/* Planned: createViewport (pan and zoom time), createResize (durations), createReorder (sequence). */}
        <TabsPanel value="timeline" className="p-6">
          <h2 className="text-sm font-semibold">Action Timeline is not built yet</h2>
          <p className="mt-1 max-w-prose text-muted">
            It will show follow-up actions on a time axis that you can pan, resize and reorder.
          </p>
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
          targetCount={view === "grid" || active ? targets.length : 0}
          onRun={(prompt) => run(prompt, targets)}
          onPause={runner.pause}
          onResume={runner.resume}
          onStop={runner.stop}
          onDismiss={runner.dismiss}
        />
      </main>
    </Tabs>
  )
}
