import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StrictMode, useImperativeHandle, useRef } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { App, type AppProps } from "./App"
import { fallbackModels } from "./lib/settings"
import { templates } from "./lib/templates"
import type { ActionTimelineProps, OpsGridHandle, OpsGridProps } from "./types/workspace"

const targets = [
  { rowId: "row-1", columnKey: "category" },
  { rowId: "row-2", columnKey: "category" },
]

// Shows the rows, review marks and preview the shell passes in.
const gridLog = vi.hoisted(() => ({
  focused: [] as { rowId: string; columnKey: string }[],
  selected: [] as { rowId: string; columnKey: string }[][],
}))

vi.mock("./components/ops-grid/ops-grid", () => ({
  OpsGrid: ({
    ref,
    rows,
    pending,
    preview,
    onRowsChange,
    onSelectionChange,
  }: OpsGridProps & { ref: React.Ref<OpsGridHandle> }) => {
    const latest = useRef(rows)
    latest.current = rows
    const change = (rowId: string, columnKey: string, value: string, source: "user" | "agent") => {
      latest.current = latest.current.map((row) =>
        row.id === rowId ? { ...row, cells: { ...row.cells, [columnKey]: value } } : row
      )
      onRowsChange(latest.current, { rowId, columnKey, value }, source)
    }
    useImperativeHandle(ref, () => ({
      applyUpdate: (u) => change(u.rowId, u.columnKey, u.value, "agent"),
      select: (cells) => {
        gridLog.selected.push(cells)
        onSelectionChange({ rowIds: [], cells })
      },
      clearSelection: () => onSelectionChange({ rowIds: [], cells: [] }),
      focusCell: (cell) => {
        gridLog.focused.push(cell)
      },
    }))
    return (
      <>
        <pre data-testid="grid">{JSON.stringify(rows.map((row) => row.cells))}</pre>
        <output data-testid="pending">{JSON.stringify([...(pending?.keys() ?? [])].sort())}</output>
        <output data-testid="preview">{JSON.stringify([...(preview?.keys() ?? [])].sort())}</output>
        <button onClick={() => onSelectionChange({ rowIds: [], cells: targets })}>pick</button>
        <button onClick={() => change("row-1", "category", "Mine", "user")}>edit row 1</button>
      </>
    )
  },
}))

