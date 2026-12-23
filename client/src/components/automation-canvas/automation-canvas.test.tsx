import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { chain } from "../../lib/workflow"
import type { FlowRun, Workflow } from "../../types/workflow"
import type { OpsColumn } from "../../types/workspace"
import { AutomationCanvas } from "./automation-canvas"
import { applyEdit, curve, detour, neighbour, nodeAt } from "./canvas-model"

declare global {
  var __UI_SDK_STRICT__: boolean | undefined
}
globalThis.__UI_SDK_STRICT__ = true

beforeAll(() => {
  document.head.append(
    Object.assign(document.createElement("style"), { textContent: "[popover] { display: block !important }" })
  )
  HTMLElement.prototype.showPopover = function () {}
  HTMLElement.prototype.hidePopover = function () {}
  Element.prototype.getAnimations = () => []
  Element.prototype.scrollIntoView = () => {}
  Element.prototype.checkVisibility = () => true
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})
afterEach(cleanup)

const col = (key: string, label: string, type: OpsColumn["type"] = "text"): OpsColumn => ({ key, label, type, width: 100 })
const columns = [col("customer", "Customer"), col("amount", "Amount", "currency"), col("category", "Category")]
const flow = chain([
  { kind: "trigger", label: "New rows" },
  { kind: "filter", label: "Big ones", condition: { columnKey: "amount", op: "gt", value: "5000" } },
  { kind: "model", label: "Categorize", prompt: "Categorize each row." },
  { kind: "action", label: "Slack", operation: "slack" },
])
const idle: FlowRun = { status: "idle", done: 0, total: 0, steps: {} }

type Log = { changes: Workflow[]; selection: string[]; workflow: Workflow; calls: string[] }
type Extra = { run?: FlowRun; runDisabledReason?: string; columns?: OpsColumn[] }

function setup(initial: Workflow = flow, extra: Extra = {}) {
  const log: Log = { changes: [], selection: [], workflow: initial, calls: [] }
  let replace!: (workflow: Workflow) => void
  let setExtra!: (extra: Extra) => void
  function App() {
    const [workflow, setWorkflow] = useState(initial)
    const [selection, setSelection] = useState<string[]>([])
    const [props, setProps] = useState(extra)
    replace = setWorkflow
    setExtra = setProps
    return (
      <AutomationCanvas
        workflow={workflow}
        columns={props.columns ?? columns}
        selection={selection}
        run={props.run ?? idle}
        runDisabledReason={props.runDisabledReason}
        onSelectionChange={(ids) => {
          log.selection = ids
          setSelection(ids)
        }}
        onChange={(next) => {
          log.changes.push(next)
          log.workflow = next
          setWorkflow(next)
        }}
        onRun={() => log.calls.push("run")}
        onPause={() => log.calls.push("pause")}
        onResume={() => log.calls.push("resume")}
        onStop={() => log.calls.push("stop")}
      />
    )
  }
  const view = render(<App />)
  return {
    log,
    view,
    user: userEvent.setup(),
    replace: (next: Workflow) => act(() => replace(next)),
    set: (next: Extra) => act(() => setExtra(next)),
  }
}
const node = (label: string) => screen.getByRole("option", { name: new RegExp(`^\\w+, ${label}(,|$)`) })
const tick = () => act(() => new Promise((r) => setTimeout(r, 20)))
const focus = (label: string) => act(() => node(label).focus())
const edges = (workflow: Workflow) => workflow.edges.map((e) => `${e.from}>${e.to}`)
const edit = async (user: ReturnType<typeof userEvent.setup>, label: string) => {
  await focus(label)
  await user.keyboard("{Enter}")
  await tick()
  return within(screen.getByRole("dialog"))
}

