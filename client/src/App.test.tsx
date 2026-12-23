import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StrictMode, useImperativeHandle, useRef } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "./App"
import { SCHEDULE_DATE } from "./lib/schedule"
import { fallbackModels } from "./lib/settings"
import type { ActionTimelineProps, OpsGridHandle, OpsGridProps } from "./types/workspace"

// The grid is covered by its own tests; this one records what the shell asks of it.
vi.mock("./components/ops-grid/ops-grid", () => ({
  OpsGrid: ({
    ref,
    rows,
    pending,
    onRowsChange,
    onSelectionChange,
  }: OpsGridProps & { ref: React.Ref<OpsGridHandle> }) => {
    const latest = useRef(rows)
    latest.current = rows
    useImperativeHandle(ref, () => ({
      applyUpdate(update) {
        const next = latest.current.map((row) =>
          row.id === update.rowId
            ? { ...row, cells: { ...row.cells, [update.columnKey]: update.value } }
            : row
        )
        latest.current = next
        onRowsChange(next, update, "agent")
      },
      select: (cells) => onSelectionChange({ rowIds: [], cells }),
      clearSelection: () => onSelectionChange({ rowIds: [], cells: [] }),
      focusCell: (cell) => focused.push(cell.rowId),
    }))
    const edit = (rowId: string, columnKey: string, value: string) => {
      const next = latest.current.map((row) =>
        row.id === rowId ? { ...row, cells: { ...row.cells, [columnKey]: value } } : row
      )
      onRowsChange(next, { rowId, columnKey, value }, "user")
    }
    return (
      <>
        <pre data-testid="grid">{JSON.stringify(rows.map((row) => row.cells))}</pre>
        <output data-testid="pending">{JSON.stringify([...(pending?.keys() ?? [])].sort())}</output>
        <input aria-label="cell editor" />
        <button onClick={() => onSelectionChange({ rowIds: [], cells: targets })}>pick</button>
        <button onClick={() => edit("row-1", "category", "Mine")}>edit row 1</button>
      </>
    )
  },
}))

const focused: string[] = []

const targets = [
  { rowId: "row-1", columnKey: "category" },
  { rowId: "row-2", columnKey: "category" },
]

vi.mock("./components/action-timeline/action-timeline", () => ({
  ActionTimeline: ({ rows, pending, onChange, onSelectionChange }: ActionTimelineProps) => (
    <>
      <pre data-testid="timeline">
        {JSON.stringify(rows.map((row) => [row.scheduledDate ?? "", row.durationHours ?? ""]))}
      </pre>
      <output data-testid="timeline-pending">{pending?.size ?? 0}</output>
      <button onClick={() => onSelectionChange(["row-2"])}>select block 2</button>
      <button
        onClick={() => onChange([{ rowId: "row-2", columnKey: SCHEDULE_DATE, value: "2030-01-07" }])}
      >
        drag block 2
      </button>
    </>
  ),
}))

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
HTMLElement.prototype.showPopover = function () {}
HTMLElement.prototype.hidePopover = function () {}
Element.prototype.getAnimations = () => []
Element.prototype.scrollIntoView = function () {}
Element.prototype.checkVisibility = () => true
Element.prototype.getClientRects = () => [] as unknown as DOMRectList
document.head.append(
  Object.assign(document.createElement("style"), {
    textContent: "[popover] { display: block !important }",
  })
)

// The SDK keeps an empty alert of its own on the page for announcements.
const appAlert = () =>
  screen.queryAllByRole("alert").find((el) => !el.hasAttribute("data-ui-sdk-announcer"))

/** Stubs the agent endpoints; the model list asked for at start is left out of `request`'s calls. */
const stubEndpoints = (request: (url: string, init: RequestInit) => unknown) =>
  vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
    url === "/api/models" ? Promise.resolve(Response.json(fallbackModels)) : request(url, init)
  )

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const app = () =>
  render(
    <StrictMode>
      <App stepMs={0} mutationMs={0} />
    </StrictMode>
  )

const eventStream = (updates: object[]) =>
  new Response(
    updates.map((u) => `event: cell-update\ndata: ${JSON.stringify(u)}\n\n`).join("") +
      "event: done\ndata: {}\n\n",
    { headers: { "content-type": "text/event-stream" } }
  )

