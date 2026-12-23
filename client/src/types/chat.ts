import type { CellRef } from "./workspace"

export type ChatKind = "fill" | "timeline" | "workflow" | "settings" | "flow"

/** What became of a request's changes. */
export type ChatOutcome = "approved" | "undone" | "applied" | "discarded"

/** One request to the agent and its result. */
export interface ChatEntry {
  /** The run id for fills, timeline commands and flows, so a retry updates its entry. */
  id: string
  prompt: string
  kind: ChatKind
  dry: boolean
  status: "working" | "done" | "stopped" | "error"
  /** The result in a sentence, or the error. "" while working. */
  text: string
  /** Cells it changed or previewed, each once. Schedule fields use the "@" column keys. */
  cells: CellRef[]
  /** Canvas steps it added or changed. */
  nodeIds: string[]
  outcome?: ChatOutcome
}

/** A place "Show" goes to. */
export interface ChatLink {
  id: string
  /** Such as "Category" or "Action Timeline". */
  label: string
  /** Such as "10 cells". */
  detail: string
  target:
    | { view: "grid"; cells: CellRef[] }
    | { view: "timeline"; rowIds: string[] }
    | { view: "automation"; nodeIds: string[] }
}
