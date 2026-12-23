import { Button } from "@ui-sdk/react/button"
import {
  createFileInputController,
  FileInput,
  FileInputDropzone,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { ActionTimeline } from "./components/action-timeline/action-timeline"
import { AgentBar, button, emptyDrafts, type Drafts } from "./components/agent-panel/agent-runner"
import { ChatDrawer } from "./components/chat-drawer/chat-drawer"
import { AutomationCanvas } from "./components/automation-canvas/automation-canvas"
import { CommandBar, type PaletteCommand } from "./components/command-palette/command-bar"
import { OpsGrid } from "./components/ops-grid/ops-grid"
import { SettingsPanel } from "./components/settings-panel/settings-panel"
import { SheetMenu } from "./components/sheet-menu/sheet-menu"
import {
  createAgentRunner,
  emptyCells,
  idleJob,
  isJobActive,
  selectionTargets,
  type RunnerJob,
} from "./lib/agent-actions"
import { apiUrl } from "./lib/api"
import { finishEntry, flowText, jobText, linksFor, setOutcome, startEntry, touchCells, touchNodes } from "./lib/chat"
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
import {
  dropPreviewed,
  emptyPreview,
  hasPreview,
  previewedSheet,
  previousValues,
  propose,
  type Preview,
} from "./lib/preview"
import { sampleSheet } from "./lib/sample-data"
import { applyUpdates, localToday, readValue } from "./lib/schedule"
import {
  clampBatch,
  describeUpdate,
  fallbackModels,
  fitModel,
  loadSettings,
  looksLikeSettings,
  saveSettings,
} from "./lib/settings"
import { templates, type Template } from "./lib/templates"
import type { ChatEntry, ChatLink } from "./types/chat"
import { applyMutations, runOrder, starterFlow } from "./lib/workflow"
import type { AgentSettings, ModelsResponse, SettingsUpdate } from "./types/settings"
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
import { ArrowCounterClockwiseIcon, ArrowRightIcon, CalendarDotsIcon, ChatCircleIcon, CheckIcon, ChecksIcon, DownloadSimpleIcon, FileArrowUpIcon, FileTextIcon, FlowArrowIcon, GearSixIcon, PauseIcon, PlayIcon, SelectionAllIcon, SelectionSlashIcon, StopIcon, TableIcon, TrashIcon, UploadSimpleIcon, WarningCircleIcon, XIcon, type Icon } from "./components/icons"

type View = "grid" | "timeline" | "automation"

const views: { value: View; label: string; icon: Icon }[] = [
  { value: "grid", icon: TableIcon, label: "Smart Grid" },
  { value: "timeline", icon: CalendarDotsIcon, label: "Action Timeline" },
  { value: "automation", icon: FlowArrowIcon, label: "Automation Canvas" },
]

const noSelection: GridSelection = { rowIds: [], cells: [] }

const textField =
  'input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])'
const maxCanvasUndo = 100
/** How long a message with an Undo stays. */
const undoMs = 8000

const sourceUrl = "https://github.com/mohsin-shaikh/ops-canvas"

/** Where the chat drawer starts to sit beside the sheet rather than over it. */
const sideBySideWidth = 1100
const chatStorageKey = "opscanvas.chat"
/** Cells a run changes are recorded at most this often. */
const touchMs = 100
const chatToggle = "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 font-medium whitespace-nowrap hover:bg-canvas"

let chatIds = 0
/** A new id for a chat entry that has no run id of its own. */
const chatId = (kind: string) => `${kind}-${Date.now().toString(36)}-${++chatIds}`

/** A saved open or closed state; closed the first time. Storage can be blocked, so it never throws. */
function loadChatOpen() {
  try {
    return localStorage.getItem(chatStorageKey) === "open"
  } catch {
    return false
  }
}

function saveChatOpen(open: boolean) {
  try {
    localStorage.setItem(chatStorageKey, open ? "open" : "closed")
  } catch {
    // Not kept: the chat still opens and closes for this visit.
  }
}

/** The end state of a job or flow, as the chat log names it. */
const endStatus = (status: string): "done" | "error" | "stopped" =>
  status === "done" ? "done" : status === "error" ? "error" : "stopped"

/** Sorted fields without the position, so moving a step is not a change to it. */
const sameStep = (a: object, b: object) => {
  const keep = (node: object) =>
    JSON.stringify(Object.entries(node).filter(([key]) => key !== "x" && key !== "y").sort(([x], [y]) => x.localeCompare(y)))
  return keep(a) === keep(b)
}

/** Steps that were added or changed, not moved. */
function changedNodeIds(before: Workflow, after: Workflow) {
  const known = new Map(before.nodes.map((node) => [node.id, node]))
  return after.nodes.filter((node) => !known.has(node.id) || !sameStep(known.get(node.id)!, node)).map((node) => node.id)
}

const rowCount = (n: number) => `${n} ${n === 1 ? "row" : "rows"}`
const changeCount = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`

/** Just longer than the panel's own highlight, so it has ended before `changed` empties. */
const highlightMs = 1600
const noFields: ReadonlySet<keyof AgentSettings> = new Set()

/** What a failed job needs to be sent again, with the settings of the moment. */
type Retry = { dry: boolean; /** Its chat entry, which a retry carries on. */ entry?: string } & (
  | { kind: "fill"; prompt: string; runId: string; targets: CellRef[] }
  | { kind: "timeline"; prompt: string; targetRowIds: string[] }
  | { kind: "workflow"; prompt: string; selected: string[] }
  | { kind: "settings"; prompt: string }
  | { kind: "flow"; runId: string }
)

/** The changes of one run, by cell. */
interface Tally {
  runId: string
  approved: Set<string>
  waiting: Set<string>
}

const tallyText = ({ approved, waiting }: Tally) =>
  approved.size
    ? `${approved.size} approved automatically${waiting.size ? `, ${waiting.size} waiting for review` : ""}`
    : ""

async function fetchModels(signal: AbortSignal): Promise<ModelsResponse> {
  const response = await fetch(apiUrl("/api/models"), { signal })
  const data = (await response.json()) as Partial<ModelsResponse>
  if (!response.ok || !Array.isArray(data.models) || typeof data.defaultModel !== "string")
    throw new Error("No model list.")
  return data as ModelsResponse
}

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
  entries: ChatEntry[]
}

export interface AppProps {
  /** Shortest time a flow step stays active. */
  stepMs?: number
  /** Time between the agent's changes to the canvas. */
  mutationMs?: number
  /** Time between the agent's changes to the settings. */
  settingMs?: number
}

export function App({ stepMs, mutationMs, settingMs }: AppProps = {}) {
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
  const [settings, setSettings] = useState(loadSettings)
  const settingsRef = useRef(settings)
  /** The model the user chose, which outlasts a list that doesn't have it. */
  const preferredModel = useRef(settings.model)
  const [models, setModels] = useState({ list: fallbackModels, offline: false })
  const offlineRef = useRef(false)
  const modelRequest = useRef<AbortController | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [chatOpen, setChatOpen] = useState(loadChatOpen)
  const chatOpenRef = useRef(chatOpen)
  const chatButton = useRef<HTMLButtonElement>(null)
  /** Set when the user opens the chat, so its prompt gets the focus once it is there. */
  const focusPromptOnOpen = useRef(false)
  /** One prompt per tab, kept here so it survives opening and closing the chat. */
  const [drafts, setDrafts] = useState<Drafts>(emptyDrafts)
  /** The chat log, and a ref for writers that run between renders. */
  const [entries, setEntries] = useState<ChatEntry[]>([])
  const entriesRef = useRef<ChatEntry[]>([])
  /** The chat entry of the runner's fill, timeline, canvas or settings job, and of the flow. */
  const jobEntry = useRef<string | null>(null)
  const flowEntry = useRef<string | null>(null)
  /** Canvas job number to its chat entry, so undoing a canvas change can say so. */
  const jobEntries = useRef(new Map<number, string>())
  /** Which chat entry proposed each previewed cell, by historyKey. */
  const previewOwners = useRef(new Map<string, string>())
  /** The chat entries behind a run whose id is not an entry's own: an applied preview, or a timeline retry. */
  const runEntries = useRef(new Map<string, string[]>())
  /** Cells recorded for each entry since the last flush. */
  const touches = useRef(new Map<string, CellRef[]>())
  const touchTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [changed, setChanged] = useState(noFields)
  const changedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [preview, setPreview] = useState(emptyPreview)
  const previewRef = useRef(preview)
  /** When a dry run last added to the preview. */
  const previewSeq = useRef(0)
  /** Whether the run now writing cells approves low-risk changes. */
  const autoApprove = useRef(false)
  /** The model and batch size of the running flow. */
  const flowOptions = useRef({ model: settings.model, batchSize: settings.batchSize })
  const [tally, setTally] = useState<Tally | null>(null)
  const tallyRef = useRef(tally)
  /** The latest job or flow as sent, the retry on offer if it failed, and its toast. */
  const attempt = useRef<Retry | null>(null)
  const retryRef = useRef<Retry | null>(null)
  const [retry, setRetry] = useState<Retry | null>(null)
  const retryToast = useRef<string | null>(null)
  const flowFailure = useRef<RunnerJob | null>(null)
  const flowDry = useRef(false)
  const modelsRef = useRef(models.list)
  modelsRef.current = models.list
  /** What the running settings command has changed so far. */
  const applied = useRef<SettingsUpdate>({})
  const sent = useRef(0)
  /** The retry action as of the latest render; toasts and runners hold older closures. */
  const retryNow = useRef(() => {})
  const gridRef = useRef<OpsGridHandle>(null)
  /** Wraps the header, error and agent bar; the settings panel starts below it. */
  const topRef = useRef<HTMLDivElement>(null)
  /** The chip that opened the settings panel, which gets its focus back on close. */
  const panelTrigger = useRef<HTMLElement | null>(null)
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
      preview: previewWrite,
      applyMutation,
      mutationDelayMs: mutationMs,
      applySettings: agentSetting,
      settingDelayMs: settingMs,
      onChange: (next) => {
        jobRef.current = next
        setJob(next)
        // A flow's fills fail as part of the flow, which offers its own retry.
        if (next.status === "error" && next.retryable && flow.runId() === null) offerFailed(next)
        const id = jobEntry.current
        if (id && !isJobActive(next)) {
          jobEntry.current = null
          flushTouches()
          const entry = entryNow(id)
          if (entry)
            finishChat(id, endStatus(next.status), next.kind === "settings" ? settingsText(next) : jobText(next, entry))
        }
      },
    })
  )
  const [flow] = useState(() =>
    createFlowRunner({
      stepMs,
      getSheet: (dryRun) => (dryRun ? shownSheet() : sheetRef.current),
      addColumns,
      preview: {
        addColumns: previewColumns,
        write: ({ rowId, columnKey, newValue }) => previewWrite({ rowId, columnKey, value: newValue }),
      },
      write: (change) => {
        commitRows([{ rowId: change.rowId, columnKey: change.columnKey, value: change.newValue }])
        recordRun(change)
      },
      async fill(request) {
        if (!runner.start({ ...request, ...flowOptions.current }))
          return { status: "error", filled: 0, error: "The agent is busy." }
        const job = await runner.finished()
        flowFailure.current = job.status === "error" && job.retryable ? job : null
        const { status, filled, error } = job
        return { status: status === "done" || status === "error" ? status : "stopped", filled, error }
      },
      pauseFill: () => runner.pause(),
      resumeFill: () => runner.resume(),
      stopFill: () => runner.stop(),
      download: downloadCsv,
      onChange: (next) => {
        setFlowRun(next)
        if (next.status === "error" && flowFailure.current && attempt.current?.kind === "flow") {
          offerRetry(attempt.current, flowFailure.current.error ?? "The agent failed.")
          flowFailure.current = null
        }
        const summary = tallyRef.current?.runId === lastFlowId.current && tallyText(tallyRef.current!)
        if (next.status === "done" && summary) setNotice(summary)
        const id = flowEntry.current
        if (id && !isFlowActive(next)) {
          flowEntry.current = null
          flushTouches()
          const entry = entryNow(id)
          if (entry) finishChat(id, endStatus(next.status), flowText(next, entry))
        }
      },
    })
  )
  useEffect(
    () => () => {
      flow.stop()
      runner.stop()
      clearTimeout(touchTimer.current)
    },
    [flow, runner]
  )

  // Opening the chat from the header or Cmd+K puts the cursor in its prompt.
  useEffect(() => {
    if (!chatOpen || !focusPromptOnOpen.current) return
    const frame = requestAnimationFrame(() => {
      focusPromptOnOpen.current = false
      document.querySelector<HTMLElement>('textarea[aria-label="Instruction for the agent"]')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [chatOpen])

  function loadModels() {
    modelRequest.current?.abort()
    const request = (modelRequest.current = new AbortController())
    const apply = (list: ModelsResponse, offline: boolean) => {
      if (request.signal.aborted) return
      offlineRef.current = offline
      setModels({ list, offline })
      // Not saved: only what the user picks is.
      const next = fitModel({ ...settingsRef.current, model: preferredModel.current }, list)
      settingsRef.current = next
      setSettings(next)
    }
    fetchModels(request.signal).then(
      (list) => apply(list, false),
      () => apply(fallbackModels, true)
    )
  }

  useEffect(() => {
    loadModels()
    return () => {
      modelRequest.current?.abort()
      clearTimeout(changedTimer.current)
    }
    // Only touches refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The header and bar wrap on narrow windows, and the settings panel starts right below them.
  useEffect(() => {
    const top = topRef.current
    if (!top) return
    const observer = new ResizeObserver(() =>
      document.documentElement.style.setProperty("--top-height", `${top.offsetHeight}px`)
    )
    observer.observe(top)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (panelOpen && offlineRef.current) loadModels()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelOpen])

  // A chip that opened the panel gets its focus back when the panel closes.
  useEffect(() => {
    if (panelOpen) return
    panelTrigger.current?.focus()
    panelTrigger.current = null
  }, [panelOpen])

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

  /** Opens or closes the settings panel for the chip that asked. */
  function togglePanel(from: HTMLElement) {
    panelTrigger.current = from
    setPanelOpen(!panelOpen)
  }

  function changeSettings(update: SettingsUpdate) {
    const next = { ...settingsRef.current, ...update }
    if (update.model !== undefined) preferredModel.current = update.model
    settingsRef.current = next
    setSettings(next)
    saveSettings(next)
  }

  /** One field from a typed command, lit up in the panel. */
  function agentSetting(update: SettingsUpdate) {
    const { model, batchSize } = update
    if (model !== undefined && !modelsRef.current.models.some((item) => item.id === model)) return false
    const fitted = batchSize === undefined ? update : { batchSize: clampBatch(batchSize) }
    changeSettings(fitted)
    Object.assign(applied.current, fitted)
    setChanged((current) => new Set([...current, ...(Object.keys(update) as (keyof AgentSettings)[])]))
    clearTimeout(changedTimer.current)
    changedTimer.current = setTimeout(() => setChanged(noFields), highlightMs)
    return true
  }

  function commitPreview(next: Preview) {
    previewRef.current = next
    setPreview(next)
  }

  const shownSheet = () => previewedSheet(sheetRef.current, previewRef.current)

  function previewWrite(update: CellUpdate) {
    previewSeq.current = ++clock.current
    commitPreview(propose(sheetRef.current, previewRef.current, update))
    const owner = flow.runId() ?? jobEntry.current
    // A proposal that matches what the cell already holds changes nothing, so it isn't in the preview.
    if (owner && previewRef.current.cells.has(historyKey(update.rowId, update.columnKey))) {
      previewOwners.current.set(historyKey(update.rowId, update.columnKey), owner)
      touchCell(owner, { rowId: update.rowId, columnKey: update.columnKey })
    }
  }

  /** Chat entries that proposed the cells in a preview. */
  function previewOwnerIds(current: Preview) {
    const ids = new Set<string>()
    for (const key of current.cells.keys()) {
      const owner = previewOwners.current.get(key)
      if (owner) ids.add(owner)
    }
    return [...ids]
  }

  // ---- chat log. Cells are queued and written at most every touchMs; an entry is flushed before it ends.
  function commitEntries(next: ChatEntry[]) {
    entriesRef.current = next
    setEntries(next)
  }

  function touchCell(id: string, cell: CellRef) {
    const queue = touches.current.get(id)
    if (queue) queue.push(cell)
    else touches.current.set(id, [cell])
    touchTimer.current ??= setTimeout(flushTouches, touchMs)
  }

  function flushTouches() {
    clearTimeout(touchTimer.current)
    touchTimer.current = undefined
    if (!touches.current.size) return
    let next = entriesRef.current
    for (const [id, cells] of touches.current) next = touchCells(next, id, cells)
    touches.current.clear()
    if (next !== entriesRef.current) commitEntries(next)
  }

  function entryNow(id: string) {
    return entriesRef.current.find((entry) => entry.id === id)
  }

  function startChat(entry: Pick<ChatEntry, "id" | "prompt" | "kind" | "dry">) {
    flushTouches()
    commitEntries(startEntry(entriesRef.current, entry))
  }

  /** Ends an entry. An entry with changes that nothing is waiting on counts as approved. */
  function finishChat(id: string, status: "done" | "stopped" | "error", text: string) {
    flushTouches()
    const current = entryNow(id)
    if (!current || current.status !== "working") return
    let next = finishEntry(entriesRef.current, id, status, text)
    const pendingNow = pendingChanges(historyRef.current)
    if (!current.dry && current.cells.length && !current.cells.some((cell) => pendingNow.has(historyKey(cell.rowId, cell.columnKey))))
      next = setOutcome(next, [id], "approved")
    commitEntries(next)
  }

  /** A job's end text; settings name what they changed. */
  function settingsText(job: RunnerJob) {
    if (job.status === "error") return job.error || "The change failed."
    if (job.status !== "done") return "Stopped."
    return job.note ?? describeUpdate(applied.current, modelsRef.current.models)
  }

  function setChatState(open: boolean) {
    chatOpenRef.current = open
    setChatOpen(open)
    saveChatOpen(open)
  }

  function openChat() {
    focusPromptOnOpen.current = true
    setChatState(true)
  }

  function closeChat() {
    setChatState(false)
    chatButton.current?.focus()
  }

  function toggleChat() {
    if (chatOpenRef.current) closeChat()
    else openChat()
  }

  function newChat() {
    flushTouches()
    touches.current.clear()
    commitEntries([])
  }

  /** Takes the user to where an entry's change is. Below the side-by-side width the chat steps aside. */
  function showLink({ target }: ChatLink) {
    if (window.innerWidth < sideBySideWidth) setChatState(false)
    if (target.view === "grid") {
      inGrid((grid) => {
        grid.select(target.cells)
        const first = target.cells[0]
        if (first) grid.focusCell(first)
      })
    } else if (target.view === "timeline") {
      setView("timeline")
      setTimelineSelection(target.rowIds)
    } else {
      setView("automation")
      setCanvasSelection(target.nodeIds)
    }
    // A button that just went away would drop the focus to the page.
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (!active || active === document.body)
        document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
    })
  }

  function previewColumns(columns: OpsColumn[]) {
    previewSeq.current = ++clock.current
    const current = previewRef.current
    commitPreview({ ...current, columns: [...current.columns, ...columns] })
  }

  function dropCells(updates: CellUpdate[]) {
    const keys = new Set(updates.map((update) => historyKey(update.rowId, update.columnKey)))
    commitPreview(
      dropPreviewed(previewRef.current, (cell) => keys.has(historyKey(cell.rowId, cell.columnKey)))
    )
  }

  function dropRetry() {
    retryRef.current = null
    setRetry(null)
    if (retryToast.current) toaster.dismiss(retryToast.current)
    retryToast.current = null
  }

  function offerRetry(next: Retry, error: string) {
    dropRetry()
    retryRef.current = next
    setRetry(next)
    retryToast.current = toaster(error, {
      type: "error",
      duration: Infinity,
      action: { label: "Retry", onAction: () => retryNow.current() },
    })
  }

  /** A job just failed in a way that sending it again could fix. */
  function offerFailed({ error = "The agent failed.", remaining = [] }: RunnerJob) {
    const sent = attempt.current
    if (!sent) return
    if (sent.kind !== "fill") return offerRetry(sent, error)
    if (remaining.length) return offerRetry({ ...sent, targets: remaining }, error)
    // Every cell was written before the failure: say so, with nothing to retry.
    dropRetry()
    retryToast.current = toaster(error, { type: "error" })
  }

  /** Keeps a retry only while what it would work on is still there. */
  function trimRetry(change: (retry: Retry) => Retry | null) {
    const current = retryRef.current
    if (!current) return
    const next = change(current)
    if (next === current) return
    if (!next) return dropRetry()
    retryRef.current = next
    setRetry(next)
  }

  /** A new run replaces the last one's retry and counts. */
  function began(sent: Retry, approve = settingsRef.current.autoApprove) {
    dropRetry()
    attempt.current = sent
    autoApprove.current = approve
  }

  function commitRows(updates: CellUpdate[]) {
    const rows = applyUpdates(sheetRef.current.rows, updates)
    if (rows !== sheetRef.current.rows) commitSheet({ ...sheetRef.current, rows })
  }

  function addColumns(columns: OpsColumn[]) {
    const added = columns.filter((c) => !sheetRef.current.columns.some((item) => item.key === c.key))
    // The grid must know a column before the agent writes into it.
    flushSync(() => {
      commitSheet({ ...sheetRef.current, columns: [...sheetRef.current.columns, ...added] })
      const current = previewRef.current
      if (current.columns.length)
        commitPreview({
          ...current,
          columns: current.columns.filter((c) => !added.some((item) => item.key === c.key)),
        })
    })
  }

  function commitHistory(next: HistoryState) {
    historyRef.current = next
    setHistory(next)
  }

  /** `attribute` is false for an applied preview, whose cells its proposing entries already hold. */
  function recordRun(change: CellChange, attribute = true) {
    runSeqs.current.set(change.runId, ++clock.current)
    if (attribute) touchCell(flow.runId() ?? runEntries.current.get(change.runId)?.[0] ?? change.runId, { rowId: change.rowId, columnKey: change.columnKey })
    // A real write replaces whatever was proposed for the cell.
    if (previewRef.current.cells.has(historyKey(change.rowId, change.columnKey))) {
      dropCells([{ rowId: change.rowId, columnKey: change.columnKey, value: change.newValue }])
    }
    const column = sheetRef.current.columns.find((item) => item.key === change.columnKey)
    // Only filling an empty text or yes/no cell is low risk.
    const approved =
      autoApprove.current &&
      change.oldValue === "" &&
      (column?.type === "text" || column?.type === "boolean")
    commitHistory(record(historyRef.current, change, { approved }))

    const last = tallyRef.current
    const next =
      last?.runId === change.runId
        ? { runId: last.runId, approved: new Set(last.approved), waiting: new Set(last.waiting) }
        : { runId: change.runId, approved: new Set<string>(), waiting: new Set<string>() }
    const key = historyKey(change.rowId, change.columnKey)
    if (pendingChanges(historyRef.current).has(key)) {
      next.approved.delete(key)
      next.waiting.add(key)
    } else next.approved.add(key)
    tallyRef.current = next
    setTally(next)
  }

  function commitWorkflow(next: Workflow) {
    workflowRef.current = next
    setWorkflow(next)
    trimRetry((current) => {
      if (current.kind === "flow") return runOrder(next).length ? current : null
      if (current.kind !== "workflow" || !current.selected.length) return current
      const selected = current.selected.filter((id) => next.nodes.some((node) => node.id === id))
      return selected.length === current.selected.length
        ? current
        : selected.length
          ? { ...current, selected }
          : null
    })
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
    const owner = jobEntry.current
    if (owner && next !== before) {
      const nodeIds = changedNodeIds(before, next)
      if (nodeIds.length) commitEntries(touchNodes(entriesRef.current, owner, nodeIds))
    }
    return next !== before
  }

  /** A manual edit from the grid or the timeline. */
  function userEdit(updates: CellUpdate[]) {
    const byId = new Map(sheetRef.current.rows.map((row) => [row.id, row]))
    const changed = updates.filter((update) => {
      const row = byId.get(update.rowId)
      return row && readValue(row, update.columnKey) !== update.value
    })
    const previewed = previewRef.current
    const theirs = updates.filter(
      (update) =>
        changed.includes(update) || previewed.cells.has(historyKey(update.rowId, update.columnKey))
    )
    let next = historyRef.current
    for (const update of theirs) {
      runner.noteUserEdit(update)
      flow.noteUserEdit(update)
      next = noteUserEdit(next, update.rowId, update.columnKey)
    }
    commitHistory(next)
    // Editing a proposed column makes it a real one.
    const columns = previewed.columns.filter((column) =>
      theirs.some((update) => update.columnKey === column.key)
    )
    if (columns.length) addColumns(columns)
    dropCells(theirs)
    commitRows(changed)
    const keys = new Set(theirs.map((update) => historyKey(update.rowId, update.columnKey)))
    trimRetry((current) => {
      if (current.kind !== "fill") return current
      const targets = current.targets.filter((c) => !keys.has(historyKey(c.rowId, c.columnKey)))
      if (targets.length === current.targets.length) return current
      return targets.length ? { ...current, targets } : null
    })
  }

  function approve() {
    flushTouches()
    const size = pendingChanges(historyRef.current).size
    if (!size) return
    const pendingNow = pendingChanges(historyRef.current)
    const waiting = entriesRef.current
      .filter((entry) => !entry.dry && entry.cells.some((cell) => pendingNow.has(historyKey(cell.rowId, cell.columnKey))))
      .map((entry) => entry.id)
    commitEntries(setOutcome(entriesRef.current, waiting, "approved"))
    commitHistory(approveAll(historyRef.current))
    if (tallyRef.current?.waiting.size)
      setTally((tallyRef.current = { ...tallyRef.current, waiting: new Set() }))
    setNotice(`Approved ${size} ${size === 1 ? "change" : "changes"}`)
  }

  /** Drops the proposed changes, stopping a dry run that is still adding to them. */
  function discard() {
    flushTouches()
    const owners = previewOwnerIds(previewRef.current)
    if (flow.runId() !== null && flowDry.current) flow.stop()
    if (jobRef.current.dry) runner.dismiss()
    if (retryRef.current?.dry) dropRetry()
    commitPreview(emptyPreview)
    commitEntries(setOutcome(entriesRef.current, owners, "discarded"))
    setNotice("Discarded the preview")
    return true
  }

  /** Whether the preview is newer than any run on cells. */
  const previewNewest = () => hasPreview(previewRef.current) && previewSeq.current > latestRunSeq()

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
    flushTouches()
    const flowing = flow.runId()
    const running = flowing ?? runner.runId()
    if (running === null && !canUndo(historyRef.current)) return false
    flow.stop()
    // A canvas or settings command writes no cells, so it carries on.
    const canvasJob =
      isJobActive(jobRef.current) &&
      (jobRef.current.kind === "workflow" || jobRef.current.kind === "settings")
    if (!canvasJob) runner.stop()
    // A job that hasn't written yet is only stopped; earlier runs stay.
    if (running !== null && lastRunId(historyRef.current) !== running) {
      dropRetry()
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
    if (undone) commitEntries(setOutcome(entriesRef.current, runEntries.current.get(undone) ?? [undone], "undone"))
    commitRows(updates)
    if (!canvasJob) {
      dropRetry()
      runner.dismiss()
    }
    // Its steps would still say what they changed.
    if (undone === lastFlowId.current) setFlowRun(idleFlow)
    setNotice(`Undid ${updates.length} ${updates.length === 1 ? "change" : "changes"}`)
    return true
  }

  function undoCanvas() {
    const entry = stackRef.current.at(-1)
    if (!entry) return false
    if (jobRef.current.kind === "workflow") {
      dropRetry()
      runner.dismiss()
    }
    const owner = entry.job === undefined ? undefined : jobEntries.current.get(entry.job)
    if (owner) commitEntries(setOutcome(entriesRef.current, [owner], "undone"))
    commitStack(stackRef.current.slice(0, -1))
    commitWorkflow(entry.workflow)
    setNotice("Undid canvas change")
    return true
  }

  /** Cmd+Z: on the canvas tab, whichever of a canvas change and a run came last. */
  function undo() {
    const previewNext = previewNewest()
    if (viewRef.current !== "automation") return previewNext ? discard() : undoRun()
    const canvas = stackRef.current.at(-1)?.seq ?? 0
    const runs = previewNext ? previewSeq.current : latestRunSeq()
    const asking = isJobActive(jobRef.current) && jobRef.current.kind === "workflow"
    // A command that hasn't changed anything yet is only stopped.
    if (asking && jobSeq.current > canvas && jobSeq.current > runs) {
      runner.dismiss()
      setNotice("Stopped the agent. Nothing to undo")
      return true
    }
    if (canvas > runs) return undoCanvas()
    return previewNext ? discard() : undoRun() || undoCanvas()
  }

  function stopRuns() {
    flow.stop()
    runner.stop()
  }

  /** Swaps in another sheet, or puts back the one a snapshot holds. */
  function replaceSheet(next: Sheet, restore?: Snapshot, templateId: string | null = null) {
    stopRuns()
    runner.dismiss()
    flushTouches()
    touches.current.clear()
    jobEntry.current = null
    flowEntry.current = null
    previewOwners.current.clear()
    commitEntries(restore?.entries ?? [])
    dropRetry()
    toaster.dismiss()
    commitPreview(emptyPreview)
    setTally((tallyRef.current = null))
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
    flushTouches()
    const before: Snapshot = {
      sheet: sheetRef.current,
      workflow: workflowRef.current,
      history: historyRef.current,
      touched: touched.current,
      stack: stackRef.current,
      template: templateRef.current,
      entries: entriesRef.current,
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
    commitPreview(dropPreviewed(previewRef.current, (cell) => ids.has(cell.rowId)))
    trimRetry((current) => {
      if (current.kind === "fill") {
        const targets = current.targets.filter((cell) => !ids.has(cell.rowId))
        return targets.length === current.targets.length
          ? current
          : targets.length
            ? { ...current, targets }
            : null
      }
      if (current.kind === "timeline") {
        const targetRowIds = current.targetRowIds.filter((id) => !ids.has(id))
        return targetRowIds.length === current.targetRowIds.length
          ? current
          : targetRowIds.length
            ? { ...current, targetRowIds }
            : null
      }
      return current
    })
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

  const shown = useMemo(() => previewedSheet(sheet, preview), [sheet, preview])
  const previewNow = useMemo(() => previousValues(sheet, preview), [sheet, preview])
  /** What a run started now would work on: a dry run sees the preview. */
  const base = settings.dryRun ? shown : sheet
  const targets = selectionTargets(base, selection).filter((cell) =>
    base.columns.some((column) => column.key === cell.columnKey)
  )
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
  const canUndoCanvas = view === "automation" && canvasStack.length > 0
  const canvasUndoNext = canUndoCanvas && canvasStack.at(-1)!.seq > latestRunSeq()
  const previewUndoNext =
    hasPreview(preview) && previewSeq.current > latestRunSeq() && !canvasUndoNext
  const previewLabel = preview.cells.size
    ? `${preview.cells.size} previewed ${preview.cells.size === 1 ? "change" : "changes"}`
    : preview.columns.length
      ? `${preview.columns.length} previewed ${preview.columns.length === 1 ? "column" : "columns"}`
      : ""
  const approved =
    job.status === "done" && !job.dry && tally && tally.runId === job.runId && job.runId !== lastFlowId.current
      ? tallyText(tally)
      : ""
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

  function runFlow(runId?: string, dry = settingsRef.current.dryRun) {
    if (flow.runId() !== null) return
    if (runDisabledReason) return setNotice(runDisabledReason)
    // A finished job's counter would read as part of this run.
    jobEntry.current = null
    runner.dismiss()
    setNotice("")
    flowSeq.current = ++clock.current
    const { model, batchSize, autoApprove } = settingsRef.current
    flowOptions.current = { model, batchSize }
    flowDry.current = dry
    flowFailure.current = null
    began({ kind: "flow", runId: "", dry }, autoApprove)
    // The entry exists before the flow starts, which can fail at once and still end it.
    const id = runId ?? chatId("flow")
    startChat({ id, prompt: "Run flow", kind: "flow", dry })
    flowEntry.current = id
    flow.start(workflowRef.current, { runId: id, dryRun: dry })
    lastFlowId.current = flow.runId()
    // Nothing has been written yet: the first step is only just under way.
    if (lastFlowId.current) attempt.current = { kind: "flow", runId: lastFlowId.current, dry }
  }

  /** The sheet a run sends and checks against. */
  const runSheet = (dry: boolean) => (dry ? shownSheet() : sheetRef.current)

  function run(prompt: string, cells: CellRef[], dry = settingsRef.current.dryRun, runId?: string) {
    if (flow.runId() !== null) return
    const { rows, columns } = runSheet(dry)
    const { model, batchSize } = settingsRef.current
    const id = runId ?? `run-${Date.now().toString(36)}-${++sent.current}`
    const started = runner.start({ prompt, rows, columns, targets: cells, runId: id, model, batchSize, dryRun: dry })
    if (!started) return
    jobSeq.current = ++clock.current
    jobEntry.current = id
    startChat({ id, prompt, kind: "fill", dry })
    began({ kind: "fill", prompt, runId: id, targets: cells, dry })
  }

  function runTimeline(prompt: string, only?: string[], dry = settingsRef.current.dryRun, entry?: string) {
    if (flow.runId() !== null) return
    const { rows, columns } = runSheet(dry)
    const { model, batchSize } = settingsRef.current
    const targetRowIds =
      only ?? (timelineSelection.length ? timelineSelection : rows.map((row) => row.id))
    const started = runner.startTimeline({ prompt, rows, columns, today, targetRowIds, model, batchSize, dryRun: dry })
    if (!started) return
    jobSeq.current = ++clock.current
    // The timeline's run id is the runner's own, and new for each attempt.
    const runId = runner.runId()
    const id = entry ?? runId ?? chatId("timeline")
    if (runId) runEntries.current.set(runId, [id])
    jobEntry.current = id
    startChat({ id, prompt, kind: "timeline", dry })
    began({ kind: "timeline", prompt, targetRowIds, dry, entry: id })
  }

  function runWorkflow(prompt: string, selected = canvasSelection, entry?: string) {
    if (flow.runId() !== null) return
    const { model, batchSize } = settingsRef.current
    const started = runner.startWorkflow({
      prompt,
      workflow: workflowRef.current,
      selectedNodeIds: selected,
      columns: sheetRef.current.columns.map(({ key, label, type }) => ({ key, label, type })),
      model,
      batchSize,
    })
    if (!started) return
    jobSeq.current = ++clock.current
    const id = entry ?? chatId("canvas")
    jobEntry.current = id
    jobEntries.current.set(jobSeq.current, id)
    startChat({ id, prompt, kind: "workflow", dry: false })
    began({ kind: "workflow", prompt, selected, dry: false, entry: id })
  }

  /** The panel focuses itself as it opens; a typed command keeps focus where it was. */
  function openPanelBeside() {
    const field = document.activeElement
    if (field instanceof HTMLElement && !field.closest(".settings-panel")) {
      const back = (event: FocusEvent) => {
        if ((event.target as Element).closest(".settings-panel")) field.focus()
      }
      document.addEventListener("focusin", back)
      setTimeout(() => document.removeEventListener("focusin", back), 200)
    }
    setPanelOpen(true)
  }

  function runSettings(prompt: string, entry?: string) {
    if (flow.runId() !== null) return
    applied.current = {}
    if (!runner.startSettings({ prompt, settings: settingsRef.current })) return
    const id = entry ?? chatId("settings")
    jobEntry.current = id
    startChat({ id, prompt, kind: "settings", dry: false })
    began({ kind: "settings", prompt, dry: false, entry: id })
    setNotice("")
    // With the chat open the chips flash and the chat carries the result, so the panel stays shut.
    if (!chatOpenRef.current) openPanelBeside()
    void runner.finished().then(({ status, note }) => {
      if (status === "done" && !note) setNotice(describeUpdate(applied.current, modelsRef.current.models))
    })
  }

  function runRetry() {
    const again = retryRef.current
    if (!again) return
    dropRetry()
    if (again.kind === "fill" || again.kind === "timeline") {
      const { rows, columns } = runSheet(again.dry)
      const ids = new Set(rows.map((row) => row.id))
      if (again.kind === "timeline") {
        const left = again.targetRowIds.filter((id) => ids.has(id))
        if (left.length) runTimeline(again.prompt, left, again.dry, again.entry)
        return
      }
      const keys = new Set(columns.map((column) => column.key))
      const left = again.targets.filter((cell) => ids.has(cell.rowId) && keys.has(cell.columnKey))
      run(again.prompt, left, again.dry, again.runId)
    }
    else if (again.kind === "workflow") runWorkflow(again.prompt, again.selected, again.entry)
    else if (again.kind === "settings") runSettings(again.prompt, again.entry)
    else runFlow(again.runId, again.dry)
  }

  retryNow.current = runRetry

  /** Writes the preview into the sheet as one run. */
  function applyPreview() {
    if (flow.runId() !== null || isJobActive(jobRef.current)) return
    flushTouches()
    const { cells, columns } = previewRef.current
    const owners = previewOwnerIds(previewRef.current)
    commitPreview(emptyPreview)
    addColumns(columns)
    dropRetry()
    runner.dismiss()
    autoApprove.current = settingsRef.current.autoApprove
    const runId = `apply-${Date.now().toString(36)}-${++sent.current}`
    runEntries.current.set(runId, owners)
    const byId = new Map(sheetRef.current.rows.map((row) => [row.id, row]))
    const changes = [...cells.values()].flatMap(({ rowId, columnKey, value }) => {
      const row = byId.get(rowId)
      const oldValue = row && readValue(row, columnKey)
      return oldValue === undefined || oldValue === value
        ? []
        : [{ runId, rowId, columnKey, oldValue, newValue: value }]
    })
    commitRows(changes.map(({ rowId, columnKey, newValue }) => ({ rowId, columnKey, value: newValue })))
    for (const change of changes) recordRun(change, false)
    commitEntries(setOutcome(entriesRef.current, owners, "applied"))
    const summary = tallyRef.current?.runId === runId ? tallyText(tallyRef.current) : ""
    setNotice(`Applied ${changeCount(changes.length)}${summary && `, ${summary}`}`)
  }

  function ask(prompt: string) {
    if (looksLikeSettings(prompt)) return runSettings(prompt)
    if (view === "timeline") return runTimeline(prompt)
    if (view === "automation") return runWorkflow(prompt)
    if (targets.length) {
      setView("grid")
      return run(prompt, targets)
    }
    const empty = emptyCells(base)
    if (!empty.length) {
      setImportError("Select the cells to fill first. There are no empty cells.")
      return
    }
    inGrid((grid) => grid.select(empty))
    run(prompt, empty)
  }

  const commands: PaletteCommand[] = [
    ...views.map(({ value, label, icon }) => ({
      id: `view-${value}`,
      icon,
      label: `Go to ${label}`,
      keywords: "switch tab view",
      run: () => setView(value),
    })),
    { id: "upload", icon: UploadSimpleIcon, label: "Upload CSV", keywords: "import open file", run: () => files.open() },
    { id: "export", icon: DownloadSimpleIcon, label: "Export CSV", keywords: "download save", run: () => downloadCsv(sheet) },
    {
      id: "select-empty",
      icon: SelectionAllIcon,
      label: "Select all empty cells",
      run: () => inGrid((grid) => grid.select(emptyCells(base))),
    },
    {
      id: "clear",
      icon: SelectionSlashIcon,
      label: "Clear selection",
      run: () => (view === "timeline" ? setTimelineSelection([]) : gridRef.current?.clearSelection()),
    },
    { id: "settings", icon: GearSixIcon, label: "Agent settings", keywords: "model batch dry run auto-approve", run: () => setPanelOpen(true) },
    { id: "chat", icon: ChatCircleIcon, label: chatOpen ? "Close chat" : "Open chat", keywords: "assistant log history requests results", run: toggleChat },
    ...(hasPreview(preview) && !active && !flowing
      ? [
          { id: "apply-preview", icon: CheckIcon, label: "Apply preview", keywords: "dry run", run: applyPreview },
          { id: "discard-preview", icon: TrashIcon, label: "Discard preview", keywords: "dry run", run: () => void discard() },
        ]
      : []),
    ...(pendingAgentCells.size
      ? [{ id: "approve", icon: ChecksIcon, label: "Approve all changes", keywords: "accept review", run: approve }]
      : []),
    ...(undoable || active
      ? [{ id: "undo", icon: ArrowCounterClockwiseIcon, label: "Undo last run", keywords: "revert agent", run: () => void undoRun() }]
      : []),
    ...(active && !flowing
      ? [
          job.status === "paused"
            ? { id: "resume", icon: PlayIcon, label: "Resume agent", run: runner.resume }
            : { id: "pause", icon: PauseIcon, label: "Pause agent", run: runner.pause },
        ]
      : []),
    {
      id: "run-flow",
      icon: PlayIcon,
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
            ? { id: "resume-flow", icon: PlayIcon, label: "Resume flow", run: flow.resume }
            : { id: "pause-flow", icon: PauseIcon, label: "Pause flow", run: flow.pause },
          { id: "stop-flow", icon: StopIcon, label: "Stop flow", run: flow.stop },
        ]
      : []),
    ...templates.map((item) => ({
      id: `template-${item.id}`,
      icon: FileTextIcon,
      label: `Load template: ${item.name}`,
      keywords: "demo sample data",
      run: () => loadTemplate(item),
    })),
  ]

  const firstColumn = sheet.columns[0]
  const rowCommands: PaletteCommand[] = firstColumn
    ? sheet.rows.map((row) => ({
        id: `jump-${row.id}`,
        icon: ArrowRightIcon,
        label: `Jump to ${row.cells[firstColumn.key] || "(blank)"}`,
        run: () => inGrid((grid) => grid.focusCell({ rowId: row.id, columnKey: firstColumn.key })),
      }))
    : []

  /** Entries whose changes still wait for a decision: pending cells, or a dry run's preview. */
  const waiting = useMemo(
    () =>
      new Set(
        entries
          .filter(
            (entry) =>
              !entry.outcome &&
              entry.cells.some((cell) => {
                const key = historyKey(cell.rowId, cell.columnKey)
                return pendingAgentCells.has(key) || (entry.dry && preview.cells.has(key))
              })
          )
          .map((entry) => entry.id)
      ),
    [entries, pendingAgentCells, preview]
  )
  const stepIds = useMemo(() => new Set(workflow.nodes.map((node) => node.id)), [workflow])

  // A filled cell makes new rows but no new row ids, so the chat's links needn't be worked out again.
  const linkRows = useRef(sheet.rows)
  if (linkRows.current.length !== sheet.rows.length || linkRows.current.some((row, i) => row.id !== sheet.rows[i]?.id))
    linkRows.current = sheet.rows
  const rowsForLinks = linkRows.current
  const chatLinks = useCallback(
    (entry: ChatEntry) => linksFor(entry, { columns: sheet.columns, rows: rowsForLinks }, stepIds),
    [sheet.columns, rowsForLinks, stepIds]
  )

  const agentBar = (placement: "top" | "chat") => (
    <AgentBar
      placement={placement}
      drafts={drafts}
      onDraftsChange={setDrafts}
      job={job}
      mode={mode}
      targetCount={targetCount}
      selectedCount={mode === "workflow" ? canvasSelection.length : selectedBlocks}
      pendingCount={pendingAgentCells.size}
      canUndo={undoable}
      notice={notice}
      approved={approved}
      preview={previewLabel}
      previewUndoNext={previewUndoNext}
      modelLabel={models.list.models.find((item) => item.id === settings.model)?.label ?? settings.model}
      batchSize={settings.batchSize}
      autoApprove={settings.autoApprove}
      dryRun={settings.dryRun}
      changed={changed}
      settingsOpen={panelOpen}
      onOpenSettings={togglePanel}
      onToggleAutoApprove={() => changeSettings({ autoApprove: !settingsRef.current.autoApprove })}
      onToggleDryRun={() => changeSettings({ dryRun: !settingsRef.current.dryRun })}
      canRetry={retry !== null && job.status === "error"}
      onRetry={runRetry}
      onApply={applyPreview}
      onDiscard={() => void discard()}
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
        looksLikeSettings(prompt)
          ? runSettings(prompt)
          : mode === "timeline"
          ? runTimeline(prompt)
          : mode === "workflow"
            ? runWorkflow(prompt)
            : run(prompt, targets)
      }
      onPause={runner.pause}
      onResume={runner.resume}
      onStop={runner.stop}
      onDismiss={() => {
        dropRetry()
        runner.dismiss()
      }}
    />
  )

  return (
    <Tabs value={view} onValueChange={(next) => next && setView(next as View)} className="flex h-full flex-col">
      <div ref={topRef}>
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface px-3 py-2">
          <h1 className="text-sm font-semibold">OpsCanvas</h1>
          <SheetMenu
            name={sheet.name}
            templates={templates}
            current={template}
            onChooseTemplate={loadTemplate}
            onUpload={() => files.open()}
            onExport={() => downloadCsv(sheet)}
            sourceUrl={sourceUrl}
            className={button}
          />
          <TabsList aria-label="View" className="flex gap-0.5">
            {views.map(({ value, label, icon: ViewIcon }) => (
              <TabsTab
                key={value}
                value={value}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 whitespace-nowrap text-muted hover:text-ink data-selected:bg-accent-soft data-selected:font-medium data-selected:text-ink"
              >
                {/* A narrow header has room for the names only. */}
                <ViewIcon className="max-[1000px]:hidden" />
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
            <button
              ref={chatButton}
              type="button"
              aria-expanded={chatOpen}
              onClick={toggleChat}
              className={`${chatToggle} ${chatOpen ? "border-accent bg-accent-soft" : "border-line bg-surface"}`}
            >
              <ChatCircleIcon />
              Chat
            </button>
          </div>
        </header>

        {importError && (
          <div role="alert" className="flex items-center gap-3 border-b border-line bg-red-50 px-3 py-1.5 text-red-800">
            <WarningCircleIcon />
            <span className="flex-1">{importError}</span>
            <Button className={button} onClick={() => setImportError("")}>
              <XIcon size={14} />
              Dismiss error
            </Button>
          </div>
        )}

        {!chatOpen && agentBar("top")}
      </div>

      <FileInput
        controller={files}
        accept=".csv"
        value={[]}
        onValueChange={([file]) => file && void importFile(file)}
        onReject={([rejected]) =>
          rejected && setImportError(`${rejected.file.name} isn't a .csv file.`)
        }
      >
        <FileInputDropzone
          target="document"
          className="pointer-events-none fixed inset-0 z-50 hidden items-center justify-center gap-2 border-2 border-dashed border-accent bg-accent-soft/90 text-base font-medium data-dragging:flex"
        >
          <FileArrowUpIcon size={24} />
          Drop a .csv file to replace this sheet
        </FileInputDropzone>
      </FileInput>

      <div className="relative flex min-h-0 flex-1">
        {/* While the settings panel is open on a wide window, the sheet keeps clear of it. With the chat open the panel sits over the chat instead. */}
        <main className={`relative min-h-0 min-w-0 flex-1 ${panelOpen && !chatOpen ? "min-[1100px]:pr-[360px]" : ""}`}>
          <TabsPanel value="grid" keepMounted className="h-full">
            <div className="h-full">
              <OpsGrid
                key={version}
                ref={gridRef}
                className="h-full"
                columns={shown.columns}
                rows={shown.rows}
                selection={selection}
                onSelectionChange={setSelection}
                pending={pendingAgentCells}
                preview={previewNow}
                // Apply the one change: the grid's rows can lag behind a schedule write.
                onRowsChange={(_rows, update, source) =>
                  source === "user" ? userEdit([update]) : commitRows([update])
                }
              />
            </div>
          </TabsPanel>
          <TabsPanel value="timeline" className="h-full">
            <div className="h-full">
              <ActionTimeline
                key={version}
                className="h-full"
                columns={shown.columns}
                rows={shown.rows}
                today={today}
                selection={timelineSelection}
                onSelectionChange={setTimelineSelection}
                onChange={userEdit}
                pending={pendingAgentCells}
                preview={previewNow}
              />
            </div>
          </TabsPanel>
          <TabsPanel value="automation" className="h-full">
            <div className="h-full">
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
                onRun={() => runFlow()}
                onPause={flow.pause}
                onResume={flow.resume}
                onStop={flow.stop}
              />
            </div>
          </TabsPanel>
        </main>

        {/* Beside the sheet from the side-by-side width; below it, over the sheet's right side without pushing it. */}
        {chatOpen && (
          <div
            className="absolute inset-y-0 right-0 z-30 flex w-[360px] max-w-[100vw] shrink-0 flex-col bg-surface shadow-xl min-[1100px]:static min-[1100px]:z-auto min-[1100px]:shadow-none [&>*]:min-h-0 [&>*]:flex-1"
          >
            <ChatDrawer
              entries={entries}
              links={chatLinks}
              waiting={waiting}
              onShow={showLink}
              onNewChat={newChat}
              newChatDisabled={active || flowing}
              onClose={closeChat}
            >
              {agentBar("chat")}
            </ChatDrawer>
          </div>
        )}
      </div>

      <SettingsPanel
        open={panelOpen}
        onOpenChange={setPanelOpen}
        settings={settings}
        onChange={changeSettings}
        models={models.list}
        changed={changed}
        offline={models.offline}
      />

      {/* Bottom left at every width, clear of the sheet's zoom buttons on the right. */}
      <ToastRegion toaster={toaster} side="bottom" align="start" className="toasts">
        {() => (
          <Toast className="flex items-center gap-2 rounded-lg border border-line bg-surface py-2 pr-2 pl-3 shadow-lg">
            <ToastTitle className="flex-1" />
            <ToastAction className={button} />
            <ToastClose className={button} aria-label="Dismiss notification">
              <XIcon size={14} />
            </ToastClose>
          </Toast>
        )}
      </ToastRegion>
    </Tabs>
  )
}