it("links to its source code from the sheet menu", async () => {
  const user = userEvent.setup()
  app()
  await user.click(button(/^Sheet: /))
  const link = screen.getByText("Source code (AGPL-3.0)").closest("a")
  expect(link?.getAttribute("href")).toMatch(/^https:\/\/github\.com\//)
})

it("runs an instruction from the palette on all empty cells", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      eventStream([
        { rowId: "row-1", columnKey: "category", value: "Escalate" },
        { rowId: "row-2", columnKey: "category", value: "Remind" },
      ])
    )
  )
  const user = userEvent.setup()
  app()
  await user.keyboard("{Control>}k{/Control}")
  await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("combobox"))
  await user.keyboard("triage these{Enter}")
  await waitFor(() => expect(screen.getByText(/^2 \/ \d+ cells filled$/)).toBeTruthy())
  expect(screen.getByText(/got no value$/)).toBeTruthy()
  expect(screen.getByTestId("grid").textContent).toContain("Escalate")
  expect(screen.getByTestId("grid").textContent).toContain("Remind")
})

it("imports a CSV dropped on the page and reports a wrong file type", async () => {
  app()
  const drop = async (file: File) => {
    const dataTransfer = { files: [file], types: ["Files"], items: [{ kind: "file", type: file.type }] }
    await act(async () => {
      fireEvent.dragEnter(document.body, { dataTransfer })
      fireEvent.dragOver(document.body, { dataTransfer })
      fireEvent.drop(document.body, { dataTransfer })
    })
  }
  await drop(new File(["x"], "photo.png", { type: "image/png" }))
  await waitFor(() => expect(appAlert()?.textContent).toContain("photo.png isn't a .csv file"))
  await drop(new File(["Name,Total\nAcme,5\n"], "new.csv", { type: "text/csv" }))
  await waitFor(() => expect(screen.getByTitle(/new/)).toBeTruthy())
  expect(screen.getByTestId("grid").textContent).toContain("Acme")
  expect(appAlert()).toBeUndefined()
  expect(screen.getAllByText("Loaded new.csv").length).toBeGreaterThan(0)
  await userEvent.click(button("Undo"))
  expect(screen.getByTitle("Overdue invoices")).toBeTruthy()
  expect(text("grid")).not.toContain("Acme")
})

const fillReply = [
  { rowId: "row-1", columnKey: "category", value: "Escalate" },
  { rowId: "row-2", columnKey: "category", value: "Remind" },
]
const stubFill = () => vi.stubGlobal("fetch", vi.fn(async () => eventStream(fillReply)))

const text = (id: string) => screen.getByTestId(id).textContent!
const prompt = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Instruction for the agent" })
const button = (name: string | RegExp) => screen.getByRole("button", { name })

/** Picks two cells, types an instruction and presses Enter; focus stays in the prompt. */
async function fill() {
  const user = userEvent.setup()
  app()
  await user.click(button("pick"))
  await user.type(prompt(), "triage{Enter}")
  await screen.findByText("2 / 2 cells filled")
  expect(text("pending")).toBe('["row-1:category","row-2:category"]')
  expect(screen.getByText("2 changes to review")).toBeTruthy()
  return user
}

it("approves changes, and can still undo them", async () => {
  stubFill()
  const user = await fill()
  await user.click(button("Approve all"))
  expect(text("pending")).toBe("[]")
  expect(screen.queryByText("2 changes to review")).toBeNull()
  expect(text("grid")).toContain("Escalate")
  await user.click(button(/^Undo last run/))
  expect(text("grid")).not.toContain("Escalate")
})

it("undoes a run with Cmd+Z from the unchanged prompt and announces it", async () => {
  stubFill()
  const user = await fill()
  expect(document.activeElement).toBe(prompt())
  await user.keyboard("{Meta>}z{/Meta}")
  expect(text("grid")).not.toContain("Escalate")
  expect(text("grid")).not.toContain("Remind")
  expect(text("pending")).toBe("[]")
  expect(screen.getAllByText("Undid 2 changes")).toHaveLength(2)
})