describe("canvas model", () => {
  it("finds neighbours, hit nodes and draws curves", () => {
    expect(neighbour(flow, "filter-2", "ArrowRight")?.id).toBe("model-3")
    expect(neighbour(flow, "filter-2", "ArrowLeft")?.id).toBe("trigger-1")
    expect(neighbour(flow, "filter-2", "ArrowDown")).toBeUndefined()
    expect(neighbour(flow, "filter-2", "End")?.id).toBe("action-4")
    expect(nodeAt(flow.nodes, 300, 40)?.id).toBe("filter-2")
    expect(nodeAt(flow.nodes, 250, 400)).toBeUndefined()
    expect(curve({ x: 0, y: 0 }, { x: 100, y: 0 })).toBe("M 0 0 C 50 0, 50 0, 100 0")
  })

  it("routes a line under the cards between its ends", () => {
    const [first, second, , last] = flow.nodes
    const out = { x: first!.x + 224, y: 46 }
    expect(detour([], out, { x: second!.x, y: 46 })).toBeUndefined()
    expect(detour([second!], out, { x: last!.x, y: 46 })).toBe(92 + 24)
    expect(detour([{ x: second!.x, y: 400 }], out, { x: last!.x, y: 46 })).toBeUndefined()
    expect(curve({ x: 0, y: 0 }, { x: 400, y: 0 }, 80)).toContain("L 352 80")
  })

  it("applies only what was edited, and skips connections that stopped being allowed", () => {
    const next = applyEdit(flow, "filter-2", { condition: undefined }, ["trigger-1", "action-4"], ["model-3"])
    expect("condition" in next.nodes[1]!).toBe(false)
    expect(edges(next)).toEqual(["trigger-1>filter-2", "model-3>action-4", "filter-2>action-4"])
    expect(applyEdit(flow, "filter-2", {}, [], [])).toBe(flow)
  })
})

