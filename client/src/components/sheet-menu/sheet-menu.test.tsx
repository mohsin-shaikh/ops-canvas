import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StrictMode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import type { Template } from "../../lib/templates"
import { SheetMenu, type SheetMenuProps } from "./sheet-menu"

// jsdom gaps ui-sdk popups rely on (as in command-bar.test.tsx).
HTMLElement.prototype.showPopover = function () {}
HTMLElement.prototype.hidePopover = function () {}
Element.prototype.getAnimations = () => []
Element.prototype.scrollIntoView = function () {}
Element.prototype.checkVisibility = () => true
document.head.append(
  Object.assign(document.createElement("style"), {
    textContent: "[popover] { display: block !important }",
  })
)

afterEach(cleanup)

const templates = [
  {
    id: "bakery",
    name: "Bakery orders",
    description: "Wholesale orders and invoice reminders",
    sheet: { rows: [{ id: "1" }, { id: "2" }, { id: "3" }] },
  },
  {
    id: "studio",
    name: "Studio bookings",
    description: "Sessions and deposits",
    sheet: { rows: [{ id: "1" }] },
  },
] as unknown as Template[]

const SOURCE = "https://example.com/source"
const NAME = "Maple Street Bakery"

function setup(overrides: Partial<SheetMenuProps> = {}) {
  const props: SheetMenuProps = {
    name: NAME,
    templates,
    current: null,
    onChooseTemplate: vi.fn(),
    onUpload: vi.fn(),
    onExport: vi.fn(),
    sourceUrl: SOURCE,
    ...overrides,
  }
  render(
    <StrictMode>
      <SheetMenu {...props} />
    </StrictMode>
  )
  return {
    user: userEvent.setup(),
    props,
    trigger: screen.getByRole("button", { name: `Sheet: ${NAME}` }),
  }
}

/** Mouse open: focus lands on the menu itself, not on an item. */
async function openWithClick(user: ReturnType<typeof userEvent.setup>, trigger: HTMLElement) {
  await user.click(trigger)
  return screen.findByRole("menu")
}

/** Keyboard open: Enter, Space and ArrowDown focus the first item. */
async function openWithKeyboard(user: ReturnType<typeof userEvent.setup>, trigger: HTMLElement) {
  trigger.focus()
  await user.keyboard("{Enter}")
  const menu = await screen.findByRole("menu")
  await waitFor(() => expect(focused()?.getAttribute("role")).toBe("menuitem"))
  return menu
}

function focused() {
  return document.activeElement as HTMLElement | null
}

it("names the trigger after the sheet and shows the full name in its title", () => {
  const { trigger } = setup()
  expect(trigger.getAttribute("aria-label")).toBe(`Sheet: ${NAME}`)
  expect(trigger.getAttribute("title")).toBe(NAME)
  expect(trigger.querySelector("svg")).not.toBeNull()
})

it("lists upload, export, templates and source in order", async () => {
  const { user, trigger } = setup()
  const menu = await openWithClick(user, trigger)
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
  expect(items.map((item) => item.textContent)).toEqual([
    "Upload CSV…",
    "Export CSV",
    "Bakery orders3 rowsWholesale orders and invoice reminders",
    "Studio bookings1 rowSessions and deposits",
    "Source code (AGPL-3.0)",
  ])
  expect(within(menu).getByRole("group", { name: "Templates" })).toBeTruthy()
})

it("runs upload synchronously inside the click", async () => {
  const onUpload = vi.fn()
  const { user, trigger } = setup({ onUpload })
  const menu = await openWithClick(user, trigger)
  await user.click(within(menu).getByRole("menuitem", { name: "Upload CSV…" }))
  expect(onUpload).toHaveBeenCalledTimes(1)
})

it("runs export on click", async () => {
  const onExport = vi.fn()
  const { user, trigger } = setup({ onExport })
  const menu = await openWithClick(user, trigger)
  await user.click(within(menu).getByRole("menuitem", { name: "Export CSV" }))
  expect(onExport).toHaveBeenCalledTimes(1)
})

it("chooses a template with the template object and closes", async () => {
  const onChooseTemplate = vi.fn()
  const { user, trigger } = setup({ onChooseTemplate })
  const menu = await openWithClick(user, trigger)
  await user.click(within(menu).getByRole("menuitemradio", { name: /Studio bookings/ }))
  expect(onChooseTemplate).toHaveBeenCalledWith(templates[1])
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
})

it("reloads the current template when it is chosen again", async () => {
  const onChooseTemplate = vi.fn()
  const { user, trigger } = setup({ current: "bakery", onChooseTemplate })
  const menu = await openWithClick(user, trigger)
  await user.click(within(menu).getByRole("menuitemradio", { name: /Bakery orders/ }))
  expect(onChooseTemplate).toHaveBeenCalledWith(templates[0])
})