it("leaves native undo to edited prompts, the cell editor and Shift+Cmd+Z", async () => {
  stubFill()
  const user = await fill()
  await user.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}")
  await user.type(prompt(), "!")
  await user.keyboard("{Control>}z{/Control}")
  await user.click(screen.getByRole("textbox", { name: "cell editor" }))
  await user.keyboard("{Control>}z{/Control}")
  expect(text("grid")).toContain("Escalate")
  await user.click(button("pick"))
  await user.keyboard("{Control>}z{/Control}")
  expect(text("grid")).not.toContain("Escalate")
})

it("keeps a manual edit out of review and out of undo", async () => {
  stubFill()
  const user = await fill()
  await user.click(button("edit row 1"))
  expect(text("pending")).toBe('["row-2:category"]')
  await user.click(button(/^Undo last run/))
  expect(text("grid")).toContain("Mine")
  expect(text("grid")).not.toContain("Remind")
  expect(screen.getAllByText("Undid 1 change")).toHaveLength(2)
})

it("stops a running job before undoing what it wrote", async () => {
  let signal!: AbortSignal
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      signal = init.signal!
      const frame = `event: cell-update\ndata: ${JSON.stringify(fillReply[0])}\n\n`
      const body = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(frame)) })
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    })
  )
  const user = userEvent.setup()
  app()
  await user.click(button("pick"))
  await user.type(prompt(), "triage{Enter}")
  await screen.findByText("1 / 2 cells filled")
  await user.keyboard("{Control>}z{/Control}")
  expect(signal.aborted).toBe(true)
  expect(text("grid")).not.toContain("Escalate")
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull()
})

it("applies a timeline instruction, then clears review on a manual move", async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json([
      { rowId: "row-1", durationHours: 1 },
      { rowId: "row-2", scheduledDate: "2030-01-10", durationHours: 2 },
    ])
  )
  stubEndpoints(request)
  const user = userEvent.setup()
  app()
  await user.click(screen.getByRole("tab", { name: "Action Timeline" }))
  expect(screen.getByText(/^All \d+ blocks$/)).toBeTruthy()
  expect(prompt().placeholder).toBe("Push all overdue follow-ups from today to Thursday")
  await user.type(prompt(), "shorten{Enter}")
  await screen.findByText("3 / 3 changes applied")
  expect(request.mock.calls[0]![0]).toBe("/api/agent-timeline")
  expect(text("timeline")).toContain('["",1],["2030-01-10",2]')
  expect(text("timeline-pending")).toBe("3")

  await user.click(button("drag block 2"))
  expect(text("timeline-pending")).toBe("2")
  await user.click(button("select block 2"))
  expect(screen.getByText("1 block selected")).toBeTruthy()

  // The dragged date stays; the other two changes go back.
  await user.click(button(/^Undo last run/))
  expect(text("timeline")).toContain('["",""],["2030-01-07",""]')
})

it("asks the timeline agent from the palette on that tab, and keeps prompts per tab", async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json([]))
  stubEndpoints(request)
  const user = userEvent.setup()
  app()
  await user.click(button("pick"))
  await user.type(prompt(), "grid words")
  await user.click(screen.getByRole("tab", { name: "Action Timeline" }))
  expect(prompt().value).toBe("")
  await user.keyboard("{Control>}k{/Control}")
  await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("combobox"))
  await user.keyboard("zzz nothing{Enter}")
  await waitFor(() =>
    expect(screen.getAllByText("No blocks matched that instruction.").length).toBeGreaterThan(0)
  )
  expect(request.mock.calls[0]![0]).toBe("/api/agent-timeline")
  await user.click(screen.getByRole("tab", { name: "Smart Grid" }))
  expect(prompt().value).toBe("grid words")
})

const rowTotal = () => (JSON.parse(text("grid")) as unknown[]).length

const paste = (value: string, target: Element = document.body) => {
  let kept = true
  act(() => {
    kept = fireEvent.paste(target, { clipboardData: { getData: () => value } })
  })
  return !kept
}

const table = "Customer\tInvoice Amount\tDays Overdue\nAcme\t900\t40\nBolt\t12000\t50"

