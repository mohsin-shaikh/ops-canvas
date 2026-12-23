import { memo, useCallback, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react"
import { button } from "../agent-panel/agent-runner"
import type { ChatEntry, ChatLink, ChatOutcome } from "../../types/chat"
import { ArrowCounterClockwiseIcon, ArrowRightIcon, CalendarDotsIcon, CheckIcon, ChecksIcon, ClockIcon, FlaskIcon, FlowArrowIcon, NotePencilIcon, TableIcon, TrashIcon, XIcon, type Icon } from "../icons"

export interface ChatDrawerProps {
  entries: ChatEntry[]
  /** Should return the same array for the same entry; the rows reuse it to skip work. */
  links(entry: ChatEntry): ChatLink[]
  /** Entries with changes still waiting for review or in the preview. */
  waiting: ReadonlySet<string>
  onShow(link: ChatLink): void
  onNewChat(): void
  /** True while the agent works. */
  newChatDisabled: boolean
  onClose(): void
  /** The composer, fixed at the bottom. */
  children: ReactNode
}

const viewIcons: Record<ChatLink["target"]["view"], Icon> = {
  grid: TableIcon,
  timeline: CalendarDotsIcon,
  automation: FlowArrowIcon,
}

const outcomeIcons: Record<ChatOutcome, Icon> = {
  approved: ChecksIcon,
  undone: ArrowCounterClockwiseIcon,
  applied: CheckIcon,
  discarded: TrashIcon,
}

const outcomeText: Record<ChatOutcome, string> = {
  approved: "Approved",
  undone: "Undone",
  applied: "Applied",
  discarded: "Discarded",
}

/** The card's last line, in plain words, or undefined when there is no state to show. */
function stateOf(entry: ChatEntry, waiting: boolean) {
  if (entry.status === "working") return undefined
  if (waiting) {
    return entry.dry
      ? { text: "Preview, not applied", icon: FlaskIcon, className: "bg-agent" }
      : { text: "Waiting for review", icon: ClockIcon, className: "bg-[#f2eeff]" }
  }
  return entry.outcome ? { text: outcomeText[entry.outcome], icon: outcomeIcons[entry.outcome], className: "" } : undefined
}

interface RowProps {
  entry: ChatEntry
  links: ChatLink[]
  waiting: boolean
  onShow(link: ChatLink): void
}

function ViewIcon({ view }: { view: ChatLink["target"]["view"] }) {
  const Glyph = viewIcons[view]
  return <Glyph size={14} className="text-muted" />
}

const Row = memo(function Row({ entry, links, waiting, onShow }: RowProps) {
  const state = stateOf(entry, waiting)
  const working = entry.status === "working"
  const resultClass =
    entry.status === "error" ? "text-red-700" : working ? "text-muted" : "text-ink"

  return (
    <li className="flex flex-col gap-2">
      <p className="ml-auto max-w-[85%] rounded-lg bg-accent-soft px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {entry.prompt}
      </p>
      <div className="flex flex-col gap-1.5">
        {entry.dry && (
          <span className="inline-flex items-center gap-1 self-start rounded-sm border border-dashed border-[#8a5a00] bg-agent px-1.5 text-[11px] leading-4">
            <FlaskIcon size={12} />
            Dry run
          </span>
        )}
        <p className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${resultClass}`}>
          {working ? "Working…" : entry.text}
        </p>
        {(links.length > 0 || state) && (
          <div className="overflow-hidden rounded-lg border border-line">
            {links.map((link) => (
              <div key={link.id} className="flex items-center gap-2 border-t border-line px-3 py-1.5 first:border-t-0">
                <ViewIcon view={link.target.view} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{link.label}</span>
                <span className="min-w-0 text-muted">{link.detail}</span>
                <button
                  type="button"
                  aria-label={`Show ${link.label}`}
                  onClick={() => onShow(link)}
                  className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-sm px-1.5 text-accent hover:bg-accent-soft"
                >
                  Show
                  <ArrowRightIcon size={12} />
                </button>
              </div>
            ))}
            {state && (
              <div className={`flex items-center gap-2 border-t border-line px-3 py-1.5 ${state.className}`}>
                <state.icon size={14} className="text-muted" />
                {state.text}
              </div>
            )}
          </div>
        )}
      </div>
    </li>
  )
})

/** Chat beside the sheet: requests, their results and links to what they changed. */
export function ChatDrawer({
  entries,
  links,
  waiting,
  onShow,
  onNewChat,
  newChatDisabled,
  onClose,
  children,
}: ChatDrawerProps) {
  const logRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const newestId = useRef<string | undefined>(undefined)

  // Links are cached per entry object, so an entry that did not change keeps its links array.
  const linkCache = useMemo(() => new WeakMap<ChatEntry, ChatLink[]>(), [links])
  const linksOf = (entry: ChatEntry) => {
    let found = linkCache.get(entry)
    if (!found) {
      found = links(entry)
      linkCache.set(entry, found)
    }
    return found
  }

  // The parent's handler can change every render; the rows get one that never does.
  const showRef = useRef(onShow)
  useLayoutEffect(() => {
    showRef.current = onShow
  })
  const show = useCallback((link: ChatLink) => showRef.current(link), [])

  // Stay at the newest entry while the user is at the bottom; a new entry always scrolls down.
  useLayoutEffect(() => {
    const log = logRef.current
    if (!log) return
    const newest = entries.at(-1)?.id
    const added = newest !== newestId.current
    newestId.current = newest
    if (added || atBottom.current) {
      log.scrollTop = log.scrollHeight
      atBottom.current = true
    }
  }, [entries])

  const onScroll = () => {
    const log = logRef.current
    if (log) atBottom.current = log.scrollHeight - log.scrollTop - log.clientHeight < 32
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented) onClose()
  }

  return (
    <aside
      aria-label="Chat"
      onKeyDown={onKeyDown}
      className="flex h-full flex-col border-l border-line bg-surface"
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
        <h2 className="mr-auto text-sm font-semibold">Chat</h2>
        <button
          type="button"
          className={button}
          disabled={newChatDisabled || entries.length === 0}
          onClick={onNewChat}
        >
          <NotePencilIcon size={14} />
          New chat
        </button>
        <button type="button" className={button} onClick={onClose}>
          <XIcon size={14} />
          Close
        </button>
      </header>

      <div
        ref={logRef}
        role="log"
        aria-live="off"
        aria-label="Chat log"
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-3"
      >
        {entries.length === 0 ? (
          <p className="text-muted">
            Ask for a change to the sheet, timeline or flow. Your requests and their results stay here.
          </p>
        ) : (
          <ol role="list" className="flex flex-col gap-4">
            {entries.map((entry) => (
              <Row
                key={entry.id}
                entry={entry}
                links={linksOf(entry)}
                waiting={waiting.has(entry.id)}
                onShow={show}
              />
            ))}
          </ol>
        )}
      </div>

      <div className="shrink-0 border-t border-line p-3">{children}</div>
    </aside>
  )
}
