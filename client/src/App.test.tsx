import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StrictMode, useImperativeHandle, useRef } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "./App"
import { SCHEDULE_DATE } from "./lib/schedule"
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
      focusCell: () => {},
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

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const app = () =>
  render(
    <StrictMode>
      <App />
    </StrictMode>
  )

const eventStream = (updates: object[]) =>
  new Response(
    updates.map((u) => `event: cell-update\ndata: ${JSON.stringify(u)}\n\n`).join("") +
      "event: done\ndata: {}\n\n",
    { headers: { "content-type": "text/event-stream" } }
  )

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
  expect((await screen.findByRole("alert")).textContent).toContain("photo.png isn't a .csv file")
  await drop(new File(["Name,Total\nAcme,5\n"], "new.csv", { type: "text/csv" }))
  await waitFor(() => expect(screen.getByTitle(/new/)).toBeTruthy())
  expect(screen.getByTestId("grid").textContent).toContain("Acme")
  expect(screen.queryByRole("alert")).toBeNull()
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
  vi.stubGlobal("fetch", request)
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
  vi.stubGlobal("fetch", request)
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