it("appends pasted rows, moves to the first one, and takes them back", async () => {
  const user = userEvent.setup()
  app()
  const before = rowTotal()
  focused.length = 0
  expect(paste(table)).toBe(true)
  expect(rowTotal()).toBe(before + 2)
  expect(screen.getAllByText("Pasted 2 rows from clipboard").length).toBeGreaterThan(0)
  await waitFor(() => expect(focused).toHaveLength(1))
  await user.click(button("Undo"))
  expect(rowTotal()).toBe(before)
  expect(text("grid")).not.toContain("Acme")
})

it("replaces the sheet with a pasted table, and puts the old one back", async () => {
  const user = userEvent.setup()
  app()
  const before = text("grid")
  expect(paste("Vendor\tOwner\nInitech\tSam")).toBe(true)
  expect(rowTotal()).toBe(1)
  expect(screen.getAllByText("Pasted 1 row from clipboard as a new table").length).toBeGreaterThan(0)
  await user.click(button("Undo"))
  expect(text("grid")).toBe(before)
})

it("leaves a paste alone in a text field, off the grid tab, and when it isn't a table", async () => {
  const user = userEvent.setup()
  app()
  const before = text("grid")
  expect(paste(table, screen.getByRole("textbox", { name: "cell editor" }))).toBe(false)
  expect(paste("just a sentence")).toBe(false)
  await user.click(screen.getByRole("tab", { name: "Action Timeline" }))
  expect(paste(table)).toBe(false)
  await user.click(screen.getByRole("tab", { name: "Smart Grid" }))
  expect(text("grid")).toBe(before)
})

it("loads a template from the sheet menu, keeps the tab, and undoes it with its flow", async () => {
  const user = userEvent.setup()
  app()
  await user.click(screen.getByRole("tab", { name: "Automation Canvas" }))
  await user.click(button(/^Sheet: /))
  await user.click(await screen.findByRole("menuitemradio", { name: /Customer Feedback Triage/ }))
  expect((await screen.findAllByText("Loaded Customer Feedback Triage")).length).toBeGreaterThan(0)
  expect(screen.getByTitle("Customer Feedback Triage")).toBeTruthy()
  expect(screen.getByRole("tab", { name: "Automation Canvas" }).getAttribute("aria-selected")).toBe("true")
  expect(screen.getAllByRole("option", { name: /Skip Free Plan/ })).not.toHaveLength(0)
  await user.click(button("Undo"))
  expect(screen.getByTitle("Overdue invoices")).toBeTruthy()
  expect(screen.queryAllByRole("option", { name: /Skip Free Plan/ })).toHaveLength(0)
})

it("exports and uploads through the sheet menu", async () => {
  const createObjectURL = vi.fn(() => "blob:sheet")
  Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true })
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true })
  const clicked = vi.spyOn(HTMLInputElement.prototype, "click")
  const user = userEvent.setup()
  app()
  await user.click(button(/^Sheet: /))
  await user.click(await screen.findByRole("menuitem", { name: /Export CSV/ }))
  expect(createObjectURL).toHaveBeenCalledTimes(1)
  await user.click(button(/^Sheet: /))
  await user.click(await screen.findByRole("menuitem", { name: /Upload CSV/ }))
  expect(clicked.mock.contexts.some((el) => (el as HTMLInputElement).type === "file")).toBe(true)
  clicked.mockRestore()
})

it("keeps the agent bar on every tab, and shows the strip only when it has something to say", async () => {
  stubFill()
  const user = await fill()
  for (const tab of ["Smart Grid", "Action Timeline", "Automation Canvas"]) {
    await user.click(screen.getByRole("tab", { name: tab }))
    expect(screen.getByRole("region", { name: "Agent" })).toBeTruthy()
  }
  await user.click(screen.getByRole("tab", { name: "Smart Grid" }))
  await user.click(button("Approve all"))
  // Nothing waits for review now, but the run can still be undone, so the strip stays.
  expect(screen.queryByRole("button", { name: "Approve all" })).toBeNull()
  expect(button(/^Undo last run/)).toBeTruthy()
  await user.click(button(/^Undo last run/))
  expect(screen.queryByRole("button", { name: /^Undo last run/ })).toBeNull()
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull()
  expect(screen.getByRole("region", { name: "Agent" })).toBeTruthy()
})

