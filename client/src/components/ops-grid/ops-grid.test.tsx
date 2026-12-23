import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createRef, useState } from "react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { GridSelection, OpsGridHandle, OpsRow, Sheet } from "../../types/workspace"
import { sampleSheet } from "../../lib/sample-data"
import { OpsGrid } from "./ops-grid"

declare global {
  var __UI_SDK_STRICT__: boolean | undefined
}
globalThis.__UI_SDK_STRICT__ = true

beforeAll(() => {
  // jsdom has no layout: give the scroller a viewport.
  const size = (name: string, value: number) =>
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value })
  size("clientHeight", 400)
  size("offsetHeight", 400)
  size("clientWidth", 1200)
  size("offsetWidth", 1200)
  HTMLElement.prototype.scrollTo = function (this: HTMLElement, options?: ScrollToOptions | number) {
    if (typeof options === "object") {
      this.scrollTop = options.top ?? 0
      this.dispatchEvent(new Event("scroll"))
    }
  } as typeof HTMLElement.prototype.scrollTo
  Element.prototype.scrollIntoView = () => {}
  Element.prototype.checkVisibility = () => true
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})
afterEach(cleanup)

type Log = { rows: OpsRow[]; selection: GridSelection; sources: string[] }

function setup(sheet: Sheet = sampleSheet) {
  const ref = createRef<OpsGridHandle>()
  const log: Log = { rows: sheet.rows, selection: { rowIds: [], cells: [] }, sources: [] }
  function App({ sheet }: { sheet: Sheet }) {
    const [rows, setRows] = useState(sheet.rows)
    const [from, setFrom] = useState(sheet)
    const [selection, setSelection] = useState(log.selection)
    if (from !== sheet) {
      setFrom(sheet)
      setRows(sheet.rows)
    }
    return (
      <>
        <button>before</button>
        <OpsGrid
          ref={ref}
          columns={sheet.columns}
          rows={rows}
          selection={selection}
          onRowsChange={(next, _update, source) => {
            log.rows = next
            log.sources.push(source)
            setRows(next)
          }}
          onSelectionChange={(next) => {
            log.selection = next
            setSelection(next)
          }}
        />
        <button>after</button>
      </>
    )
  }
  const view = render(<App sheet={sheet} />)
  const user = userEvent.setup()
  const cell = (row: number, column: number) =>
    document.querySelector<HTMLElement>(`[role="row"][aria-rowindex="${row + 1}"] > [aria-colindex="${column + 1}"]`)!
  return { ref, log, user, cell, swap: (next: Sheet) => view.rerender(<App sheet={next} />) }
}

const picked = (log: Log) => log.selection.cells.map((c) => `${c.rowId}:${c.columnKey}`).sort()
const tabbable = () => screen.getByRole("grid").querySelectorAll('[tabindex="0"]')

