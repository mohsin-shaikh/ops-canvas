import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ChatEntry, ChatLink } from "../../types/chat"
import { ChatDrawer, type ChatDrawerProps } from "./chat-drawer"

afterEach(cleanup)

function expectClass(element: Element, ...names: string[]) {
  for (const name of names) expect(element.classList.contains(name), name).toBe(true)
}

function entry(overrides: Partial<ChatEntry> = {}): ChatEntry {
  return {
    id: "a",
    prompt: "Categorize these rows",
    kind: "fill",
    dry: false,
    status: "done",
    text: "Filled 2 cells in 1 row.",
    cells: [],
    nodeIds: [],
    ...overrides,
  }
}

const categoryLink: ChatLink = {
  id: "cell:category",
  label: "Category",
  detail: "10 cells",
  target: { view: "grid", cells: [] },
}
const timelineLink: ChatLink = {
  id: "timeline",
  label: "Action Timeline",
  detail: "2 follow-ups",
  target: { view: "timeline", rowIds: [] },
}

function setup(overrides: Partial<ChatDrawerProps> = {}) {
  const props: ChatDrawerProps = {
    entries: [],
    links: () => [],
    waiting: new Set(),
    onShow: vi.fn(),
    onNewChat: vi.fn(),
    newChatDisabled: false,
    onClose: vi.fn(),
    children: <textarea aria-label="Composer" />,
    ...overrides,
  }
  const view = render(<ChatDrawer {...props} />)
  return { ...view, props }
}