/** Answers a fill by giving every target a value, and a workflow prompt with one new step. */
const stubAgents = () => {
  const request = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    if (url === "/api/agent-workflow")
      return Response.json([
        {
          action: "add_node",
          before: "action-4",
          node: { id: "f", kind: "filter", label: "Over $10,000" },
        },
        { action: "remove_node", nodeId: "missing" },
      ])
    return eventStream(
      body.targetRowIds.flatMap((rowId: string) =>
        body.targetColumnKeys.map((columnKey: string) => ({ rowId, columnKey, value: "Chase" }))
      )
    )
  })
  stubEndpoints(request)
  return request
}

const ran = () => screen.findByText("4 / 4 steps run")

it("wires the canvas from a prompt, as one undo step", async () => {
  const request = stubAgents()
  const user = userEvent.setup()
  app()
  await user.click(screen.getByRole("tab", { name: "Automation Canvas" }))
  expect(prompt().placeholder).toBe("Add a filter for amounts over $10,000 before the Slack alert")
  expect(screen.getByText("4 steps")).toBeTruthy()
  await user.type(prompt(), "add a filter{Enter}")
  await screen.findByText("1 / 1 changes applied")
  expect(request.mock.calls[0]![0]).toBe("/api/agent-workflow")
  expect(screen.getByText("5 steps")).toBeTruthy()
  await user.keyboard("{Meta>}z{/Meta}")
  expect(screen.getByText("4 steps")).toBeTruthy()
  expect(screen.getAllByText("Undid canvas change").length).toBeGreaterThan(0)
})

it("runs the flow and takes the whole run back with Cmd+Z", async () => {
  stubAgents()
  const user = userEvent.setup()
  app()
  await user.click(screen.getByRole("tab", { name: "Automation Canvas" }))
  await user.click(button("Run Flow"))
  await ran()
  expect(text("grid")).toContain("Chase")
  await user.keyboard("{Meta>}z{/Meta}")
  expect(text("grid")).not.toContain("Chase")
  expect(screen.queryByText("4 / 4 steps run")).toBeNull()
})

it("undoes whichever of a canvas change and a run came last", async () => {
  stubAgents()
  const user = userEvent.setup()
  app()
  await user.click(screen.getByRole("tab", { name: "Automation Canvas" }))
  await user.click(button("Run Flow"))
  await ran()
  await user.type(prompt(), "add a filter{Enter}")
  await screen.findByText("5 steps")
  await user.keyboard("{Meta>}z{/Meta}")
  expect(screen.getByText("4 steps")).toBeTruthy()
  expect(text("grid")).toContain("Chase")
  await user.keyboard("{Meta>}z{/Meta}")
  expect(text("grid")).not.toContain("Chase")
})

it("holds prompts and pasting while a flow runs, and can stop it from the grid", async () => {
  let signal!: AbortSignal
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal!
      return new Promise<Response>(() => {})
    })
  )
  const user = userEvent.setup()
  app()
  await user.click(screen.getByRole("tab", { name: "Automation Canvas" }))
  await user.click(button("Run Flow"))
  await waitFor(() => expect(signal).toBeTruthy())
  await user.type(prompt(), "more")
  // The canvas has the flow's controls, so the bar must not repeat them.
  expect(button("Run").hasAttribute("disabled")).toBe(true)
  expect(screen.getAllByRole("button", { name: "Stop" })).toHaveLength(1)
  await user.click(screen.getByRole("tab", { name: "Smart Grid" }))
  expect(screen.getByText("Flow running, 2 / 4 steps")).toBeTruthy()
  expect(screen.getAllByRole("button", { name: "Stop" })).toHaveLength(1)
  const before = rowTotal()
  expect(paste(table)).toBe(true)
  expect(rowTotal()).toBe(before)
  expect(screen.getAllByText("Stop the agent before pasting.").length).toBeGreaterThan(0)
  await user.click(button("Stop"))
  expect(signal.aborted).toBe(true)
  expect(screen.queryByText(/^Flow running/)).toBeNull()
})
