import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StrictMode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { CommandBar } from "./command-bar"

// jsdom gaps ui-sdk popups rely on.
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

afterEach(cleanup)

function setup() {
  const exportCsv = vi.fn()
  const jump = vi.fn()
  const onAsk = vi.fn()
  render(
    <StrictMode>
      <CommandBar
        commands={[{ id: "export", label: "Export CSV", run: exportCsv }]}
        rows={[{ id: "jump-1", label: "Jump to Maple Street Bakery", run: jump }]}
        onAsk={onAsk}
      />
    </StrictMode>
  )
  return { user: userEvent.setup(), exportCsv, jump, onAsk }
}

it("opens with Ctrl+K and runs a command", async () => {
  const { user, exportCsv } = setup()
  await user.keyboard("{Control>}k{/Control}")
  const input = await screen.findByRole("combobox", { name: "Search commands" })
  await waitFor(() => expect(document.activeElement).toBe(input))
  await user.keyboard("export{Enter}")
  await waitFor(() => expect(exportCsv).toHaveBeenCalledTimes(1))
})

it("jumps to a row by name", async () => {
  const { user, jump, onAsk } = setup()
  await user.keyboard("{Control>}k{/Control}")
  await user.keyboard("maple{Enter}")
  await waitFor(() => expect(jump).toHaveBeenCalledTimes(1))
  expect(onAsk).not.toHaveBeenCalled()
})

it("offers to ask the agent when nothing matches", async () => {
  const { user, onAsk } = setup()
  await user.keyboard("{Control>}k{/Control}")
  await user.keyboard("flag large invoices")
  await screen.findByRole("option", { name: "Ask agent: flag large invoices" })
  await user.keyboard("{Enter}")
  await waitFor(() => expect(onAsk).toHaveBeenCalledWith("flag large invoices"))
})