it("marks only the current template with aria-checked", async () => {
  const { user, trigger } = setup({ current: "studio" })
  const menu = await openWithClick(user, trigger)
  expect(within(menu).getByRole("menuitemradio", { name: /Studio bookings/ }).getAttribute("aria-checked")).toBe("true")
  expect(within(menu).getByRole("menuitemradio", { name: /Bakery orders/ }).getAttribute("aria-checked")).toBe("false")
})

it("gives the source link real link attributes", async () => {
  const { user, trigger } = setup()
  const menu = await openWithClick(user, trigger)
  const link = within(menu).getByRole("menuitem", { name: "Source code (AGPL-3.0)" })
  expect(link.tagName).toBe("A")
  expect(link.getAttribute("href")).toBe(SOURCE)
  expect(link.getAttribute("target")).toBe("_blank")
  expect(link.getAttribute("rel")).toBe("noreferrer")
})

it("follows the source link with Enter from the keyboard", async () => {
  const { user, trigger } = setup()
  await openWithKeyboard(user, trigger)
  await user.keyboard("{End}")
  const link = screen.getByRole("menuitem", { name: "Source code (AGPL-3.0)" })
  await waitFor(() => expect(focused()).toBe(link))
  const follow = vi.fn((event: MouseEvent) => event.preventDefault())
  link.addEventListener("click", follow)
  await user.keyboard("{Enter}")
  expect(follow).toHaveBeenCalledTimes(1)
})

it("moves through items with arrow keys, Home and End", async () => {
  const { user, trigger } = setup()
  await openWithKeyboard(user, trigger)
  expect(focused()?.textContent).toBe("Upload CSV…")
  await user.keyboard("{ArrowDown}")
  await waitFor(() => expect(focused()?.textContent).toBe("Export CSV"))
  await user.keyboard("{End}")
  await waitFor(() => expect(focused()?.textContent).toBe("Source code (AGPL-3.0)"))
  await user.keyboard("{Home}")
  await waitFor(() => expect(focused()?.textContent).toBe("Upload CSV…"))
})

it("finds items by typing their start", async () => {
  const { user, trigger } = setup()
  await openWithKeyboard(user, trigger)
  await user.keyboard("studio")
  await waitFor(() => expect(focused()?.textContent).toContain("Studio bookings"))
})

it("runs an action with Enter from the keyboard", async () => {
  const onExport = vi.fn()
  const { user, trigger } = setup({ onExport })
  await openWithKeyboard(user, trigger)
  await user.keyboard("{ArrowDown}{Enter}")
  await waitFor(() => expect(onExport).toHaveBeenCalledTimes(1))
})

it("chooses a template with Enter from the keyboard", async () => {
  const onChooseTemplate = vi.fn()
  const { user, trigger } = setup({ onChooseTemplate })
  await openWithKeyboard(user, trigger)
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")
  await waitFor(() => expect(onChooseTemplate).toHaveBeenCalledWith(templates[0]))
})

it("chooses a template with Space from the keyboard", async () => {
  const onChooseTemplate = vi.fn()
  const { user, trigger } = setup({ onChooseTemplate })
  await openWithKeyboard(user, trigger)
  await user.keyboard("{ArrowDown}{ArrowDown}")
  await waitFor(() => expect(focused()?.textContent).toContain("Bakery orders"))
  await user.keyboard(" ")
  await waitFor(() => expect(onChooseTemplate).toHaveBeenCalledWith(templates[0]))
})

it("opens with Enter, Space or ArrowDown on the trigger and focuses the first item", async () => {
  const { user, trigger } = setup()
  for (const key of ["{Enter}", " ", "{ArrowDown}"]) {
    trigger.focus()
    await user.keyboard(key)
    await screen.findByRole("menu")
    await waitFor(() => expect(focused()?.textContent).toBe("Upload CSV…"))
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  }
})

it("closes with Escape and returns focus to the trigger", async () => {
  const { user, trigger } = setup()
  await openWithKeyboard(user, trigger)
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await waitFor(() => expect(focused()).toBe(trigger))
})

it("returns focus to the trigger after an action", async () => {
  const { user, trigger } = setup()
  await openWithKeyboard(user, trigger)
  await user.keyboard("{ArrowDown}{Enter}")
  await waitFor(() => expect(focused()).toBe(trigger))
})

it("closes when the user clicks outside", async () => {
  const { user, trigger } = setup()
  await openWithClick(user, trigger)
  await user.click(document.body)
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
})

it("renders without templates and omits the group", async () => {
  const { user, trigger } = setup({ templates: [] })
  const menu = await openWithClick(user, trigger)
  expect(within(menu).queryByRole("group", { name: "Templates" })).toBeNull()
  expect(menu.querySelectorAll('[role^="menuitem"]')).toHaveLength(3)
})
