import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { applyUpdates, SCHEDULE_DATE, SCHEDULE_HOURS } from "../../lib/schedule"
import type { CellUpdate, OpsColumn, OpsRow } from "../../types/workspace"
import { ActionTimeline } from "./action-timeline"
import { buildLayout, dragPatch, SUBROW } from "./timeline-model"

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

const TODAY = "2026-12-23" // a Wednesday
const col = (key: string, label: string, type: OpsColumn["type"] = "text"): OpsColumn => ({ key, label, type, width: 100 })
const columns = [
  col("customer", "Customer"),
  col("amount", "Amount", "currency"),
  col("overdue", "Days Overdue", "number"),
  col("category", "Category"),
  col("follow", "Follow-Up Action"),
]
const row = (id: string, customer: string, category: string, extra: Partial<OpsRow> = {}, cells = {}): OpsRow => ({
  id,
  cells: { customer, amount: "100", overdue: "0", category, follow: "Call", ...cells },
  ...extra,
})
const rows = [
  row("a", "Acme", "Billing", { scheduledDate: TODAY, durationHours: 4 }, { amount: "6200", overdue: "47" }),
  row("b", "Bolt", "Sales", { scheduledDate: TODAY, durationHours: 4 }),
  row("c", "Core", "Billing", { scheduledDate: TODAY, durationHours: 4 }),
  row("d", "Dune", "", { scheduledDate: "2026-12-25", durationHours: 16 }),
]

type Log = { changes: CellUpdate[][]; selection: string[]; rows: OpsRow[] }

function setup(initial: OpsRow[] = rows, cols = columns, pending?: Map<string, string>, preview?: Map<string, string>) {
  const log: Log = { changes: [], selection: [], rows: initial }
  let replace!: (rows: OpsRow[]) => void
  function App() {
    const [data, setRows] = useState(initial)
    const [selection, setSelection] = useState<string[]>([])
    replace = setRows
    return (
      <ActionTimeline
        columns={cols}
        rows={data}
        today={TODAY}
        selection={selection}
        pending={pending}
        preview={preview}
        onSelectionChange={(ids) => {
          log.selection = ids
          setSelection(ids)
        }}
        onChange={(updates) => {
          log.changes.push(updates)
          setRows((now) => (log.rows = applyUpdates(now, updates)))
        }}
      />
    )
  }
  const view = render(<App />)
  return { log, view, user: userEvent.setup(), replace: (next: OpsRow[]) => act(() => replace(next)) }
}
const block = (name: string) => screen.getByRole("option", { name: new RegExp(`^${name},`) })
const tick = () => act(() => new Promise((r) => setTimeout(r, 20)))
const focus = (name: string) => act(() => block(name).focus())

describe("layout", () => {
  it("maps dates and lanes to positions and stacks overlaps", () => {
    const layout = buildLayout(rows, columns, TODAY, 1)
    expect(layout.lanes.map((l) => l.label)).toEqual(["Billing", "Sales", "Uncategorized"])
    const [a, b, c, d] = layout.blocks
    expect([a!.x, a!.width]).toEqual([480, 120])
    expect(d!.x).toBe(4 * 240)
    expect(d!.width).toBe(480)
    expect([a!.sub, b!.sub, c!.sub]).toEqual([0, 0, 1])
    expect(c!.y - a!.y).toBe(SUBROW)
    expect(layout.lanes[1]!.top).toBe(layout.lanes[0]!.height)
    expect(buildLayout(rows, columns, TODAY, 2).blocks[0]!.x).toBe(960)
  })

  it("starts at the earliest block's week and runs four weeks past today", () => {
    const layout = buildLayout([row("x", "Old", "", { scheduledDate: "2026-12-08" })], columns, TODAY, 1)
    expect(layout.minDay).toBe(-10)
    expect(layout.maxDay).toBeGreaterThanOrEqual(2 + 20)
  })

  it("turns drags into dates and half hours", () => {
    const layout = buildLayout(rows, columns, TODAY, 1)
    const a = layout.blocks[0]!
    expect(dragPatch(layout, a, "move", { x: a.x + 250, width: a.width })).toEqual({ date: "2026-12-24" })
    expect(dragPatch(layout, a, "e", { x: a.x, width: a.width + 33 })).toEqual({ hours: 5 })
    expect(dragPatch(layout, a, "w", { x: a.x - 240, width: a.width + 240 })).toEqual({ date: "2026-12-22", hours: 12 })
    expect(dragPatch(layout, a, "w", { x: a.x + 900, width: 1 })).toEqual({})
    const d = layout.blocks[3]!
    expect(dragPatch(layout, d, "w", { x: d.x + 900, width: 1 })).toEqual({ date: "2026-12-28", hours: 8 })
    expect(dragPatch(layout, d, "w", { x: d.x - 2000, width: 1 }).hours).toBe(40)
  })

  it("has one lane without a lane column", () => {
    const layout = buildLayout(rows, columns.filter((c) => c.key !== "category"), TODAY, 1)
    expect(layout.lanes.map((l) => l.label)).toEqual(["All items"])
    expect(layout.laneKey).toBeUndefined()
  })
})

