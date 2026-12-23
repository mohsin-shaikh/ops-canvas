import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StrictMode, useImperativeHandle, useRef } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "./App"
import type { OpsGridHandle, OpsGridProps } from "./types/workspace"

// The grid is covered by its own tests; this one records what the shell asks of it.
vi.mock("./components/ops-grid/ops-grid", () => ({
  OpsGrid: ({ ref, rows, onRowsChange, onSelectionChange }: OpsGridProps & { ref: React.Ref<OpsGridHandle> }) => {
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
    return <pre data-testid="grid">{JSON.stringify(rows.map((row) => row.cells))}</pre>
  },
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
