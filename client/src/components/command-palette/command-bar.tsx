import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "@ui-sdk/react/command"
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogShortcut,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog"
import { useRef, useState } from "react"
import { MagnifyingGlassIcon, PaperPlaneRightIcon, type Icon } from "../icons"

export interface PaletteCommand {
  id: string
  label: string
  keywords?: string
  icon?: Icon
  run(): void
}

export interface CommandBarProps {
  commands: PaletteCommand[]
  /** Shown once the search has text. */
  rows: PaletteCommand[]
  onAsk(prompt: string): void
  askDisabled?: boolean
  className?: string
}

const maxRows = 8
const askValue = "ask-agent"

function matches(command: PaletteCommand, words: string[]) {
  const text = `${command.label} ${command.keywords ?? ""}`.toLowerCase()
  return words.every((word) => text.includes(word))
}

const itemClass =
  "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 data-highlighted:bg-accent-soft data-disabled:text-muted"

export function CommandBar({ commands, rows, onAsk, askDisabled, className }: CommandBarProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const pending = useRef<(() => void) | null>(null)

  const text = query.trim()
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  const shownCommands = commands.filter((command) => matches(command, words))
  const shownRows = words.length ? rows.filter((row) => matches(row, words)).slice(0, maxRows) : []
  const offerAsk = text !== "" && !shownCommands.length && !shownRows.length

  function onAction(value: string) {
    if (value === askValue) pending.current = () => onAsk(text)
    else pending.current = [...commands, ...rows].find((c) => c.id === value)?.run ?? null
    setOpen(false)
  }

  const item = ({ id, label, icon: CommandIcon }: PaletteCommand) => (
    <CommandItem key={id} value={id} className={itemClass}>
      {CommandIcon && <CommandIcon className="text-muted" />}
      {label}
    </CommandItem>
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setQuery("")
        setOpen(next)
      }}
      // Run after the dialog has closed, so focus moved by a command isn't taken back.
      onOpenChangeComplete={(next) => {
        const run = pending.current
        if (next || !run) return
        pending.current = null
        setTimeout(run)
      }}
    >
      <DialogTrigger shortcut="mod+k" className={className}>
        <MagnifyingGlassIcon className="text-muted" />
        Commands
        <DialogShortcut className="text-muted" />
      </DialogTrigger>
      <DialogBackdrop className="fixed inset-0 bg-black/25" />
      <DialogContent className="fixed top-20 left-1/2 m-0 w-[min(560px,calc(100vw-32px))] -translate-x-1/2 rounded-lg border border-line bg-surface p-2 text-ink shadow-xl">
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <Command query={query} onQueryChange={setQuery} filter={false} onAction={onAction}>
          <div className="relative">
            <MagnifyingGlassIcon className="pointer-events-none absolute top-2.5 left-2 text-muted" />
            <CommandInput
              aria-label="Search commands"
              placeholder="Type a command, a row name, or an instruction"
              className="h-9 w-full border-b border-line pr-2 pl-8 text-sm placeholder:text-muted"
            />
          </div>
          <CommandEmpty className="px-2 py-3 text-muted empty:p-0">No commands found.</CommandEmpty>
          <CommandList className="mt-1 max-h-80 overflow-y-auto">
            {shownCommands.map(item)}
            {shownRows.length > 0 && (
              <CommandGroup>
                <CommandGroupLabel className="px-2 pt-2 pb-1 text-muted">Rows</CommandGroupLabel>
                {shownRows.map(item)}
              </CommandGroup>
            )}
            {offerAsk && (
              <CommandItem value={askValue} disabled={askDisabled} className={itemClass}>
                <PaperPlaneRightIcon className="text-muted" />
                <span className="min-w-0">
                  Ask agent: {text}
                  {askDisabled && " (a job is already running)"}
                </span>
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