describe("ChatDrawer frame", () => {
  it("is a labelled aside with the heading, buttons and composer", () => {
    setup()
    const aside = screen.getByRole("complementary", { name: "Chat" })
    expectClass(aside, "h-full", "flex", "flex-col", "bg-surface", "border-l", "border-line")
    expect(within(aside).getByRole("heading", { level: 2, name: "Chat" })).not.toBeNull()
    expect(within(aside).getByRole("button", { name: "New chat" })).not.toBeNull()
    expect(within(aside).getByRole("button", { name: "Close" })).not.toBeNull()
    expect(within(aside).getByRole("textbox", { name: "Composer" })).not.toBeNull()
  })

  it("shows the empty state when there are no entries", () => {
    setup()
    expect(
      screen.getByText("Ask for a change to the sheet, timeline or flow. Your requests and their results stay here.")
    ).not.toBeNull()
  })

  it("disables New chat with no entries", () => {
    setup()
    expect((screen.getByRole("button", { name: "New chat" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("disables New chat while the agent works and enables it otherwise", () => {
    const { rerender, props } = setup({ entries: [entry()], newChatDisabled: true })
    expect((screen.getByRole("button", { name: "New chat" }) as HTMLButtonElement).disabled).toBe(true)
    rerender(<ChatDrawer {...props} newChatDisabled={false} />)
    expect((screen.getByRole("button", { name: "New chat" }) as HTMLButtonElement).disabled).toBe(false)
  })

  it("calls onNewChat and onClose from their buttons", () => {
    const { props } = setup({ entries: [entry()] })
    fireEvent.click(screen.getByRole("button", { name: "New chat" }))
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    expect(props.onNewChat).toHaveBeenCalledTimes(1)
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it("closes on Escape anywhere inside", () => {
    const { props } = setup({ entries: [entry()] })
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Composer" }), { key: "Escape" })
    fireEvent.keyDown(screen.getByRole("log"), { key: "Escape" })
    expect(props.onClose).toHaveBeenCalledTimes(2)
  })

  it("ignores Escape that was already handled", () => {
    const handled = (event: React.KeyboardEvent) => event.preventDefault()
    const { props } = setup({
      children: <input aria-label="Composer" onKeyDown={handled} />,
    })
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Composer" }), { key: "Escape" })
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it("ignores other keys", () => {
    const { props } = setup({ entries: [entry()] })
    fireEvent.keyDown(screen.getByRole("log"), { key: "Enter" })
    expect(props.onClose).not.toHaveBeenCalled()
  })
})

describe("ChatDrawer log", () => {
  it("is a log that does not announce itself, with list semantics", () => {
    setup({ entries: [entry(), entry({ id: "b", prompt: "Second" })] })
    const log = screen.getByRole("log")
    expect(log.getAttribute("aria-live")).toBe("off")
    const items = within(log).getAllByRole("listitem")
    expect(items).toHaveLength(2)
    expect(within(items[0]!).getByText("Categorize these rows")).not.toBeNull()
  })

  it("puts the prompt in a right-aligned, capped box that keeps line breaks and wraps long words", () => {
    setup({ entries: [entry({ prompt: "line one\nline two" })] })
    const prompt = screen.getByText(/line one/)
    expectClass(prompt, "ml-auto", "max-w-[85%]", "rounded-lg", "bg-accent-soft", "whitespace-pre-wrap")
    expectClass(prompt, "[overflow-wrap:anywhere]")
    expect(prompt.textContent).toBe("line one\nline two")
  })

  it("shows the result text under the prompt, in red for an error", () => {
    setup({ entries: [entry({ status: "error", text: "The agent server sent an unexpected response." })] })
    const result = screen.getByText("The agent server sent an unexpected response.")
    expectClass(result, "text-red-700", "whitespace-pre-wrap", "[overflow-wrap:anywhere]")
  })

  it("shows a stopped result in plain ink", () => {
    setup({ entries: [entry({ status: "stopped", text: "Stopped. Filled 1 cell in 1 row." })] })
    expect(screen.getByText("Stopped. Filled 1 cell in 1 row.").classList.contains("text-red-700")).toBe(false)
  })

  it("shows Working in muted text with no spinner while the entry works", () => {
    const { container } = setup({ entries: [entry({ status: "working", text: "" })] })
    const working = screen.getByText("Working…")
    expectClass(working, "text-muted")
    expect(container.querySelector("svg, [role=progressbar], [aria-busy], .animate-spin")).toBeNull()
  })

  it("marks a dry entry with a dashed amber tag", () => {
    setup({ entries: [entry({ dry: true, text: "Previewed 2 cells in 1 row." })] })
    const tag = screen.getByText("Dry run")
    expectClass(tag, "border-dashed", "border-[#8a5a00]", "bg-agent")
  })

  it("does not mark a wet entry as a dry run", () => {
    setup({ entries: [entry()] })
    expect(screen.queryByText("Dry run")).toBeNull()
  })
})

describe("ChatDrawer links", () => {
  it("shows one row per link with its label, detail and a Show button named after it", () => {
    const { props } = setup({
      entries: [entry()],
      links: () => [categoryLink, timelineLink],
    })
    const show = screen.getByRole("button", { name: "Show Category" })
    expect(screen.getByText("Category")).not.toBeNull()
    expectClass(screen.getByText("10 cells"), "text-muted")
    expect(screen.getByRole("button", { name: "Show Action Timeline" })).not.toBeNull()
    fireEvent.click(show)
    expect(props.onShow).toHaveBeenCalledWith(categoryLink)
  })

  it("draws no card when there are no links and no state", () => {
    setup({ entries: [entry({ status: "done" })] })
    expect(screen.queryByRole("button", { name: /^Show/ })).toBeNull()
  })

  it("does not show a state while working", () => {
    setup({
      entries: [entry({ status: "working", text: "", outcome: "applied" })],
      links: () => [categoryLink],
      waiting: new Set(["a"]),
    })
    expect(screen.queryByText("Waiting for review")).toBeNull()
    expect(screen.queryByText("Applied")).toBeNull()
  })
})

describe("ChatDrawer states", () => {
  it("says Waiting for review on a purple band for a wet entry", () => {
    setup({ entries: [entry()], links: () => [categoryLink], waiting: new Set(["a"]) })
    expectClass(screen.getByText("Waiting for review"), "bg-[#f2eeff]")
  })

  it("says Preview, not applied on the agent band for a dry entry", () => {
    setup({
      entries: [entry({ dry: true })],
      links: () => [categoryLink],
      waiting: new Set(["a"]),
    })
    expectClass(screen.getByText("Preview, not applied"), "bg-agent")
    expect(screen.queryByText("Waiting for review")).toBeNull()
  })

  it.each([
    ["approved", "Approved"],
    ["undone", "Undone"],
    ["applied", "Applied"],
    ["discarded", "Discarded"],
  ] as const)("says %s in plain words once it is not waiting", (outcome, text) => {
    setup({ entries: [entry({ outcome })], links: () => [categoryLink] })
    expect(screen.getByText(text)).not.toBeNull()
  })

  it("puts the state on the card's last line, under the link rows", () => {
    setup({
      entries: [entry({ outcome: "approved" })],
      links: () => [categoryLink, timelineLink],
    })
    const card = screen.getByText("Approved").parentElement!
    const lines = Array.from(card.children)
    expect(lines.at(-1)?.textContent).toBe("Approved")
    expect(lines).toHaveLength(3)
  })

  it("shows a state with no links in a card of its own", () => {
    setup({ entries: [entry({ outcome: "undone" })] })
    expect(screen.getByText("Undone")).not.toBeNull()
  })
})

describe("ChatDrawer rendering", () => {
  it("computes links only for the entry that changed", () => {
    const links = vi.fn((_entry: ChatEntry) => [categoryLink])
    const first = entry({ id: "a" })
    const second = entry({ id: "b", prompt: "Second", text: "Old" })
    const { rerender, props } = setup({ entries: [first, second], links })
    expect(links).toHaveBeenCalledTimes(2)

    rerender(<ChatDrawer {...props} entries={[first, { ...second, text: "New" }]} links={links} />)
    expect(links).toHaveBeenCalledTimes(3)
    expect(screen.getByText("New")).not.toBeNull()
  })

  it("reuses links for entries that did not change when the links function is the same", () => {
    const links = vi.fn((_entry: ChatEntry) => [categoryLink])
    const first = entry({ id: "a" })
    const { rerender, props } = setup({ entries: [first], links })
    rerender(<ChatDrawer {...props} entries={[first, entry({ id: "b", prompt: "B" })]} links={links} />)
    expect(links.mock.calls.map(([entry]) => entry.id)).toEqual(["a", "b"])
  })

  it("passes the latest onShow to the Show buttons without rebuilding rows", () => {
    const firstShow = vi.fn()
    const secondShow = vi.fn()
    const first = entry()
    const { rerender, props } = setup({ entries: [first], links: () => [categoryLink], onShow: firstShow })
    rerender(<ChatDrawer {...props} onShow={secondShow} entries={[first]} />)
    fireEvent.click(screen.getByRole("button", { name: "Show Category" }))
    expect(firstShow).not.toHaveBeenCalled()
    expect(secondShow).toHaveBeenCalledWith(categoryLink)
  })
})

describe("ChatDrawer scrolling", () => {
  const log = () => screen.getByRole("log")

  function fakeLayout(log: HTMLElement, scrollHeight: number, clientHeight: number) {
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: scrollHeight })
    Object.defineProperty(log, "clientHeight", { configurable: true, value: clientHeight })
  }

  it("sticks to the newest entry while the user is at the bottom", () => {
    const first = entry({ id: "a" })
    const { rerender, props } = setup({ entries: [first] })
    fakeLayout(log(), 900, 300)
    rerender(<ChatDrawer {...props} entries={[{ ...first, text: "Longer result" }]} />)
    expect(log().scrollTop).toBe(900)
  })

  it("does not pull the user down once they have scrolled up", () => {
    const first = entry({ id: "a" })
    const { rerender, props } = setup({ entries: [first] })
    fakeLayout(log(), 900, 300)
    log().scrollTop = 100
    fireEvent.scroll(log())
    rerender(<ChatDrawer {...props} entries={[{ ...first, text: "Longer result" }]} />)
    expect(log().scrollTop).toBe(100)
  })

  it("scrolls down for a new entry even when the user has scrolled up", () => {
    const first = entry({ id: "a" })
    const { rerender, props } = setup({ entries: [first] })
    fakeLayout(log(), 900, 300)
    log().scrollTop = 100
    fireEvent.scroll(log())
    rerender(<ChatDrawer {...props} entries={[first, entry({ id: "b", prompt: "Next" })]} />)
    expect(log().scrollTop).toBe(900)
  })

  it("counts being near the bottom as being at it", () => {
    const first = entry({ id: "a" })
    const { rerender, props } = setup({ entries: [first] })
    fakeLayout(log(), 900, 300)
    log().scrollTop = 580
    fireEvent.scroll(log())
    rerender(<ChatDrawer {...props} entries={[{ ...first, text: "Longer" }]} />)
    expect(log().scrollTop).toBe(900)
  })
})
