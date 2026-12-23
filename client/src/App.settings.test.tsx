import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StrictMode, useImperativeHandle, useRef } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { App, type AppProps } from "./App"
import { fallbackModels } from "./lib/settings"
import type { ActionTimelineProps, OpsGridHandle, OpsGridProps } from "./types/workspace"

const targets = [
  { rowId: "row-1", columnKey: "category" },
  { rowId: "row-2", columnKey: "category" },
]

// Shows the rows, review marks and preview the shell passes in.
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
      select: (cells) => onSelectionChange({ rowIds: [], cells }),
      clearSelection: () => onSelectionChange({ rowIds: [], cells: [] }),
      focusCell: () => {},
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
  ActionTimeline: ({ rows, preview }: ActionTimelineProps) => (
    <>
      <pre data-testid="timeline">{JSON.stringify(rows.map((row) => row.durationHours ?? ""))}</pre>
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

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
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
const appAlerts = () =>
  screen.queryAllByRole("alert").filter((el) => !el.hasAttribute("data-ui-sdk-announcer"))

async function send(user: ReturnType<typeof userEvent.setup>, words = "triage") {
  await user.click(button("pick"))
  await user.clear(prompt())
  await user.type(prompt(), `${words}{Enter}`)
}

describe("settings", () => {
  it("sends the model and batch size with each kind of run", async () => {
    stored({ model: "claude-haiku-5-5", batchSize: 10 })
    const request = stub({
      "/api/agent-timeline": () => Response.json([]),
      "/api/agent-workflow": () => Response.json([]),
    })
    const user = app()
    const options = { model: "claude-haiku-5-5", batchSize: 10 }
    await send(user)
    await found("2 / 2 cells filled")
    expect(request.of("/api/agent-fill")[0]!.body).toMatchObject(options)
    for (const [tab, path] of [
      ["Action Timeline", "/api/agent-timeline"],
      ["Automation Canvas", "/api/agent-workflow"],
    ] as const) {
      await user.click(screen.getByRole("tab", { name: tab }))
      await user.type(prompt(), "go{Enter}")
      await waitFor(() => expect(request.of(path)).toHaveLength(1))
      expect(request.of(path)[0]!.body).toMatchObject(options)
    }
    await user.click(button("Run Flow"))
    await waitFor(() => expect(request.of("/api/agent-fill")).toHaveLength(2))
    expect(request.of("/api/agent-fill")[1]!.body).toMatchObject(options)
  })

  it("applies a typed command one field at a time, keeps focus, and leaves undo alone", async () => {
    const request = stub({
      "/api/agent-settings": () =>
        Response.json({ model: "claude-haiku-5-5", batchSize: 20, dryRun: true }),
    })
    const user = app()
    await send(user)
    await found("2 / 2 cells filled")
    await user.clear(prompt())
    await user.type(prompt(), "switch to claude and set batch size to 20{Enter}")
    await found("Model: Claude Haiku 5.5, batch size: 20, dry run: on")
    expect(request.of("/api/agent-settings")[0]!.body.settings).toMatchObject({ dryRun: false })
    expect(screen.getByText("Agent settings")).toBeTruthy()
    expect(screen.getByText("3 / 3 settings changed")).toBeTruthy()
    expect(document.activeElement).toBe(prompt())
    expect(JSON.parse(localStorage.getItem("opscanvas.settings")!)).toMatchObject({
      model: "claude-haiku-5-5",
      batchSize: 20,
      dryRun: true,
    })
    await user.keyboard("{Control>}z{/Control}")
    expect(text("grid")).toContain("Chase")
  })

  it("takes a settings command from the palette and from a bar with nothing to fill", async () => {
    const request = stub({ "/api/agent-settings": () => Response.json({ autoApprove: true }) })
    const user = app()
    await user.keyboard("{Control>}k{/Control}")
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("combobox"))
    await user.keyboard("turn on auto-approve{Enter}")
    await found("auto-approve: on")
    // The bar now shows with no cells selected, and its chip lights up for the change.
    expect(screen.getByText("Select cells to fill")).toBeTruthy()
    expect(button("Auto-approve low-risk changes").getAttribute("aria-pressed")).toBe("true")
    expect(button("Auto-approve low-risk changes").hasAttribute("data-changed")).toBe(true)
    await user.type(prompt(), "triage")
    expect(button("Run").hasAttribute("disabled")).toBe(true)
    await user.clear(prompt())
    await user.type(prompt(), "disable dry run{Enter}")
    await waitFor(() => expect(request.of("/api/agent-settings")).toHaveLength(2))
    expect(request.of("/api/agent-fill")).toHaveLength(0)
  })

  it("keeps the saved model when the list can't be fetched, and asks again with the panel", async () => {
    stored({ model: "gpt-9-local" })
    const request = stub({
      "/api/models": (_body, call) =>
        call < 2 ? new Response("", { status: 502 }) : Response.json(fallbackModels),
    })
    const user = app()
    // StrictMode asks twice.
    await waitFor(() => expect(request.of("/api/models")).toHaveLength(2))
    await user.click(button(/^Model: /))
    await waitFor(() => expect(request.of("/api/models")).toHaveLength(3))
    expect(JSON.parse(localStorage.getItem("opscanvas.settings")!).model).toBe("gpt-9-local")
  })
})