vi.mock("./components/action-timeline/action-timeline", () => ({
  ActionTimeline: ({ rows, preview, selection }: ActionTimelineProps) => (
    <>
      <pre data-testid="timeline">{JSON.stringify(rows.map((row) => row.durationHours ?? ""))}</pre>
      <output data-testid="timeline-selection">{JSON.stringify(selection)}</output>
      <output data-testid="timeline-preview">{preview?.size ?? 0}</output>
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

beforeEach(() => {
  localStorage.clear()
  gridLog.focused = []
  gridLog.selected = []
})
afterEach(() => {
  cleanup()
  window.innerWidth = 1024
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

type Body = Record<string, any>
type Handler = (body: Body, call: number) => Response | Promise<Response>

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
const stream = (text: string) =>
  new Response(text, { headers: { "content-type": "text/event-stream" } })
const cell = (rowId: string, columnKey: string, value: string) =>
  frame("cell-update", { rowId, columnKey, value })

/** Gives every target "Chase". */
const fillAll: Handler = (body) =>
  stream(
    body.targetRowIds
      .flatMap((id: string) => body.targetColumnKeys.map((key: string) => cell(id, key, "Chase")))
      .join("") + frame("done", {})
  )
const failure = (status: number, error = "Server exploded", headers?: HeadersInit) => () =>
  Response.json({ error }, { status, headers })

function stub(handlers: Record<string, Handler> = {}) {
  const calls: { path: string; url: string; body: Body }[] = []
  const all: Record<string, Handler> = {
    "/api/models": () => Response.json(fallbackModels),
    "/api/agent-fill": fillAll,
    ...handlers,
  }
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = url.slice(url.indexOf("/api/"))
    const body = init.body ? JSON.parse(init.body as string) : {}
    const call = calls.filter((item) => item.path === path).length
    calls.push({ path, url, body })
    return all[path]!(body, call)
  })
  return { of: (path: string) => calls.filter((item) => item.path === path) }
}

function app(props: AppProps = {}) {
  const user = userEvent.setup()
  render(
    <StrictMode>
      <App stepMs={0} mutationMs={0} settingMs={0} {...props} />
    </StrictMode>
  )
  return user
}

const text = (id: string) => screen.getByTestId(id).textContent!
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const query = (name: string | RegExp) => screen.queryByRole("button", { name })
const prompt = () =>
  screen.getByRole("textbox", { name: "Instruction for the agent" }) as HTMLInputElement
const found = async (value: string | RegExp) => (await screen.findAllByText(value))[0]!
const stored = (settings: object) =>
  localStorage.setItem("opscanvas.settings", JSON.stringify(settings))

async function send(user: ReturnType<typeof userEvent.setup>, words = "triage") {
  await user.click(button("pick"))
  await user.clear(prompt())
  await user.type(prompt(), `${words}{Enter}`)
}


const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(button("Chat"))
  await waitFor(() => expect(button("Chat").getAttribute("aria-expanded")).toBe("true"))
}
const log = () => screen.getByRole("log", { name: "Chat log" })
/** The settings panel's Close, which the chat's own Close shares a name with. */
const settingsClose = () =>
  within(document.querySelector(".settings-panel") as HTMLElement).getByRole("button", { name: "Close" })
const inLog = (value: string | RegExp) => within(log()).findAllByText(value)
const timelineTab = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(screen.getByRole("tab", { name }))

describe("open and closed", () => {
  it("starts closed, opens beside the sheet with the prompt focused, and remembers it", async () => {
    const user = app()
    expect(button("Chat").getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByLabelText("Chat")).toBeNull()
    expect(screen.getAllByRole("textbox", { name: "Instruction for the agent" })).toHaveLength(1)
    await open(user)
    await waitFor(() => expect(document.activeElement).toBe(prompt()))
    expect(prompt().tagName).toBe("TEXTAREA")
    expect(screen.getAllByRole("textbox", { name: "Instruction for the agent" })).toHaveLength(1)
    expect(localStorage.getItem("opscanvas.chat")).toBe("open")
  })

  it("closes from its Close button and returns focus to the header button", async () => {
    const user = app()
    await open(user)
    await user.click(button("Close"))
    expect(button("Chat").getAttribute("aria-expanded")).toBe("false")
    expect(document.activeElement).toBe(button("Chat"))
    expect(localStorage.getItem("opscanvas.chat")).toBe("closed")
    expect(screen.getAllByRole("textbox", { name: "Instruction for the agent" })).toHaveLength(1)
  })

  it("closes on Escape from the prompt", async () => {
    const user = app()
    await open(user)
    await user.click(prompt())
    await user.keyboard("{Escape}")
    expect(button("Chat").getAttribute("aria-expanded")).toBe("false")
    expect(document.activeElement).toBe(button("Chat"))
  })

  it("toggles from the palette as Open chat and Close chat", async () => {
    const user = app()
    await user.click(button("Commands"))
    await user.keyboard("Open chat{Enter}")
    await waitFor(() => expect(button("Chat").getAttribute("aria-expanded")).toBe("true"))
    // The prompt takes the focus a frame later; opening the palette before that would lose the typing to it.
    await waitFor(() => expect(document.activeElement?.tagName).toBe("TEXTAREA"))
    await user.click(button("Commands"))
    await user.keyboard("Close chat{Enter}")
    await waitFor(() => expect(button("Chat").getAttribute("aria-expanded")).toBe("false"))
  })

  it("opens when it was left open, and still works when storage is blocked", async () => {
    localStorage.setItem("opscanvas.chat", "open")
    const user = app()
    expect(button("Chat").getAttribute("aria-expanded")).toBe("true")
    expect(screen.getAllByRole("textbox", { name: "Instruction for the agent" })).toHaveLength(1)
    await user.click(button("Close"))
    expect(localStorage.getItem("opscanvas.chat")).toBe("closed")
  })

  it("is closed when storage throws, and can still be opened", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    const user = app()
    expect(button("Chat").getAttribute("aria-expanded")).toBe("false")
    await open(user)
    await user.click(button("Close"))
    expect(button("Chat").getAttribute("aria-expanded")).toBe("false")
    getItem.mockRestore()
    setItem.mockRestore()
  })
})

describe("layout", () => {
  it("keeps the settings panel over the chat and does not pad the sheet beside it", async () => {
    stub()
    const user = app()
    await user.click(button(/^Model: /))
    expect(screen.getByText("Agent settings")).toBeTruthy()
    expect(document.querySelector("main")!.className).toContain("min-[1100px]:pr-[360px]")
    await user.click(settingsClose())
    await open(user)
    await user.click(button(/^Model: /))
    expect(screen.getByText("Agent settings")).toBeTruthy()
    expect(document.querySelector("main")!.className).not.toContain("min-[1100px]:pr-[360px]")
    // Closing the panel returns to the chat.
    await user.click(settingsClose())
    expect(prompt().tagName).toBe("TEXTAREA")
    expect(button("Chat").getAttribute("aria-expanded")).toBe("true")
  })
})

describe("prompt in the chat", () => {
  it("stacks the strip, a three-row prompt, the chips and Send, in that order", async () => {
    stub()
    const user = app()
    await open(user)
    await send(user)
    const note = await inLog("Filled 2 cells in 2 rows.")
    const field = prompt()
    expect(field.getAttribute("rows")).toBe("3")
    expect(note[0]!.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(button(/^Model: /)).toBeTruthy()
    expect(button("Auto-approve low-risk changes")).toBeTruthy()
    expect(button("Dry run")).toBeTruthy()
    expect(button("Send")).toBeTruthy()
    expect(query("Run")).toBeNull()
  })

  it("sends on Enter, takes a new line on Shift+Enter, and leaves IME composition alone", async () => {
    const request = stub()
    const user = app()
    await open(user)
    await user.click(button("pick"))
    await user.type(prompt(), "first")
    await user.keyboard("{Shift>}{Enter}{/Shift}")
    await user.type(prompt(), "second")
    expect(prompt().value).toBe("first\nsecond")
    expect(request.of("/api/agent-fill")).toHaveLength(0)
    fireEvent.keyDown(prompt(), { key: "Enter", isComposing: true })
    expect(request.of("/api/agent-fill")).toHaveLength(0)
    await user.keyboard("{Enter}")
    await waitFor(() => expect(request.of("/api/agent-fill")).toHaveLength(1))
    expect(prompt().value).toBe("first\nsecond")
  })

  it("keeps each tab's text when the chat closes and opens", async () => {
    const user = app()
    await user.type(prompt(), "draft words")
    await open(user)
    expect(prompt().value).toBe("draft words")
    await user.click(button("Close"))
    expect(prompt().value).toBe("draft words")
  })

  it("takes back a sent run with Cmd+Z from the chat prompt", async () => {
    stub()
    const user = app()
    await open(user)
    await send(user)
    await inLog("Filled 2 cells in 2 rows.")
    await user.keyboard("{Control>}z{/Control}")
    await waitFor(() => expect(text("grid")).not.toContain("Chase"))
  })
})

describe("recording", () => {
  it("logs a request with its prompt and result, and Show links to its column", async () => {
    stub()
    const user = app()
    await open(user)
    await send(user)
    await inLog("triage")
    await inLog("Filled 2 cells in 2 rows.")
    expect(button("Show Category")).toBeTruthy()
  })

  it("shows a dry run as a preview that Apply turns into Applied, and undo marks Undone", async () => {
    stub()
    const user = app()
    await open(user)
    await user.click(button("Dry run"))
    await send(user)
    await inLog("Previewed 2 cells in 2 rows.")
    await inLog("Preview, not applied")
    await user.click(button("Apply"))
    await inLog("Applied")
    expect(query("Preview, not applied")).toBeNull()
    await user.click(button(/^Undo last run/))
    await inLog("Undone")
  })

  it("discards a dry run as Discarded", async () => {
    stub()
    const user = app()
    await open(user)
    await user.click(button("Dry run"))
    await send(user)
    await inLog("Preview, not applied")
    await user.click(button("Discard"))
    await inLog("Discarded")
  })

  it("waits for review, then Approve all marks it Approved", async () => {
    stub()
    const user = app()
    await open(user)
    await send(user)
    await inLog("Waiting for review")
    await user.click(button("Approve all"))
    await inLog("Approved")
    expect(query("Waiting for review")).toBeNull()
  })

  it("marks an auto-approved run Approved with nothing waiting", async () => {
    stored({ autoApprove: true })
    stub()
    const user = app()
    await open(user)
    await send(user)
    await inLog("Approved")
    expect(query("Waiting for review")).toBeNull()
  })

  it("ends a stopped run as stopped and leaves nothing working", async () => {
    stub({ "/api/agent-fill": () => new Promise<Response>(() => {}) })
    const user = app()
    await open(user)
    await send(user)
    await inLog("Working…")
    await user.click(button("Stop"))
    await inLog("Stopped before anything changed.")
    expect(query("Working…")).toBeNull()
  })

  it("keeps a failed run under one entry, and Retry updates that entry", async () => {
    stub({ "/api/agent-fill": (body, call) => (call ? fillAll(body, call) : failure(500, "Server exploded")()) })
    const user = app()
    await open(user)
    await send(user)
    // The strip and the toast each offer Retry; either sends the same run again.
    await user.click((await screen.findAllByRole("button", { name: "Retry" }))[0]!)
    await inLog("Filled 2 cells in 2 rows.")
    expect(within(log()).getAllByText("triage")).toHaveLength(1)
  })

  it("keeps one entry when a settings command is retried", async () => {
    stub({
      "/api/agent-settings": (_body, call) => (call ? Response.json({ autoApprove: true }) : failure(500, "Server exploded")()),
    })
    const user = app()
    await open(user)
    await user.type(prompt(), "turn on auto-approve{Enter}")
    await user.click((await screen.findAllByRole("button", { name: "Retry" }))[0]!)
    await inLog("auto-approve: on")
    expect(within(log()).getAllByText("turn on auto-approve")).toHaveLength(1)
  })

  it("logs a settings command with what it changed, and does not open the panel", async () => {
    stub({ "/api/agent-settings": () => Response.json({ autoApprove: true }) })
    const user = app()
    await open(user)
    await user.type(prompt(), "turn on auto-approve{Enter}")
    await inLog("turn on auto-approve")
    await inLog("auto-approve: on")
    expect(screen.queryByText("Agent settings")).toBeNull()
    expect(button("Auto-approve low-risk changes").hasAttribute("data-changed")).toBe(true)
  })

  it("opens the settings panel for a settings command when the chat is closed", async () => {
    stub({ "/api/agent-settings": () => Response.json({ autoApprove: true }) })
    const user = app()
    await user.keyboard("{Control>}k{/Control}")
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("combobox"))
    await user.keyboard("turn on auto-approve{Enter}")
    await found("Agent settings")
  })

  it("logs a flow as Run flow and ends it with its result", async () => {
    stub()
    const user = app()
    await open(user)
    await timelineTab(user, "Automation Canvas")
    await user.click(button("Run Flow"))
    await inLog("Run flow")
    await inLog(/^Ran \d+ steps?\./)
    expect(query("Working…")).toBeNull()
  })

  it("logs a timeline request under its prompt", async () => {
    stub({ "/api/agent-timeline": () => Response.json([]) })
    const user = app()
    await open(user)
    await timelineTab(user, "Action Timeline")
    await user.type(prompt(), "push overdue{Enter}")
    await inLog("push overdue")
    await waitFor(() => expect(query("Working…")).toBeNull())
  })

  it("logs a canvas change with a Show link to its step, and Cmd+Z marks it Undone", async () => {
    stub({
      "/api/agent-workflow": () =>
        Response.json([{ action: "add_node", before: "action-4", node: { id: "f", kind: "filter", label: "Over $10,000" } }]),
    })
    const user = app()
    await open(user)
    await timelineTab(user, "Automation Canvas")
    await user.type(prompt(), "add a filter{Enter}")
    await inLog("add a filter")
    await waitFor(() => expect(button("Show Automation Canvas")).toBeTruthy())
    await user.keyboard("{Control>}z{/Control}")
    await inLog("Undone")
  })
})

describe("replacing the sheet and New chat", () => {
  it("starts an empty chat with a new sheet, and Undo of that brings the old chat back", async () => {
    stub()
    const user = app()
    await open(user)
    await send(user)
    await inLog("triage")
    await user.keyboard("{Control>}k{/Control}")
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("combobox"))
    await user.keyboard(`Load template: ${templates[0]!.name}{Enter}`)
    await waitFor(() => expect(within(log()).queryByText("triage")).toBeNull())
    await user.click(await screen.findByRole("button", { name: "Undo" }))
    await inLog("triage")
  })

  it("New chat clears the log but keeps the sheet, its changes and Undo", async () => {
    stub()
    const user = app()
    await open(user)
    await send(user)
    await inLog("Filled 2 cells in 2 rows.")
    await user.click(button("New chat"))
    expect(within(log()).queryByText("triage")).toBeNull()
    expect(text("grid")).toContain("Chase")
    expect(text("pending")).not.toBe("[]")
    expect(button(/^Undo last run/)).toBeTruthy()
  })
})

describe("Show", () => {
  it("selects the cells in the grid and focuses the first, and stays open on a wide window", async () => {
    window.innerWidth = 1200
    stub()
    const user = app()
    await open(user)
    await send(user)
    await inLog("Filled 2 cells in 2 rows.")
    await user.click(button("Show Category"))
    await waitFor(() => expect(gridLog.focused).not.toHaveLength(0))
    const selected = gridLog.selected.at(-1)!
    expect(selected).toHaveLength(2)
    expect(gridLog.focused[0]).toEqual(selected[0])
    expect(button("Chat").getAttribute("aria-expanded")).toBe("true")
  })

  it("closes the chat below 1100px and leaves focus on the sheet, not the page", async () => {
    stub()
    const user = app()
    await open(user)
    await send(user)
    await inLog("Filled 2 cells in 2 rows.")
    await user.click(button("Show Category"))
    await waitFor(() => expect(button("Chat").getAttribute("aria-expanded")).toBe("false"))
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
  })

  it("switches to the canvas for a step", async () => {
    window.innerWidth = 1200
    stub({
      "/api/agent-workflow": () =>
        Response.json([{ action: "add_node", before: "action-4", node: { id: "f", kind: "filter", label: "Over $10,000" } }]),
    })
    const user = app()
    await open(user)
    await timelineTab(user, "Automation Canvas")
    await user.type(prompt(), "add a filter{Enter}")
    await waitFor(() => expect(button("Show Automation Canvas")).toBeTruthy())
    await timelineTab(user, "Smart Grid")
    await user.click(button("Show Automation Canvas"))
    expect(screen.getByRole("tab", { name: "Automation Canvas" }).getAttribute("aria-selected")).toBe("true")
  })
})