describe("AutomationCanvas", () => {
  it("renders steps with names and details, and one tab stop", () => {
    const { view } = setup()
    expect(node("Big ones").getAttribute("aria-label")).toBe("Filter, Big ones, leads to Categorize")
    expect(screen.getByText("Amount > $5,000")).toBeTruthy()
    expect(screen.getByText("Every row")).toBeTruthy()
    expect(screen.getByText("Simulated, nothing is sent")).toBeTruthy()
    const stops = screen.getAllByRole("option").filter((el) => el.getAttribute("tabindex") === "0")
    expect(stops).toHaveLength(1)
    expect(view.container.querySelectorAll(".ac-edge")).toHaveLength(3)
    expect(view.container.querySelector(".ac-edge")!.getAttribute("d")).toMatch(/^M 224 46 C/)
  })

  it("selects by click, Cmd-click, Shift-click and Space, and clears", async () => {
    const { user, log, view } = setup()
    await user.click(node("New rows"))
    await tick()
    expect(log.selection).toEqual(["trigger-1"])
    expect(screen.getByRole("dialog")).toBeTruthy()
    await user.keyboard("{Escape}")
    await tick()
    await user.keyboard("{Meta>}")
    await user.click(node("Big ones"))
    await user.keyboard("{/Meta}{Shift>}")
    await user.click(node("Slack"))
    await user.keyboard("{/Shift}")
    expect(log.selection).toEqual(["trigger-1", "filter-2", "action-4"])
    await user.keyboard(" ")
    expect(log.selection).toEqual(["trigger-1", "filter-2"])
    await user.keyboard("{Escape}")
    expect(log.selection).toEqual([])
    await user.keyboard(" ")
    await user.click(view.container.querySelector("[data-slot=automation-canvas-surface]")!)
    expect(log.selection).toEqual([])
    expect(log.changes).toEqual([])
  })

  it("moves focus along edges and moves selected steps one grid step per press", async () => {
    const { user, log } = setup()
    await focus("New rows")
    await user.keyboard("{ArrowRight}{ArrowRight}")
    expect(document.activeElement).toBe(node("Categorize"))
    await user.keyboard("{ArrowLeft}")
    expect(document.activeElement).toBe(node("Big ones"))
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}")
    expect(log.changes).toHaveLength(1)
    expect(log.workflow.nodes.map((n) => n.y)).toEqual([0, 8, 0, 0])
    await user.keyboard(" {ArrowRight} {Alt>}{ArrowRight}{/Alt}")
    expect(log.workflow.nodes.map((n) => n.x)).toEqual([0, 304, 600, 888])
    expect(log.changes).toHaveLength(2)
  })

  it("deletes the selected steps, joining the neighbours, and keeps focus on the canvas", async () => {
    const { user, log } = setup()
    await focus("Big ones")
    await user.keyboard("{Delete}")
    await tick()
    expect(edges(log.workflow)).toEqual(["model-3>action-4", "trigger-1>model-3"])
    expect(log.changes).toHaveLength(1)
    expect(document.activeElement?.getAttribute("role")).toBe("option")
    await user.keyboard(" {Backspace}")
    await tick()
    expect(log.workflow.nodes).toHaveLength(2)
  })

  it("edits in the popover as one change and returns focus", async () => {
    const { user, log } = setup()
    const form = await edit(user, "Big ones")
    await user.clear(form.getByLabelText("Label"))
    await user.type(form.getByLabelText("Label"), "Huge ones")
    await user.clear(form.getByLabelText("Value"))
    await user.type(form.getByLabelText("Value"), "10000")
    await user.click(form.getByRole("checkbox", { name: "Slack" }))
    await user.click(form.getByRole("button", { name: "Save" }))
    await tick()
    expect(log.changes).toHaveLength(1)
    expect(log.workflow.nodes[1]).toMatchObject({ label: "Huge ones", condition: { columnKey: "amount", op: "gt", value: "10000" } })
    expect(edges(log.workflow)).toContain("filter-2>action-4")
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(document.activeElement).toBe(node("Huge ones"))
  })

  it("edits a model step and an action step", async () => {
    const { user, log } = setup()
    let form = await edit(user, "Categorize")
    await user.type(form.getByLabelText(/Columns to fill/), "Category, Priority,")
    await user.click(form.getByRole("button", { name: "Save" }))
    await tick()
    expect(log.workflow.nodes[2]!.outputs).toEqual(["Category", "Priority"])
    form = await edit(user, "Slack")
    await user.selectOptions(form.getByLabelText("Operation"), "export")
    await user.click(form.getByRole("button", { name: "Save" }))
    await tick()
    expect(log.workflow.nodes[3]!.operation).toBe("export")
  })

  it("discards on Cancel and Escape, and refuses an empty label", async () => {
    const { user, log } = setup()
    let form = await edit(user, "Big ones")
    await user.clear(form.getByLabelText("Label"))
    await user.click(form.getByRole("button", { name: "Save" }))
    expect(form.getByRole("alert").textContent).toBe("Give the step a name.")
    await user.click(form.getByRole("button", { name: "Cancel" }))
    await tick()
    form = await edit(user, "Big ones")
    expect((form.getByLabelText("Label") as HTMLInputElement).value).toBe("Big ones")
    await user.click(form.getByLabelText("Every row"))
    await user.keyboard("{Escape}")
    await tick()
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(document.activeElement).toBe(node("Big ones"))
    expect(log.changes).toEqual([])
  })

  it("says why a connection is not allowed", async () => {
    const { user } = setup()
    const form = await edit(user, "Categorize")
    const box = (name: string) => form.getByRole("checkbox", { name }) as HTMLInputElement
    expect(box("New rows").disabled).toBe(true)
    expect(box("Big ones").disabled).toBe(true)
    expect(box("Slack").checked).toBe(true)
    expect(form.getByText("A trigger starts the flow, so nothing can lead into it.")).toBeTruthy()
    expect(form.getByText("That connection would make a loop.")).toBeTruthy()
  })

  it("removes a connection by its button, or with Delete", async () => {
    const { user, log, view } = setup()
    const hit = () => view.container.querySelectorAll(".ac-edge-hit")[0]!
    fireEvent.click(hit())
    await tick()
    await user.click(screen.getByRole("button", { name: "Remove connection from New rows to Big ones" }))
    expect(edges(log.workflow)).toEqual(["filter-2>model-3", "model-3>action-4"])
    expect(log.workflow.nodes).toHaveLength(4)
    fireEvent.click(hit())
    await tick()
    await user.keyboard("{Delete}")
    expect(edges(log.workflow)).toEqual(["model-3>action-4"])
    expect(log.workflow.nodes).toHaveLength(4)
  })

  it("adds a step after the selected one, or unconnected", async () => {
    const { user, log } = setup()
    await focus("Big ones")
    await user.keyboard(" ")
    await user.click(screen.getByRole("button", { name: "Add step" }))
    await tick()
    await user.click(screen.getByRole("menuitem", { name: "Model" }))
    await tick()
    const added = log.workflow.nodes.at(-1)!
    expect(log.selection).toEqual([added.id])
    expect(edges(log.workflow)).toEqual(expect.arrayContaining([`filter-2>${added.id}`, `${added.id}>model-3`]))
    await focus("Ask the agent")
    await user.keyboard(" ")
    await user.click(screen.getByRole("button", { name: "Add step" }))
    await tick()
    await user.click(screen.getByRole("menuitem", { name: "Trigger" }))
    await tick()
    expect(log.workflow.edges).toHaveLength(4)
    expect(log.workflow.nodes).toHaveLength(6)
  })

  it("offers Add step on an empty canvas", async () => {
    const { user, log } = setup({ nodes: [], edges: [] })
    expect(screen.getByText(/No steps yet/)).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Run Flow" })).toBeNull()
    await user.click(screen.getByRole("button", { name: "Add step" }))
    await tick()
    await user.click(screen.getByRole("menuitem", { name: "Trigger" }))
    await tick()
    expect(log.workflow.nodes).toHaveLength(1)
    expect(screen.queryByText(/No steps yet/)).toBeNull()
  })

  it("runs, pauses, resumes and stops, with a counter and statuses", async () => {
    const { user, log, set, view } = setup()
    await user.click(screen.getByRole("button", { name: "Run Flow" }))
    const steps: FlowRun["steps"] = {
      "trigger-1": { status: "done", rowsIn: 10, rowsOut: 4, detail: "4 rows matched" },
      "filter-2": { status: "active" },
    }
    await set({ run: { status: "running", done: 1, total: 4, steps } })
    expect(screen.getByText("1 / 4 steps run")).toBeTruthy()
    expect(screen.getByText("10 → 4 rows")).toBeTruthy()
    expect(screen.getByText("4 rows matched")).toBeTruthy()
    expect(node("Big ones").getAttribute("aria-label")).toBe("Filter, Big ones, leads to Categorize, running")
    expect(node("New rows").getAttribute("aria-label")).toContain("done, 10 to 4 rows")
    expect(view.container.querySelectorAll(".ac-edge[data-active]")).toHaveLength(1)
    await user.click(screen.getByRole("button", { name: "Pause" }))
    await set({ run: { status: "paused", done: 1, total: 4, steps } })
    expect(screen.getByText("Flow paused after 1 of 4 steps.")).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Play" }))
    await user.click(screen.getByRole("button", { name: "Stop" }))
    expect(log.calls).toEqual(["run", "pause", "resume", "stop"])
    await set({ run: { status: "done", done: 4, total: 4, steps: {} } })
    expect(screen.getByText("4 / 4 steps run")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Run Flow" })).toBeTruthy()
    await set({ run: { status: "error", done: 2, total: 4, steps: { "model-3": { status: "error", detail: "No key" } }, error: "The model step failed." } })
    expect(screen.getByRole("alert").textContent).toBe("The model step failed.")
    expect(node("Categorize").getAttribute("aria-label")).toContain("failed: No key")
  })

  it("explains a disabled run", () => {
    setup(flow, { runDisabledReason: "Add a trigger first." })
    const button = screen.getByRole("button", { name: "Run Flow" }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBe("Add a trigger first.")
  })

  it("notes a missing column and keeps the condition unless changed", async () => {
    const { user, log } = setup(flow, { columns: [columns[0]!] })
    expect(screen.getByText("amount (missing column) > 5000")).toBeTruthy()
    const form = await edit(user, "Big ones")
    expect(form.getByText(/isn't in the sheet any more/)).toBeTruthy()
    await user.click(form.getByRole("button", { name: "Save" }))
    expect(log.changes).toEqual([])
  })

  it("survives the workflow changing while the editor is open", async () => {
    const { user, replace, log } = setup()
    await edit(user, "Big ones")
    await replace({ ...flow, nodes: flow.nodes.map((n) => ({ ...n, y: 100 })) })
    expect(screen.getByRole("dialog")).toBeTruthy()
    await replace({ nodes: flow.nodes.filter((n) => n.id !== "filter-2"), edges: [] })
    await tick()
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getAllByRole("option")).toHaveLength(3)
    await replace({ nodes: [], edges: [] })
    await replace(flow)
    expect(screen.getAllByRole("option")).toHaveLength(4)
    expect(log.changes).toEqual([])
  })
})