describe("auto-approve", () => {
  it("keeps low-risk fills out of review and still undoes the whole run", async () => {
    stored({ autoApprove: true })
    stub()
    const user = app()
    await send(user)
    await found(/2 approved automatically/)
    expect(text("pending")).toBe("[]")
    await user.click(button(/^Undo last run/))
    expect(text("grid")).not.toContain("Chase")
  })

  it("leaves an overwrite for review", async () => {
    stored({ autoApprove: true })
    stub({
      "/api/agent-fill": (_body, call) =>
        stream(
          cell("row-1", "category", call ? "Second" : "First") +
            (call ? "" : cell("row-2", "category", "First")) +
            frame("done", {})
        ),
    })
    const user = app()
    await send(user)
    await found(/2 approved automatically/)
    await send(user, "again")
    await waitFor(() => expect(text("pending")).toBe('["row-1:category"]'))
    expect(screen.queryByText(/approved automatically/)).toBeNull()
  })
})

describe("dry run", () => {
  beforeEach(() => stored({ dryRun: true }))

  async function previewed() {
    const user = app()
    await send(user)
    await found("2 previewed changes")
    return user
  }

  it("previews without touching history, and applies as one run", async () => {
    stub()
    const user = await previewed()
    expect(text("preview")).toBe('["row-1:category","row-2:category"]')
    expect(text("pending")).toBe("[]")
    expect(button("Dry run").getAttribute("aria-pressed")).toBe("true")
    expect(button("Dry run").textContent).toBe("Dry run on")
    expect(screen.getByText("2 / 2 cells previewed")).toBeTruthy()
    expect(query(/^Undo last run/)).toBeNull()
    await user.click(button("Apply"))
    expect(text("preview")).toBe("[]")
    expect(text("pending")).toBe('["row-1:category","row-2:category"]')
    await user.click(button(/^Undo last run/))
    expect(text("grid")).not.toContain("Chase")
  })

  it("is discarded by the button and by Cmd+Z", async () => {
    stub()
    const user = await previewed()
    await user.click(button(/^Discard/))
    expect(text("grid")).not.toContain("Chase")
    await send(user)
    await found("2 previewed changes")
    await user.keyboard("{Control>}z{/Control}")
    expect(text("preview")).toBe("[]")
    expect(screen.getAllByText("Discarded the preview").length).toBeGreaterThan(0)
  })

  it("drops a cell the user edits, and is dropped with its sheet", async () => {
    stub()
    const user = await previewed()
    await user.click(button("edit row 1"))
    expect(text("preview")).toBe('["row-2:category"]')
    expect(text("grid")).toContain("Mine")
    await user.keyboard("{Control>}k{/Control}")
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("combobox"))
    await user.keyboard("Load template: Customer{Enter}")
    await waitFor(() => expect(text("preview")).toBe("[]"))
    expect(query("Apply")).toBeNull()
  })

  it("previews the timeline", async () => {
    stub({ "/api/agent-timeline": () => Response.json([{ rowId: "row-1", durationHours: 1 }]) })
    const user = app()
    await user.click(screen.getByRole("tab", { name: "Action Timeline" }))
    await user.type(prompt(), "shorten{Enter}")
    await found("1 previewed change")
    expect(text("timeline")).toMatch(/^\[1,/)
    expect(text("timeline-preview")).toBe("1")
  })

  it("previews a flow and downloads nothing", async () => {
    stub()
    const create = vi.fn(() => "blob:x")
    URL.createObjectURL = create
    const user = app()
    await user.click(screen.getByRole("tab", { name: "Automation Canvas" }))
    await user.click(button("Run Flow"))
    await found("4 / 4 steps run")
    expect(create).not.toHaveBeenCalled()
    expect(query("Apply")).toBeTruthy()
    expect(text("pending")).toBe("[]")
    expect(query(/^Undo last run/)).toBeNull()
  })
})