describe("OpsGrid", () => {
  it("exposes grid semantics and formats values", () => {
    const { cell } = setup()
    const grid = screen.getByRole("grid")
    expect(grid.getAttribute("aria-rowcount")).toBe("11")
    expect(grid.getAttribute("aria-colcount")).toBe("8")
    expect(grid.getAttribute("aria-multiselectable")).toBe("true")
    expect(cell(1, 2).textContent).toBe("$7,850.00")
    expect(cell(1, 2).getAttribute("role")).toBe("gridcell")
    expect(cell(0, 1).getAttribute("role")).toBe("columnheader")
    expect(cell(1, 0).getAttribute("role")).toBe("rowheader")
  })

  it("has one tab stop and moves with the arrows", async () => {
    const { user, cell } = setup()
    expect(tabbable()).toHaveLength(1)
    screen.getByText("before").focus()
    await user.tab()
    expect(document.activeElement).toBe(cell(1, 1))
    await user.keyboard("{ArrowRight}{ArrowDown}")
    expect(document.activeElement).toBe(cell(2, 2))
    await user.keyboard("{End}")
    expect(document.activeElement).toBe(cell(2, 7))
    await user.keyboard("{Home}{ArrowUp}{ArrowUp}")
    expect(document.activeElement).toBe(cell(0, 1))
    await user.keyboard("{ArrowDown}")
    expect(tabbable()).toHaveLength(1)
    await user.tab()
    expect(document.activeElement).toBe(screen.getByText("after"))
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(cell(1, 1))
  })

  it("selects cells, rectangles, toggles and clears", async () => {
    const { user, cell, log } = setup()
    await user.click(cell(1, 1))
    expect(picked(log)).toEqual(["row-1:customer"])
    await user.keyboard("{Shift>}")
    await user.click(cell(2, 2))
    await user.keyboard("{/Shift}")
    expect(picked(log)).toEqual(["row-1:amount", "row-1:customer", "row-2:amount", "row-2:customer"])
    expect(log.selection.rowIds).toEqual(["row-1", "row-2"])
    expect(cell(2, 1).getAttribute("aria-selected")).toBe("true")
    await user.keyboard("{Control>}")
    await user.click(cell(4, 4))
    await user.click(cell(1, 1))
    await user.keyboard("{/Control}")
    expect(picked(log)).toEqual(["row-1:amount", "row-2:amount", "row-2:customer", "row-4:notes"])
    await user.keyboard("{Escape}")
    expect(picked(log)).toEqual([])
  })

  it("extends with Shift+arrows, shrinking too", async () => {
    const { user, cell, log } = setup()
    await user.click(cell(3, 3))
    await user.keyboard("{Shift>}{ArrowUp}{ArrowLeft}{/Shift}")
    expect(picked(log)).toEqual(["row-2:amount", "row-2:overdue", "row-3:amount", "row-3:overdue"])
    await user.keyboard("{Shift>}{ArrowDown}{/Shift}")
    expect(picked(log)).toEqual(["row-3:amount", "row-3:overdue"])
    await user.keyboard("{ArrowDown}{Shift>}{ArrowDown}{/Shift}")
    expect(picked(log)).toEqual(["row-4:amount", "row-5:amount"])
  })

  it("selects whole rows and columns from headers", async () => {
    const { user, cell, log } = setup()
    await user.click(cell(2, 0))
    expect(picked(log)).toHaveLength(7)
    expect(log.selection.rowIds).toEqual(["row-2"])
    expect(cell(2, 0).getAttribute("aria-selected")).toBe("true")
    await user.keyboard("{Shift>}")
    await user.click(cell(4, 0))
    await user.keyboard("{/Shift}")
    expect(log.selection.rowIds).toEqual(["row-2", "row-3", "row-4"])
    await user.keyboard("{Control>}")
    await user.click(cell(3, 0))
    await user.keyboard("{/Control}")
    expect(log.selection.rowIds).toEqual(["row-2", "row-4"])
    await user.click(cell(0, 2))
    expect(picked(log)).toHaveLength(10)
    expect(log.selection.cells.every((c) => c.columnKey === "amount")).toBe(true)
    cell(3, 3).focus()
    await user.keyboard("{Shift>} {/Shift}")
    expect(picked(log)).toHaveLength(7)
  })

  it("commits with Enter and Tab, cancels with Escape, commits on blur", async () => {
    const { user, cell, log } = setup()
    await user.click(cell(1, 2))
    await user.keyboard("{Enter}")
    const input = screen.getByRole<HTMLInputElement>("textbox")
    expect(input.value).toBe("7850.00")
    await user.clear(input)
    await user.type(input, "99{Enter}")
    expect(log.rows[0]!.cells.amount).toBe("99")
    expect(cell(1, 2).textContent).toBe("$99.00")
    expect(document.activeElement).toBe(cell(2, 2))
    await user.keyboard("{F2}")
    await user.clear(screen.getByRole("textbox"))
    await user.type(screen.getByRole("textbox"), "nope{Escape}")
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(log.rows[1]!.cells.amount).toBe("1240.50")
    expect(document.activeElement).toBe(cell(2, 2))
    await user.keyboard("{Enter}")
    await user.clear(screen.getByRole("textbox"))
    await user.type(screen.getByRole("textbox"), "abc")
    await user.tab()
    expect(log.rows[1]!.cells.amount).toBe("abc")
    expect(document.activeElement).toBe(cell(2, 3))
    await user.dblClick(cell(3, 1))
    await user.clear(screen.getByRole("textbox"))
    await user.type(screen.getByRole("textbox"), "Blurred Co")
    await user.click(screen.getByText("after"))
    expect(log.rows[2]!.cells.customer).toBe("Blurred Co")
    expect(log.sources.every((s) => s === "user")).toBe(true)
  })

  it("jumps rows by typing without editing", async () => {
    const { user, cell, log } = setup()
    await user.click(cell(1, 2))
    await user.keyboard("gulf")
    expect(document.activeElement).toBe(cell(6, 2))
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(log.sources).toEqual([])
  })

  it("toggles booleans by Space and click and clears with Delete", async () => {
    const { user, cell, log } = setup()
    await user.click(cell(1, 7))
    expect(log.rows[0]!.cells.flagged).toBe("")
    await user.keyboard(" ")
    expect(log.rows[0]!.cells.flagged).toBe("true")
    const toggle = cell(1, 7).querySelector<HTMLElement>('[role="switch"]')!
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    expect(toggle.tabIndex).toBe(-1)
    await user.click(toggle)
    expect(log.rows[0]!.cells.flagged).toBe("false")
    expect(document.activeElement).toBe(cell(1, 7))
    await user.click(cell(1, 1))
    const writes = log.sources.length
    await user.keyboard("{Shift>}{ArrowRight}{/Shift}{Delete}")
    // One report per cleared cell; the app applies each on its own.
    expect(log.sources.length - writes).toBe(2)
    expect(log.rows[0]!.cells.customer).toBe("")
    expect(log.rows[0]!.cells.amount).toBe("")
  })

  it("accumulates two updates in one tick and highlights them", () => {
    const { ref, log, cell } = setup()
    act(() => {
      ref.current!.applyUpdate({ rowId: "row-1", columnKey: "category", value: "A" })
      ref.current!.applyUpdate({ rowId: "row-2", columnKey: "category", value: "B" })
    })
    expect(log.rows[0]!.cells.category).toBe("A")
    expect(log.rows[1]!.cells.category).toBe("B")
    expect(cell(1, 5).textContent).toBe("A")
    expect(cell(1, 5).hasAttribute("data-agent")).toBe(true)
    expect(log.sources).toEqual(["agent", "agent"])
  })

  it("leaves an open editor and focus alone during agent updates", async () => {
    const { ref, log, cell, user } = setup()
    await user.click(cell(1, 1))
    await user.keyboard("{Enter}")
    const input = screen.getByRole<HTMLInputElement>("textbox")
    act(() => ref.current!.applyUpdate({ rowId: "row-1", columnKey: "customer", value: "Agent" }))
    expect(screen.getByRole("textbox")).toBe(input)
    expect(input.value).toBe("Brightside Dental Group")
    expect(document.activeElement).toBe(input)
    await user.keyboard("{Enter}")
    expect(log.rows[0]!.cells.customer).toBe("Agent")
  })

  it("marks cells awaiting review with their previous value", () => {
    const pending = new Map([["row-1:amount", "5"], ["row-1:flagged", ""]])
    render(
      <OpsGrid
        columns={sampleSheet.columns}
        rows={sampleSheet.rows}
        selection={{ rowIds: [], cells: [] }}
        pending={pending}
        onRowsChange={() => {}}
        onSelectionChange={() => {}}
      />
    )
    const marked = [...document.querySelectorAll("[data-pending]")]
    expect(marked.map((el) => el.getAttribute("title"))).toEqual(["Was: $5.00", "Was empty"])
    expect(marked[0]!.textContent).toBe("$7,850.00, changed by agent. Was: $5.00")
    expect(marked[1]!.querySelector('[role="switch"]')).toBeTruthy()
  })

  it("supports select, clearSelection and focusCell from the handle", () => {
    const { ref, log, cell } = setup()
    act(() => ref.current!.select([{ rowId: "row-3", columnKey: "notes" }]))
    expect(picked(log)).toEqual(["row-3:notes"])
    expect(cell(3, 4).getAttribute("aria-selected")).toBe("true")
    act(() => ref.current!.clearSelection())
    expect(picked(log)).toEqual([])
    act(() => ref.current!.focusCell({ rowId: "row-3", columnKey: "notes" }))
    expect(document.activeElement).toBe(cell(3, 4))
  })

  it("virtualizes 5000 rows and reaches rows outside the window", async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({
      id: `r${i}`,
      cells: { customer: i === 4000 ? "Zebra" : `Acme ${i}` },
    }))
    const { ref, log, cell, user } = setup({ ...sampleSheet, rows })
    const count = () => screen.getAllByRole("row").length
    expect(count()).toBeGreaterThan(5)
    expect(count()).toBeLessThan(40)
    expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("5001")
    act(() => ref.current!.applyUpdate({ rowId: "r3000", columnKey: "category", value: "Far" }))
    expect(log.rows[3000]!.cells.category).toBe("Far")
    await user.click(cell(1, 1))
    await user.keyboard("z")
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(4001, 1)))
    expect(cell(4001, 1).textContent).toBe("Zebra")
    await user.keyboard("{Control>}{End}{/Control}")
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(5000, 7)))
    expect(count()).toBeLessThan(40)
    // Scrolling the focused row away must not drop focus.
    const grid = screen.getByRole("grid")
    grid.scrollTop = 0
    act(() => void fireEvent.scroll(grid))
    expect(document.activeElement).toBe(cell(5000, 7))
    expect(tabbable()).toHaveLength(1)
  })

  it("survives a sheet swap with stale focus and selection", async () => {
    const { user, cell, swap, log } = setup()
    await user.click(cell(5, 3))
    swap({
      name: "x",
      columns: [{ key: "a", label: "A", type: "text", width: 100 }],
      rows: [{ id: "n1", cells: { a: "one" } }],
    })
    await vi.waitFor(() => expect(tabbable()).toHaveLength(1))
    expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("2")
    await user.click(cell(1, 1))
    expect(picked(log)).toEqual(["n1:a"])
  })
})

it("marks a previewed cell apart from review, and edits from the proposed value", async () => {
  const [row] = sampleSheet.rows
  const column = sampleSheet.columns[0]!
  const key = `${row!.id}:${column.key}`
  const changes: string[] = []
  render(
    <OpsGrid
      columns={sampleSheet.columns}
      rows={[{ ...row!, cells: { ...row!.cells, [column.key]: "Proposed" } }]}
      selection={{ rowIds: [], cells: [] }}
      onRowsChange={(_rows, update) => changes.push(update.value)}
      onSelectionChange={() => {}}
      pending={new Map([[key, "older"]])}
      preview={new Map([[key, ""]])}
    />
  )
  const cell = screen.getByTitle("Preview. Now empty")
  expect(cell.hasAttribute("data-preview")).toBe(true)
  expect(cell.hasAttribute("data-pending")).toBe(false)
  expect(cell.textContent).toBe("Proposed, Preview. Now empty")
  const user = userEvent.setup()
  await user.dblClick(cell)
  expect(document.querySelector<HTMLInputElement>("input.ops-input")!.value).toBe("Proposed")
})