describe("ActionTimeline", () => {
  it("renders blocks with their details, today, lanes and one tab stop", () => {
    setup()
    expect(block("Acme").getAttribute("aria-label")).toBe(
      "Acme, $6,200.00, 4 hours, Wed 23 Dec, Billing, 47 days late, high value"
    )
    expect(screen.getByText("47d late")).toBeTruthy()
    expect(screen.getByTitle("Today, Wed 23 Dec")).toBeTruthy()
    expect(screen.getByText("Uncategorized")).toBeTruthy()
    const stops = screen.getAllByRole("option").filter((el) => el.getAttribute("tabindex") === "0")
    expect(stops).toHaveLength(1)
  })

  it("moves focus with arrows", async () => {
    const { user } = setup()
    await focus("Acme")
    await user.keyboard("{ArrowDown}")
    expect(document.activeElement).toBe(block("Core"))
    await user.keyboard("{ArrowDown}")
    expect(document.activeElement).toBe(block("Bolt"))
    await user.keyboard("{ArrowUp}{ArrowUp}")
    expect(document.activeElement).toBe(block("Acme"))
  })

  it("moves, resizes and changes lane from the keyboard with one change each", async () => {
    const { user, log } = setup()
    await focus("Acme")
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}")
    expect(log.changes).toEqual([[{ rowId: "a", columnKey: SCHEDULE_DATE, value: "2026-12-24" }]])
    await user.keyboard("{Alt>}{Shift>}{ArrowRight}{/Shift}{/Alt}")
    expect(log.changes[1]).toEqual([{ rowId: "a", columnKey: SCHEDULE_HOURS, value: "4.5" }])
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}")
    expect(log.changes[2]).toEqual([{ rowId: "a", columnKey: "category", value: "Sales" }])
    expect(log.changes).toHaveLength(3)
    expect(document.activeElement).toBe(block("Acme"))
  })

  it("keeps lanes in place when the first row changes lane", async () => {
    const { user, log } = setup()
    const lanes = () => [...document.querySelectorAll(".tl-lane")].map((el) => el.textContent)
    await focus("Acme")
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}")
    expect(lanes()).toEqual(["Billing", "Sales", "Uncategorized"])
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}")
    expect(log.changes[1]).toEqual([{ rowId: "a", columnKey: "category", value: "" }])
  })

  it("leaves Cmd+Z and Cmd+K to the app, and lanes alone without a lane column", async () => {
    const { user, log } = setup(rows, columns.filter((c) => c.key !== "category"))
    await focus("Acme")
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}")
    expect(log.changes).toEqual([])
    for (const key of ["z", "k"]) {
      const event = new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true })
      fireEvent(block("Acme"), event)
      expect(event.defaultPrevented).toBe(false)
    }
  })

  it("selects by click, Cmd-click, Shift-click, Space, and clears", async () => {
    const { user, log } = setup()
    await user.click(block("Acme"))
    await tick()
    expect(log.selection).toEqual(["a"])
    expect(screen.getByRole("dialog")).toBeTruthy()
    await user.keyboard("{Escape}")
    await tick()
    await user.keyboard("{Meta>}")
    await user.click(block("Bolt"))
    await user.keyboard("{/Meta}")
    await tick()
    expect(log.selection).toEqual(["a", "b"])
    expect(screen.queryByRole("dialog")).toBeNull()
    await user.keyboard("{Meta>}")
    await user.click(block("Bolt"))
    await user.keyboard("{/Meta}{Shift>}")
    await user.click(block("Dune"))
    await user.keyboard("{/Shift}")
    expect(log.selection).toContain("d")
    expect(log.selection.length).toBeGreaterThan(2)
    await user.keyboard(" ")
    expect(log.selection).not.toContain("d")
    await user.keyboard("{Escape}")
    expect(log.selection).toEqual([])
  })

  it("clears the selection on a click in empty space", async () => {
    const { user, log, view } = setup()
    await focus("Acme")
    await user.keyboard(" ")
    expect(log.selection).toEqual(["a"])
    await user.click(view.container.querySelector("[data-slot=action-timeline-surface]")!)
    expect(log.selection).toEqual([])
  })

  it("edits in the popover as one change, validates, and returns focus", async () => {
    const { user, log } = setup()
    await focus("Acme")
    await user.keyboard("{Enter}")
    await tick()
    const hours = screen.getByLabelText("Hours")
    await user.clear(hours)
    await user.type(hours, "99{Enter}")
    expect(screen.getByRole("alert").textContent).toMatch(/Hours must be/)
    expect(log.changes).toEqual([])
    await user.clear(hours)
    await user.type(hours, "6")
    await user.clear(screen.getByLabelText("Follow-Up Action"))
    await user.type(screen.getByLabelText("Follow-Up Action"), "Email")
    await user.click(screen.getByRole("button", { name: "Save" }))
    await tick()
    expect(log.changes).toEqual([
      [
        { rowId: "a", columnKey: SCHEDULE_HOURS, value: "6" },
        { rowId: "a", columnKey: "follow", value: "Email" },
      ],
    ])
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(document.activeElement).toBe(block("Acme"))
  })

  it("cancels the popover with Escape and reopens with fresh values", async () => {
    const { user, log } = setup()
    await focus("Acme")
    await user.keyboard("{Enter}")
    await tick()
    await user.clear(screen.getByLabelText("Customer"))
    await user.keyboard("{Escape}")
    await tick()
    expect(document.activeElement).toBe(block("Acme"))
    expect(log.changes).toEqual([])
    await user.keyboard("{Enter}")
    await tick()
    expect((screen.getByLabelText("Customer") as HTMLInputElement).value).toBe("Acme")
  })

  it("describes proposed changes", () => {
    setup(rows, columns, new Map([[`a:${SCHEDULE_DATE}`, "2026-12-22"]]))
    expect(block("Acme").getAttribute("aria-description")).toBe("Proposed change: date was Tue 22 Dec")
    expect(block("Acme").hasAttribute("data-pending")).toBe(true)
  })

  it("survives the rows being replaced, with the popover open", async () => {
    const { user, replace, log } = setup()
    await focus("Acme")
    await user.keyboard("{Enter}")
    await tick()
    await replace([row("z", "Zed", "Ops")])
    await tick()
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getAllByRole("option")).toHaveLength(1)
    expect(block("Zed").getAttribute("tabindex")).toBe("0")
    await focus("Zed")
    await user.keyboard(" ")
    expect(log.selection).toEqual(["z"])
    await replace([])
    expect(screen.getByText(/No rows to schedule/)).toBeTruthy()
    await replace(rows)
    expect(screen.getAllByRole("option")).toHaveLength(4)
  })
})

it("marks a previewed block and says what the sheet holds", () => {
  setup(rows, columns, undefined, new Map([["a:@durationHours", ""]]))
  expect(block("Acme").hasAttribute("data-preview")).toBe(true)
  expect(block("Acme").title).toContain("Preview. Now: hours not set")
})