describe("errors and retry", () => {
  const toastRetry = () => screen.getAllByRole("button", { name: "Retry" })

  it("offers a retry for unwritten cells under the same run", async () => {
    const request = stub({
      "/api/agent-fill": (body, call) =>
        call
          ? fillAll(body, call)
          : stream(cell("row-1", "category", "First") + frame("error", { error: "Model timed out" })),
    })
    const user = app()
    await send(user)
    await found("Model timed out")
    // One in the toast, one in the bar, and no alert to announce it again.
    await waitFor(() => expect(toastRetry()).toHaveLength(2))
    expect(appAlerts()).toHaveLength(0)
    await user.click(toastRetry()[0]!)
    await found("1 / 1 cells filled")
    expect(request.of("/api/agent-fill")[1]!.body.targetRowIds).toEqual(["row-2"])
    expect(query("Retry")).toBeNull()
    await user.click(button(/^Undo last run/))
    expect(text("grid")).not.toContain("First")
    expect(text("grid")).not.toContain("Chase")
  })

  it("leaves out cells the user edited since", async () => {
    const request = stub({ "/api/agent-fill": (body, call) => (call ? fillAll(body, call) : failure(500)()) })
    const user = app()
    await send(user)
    await found("Server exploded")
    await user.click(button("edit row 1"))
    await user.click(toastRetry().at(-1)!)
    await found("1 / 1 cells filled")
    expect(request.of("/api/agent-fill")[1]!.body.targetRowIds).toEqual(["row-2"])
  })

  it("keeps the dry run mode of the failed run", async () => {
    stored({ dryRun: true })
    stub({ "/api/agent-fill": (body, call) => (call ? fillAll(body, call) : failure(503)()) })
    const user = app()
    await send(user)
    await found("Server exploded")
    await user.click(toastRetry()[0]!)
    await found("2 previewed changes")
  })

  it("mentions Retry-After on a 429", async () => {
    stub({ "/api/agent-fill": failure(429, "Too many requests", { "retry-after": "7" }) })
    await send(app())
    await found("Too many requests. Try again in 7 seconds.")
  })

  it("keeps a 4xx inline without a retry", async () => {
    stub({ "/api/agent-fill": failure(400, "I didn't understand that.") })
    await send(app())
    await waitFor(() => expect(appAlerts()[0]?.textContent).toBe("I didn't understand that."))
    expect(query("Retry")).toBeNull()
  })

  it("offers nothing after Stop", async () => {
    stub({ "/api/agent-fill": () => new Promise<Response>(() => {}) })
    const user = app()
    await send(user)
    await user.click(button("Stop"))
    await act(async () => {})
    expect(query("Retry")).toBeNull()
  })

  it("drops the retry when the sheet is replaced or the job dismissed", async () => {
    stub({ "/api/agent-fill": failure(500) })
    const user = app()
    await send(user)
    await found("Server exploded")
    await user.click(button("Dismiss"))
    await waitFor(() => expect(query("Retry")).toBeNull())
  })

  it("resends a timeline prompt and a settings prompt", async () => {
    const request = stub({
      "/api/agent-timeline": (_b, call) => (call ? Response.json([]) : Response.json({ no: 1 })),
      "/api/agent-settings": (_b, call) => (call ? Response.json({ dryRun: true }) : failure(500)()),
    })
    const user = app()
    await user.click(screen.getByRole("tab", { name: "Action Timeline" }))
    await user.type(prompt(), "shorten{Enter}")
    await found("The agent server sent an unexpected response.")
    await user.click(toastRetry()[0]!)
    await found("No blocks matched that instruction.")
    expect(request.of("/api/agent-timeline")).toHaveLength(2)
    await user.clear(prompt())
    await user.type(prompt(), "dry run on{Enter}")
    await found("Server exploded")
    await user.click(toastRetry()[0]!)
    await found("dry run: on")
  })

  it("restarts a failed flow, undone as one run", async () => {
    const request = stub({ "/api/agent-fill": (body, call) => (call ? fillAll(body, call) : failure(500)()) })
    const user = app()
    await user.click(screen.getByRole("tab", { name: "Automation Canvas" }))
    await user.click(button("Run Flow"))
    await waitFor(() => expect(toastRetry()).toHaveLength(2))
    await user.click(toastRetry()[0]!)
    await found("4 / 4 steps run")
    expect(request.of("/api/agent-fill")).toHaveLength(2)
    await user.click(button(/^Undo last run/))
    expect(text("grid")).not.toContain("Chase")
  })

  it("uses the base URL, and its own words for an unreachable server", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com/")
    const request = stub({
      "/api/agent-fill": () => {
        throw new TypeError("offline")
      },
    })
    await send(app())
    await found("Can't reach the agent server. Check your connection and try again.")
    expect(request.of("/api/agent-fill")[0]!.url).toBe("https://api.example.com/api/agent-fill")
  })
})

