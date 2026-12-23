import {
  createChange,
  createFocusRecovery,
  createInlineEdit,
  createRovingFocus,
  createSelection,
  createTypeahead,
  createVirtualizer,
  definePrimitive,
  isComposing,
  isTypeaheadKey,
  type ChangeDetails,
  type VirtualItem,
} from "@ui-sdk/core"
import type { CellRef, CellUpdate, EditSource, OpsColumn, OpsRow } from "../../types/workspace"

export const ROW_HEIGHT = 34
export const HEADER = "\u001eheader"
export const ROW_HEADER = "\u001erow"
const SEP = "\u001f"
const PAGE = 10

export const cellKey = (rowId: string, columnKey: string) => `${rowId}${SEP}${columnKey}`
export const parseKey = (key: string): CellRef => {
  const [rowId = "", columnKey = ""] = key.split(SEP)
  return { rowId, columnKey }
}

type EditReason = "cell-edit" | "toggle" | "clear" | "imperative"
type SelectReason = "item-press" | "list-navigation" | "select-all" | "escape-key" | "imperative"

export type RowsDetails = ChangeDetails<EditReason> & { update: CellUpdate; editSource: EditSource }

export type OpsGridOptions = {
  columns: OpsColumn[]
  rows: OpsRow[]
  selected: string[]
  onRowsChange?: (rows: OpsRow[], details: RowsDetails) => void
  onSelectedChange?: (selected: string[], details: ChangeDetails<SelectReason>) => void
}

type State = {
  columns: OpsColumn[]
  rows: OpsRow[]
  selected: string[]
  focused: string | null
  editing: string | null
  items: VirtualItem[]
  size: number
  flash: Record<string, "a" | "b">
}

type CellProps = { value: string; row: string; column: string }

const sets = new WeakMap<string[], Set<string>>()
const has = (selected: string[], key: string) => {
  let set = sets.get(selected)
  if (!set) sets.set(selected, (set = new Set(selected)))
  return set.has(key)
}

const rowIndexes = new WeakMap<OpsRow[], Map<string, number>>()
const rowIndex = (rows: OpsRow[], id: string) => {
  let map = rowIndexes.get(rows)
  if (!map) rowIndexes.set(rows, (map = new Map(rows.map((row, i) => [row.id, i]))))
  return map.get(id) ?? -1
}

/** -1 is the header row or the row-header column; undefined means the key is stale. */
function locate(state: State, key: string) {
  const { rowId, columnKey } = parseKey(key)
  const r = rowId === HEADER ? -1 : rowIndex(state.rows, rowId)
  const c = columnKey === ROW_HEADER ? -1 : state.columns.findIndex((col) => col.key === columnKey)
  if ((r < 0 && rowId !== HEADER) || (c < 0 && columnKey !== ROW_HEADER)) return undefined
  return { r, c, rowId, columnKey }
}

const keyAt = (state: State, r: number, c: number) =>
  cellKey(r < 0 ? HEADER : state.rows[r]!.id, c < 0 ? ROW_HEADER : state.columns[c]!.key)

/** Cells of a rectangle, ordered so `from` is first and `to` is last. */
function rect(state: State, from: { r: number; c: number }, to: { r: number; c: number }) {
  const span = (a: number, b: number) =>
    Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => a + (b < a ? -i : i))
  const columns = span(from.c, to.c)
  return span(from.r, to.r).flatMap((r) => columns.map((c) => keyAt(state, r, c)))
}

export const rowIsSelected = (state: Pick<State, "selected" | "columns">, rowId: string) =>
  state.columns.length > 0 && state.columns.every((col) => has(state.selected, cellKey(rowId, col.key)))

