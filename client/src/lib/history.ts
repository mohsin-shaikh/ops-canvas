import type { CellChange, CellUpdate } from "../types/workspace"

/** Immutable string map split into shards, so a write copies ~1/64th of it, not all of it. */
class ShardMap<V> implements ReadonlyMap<string, V> {
  private constructor(
    private readonly shards: readonly (ReadonlyMap<string, V> | undefined)[],
    readonly size: number
  ) {}

  static empty<V>() {
    return new ShardMap<V>(new Array(64).fill(undefined), 0)
  }

  private static slot(key: string) {
    let hash = 0
    for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0
    return hash & 63
  }

  get(key: string) {
    return this.shards[ShardMap.slot(key)]?.get(key)
  }

  has(key: string) {
    return this.shards[ShardMap.slot(key)]?.has(key) ?? false
  }

  set(key: string, value: V) {
    const i = ShardMap.slot(key)
    const shard = new Map(this.shards[i])
    const size = this.size + (shard.has(key) ? 0 : 1)
    const shards = this.shards.slice()
    shards[i] = shard.set(key, value)
    return new ShardMap(shards, size)
  }

  delete(key: string) {
    if (!this.has(key)) return this
    const i = ShardMap.slot(key)
    const shard = new Map(this.shards[i])
    shard.delete(key)
    const shards = this.shards.slice()
    shards[i] = shard
    return new ShardMap(shards, this.size - 1)
  }

  private copy() {
    return new Map(this.shards.flatMap((shard) => (shard ? [...shard] : [])))
  }
  entries() {
    return this.copy().entries()
  }
  keys() {
    return this.copy().keys()
  }
  values() {
    return this.copy().values()
  }
  [Symbol.iterator]() {
    return this.entries()
  }
  forEach(callback: (value: V, key: string, map: ReadonlyMap<string, V>) => void) {
    this.copy().forEach((value, key) => callback(value, key, this))
  }
}

/** Newest first; adding is O(1) and older states keep their view. */
type List<T> = { head: T; tail: List<T> } | null

interface Entry {
  seq: number
  change: CellChange
  /** Approved as it was made: it can be undone, but never waits for review. */
  approved: boolean
}

interface Cell {
  /** Agent changes to this cell that can still be undone. */
  chain: List<Entry>
  /** When the user last edited it; agent changes before this are theirs no longer. */
  editedAt: number
}

export interface HistoryState {
  seq: number
  approvedSeq: number
  runs: List<{ runId: string; changes: List<Entry> }>
  cells: ShardMap<Cell>
  pending: ShardMap<string>
}

export const emptyHistory: HistoryState = {
  seq: 0,
  approvedSeq: 0,
  runs: null,
  cells: ShardMap.empty<Cell>(),
  pending: ShardMap.empty<string>(),
}

export const historyKey = (rowId: string, columnKey: string) => `${rowId}:${columnKey}`

/** Agent-changed cells awaiting review -> the value before the earliest unreviewed change. */
export const pending = (state: HistoryState): ReadonlyMap<string, string> => state.pending

export const canUndo = (state: HistoryState) => state.runs !== null
export const lastRunId = (state: HistoryState) => state.runs?.head.runId

export function record(
  state: HistoryState,
  change: CellChange,
  { approved = false }: { approved?: boolean } = {}
): HistoryState {
  if (change.oldValue === change.newValue) return state
  const seq = state.seq + 1
  const entry = { seq, change, approved }
  const key = historyKey(change.rowId, change.columnKey)
  const cell = state.cells.get(key) ?? { chain: null, editedAt: 0 }
  const top = state.runs?.head.runId === change.runId ? state.runs : null
  return {
    ...state,
    seq,
    runs: {
      head: { runId: change.runId, changes: { head: entry, tail: top?.head.changes ?? null } },
      tail: top ? top.tail : state.runs,
    },
    cells: state.cells.set(key, { ...cell, chain: { head: entry, tail: cell.chain } }),
    pending:
      approved || state.pending.has(key) ? state.pending : state.pending.set(key, change.oldValue),
  }
}

export function approveAll(state: HistoryState): HistoryState {
  if (!state.pending.size) return state
  return { ...state, approvedSeq: state.seq, pending: ShardMap.empty<string>() }
}

export function noteUserEdit(state: HistoryState, rowId: string, columnKey: string): HistoryState {
  const key = historyKey(rowId, columnKey)
  const cell = state.cells.get(key)
  if (!cell) return state
  const seq = state.seq + 1
  return {
    ...state,
    seq,
    cells: state.cells.set(key, { ...cell, editedAt: seq }),
    pending: state.pending.delete(key),
  }
}

/**
 * Takes back the most recent run that still has something to restore. Cells the user
 * edited since, or that no longer hold what the run wrote, are left alone.
 */
export function undoLast(
  state: HistoryState,
  read: (rowId: string, columnKey: string) => string | undefined
): { state: HistoryState; updates: CellUpdate[] } {
  let { runs, cells, pending } = state
  const restored = new Map<string, CellUpdate>()
  while (runs && !restored.size) {
    for (let node = runs.head.changes; node; node = node.tail) {
      const { seq, change } = node.head
      const { rowId, columnKey } = change
      const key = historyKey(rowId, columnKey)
      const cell = cells.get(key)!
      const value = restored.get(key)?.value ?? read(rowId, columnKey)
      if (seq > cell.editedAt && value === change.newValue)
        restored.set(key, { rowId, columnKey, value: change.oldValue })
      const chain = cell.chain?.tail ?? null
      cells = cells.set(key, { ...cell, chain })
      const threshold = Math.max(state.approvedSeq, cell.editedAt)
      let before: string | undefined
      for (let left = chain; left && left.head.seq > threshold; left = left.tail)
        if (!left.head.approved) before = left.head.change.oldValue
      pending = before === undefined ? pending.delete(key) : pending.set(key, before)
    }
    runs = runs.tail
  }
  if (runs === state.runs) return { state, updates: [] }
  return { state: { ...state, runs, cells, pending }, updates: [...restored.values()] }
}