describe("setting chips", () => {
  it("toggle auto-approve and dry run, and show their state", async () => {
    stub()
    const user = app()
    expect(button("Auto-approve low-risk changes").getAttribute("aria-pressed")).toBe("false")
    expect(button("Auto-approve low-risk changes").textContent).toBe("Auto-approve off")
    await user.click(button("Auto-approve low-risk changes"))
    expect(button("Auto-approve low-risk changes").getAttribute("aria-pressed")).toBe("true")
    expect(button("Auto-approve low-risk changes").textContent).toBe("Auto-approve on")
    expect(JSON.parse(localStorage.getItem("opscanvas.settings")!)).toMatchObject({ autoApprove: true })
    await user.click(button("Dry run"))
    expect(button("Dry run").textContent).toBe("Dry run on")
    expect(JSON.parse(localStorage.getItem("opscanvas.settings")!)).toMatchObject({ dryRun: true })
    await user.click(button("Dry run"))
    expect(button("Dry run").getAttribute("aria-pressed")).toBe("false")
  })

  it("show the saved model and batch size, and the model chip opens the panel", async () => {
    stored({ model: "claude-haiku-5-5", batchSize: 20 })
    stub()
    const user = app()
    const model = button("Model: Claude Haiku 5.5, open settings")
    expect(model.textContent).toBe("Claude Haiku 5.5")
    expect(button("Rows per batch: 20, open settings").textContent).toBe("20 rows")
    expect(model.getAttribute("aria-expanded")).toBe("false")
    await user.click(model)
    expect(button("Model: Claude Haiku 5.5, open settings").getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByText("Agent settings")).toBeTruthy()
    // Closing the panel puts focus back on the chip that opened it.
    await user.click(button("Close"))
    await waitFor(() =>
      expect(document.activeElement).toBe(button("Model: Claude Haiku 5.5, open settings"))
    )
    expect(button("Model: Claude Haiku 5.5, open settings").getAttribute("aria-expanded")).toBe("false")
  })

  it("keep the strip out of sight until a run has something to show", async () => {
    stub()
    const user = app()
    expect(query("Approve all")).toBeNull()
    expect(query("Dismiss")).toBeNull()
    await send(user)
    await found("2 / 2 cells filled")
    expect(button("Approve all")).toBeTruthy()
    expect(button("Dismiss")).toBeTruthy()
    await user.click(button("Dismiss"))
    expect(query("Dismiss")).toBeNull()
  })
})