export const opsGrid = definePrimitive({
  name: "ops-grid",
  options: {
    columns: "value",
    rows: "value",
    selected: "value",
    onRowsChange: "callback",
    onSelectedChange: "callback",
  },
  controlled: ["rows", "selected"],
  state: (options: OpsGridOptions): State => ({
    columns: options.columns,
    rows: options.rows,
    selected: options.selected,
    focused: null,
    editing: null,
    items: [],
    size: options.rows.length * ROW_HEIGHT,
    flash: {},
  }),
  sync: (options) => ({ columns: options.columns, rows: options.rows, selected: options.selected }),
  api: (context) => {
    const { store } = context
    const change = createChange(context)
    const typeahead = createTypeahead()

    const virtual = createVirtualizer({
      count: () => store.get().rows.length,
      key: (index) => store.get().rows[index]?.id ?? String(index),
      estimate: () => ROW_HEIGHT,
      scrollMargin: ROW_HEIGHT,
      overscan: 6,
      // The focused and edited rows stay rendered, so focus never falls to the page.
      keep: () => {
        const { rows, focused, editing } = store.get()
        return [focused, editing]
          .map((key) => (key ? rowIndex(rows, parseKey(key).rowId) : -1))
          .filter((index) => index >= 0)
      },
    })
    const reveal = (key: string) => {
      const at = locate(store.get(), key)
      if (at && at.r >= 0) virtual.scrollToIndex(at.r)
    }

    const home = (item: { props: CellProps }) =>
      item.props.row === store.get().rows[0]?.id && item.props.column === store.get().columns[0]?.key

    const roving = createRovingFocus<State, CellProps>(context, {
      slot: "cell",
      key: "focused",
      preferred: home,
      claims: (state, item) =>
        item.props.row === state.rows[0]?.id && item.props.column === state.columns[0]?.key,
      reveal,
      move: (event, { from, rtl }) => {
        const state = store.get()
        const at = locate(state, from.key)
        if (!at) return undefined
        const lastRow = state.rows.length - 1
        const lastColumn = state.columns.length - 1
        const corner = event.ctrlKey || event.metaKey
        const step = rtl ? -1 : 1
        const to: [number, number] | undefined =
          event.key === "ArrowRight" ? [at.r, at.c + step]
          : event.key === "ArrowLeft" ? [at.r, at.c - step]
          : event.key === "ArrowDown" ? [corner ? lastRow : at.r + 1, at.c]
          : event.key === "ArrowUp" ? [corner ? 0 : at.r - 1, at.c]
          : event.key === "PageDown" ? [Math.min(lastRow, at.r + PAGE), at.c]
          : event.key === "PageUp" ? [Math.max(0, at.r - PAGE), at.c]
          : event.key === "Home" ? [corner ? 0 : at.r, 0]
          : event.key === "End" ? [corner ? lastRow : at.r, lastColumn]
          : undefined
        if (!to) return undefined
        const [r, c] = to
        return r >= -1 && r <= lastRow && c >= -1 && c <= lastColumn ? keyAt(state, r, c) : from.key
      },
    })

    const recovery = createFocusRecovery<CellProps>({
      fallback: () => {
        const { rows, columns } = store.get()
        if (!rows[0] || !columns[0]) return undefined
        return context.element("cell", cellKey(rows[0].id, columns[0].key))
      },
    })

    // createChange doesn't write controlled state, so writes made before the app
    // rerenders build on the last one instead of the stale rows.
    let pending: { base: OpsRow[]; next: OpsRow[] } | undefined
    const currentRows = () => {
      const { rows } = store.get()
      return pending?.base === rows ? pending.next : rows
    }
    const read = (key: string) => {
      const { rowId, columnKey } = parseKey(key)
      const rows = currentRows()
      return rows[rowIndex(rows, rowId)]?.cells[columnKey] ?? ""
    }

    const write = (updates: CellUpdate[], reason: EditReason, editSource: EditSource, event?: Event) => {
      const base = store.get().rows
      const next = currentRows().slice()
      const applied = updates.filter((update) => {
        const index = rowIndex(base, update.rowId)
        const row = next[index]
        if (!row) return false
        next[index] = { ...row, cells: { ...row.cells, [update.columnKey]: update.value } }
        return true
      })
      for (const update of applied) {
        if (change("rows", next, { reason, event, update, editSource })) pending = { base, next }
      }
    }

    const emit = (selected: string[], reason: SelectReason, event?: Event) =>
      change("selected", selected, { reason, event })

    let rectangle: string[] | undefined
    const selection = createSelection(context, {
      key: "selected",
      set: (value, details) => change("selected", value, details),
      order: () => {
        if (rectangle) return rectangle
        const { rows, columns } = store.get()
        return rows.flatMap((row) => columns.map((col) => cellKey(row.id, col.key)))
      },
      multiple: () => true,
    })

    let last: string | null = null
    const extend = (to: string, from: string, additive: boolean, reason: SelectReason, event?: Event) => {
      const state = store.get()
      const anchored = selection.anchor()
      const anchor = anchored && locate(state, anchored) ? anchored : from
      const a = locate(state, anchor)
      const b = locate(state, to)
      if (!a || !b) return
      rectangle = rect(state, a, b)
      selection.extend(to, { from: anchor, additive, reason, event })
      rectangle = undefined
    }

    /** Selects whole rows and/or columns from a header. */
    const region = (key: string, event?: Event) => {
      const state = store.get()
      const at = locate(state, key)
      if (!at || !state.rows.length || !state.columns.length) return
      const mods = event as MouseEvent | undefined
      const lastRow = state.rows.length - 1
      const lastColumn = state.columns.length - 1
      if (at.r < 0 && at.c < 0) return selection.toggleAll({ reason: "select-all", event })
      const anchored = selection.anchor()
      const anchor = mods?.shiftKey && anchored ? locate(state, anchored) : undefined
      const start = at.r < 0 ? { r: 0, c: anchor?.c ?? at.c } : { r: anchor?.r ?? at.r, c: 0 }
      const end = at.r < 0 ? { r: lastRow, c: at.c } : { r: at.r, c: lastColumn }
      const keys = rect(state, start, end)
      if (mods?.metaKey || mods?.ctrlKey) {
        const remove = keys.every((k) => has(state.selected, k))
        const next = new Set(state.selected)
        for (const k of keys) remove ? next.delete(k) : next.add(k)
        emit([...next], "item-press", event)
        selection.setAnchor(null)
        return
      }
      selection.setAnchor(keys[0]!)
      rectangle = keys
      selection.extend(keys[keys.length - 1]!, { additive: false, reason: "item-press", event })
      rectangle = undefined
    }

    const columnType = (key: string) =>
      store.get().columns.find((col) => col.key === parseKey(key).columnKey)?.type

    const toggle = (key: string, event?: Event) =>
      write(
        [{ ...parseKey(key), value: read(key) === "true" ? "false" : "true" }],
        "toggle",
        "user",
        event
      )

    let opened = ""
    const edit = createInlineEdit(context, {
      key: "editing",
      value: read,
      commit: (key, text, { event }) => {
        // An untouched editor must not overwrite a value that changed under it.
        if (text !== opened) write([{ ...parseKey(key), value: text }], "cell-edit", "user", event)
        return true
      },
    })

    const startEdit = (key: string, reason: "edit-key" | "double-click", event: Event) => {
      const at = locate(store.get(), key)
      if (!at || at.r < 0 || at.c < 0) return
      if (columnType(key) === "boolean") {
        if (reason === "edit-key") toggle(key, event)
        return
      }
      event.preventDefault()
      opened = read(key)
      edit.start(key, { reason, event })
    }

    const goTo = (key: string) => {
      last = key
      reveal(key)
      roving.focus(key)
    }

    const press = (key: string, event?: Event) => {
      const at = locate(store.get(), key)
      if (!at || store.get().editing === key) return
      const mods = event as MouseEvent | undefined
      const previous = last
      roving.focus(key)
      last = key
      if (at.r < 0 || at.c < 0) return region(key, event)
      if (mods?.shiftKey) extend(key, previous ?? key, true, "item-press", event)
      else if (mods?.metaKey || mods?.ctrlKey) selection.toggle(key, { reason: "item-press", event })
      else selection.choose(key, { reason: "item-press", event })
    }

    const keydown = (event: KeyboardEvent, el: HTMLElement, key: string) => {
      if (event.target !== el || isComposing(event) || event.defaultPrevented) return
      const state = store.get()
      const at = locate(state, key)
      if (!at) return
      const data = at.r >= 0 && at.c >= 0
      const mod = event.ctrlKey || event.metaKey

      const moved = roving.keydown(event, el)
      if (moved) {
        const to = locate(store.get(), moved.key)
        last = moved.key
        if (moved.shift && data && to && to.r >= 0 && to.c >= 0) {
          extend(moved.key, moved.from, false, "list-navigation", event)
        } else selection.setAnchor(null)
        return
      }

      if (mod && event.key.toLowerCase() === "a") {
        event.preventDefault()
        selection.toggleAll({ reason: "select-all", event })
      } else if (event.key === "Escape") {
        if (!state.selected.length) return
        event.preventDefault()
        emit([], "escape-key", event)
        selection.setAnchor(null)
      } else if (event.key === " " && (mod || event.shiftKey) && data) {
        event.preventDefault()
        region(event.shiftKey ? cellKey(at.rowId, ROW_HEADER) : cellKey(HEADER, at.columnKey))
      } else if (isTypeaheadKey(event) && (event.key !== " " || typeahead.active())) {
        event.preventDefault()
        const first = state.columns[0]?.key
        if (!first) return
        const found = typeahead(
          event.key,
          state.rows.map((row) => row.cells[first] ?? ""),
          at.r
        )
        if (found !== -1) goTo(keyAt(state, found, Math.max(at.c, 0)))
      } else if (event.key === " ") {
        event.preventDefault()
        if (!data) region(key, event)
        else if (columnType(key) === "boolean") toggle(key, event)
        else selection.choose(key, { reason: "item-press", event })
      } else if (event.key === "Enter" || event.key === "F2") {
        event.preventDefault()
        if (!data) region(key, event)
        else startEdit(key, "edit-key", event)
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault()
        const targets = state.selected.length ? state.selected : data ? [key] : []
        write(
          targets.filter((k) => read(k) !== "").map((k) => ({ ...parseKey(k), value: "" })),
          "clear",
          "user",
          event
        )
      }
    }

    const inputKeydown = (event: KeyboardEvent) => {
      const state = store.get()
      const key = state.editing
      if (!key || isComposing(event)) return
      event.stopPropagation()
      if (!edit.inputKeydown(event)) return
      const at = locate(state, key)
      if (!at || (event.key !== "Enter" && event.key !== "Tab")) return
      event.preventDefault()
      let { r, c } = at
      if (event.key === "Enter") r = Math.min(r + 1, state.rows.length - 1)
      else {
        c += event.shiftKey ? -1 : 1
        if (c >= state.columns.length && r < state.rows.length - 1) [r, c] = [r + 1, 0]
        else if (c < 0 && r > 0) [r, c] = [r - 1, state.columns.length - 1]
        c = Math.max(0, Math.min(c, state.columns.length - 1))
      }
      goTo(keyAt(state, r, c))
    }

    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const flash = (key: string) => {
      const { flash } = store.get()
      store.set({ flash: { ...flash, [key]: flash[key] === "a" ? "b" : "a" } })
      clearTimeout(timers.get(key))
      timers.set(
        key,
        setTimeout(() => {
          const { [key]: _done, ...rest } = store.get().flash
          timers.delete(key)
          store.set({ flash: rest })
        }, 1200)
      )
    }
    context.onDestroy(() => timers.forEach(clearTimeout))

    const sync = () => store.set({ items: virtual.items(), size: virtual.size() })
    context.onDestroy(virtual.subscribe(sync))
    let seen = store.get()
    context.onDestroy(
      store.subscribe(() => {
        const state = store.get()
        const reshaped = state.rows !== seen.rows || state.columns !== seen.columns
        const moved = state.focused !== seen.focused || state.editing !== seen.editing
        seen = state
        if (!reshaped && !moved) return
        if (reshaped) {
          if (state.editing && !locate(state, state.editing)) edit.cancel()
          if (state.focused && !locate(state, state.focused)) store.set({ focused: null })
          if (last && !locate(state, last)) last = null
          roving.check()
        }
        virtual.refresh()
        sync()
      })
    )

    return {
      virtual,
      roving,
      recovery,
      edit,
      press,
      keydown,
      inputKeydown,
      startEdit,
      toggle,
      applyUpdate(update: CellUpdate) {
        write([update], "imperative", "agent")
        flash(cellKey(update.rowId, update.columnKey))
      },
      select(cells: CellRef[]) {
        emit(cells.map((cell) => cellKey(cell.rowId, cell.columnKey)), "imperative")
      },
      clearSelection() {
        emit([], "imperative")
        selection.setAnchor(null)
      },
      focusCell(cell: CellRef) {
        goTo(cellKey(cell.rowId, cell.columnKey))
      },
    }
  },
  slots: (slot) => ({
    root: slot({
      role: "grid",
      keys: { none: "The cells handle keys." },
      attrs: (state) => ({
        "aria-multiselectable": "true",
        "aria-rowcount": String(state.rows.length + 1),
        "aria-colcount": String(state.columns.length + 1),
      }),
      bind: (el, { api }) => api.virtual.connect(el),
    }),
    head: slot({
      role: "row",
      focus: { none: "Its cells take focus." },
      keys: { none: "Its cells handle keys." },
      attrs: () => ({ "aria-rowindex": "1" }),
    }),
    body: slot<{}, { items: VirtualItem[]; size: number }>({
      role: "rowgroup",
      state: (state) => ({ items: state.items, size: state.size }),
    }),
    row: slot<{ value: string; index: number }>({
      role: "row",
      focus: { none: "Its cells take focus." },
      keys: { none: "Its cells handle keys." },
      props: { value: "string", index: "number" },
      attrs: (_state, { props }) => ({ "aria-rowindex": String(props.index + 2) }),
    }),
    cell: slot<CellProps, { editing: boolean; selected: boolean }>({
      role: (_state, { props }) =>
        props.row === HEADER ? "columnheader" : props.column === ROW_HEADER ? "rowheader" : "gridcell",
      roles: ["columnheader", "rowheader", "gridcell"],
      focus: "roving",
      keys: [
        "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown",
        "Enter", "F2", " ", "Escape", "Delete", "Backspace",
      ],
      props: { value: "string", row: "string", column: "string" },
      attrs: (state, part) => {
        const { row, column } = part.props
        const selected =
          row === HEADER
            ? undefined
            : column === ROW_HEADER
              ? rowIsSelected(state, row)
              : has(state.selected, part.key)
        return {
          tabindex: part.api.roving.tabIndex(state, part),
          "aria-colindex": String(
            column === ROW_HEADER ? 1 : state.columns.findIndex((col) => col.key === column) + 2
          ),
          "aria-selected": selected === undefined ? undefined : String(selected),
          "data-selected": selected ? "" : undefined,
          "data-agent": state.flash[part.key],
          "data-editing": state.editing === part.key ? "" : undefined,
        }
      },
      state: (state, part) => ({
        editing: state.editing === part.key,
        selected:
          part.props.column === ROW_HEADER
            ? rowIsSelected(state, part.props.row)
            : has(state.selected, part.key),
      }),
      press: ({ api, key }, event) => api.press(key, event),
      on: {
        keydown: (event, { el, api, key }) => api.keydown(event, el!, key),
        dblclick: (event, { api, key }) => api.startEdit(key, "double-click", event),
      },
      bind: (el, part) => {
        const cleanups = [part.api.roving.bind(el, part), part.api.recovery.bind(el, part)]
        return () => cleanups.forEach((cleanup) => cleanup())
      },
    }),
    toggle: slot<{ value: string; checked: boolean }>({
      role: "switch",
      focus: { none: "The cell takes focus and Space toggles." },
      props: { value: "string", checked: "boolean" },
      attrs: (_state, { props }) => ({
        type: "button",
        tabindex: "-1",
        "aria-checked": String(props.checked),
      }),
      press: ({ api, key }, event) => {
        event?.stopPropagation()
        api.roving.focus(key)
        api.toggle(key, event)
      },
      // Keeps focus on the cell rather than the control inside it.
      on: { mousedown: (event) => event.preventDefault() },
    }),
    input: slot({
      on: {
        keydown: (event, { api }) => api.inputKeydown(event),
        focusout: (event, { api }) => void api.edit.end("focus-out", event),
      },
      bind: (el, { api }) => api.edit.bindInput(el as HTMLInputElement),
    }),
  }),
  agent: { actions: ["applyUpdate", "select", "clearSelection", "focusCell"] },
})
