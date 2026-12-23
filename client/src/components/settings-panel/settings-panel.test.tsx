import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { defaultSettings, fallbackModels } from "../../lib/settings"
import type { AgentSettings, ModelsResponse, SettingsUpdate } from "../../types/settings"
import { SettingsPanel, type SettingsPanelProps } from "./settings-panel"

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

const mockModels: ModelsResponse = {
  ...fallbackModels,
  mock: true,
}
const unavailableModels: ModelsResponse = {
  ...fallbackModels,
  models: fallbackModels.models.map((m) => (m.id === "gemini-3.5-flash-lite" ? { ...m, available: false } : m)),
}

function batchInput() {
  return screen.getByRole("textbox", { name: "Batch size" })
}

function setup(overrides: Partial<SettingsPanelProps> = {}) {
  const onChange = vi.fn<(update: SettingsUpdate) => void>()
  const onOpenChange = vi.fn<(open: boolean) => void>()
  const props: SettingsPanelProps = {
    open: true,
    onOpenChange,
    settings: defaultSettings,
    onChange,
    models: fallbackModels,
    changed: new Set(),
    ...overrides,
  }
  const view = render(<SettingsPanel {...props} />)
  return { ...view, onChange, onOpenChange }
}

describe("SettingsPanel", () => {
  it("shows the title and every control with its label", () => {
    setup()
    expect(screen.getByRole("heading", { name: "Agent settings" })).toBeTruthy()
    expect(screen.getByRole("radio", { name: /GPT-6 Luna/ })).toBeTruthy()
    expect(screen.getByRole("radio", { name: /Claude Haiku 5\.5/ })).toBeTruthy()
    expect(batchInput()).toBeTruthy()
    expect(screen.getByRole("switch", { name: "Auto-approve low-risk changes" })).toBeTruthy()
    expect(screen.getByRole("switch", { name: "Dry run" })).toBeTruthy()
  })

  it("links each help text to its control", () => {
    setup()
    const autoApprove = screen.getByRole("switch", { name: "Auto-approve low-risk changes" })
    expect(autoApprove.getAttribute("aria-describedby")).toBeTruthy()
    const describedBy = (autoApprove.getAttribute("aria-describedby") ?? "").split(" ")
    const text = describedBy.map((id) => document.getElementById(id)?.textContent ?? "").join(" ")
    expect(text).toContain("Skips review when an empty text or yes/no cell is filled")
    const batch = batchInput()
    expect(batch.getAttribute("aria-describedby")).toBeTruthy()
  })

  it("marks models without a key as disabled and says why", () => {
    setup({ models: unavailableModels })
    const gemini = screen.getByRole("radio", { name: /Gemini 3\.5 Flash-Lite/ })
    expect((gemini as HTMLInputElement | HTMLButtonElement).disabled || gemini.getAttribute("aria-disabled") === "true" || gemini.hasAttribute("data-disabled")).toBe(true)
    expect(screen.getByText(/No API key on the server/)).toBeTruthy()
  })

  it("explains the mock when the server has no keys", () => {
    setup({ models: mockModels })
    expect(screen.getByText("No API keys on the server. Answers come from the built-in mock.")).toBeTruthy()
  })

  it("explains an offline server instead of the mock note", () => {
    setup({ offline: true })
    expect(screen.getByText("Couldn't reach the server to check which models are available.")).toBeTruthy()
    expect(screen.queryByText(/built-in mock/)).toBeNull()
  })

  it("reports a switch change as a single-field update", async () => {
    const user = userEvent.setup()
    const { onChange } = setup()
    await user.click(screen.getByRole("switch", { name: "Dry run" }))
    expect(onChange).toHaveBeenLastCalledWith({ dryRun: true })
  })

  it("reports a model choice", async () => {
    const user = userEvent.setup()
    const { onChange } = setup()
    await user.click(screen.getByRole("radio", { name: /Claude Haiku 5\.5/ }))
    expect(onChange).toHaveBeenLastCalledWith({ model: "claude-haiku-5-5" })
  })

  it("keeps a typed batch size until it is committed, then clamps it", () => {
    const { onChange } = setup()
    const input = batchInput() as HTMLInputElement
    fireEvent.change(input, { target: { value: "2" } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: "20" } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenLastCalledWith({ batchSize: 20 })
  })

  it("clamps a typed batch size above the maximum on commit", () => {
    const { onChange } = setup()
    const input = batchInput() as HTMLInputElement
    fireEvent.change(input, { target: { value: "80" } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenLastCalledWith({ batchSize: 50 })
  })

  it("moves the batch size in steps of 5 with the buttons", () => {
    const { onChange } = setup({ settings: { ...defaultSettings, batchSize: 25 } })
    fireEvent.click(screen.getByRole("button", { name: "More rows per batch" }))
    expect(onChange).toHaveBeenLastCalledWith({ batchSize: 30 })
    fireEvent.click(screen.getByRole("button", { name: "Fewer rows per batch" }))
    expect(onChange).toHaveBeenLastCalledWith({ batchSize: 20 })
  })

  it("disables the step buttons at the limits", () => {
    setup({ settings: { ...defaultSettings, batchSize: 5 } })
    expect((screen.getByRole("button", { name: "Fewer rows per batch" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("keeps the slider and the number input on one value", () => {
    setup({ settings: { ...defaultSettings, batchSize: 40 } })
    expect((batchInput() as HTMLInputElement).value).toBe("40")
    const thumb = screen.getByRole("slider", { name: "Batch size" }) as HTMLInputElement
    expect(thumb.value || thumb.getAttribute("aria-valuenow")).toBe("40")
  })

  it("closes on Escape through onOpenChange", async () => {
    const user = userEvent.setup()
    const { onOpenChange } = setup()
    await user.keyboard("{Escape}")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("does not close on a press elsewhere", async () => {
    const user = userEvent.setup()
    const { onOpenChange } = setup()
    const outside = document.createElement("button")
    outside.textContent = "page"
    document.body.append(outside)
    await user.click(outside)
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    outside.remove()
  })

  it("flags a changed field, then clears it after the highlight time", () => {
    vi.useFakeTimers()
    try {
      const changed = new Set<keyof AgentSettings>(["autoApprove"])
      const { container, rerender, onChange, onOpenChange } = setup({ changed })
      const props: SettingsPanelProps = {
        open: true,
        onOpenChange,
        settings: defaultSettings,
        onChange,
        models: fallbackModels,
        changed,
      }
      act(() => {
        rerender(<SettingsPanel {...props} />)
      })
      expect(container.querySelectorAll("[data-changed]").length).toBe(1)
      act(() => {
        vi.advanceTimersByTime(1500)
      })
      expect(container.querySelectorAll("[data-changed]").length).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("reflects a settings change from outside without a user event", () => {
    function Host() {
      const [settings, setSettings] = useState<AgentSettings>(defaultSettings)
      return (
        <>
          <button type="button" onClick={() => setSettings({ ...settings, dryRun: true })}>
            agent
          </button>
          <SettingsPanel
            open
            onOpenChange={() => {}}
            settings={settings}
            onChange={(update) => setSettings({ ...settings, ...update })}
            models={fallbackModels}
            changed={new Set()}
          />
        </>
      )
    }
    render(<Host />)
    const toggle = screen.getByRole("switch", { name: "Dry run" })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(screen.getByRole("button", { name: "agent" }))
    expect(screen.getByRole("switch", { name: "Dry run" }).getAttribute("aria-checked")).toBe("true")
    expect(within(screen.getByRole("dialog")).getByText("Dry run")).toBeTruthy()
  })
})
