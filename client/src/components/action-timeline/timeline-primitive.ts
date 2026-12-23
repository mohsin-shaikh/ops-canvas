import {
  announce,
  createChange,
  createPopup,
  createResize,
  createRovingFocus,
  createSelection,
  createViewport,
  definePrimitive,
  popupClose,
  popupContent,
  popupState,
  popupTitle,
  live,
  type ChangeDetails,
  type PopupState,
  type ResizeDraft,
  type Viewport,
} from "@ui-sdk/core"
import { popoverPreset } from "@ui-sdk/core/popover"
import { addWorkdays, applyUpdates, clampHours, toWorkday } from "../../lib/schedule"
import type { CellUpdate, OpsColumn, OpsRow } from "../../types/workspace"
import {
  BLOCK_HEIGHT,
  buildLayout,
  describe,
  dragPatch,
  LANE_PAD,
  patchUpdates,
  type Block,
  type Layout,
  type SchedulePatch,
} from "./timeline-model"

const CHUNK = 400
const PADDING = 16

type EditReason = "drag" | "keyboard" | "form-submit"
type SelectReason = "item-press" | "list-navigation" | "escape-key" | "outside-press"

export type TimelineOptions = {
  columns: OpsColumn[]
  rows: OpsRow[]
  today: string
  selected: string[]
  pending?: ReadonlyMap<string, string>
  preview?: ReadonlyMap<string, string>
  onRowsChange?: (rows: OpsRow[], details: ChangeDetails<EditReason> & { updates: CellUpdate[] }) => void
  onSelectedChange?: (selected: string[], details: ChangeDetails<SelectReason>) => void
  onOpenChange?: (open: boolean, details: ChangeDetails<any>) => void
}

/** The rendered area, quantized so panning rarely renders. */
export type ViewWindow = { zoom: number; left: number; top: number; width: number; height: number }

export type TimelineState = PopupState & {
  columns: OpsColumn[]
  rows: OpsRow[]
  today: string
  selected: string[]
  pending: ReadonlyMap<string, string> | undefined
  preview: ReadonlyMap<string, string> | undefined
  focused: string | null
  viewport: Viewport
  window: ViewWindow
  draft: ResizeDraft | null
  laneOrder: { values: string[] }
  /** What the drag in progress means, written before each draft update. */
  drag: { patch: SchedulePatch }
  /** Positions jump without a transition: during a drag and a zoom. */
  still: boolean
}

export type TimelineView = {
  layout: Layout
  blocks: Block[]
  days: number[]
  window: ViewWindow
  draft: ResizeDraft | null
  patch: SchedulePatch
  selected: string[]
  pending: ReadonlyMap<string, string> | undefined
  preview: ReadonlyMap<string, string> | undefined
  still: boolean
}

const layouts = new WeakMap<OpsRow[], { key: unknown[]; layout: Layout }>()
export function layoutOf(state: Pick<TimelineState, "rows" | "columns" | "today" | "viewport" | "laneOrder">) {
  const key = [state.columns, state.today, state.viewport.zoom, state.laneOrder]
  let hit = layouts.get(state.rows)
  if (!hit || hit.key.some((value, i) => value !== key[i])) {
    const layout = buildLayout(state.rows, state.columns, state.today, state.viewport.zoom, state.laneOrder.values)
    state.laneOrder.values = layout.lanes.map((lane) => lane.value)
    layouts.set(state.rows, (hit = { key, layout }))
  }
  return hit.layout
}

/** The blocks arrows go to from `from`. */
function neighbours(layout: Layout, from: Block) {
  const ordered = [...layout.blocks].sort((a, b) => a.lane - b.lane || a.sub - b.sub || a.x - b.x)
  const at = ordered.indexOf(from)
  const inRow = (block: Block | undefined) =>
    block && block.lane === from.lane && block.sub === from.sub ? block : undefined
  const across = (step: 1 | -1) => {
    for (let i = at + step; ordered[i]; i += step) {
      const first = ordered[i]!
      if (first.lane === from.lane && first.sub === from.sub) continue
      return ordered
        .filter((b) => b.lane === first.lane && b.sub === first.sub)
        .reduce((best, b) => (Math.abs(b.x - from.x) < Math.abs(best.x - from.x) ? b : best))
    }
    return undefined
  }
  return {
    ArrowLeft: inRow(ordered[at - 1]),
    ArrowRight: inRow(ordered[at + 1]),
    ArrowUp: across(-1),
    ArrowDown: across(1),
    Home: ordered[0],
    End: ordered[ordered.length - 1],
  } as Record<string, Block | undefined>
}

/** The block that takes the tab stop first: the earliest from today on. */
function firstStop(layout: Layout) {
  let best: Block | undefined
  const rank = (b: Block) => (b.day >= layout.today ? b.day - layout.today : 1e6 - b.day)
  for (const block of layout.blocks)
    if (!best || rank(block) < rank(best) || (rank(block) === rank(best) && block.y < best.y)) best = block
  return best
}

const viewCache = new WeakMap<Layout, { key: unknown[]; view: TimelineView }>()
function viewOf(state: TimelineState): TimelineView {
  const layout = layoutOf(state)
  const { window: area, draft, selected, pending, preview, still, focused, open, payload } = state
  const key = [area, draft, selected, pending, preview, still, focused, open, payload]
  let hit = viewCache.get(layout)
  if (hit && hit.key.every((value, i) => value === key[i])) return hit.view

  const measured = area.width > 0
  const keep = new Set<string>()
  const current = (focused && layout.byId.get(focused)) || firstStop(layout)
  if (current) {
    keep.add(current.id)
    for (const block of Object.values(neighbours(layout, current))) if (block) keep.add(block.id)
  }
  if (draft) keep.add(draft.key)
  if (open && typeof payload === "string") keep.add(payload)
  const blocks = measured
    ? layout.blocks.filter(
        (b) =>
          keep.has(b.id) ||
          (b.x + b.width >= area.left && b.x <= area.left + area.width &&
            b.y + BLOCK_HEIGHT >= area.top && b.y <= area.top + area.height)
      )
    : layout.blocks
  const from = measured ? Math.max(layout.minDay, Math.floor(area.left / layout.dayWidth)) : layout.minDay
  const to = measured
    ? Math.min(layout.maxDay, Math.ceil((area.left + area.width) / layout.dayWidth))
    : layout.maxDay
  const days = Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)
  const view = { layout, blocks, days, window: area, draft, patch: state.drag.patch, selected, pending, preview, still }
  viewCache.set(layout, { key, view })
  return view
}

type BlockProps = { value: string }

export const timeline = definePrimitive({
  name: "action-timeline",
  options: {
    columns: "value",
    rows: "value",
    today: "string",
    selected: "value",
    pending: "value",
    preview: "value",
    onRowsChange: "callback",
    onSelectedChange: "callback",
    onOpenChange: "callback",
  },
  controlled: ["rows", "selected"],
  state: (options: TimelineOptions): TimelineState => ({
    ...popupState({}),
    columns: options.columns,
    rows: options.rows,
    today: options.today,
    selected: options.selected,
    pending: options.pending, preview: options.preview,
    focused: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    window: { zoom: 1, left: 0, top: 0, width: 0, height: 0 },
    draft: null,
    laneOrder: { values: [] },
    drag: { patch: {} },
    still: false,
  }),
  sync: (options) => ({
    columns: options.columns,
    rows: options.rows,
    today: options.today,
    selected: options.selected,
    pending: options.pending, preview: options.preview,
  }),
  live: ["viewport"],
  api: (context) => {
    const { store } = context
    const change = createChange(context)
    const popup = createPopup(context, { preset: popoverPreset })
    const layout = () => layoutOf(store.get())
    const surface = () => context.element("surface")

    /** Keeps the view on the content; zoom scales time only, so it never moves the lanes. */
    const clamp = (next: Viewport): Viewport => {
      const state = store.get()
      const content = layoutOf({ ...state, viewport: next })
      const el = surface()
      const width = el?.clientWidth ?? 0
      const height = el?.clientHeight ?? 0
      const maxX = -content.minDay * content.dayWidth
      const minX = width ? Math.min(maxX, width - content.maxDay * content.dayWidth) : -Infinity
      const y = next.zoom === state.viewport.zoom ? next.y : state.viewport.y
      const minY = height ? Math.min(0, height - content.height) : -Infinity
      return {
        zoom: next.zoom,
        x: Math.min(maxX, Math.max(minX, next.x)),
        y: Math.min(0, Math.max(minY, y)),
      }
    }

    const viewport = createViewport(context, {
      key: "viewport",
      surface,
      minZoom: () => 0.25,
      maxZoom: () => 4,
      set: (value, details) => {
        const next = clamp(value)
        const now = store.get().viewport
        if (next.x === now.x && next.y === now.y && next.zoom === now.zoom) return false
        return change("viewport", next, details)
      },
    })

    const reveal = (key: string) => {
      const block = layout().byId.get(key)
      const el = surface()
      if (!block || !el?.clientWidth) return
      const { x, y } = viewport.get()
      const span = (at: number, size: number, offset: number, room: number) => {
        const low = PADDING - at
        const high = room - PADDING - at - size
        // A block wider than the view shows its start.
        if (offset < low || size > room - PADDING * 2) return low
        return offset > high ? high : offset
      }
      const nx = span(block.x, block.width, x, el.clientWidth)
      const ny = span(block.y, BLOCK_HEIGHT, y, el.clientHeight)
      if (nx !== x || ny !== y) viewport.panBy(nx - x, ny - y)
    }

    const commit = (updates: CellUpdate[], reason: EditReason, event?: Event) => {
      if (!updates.length) return false
      return change("rows", applyUpdates(store.get().rows, updates), { reason, event, updates })
    }

    let follow: { id: string; reveal: boolean } | undefined
    /** One field change from the keyboard or the form, announced. */
    const apply = (id: string, patch: SchedulePatch, extra: CellUpdate[], reason: EditReason, event?: Event) => {
      const block = layout().byId.get(id)
      if (!block) return
      const updates = [...patchUpdates(block, patch, layout().laneKey), ...extra]
      // The new rows arrive later, so announcing and revealing wait for them.
      follow = { id, reveal: reason !== "drag" }
      if (!commit(updates, reason, event)) follow = undefined
    }

    const resize = createResize(context, {
      // A row that leaves mid-drag keeps its box until the pointer lets go.
      boxes: (state) => {
        const current = layoutOf(state)
        const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {}
        for (const b of current.blocks) boxes[b.id] = { x: b.x, y: b.y, width: b.width, height: BLOCK_HEIGHT }
        if (state.draft && !boxes[state.draft.key]) boxes[state.draft.key] = state.draft.box
        return boxes
      },
      draft: "draft",
      snap: (box, { key, handle, event }) => {
        const current = layout()
        const block = current.byId.get(key)
        if (!block || (handle !== "move" && handle !== "w" && handle !== "e")) return box
        const patch = dragPatch(current, block, handle, box)
        store.get().drag.patch = patch
        const date = patch.date ?? block.date
        const day = date === block.date ? block.day : block.day + Math.round((box.x - block.x) / current.dayWidth)
        const hours = patch.hours ?? block.hours
        let y = block.y
        if (handle === "move") {
          const rect = surface()?.getBoundingClientRect()
          const at = event.clientY - (rect?.top ?? 0) - viewport.get().y
          const found = current.lanes.findIndex((lane) => at < lane.top + lane.height)
          const lane = found < 0 ? current.lanes.length - 1 : found
          if (current.laneKey && lane !== block.lane) {
            patch.lane = current.lanes[lane]!.value
            y = current.lanes[lane]!.top + LANE_PAD
          }
        }
        const x = handle === "w" ? block.x + (patch.date ? (block.hours - patch.hours!) / 8 : 0) * current.dayWidth
          : handle === "e" ? block.x
          : day * current.dayWidth
        const width = hours === block.hours ? block.width : Math.max(24, (hours / 8) * current.dayWidth)
        return { x, y, width, height: BLOCK_HEIGHT }
      },
      set: (_value, { event }) => {
        const key = dragging
        const block = key ? layout().byId.get(key) : undefined
        if (!block) return false
        apply(block.id, store.get().drag.patch, [], "drag", event)
        // The rows are the source of the box, so there's nothing for resize to keep.
        return true
      },
      label: (key) => layout().byId.get(key)?.customer,
      message: ({ label }) => `${label} dropped.`,
    })
    let dragging: string | undefined

    const startDrag = (event: PointerEvent, key: string, handle: "move" | "w" | "e", el: HTMLElement) => {
      if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey) return
      store.get().drag.patch = {}
      dragging = key
      resize.pointerdown(event, key, handle, el)
    }

    const roving = createRovingFocus<TimelineState, BlockProps>(context, {
      slot: "block",
      key: "focused",
      preferred: (item) => item.key === firstStop(layout())?.id,
      reveal,
      move: (event, { from }) => {
        const block = layout().byId.get(from.key)
        if (!block || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
          return undefined
        return neighbours(layout(), block)[event.key]?.id ?? from.key
      },
    })

    const known = () => store.get().selected.filter((id) => layout().byId.has(id))
    const selection = createSelection<TimelineOptions, TimelineState, "selected", SelectReason>(context, {
      key: "selected",
      set: (value, details) =>
        change("selected", value.filter((id) => layout().byId.has(id)), details),
      order: () =>
        [...layout().blocks].sort((a, b) => a.lane - b.lane || a.day - b.day || a.sub - b.sub).map((b) => b.id),
      multiple: () => true,
    })
    const clearSelection = (reason: SelectReason, event: Event) => {
      selection.setAnchor(null)
      if (known().length || store.get().selected.length) change("selected", [], { reason, event })
    }

    const open = (id: string) => {
      const anchor = context.element("block", id)
      if (anchor) void popup.open({ payload: id, anchor })
    }

    let pressedFrom: string | null = null
    const press = (id: string, event?: Event) => {
      const mouse = event as MouseEvent | undefined
      // A pointer focuses the block before the click, so the range starts from before the press.
      const previous = pressedFrom ?? store.get().focused
      pressedFrom = null
      roving.focus(id)
      if (mouse?.shiftKey) selection.extend(id, { from: previous, reason: "item-press", event: mouse })
      else if (mouse?.metaKey || mouse?.ctrlKey) selection.toggle(id, { reason: "item-press", event: mouse })
      else {
        selection.choose(id, { reason: "item-press", event: mouse })
        open(id)
      }
    }

    const keydown = (event: KeyboardEvent, el: HTMLElement, id: string) => {
      if (event.target !== el || event.defaultPrevented || store.get().draft) return
      if (event.metaKey || event.ctrlKey) return
      const current = layout()
      const block = current.byId.get(id)
      if (!block) return
      if (event.altKey) {
        const side = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0
        const vertical = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0
        if (!side && !vertical) return
        event.preventDefault()
        const lane = current.lanes[block.lane + vertical]
        if (side && event.shiftKey) apply(id, { hours: clampHours(block.hours + side * 0.5) }, [], "keyboard", event)
        else if (side) apply(id, { date: addWorkdays(block.date, side) }, [], "keyboard", event)
        else if (lane && current.laneKey) apply(id, { lane: lane.value }, [], "keyboard", event)
        return
      }
      const moved = roving.keydown(event, el)
      if (moved) {
        if (moved.shift) selection.extend(moved.key, { from: moved.from, reason: "list-navigation", event })
        else selection.setAnchor(moved.key)
        return
      }
      if (event.key === "Enter") {
        event.preventDefault()
        open(id)
      } else if (event.key === " ") {
        event.preventDefault()
        selection.toggle(id, { reason: "item-press", event })
      } else if (event.key === "Escape" && store.get().selected.length) {
        event.preventDefault()
        clearSelection("escape-key", event)
      }
    }

    /** Saves the quick-edit form: only fields that differ from what it opened with. */
    const save = (id: string, values: SchedulePatch, cells: CellUpdate[], event?: Event) => {
      const date = values.date === undefined ? undefined : toWorkday(values.date)
      apply(id, { ...values, date }, cells, "form-submit", event)
      popup.close()
      roving.focus(id)
    }

    let zoom = store.get().viewport.zoom
    let timer: ReturnType<typeof setTimeout> | undefined
    context.onDestroy(() => clearTimeout(timer))
    const measure = () => {
      const el = surface()
      const { viewport: view, window: area } = store.get()
      const width = el?.clientWidth ? (Math.ceil(el.clientWidth / CHUNK) + 2) * CHUNK : 0
      const next = {
        zoom: view.zoom,
        left: (Math.floor(-view.x / CHUNK) - 1) * CHUNK,
        top: (Math.floor(-view.y / CHUNK) - 1) * CHUNK,
        width,
        height: (Math.ceil((el?.clientHeight ?? 0) / CHUNK) + 2) * CHUNK,
      }
      if (Object.entries(next).some(([k, v]) => area[k as keyof ViewWindow] !== v)) store.set({ window: next })
    }
    const hold = () => {
      clearTimeout(timer)
      timer = undefined
      if (!store.get().still) store.set({ still: true })
      if (!store.get().draft) timer = setTimeout(() => store.set({ still: false }), 80)
    }
    let seen = store.get()
    context.onDestroy(
      store.subscribe(() => {
        const state = store.get()
        const before = seen
        seen = state
        if (state.viewport.zoom !== zoom) {
          zoom = state.viewport.zoom
          hold()
        }
        if (state.draft !== before.draft && !state.draft !== !before.draft) hold()
        if (state.viewport !== before.viewport) measure()
        if (state.rows !== before.rows || state.columns !== before.columns) {
          const current = layout()
          if (state.focused && !current.byId.has(state.focused)) store.set({ focused: null })
          const anchored = selection.anchor()
          if (anchored && !current.byId.has(anchored)) selection.setAnchor(null)
          if (state.open && !current.byId.has(state.payload as string)) popup.close()
          roving.check()
          const moved = follow && current.byId.get(follow.id)
          if (moved) {
            announce(`Updated ${describe(moved, current)}`)
            if (follow!.reveal) queueMicrotask(() => reveal(moved.id))
          }
          follow = undefined
          const next = clamp(state.viewport)
          if (next.x !== state.viewport.x || next.y !== state.viewport.y) store.set({ viewport: next })
          measure()
        }
      })
    )

    return {
      ...popup,
      viewport,
      resize,
      roving,
      press,
      keydown,
      save,
      startDrag,
      pointerdown(event: PointerEvent, id: string, el: HTMLElement) {
        pressedFrom = store.get().focused
        startDrag(event, id, "move", el)
      },
      clearSelection,
      reveal,
      measure,
      today() {
        viewport.setViewport({ ...viewport.get(), x: 0 })
      },
      zoomBy(factor: number) {
        viewport.zoomBy(factor)
      },
    }
  },
  slots: (slot) => ({
    root: slot({
      on: {
        keydown: (event, { api }) => {
          const target = event.target as HTMLElement
          if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
          if (target.closest("input, textarea, select, [role=dialog]")) return
          api.viewport.keydown(event)
        },
      },
    }),
    header: slot<{}, { view: TimelineView }>({
      state: (state) => ({ view: viewOf(state) }),
    }),
    headerTrack: slot({
      live: live((state: TimelineState) => ({ style: `transform: translateX(${state.viewport.x}px)` })),
    }),
    lanes: slot<{}, { view: TimelineView }>({
      state: (state) => ({ view: viewOf(state) }),
      on: { wheel: (event, { api }) => api.viewport.wheel(event) },
    }),
    lanesTrack: slot({
      live: live((state: TimelineState) => ({ style: `transform: translateY(${state.viewport.y}px)` })),
    }),
    surface: slot({
      on: {
        wheel: (event, { api }) => api.viewport.wheel(event),
        pointerdown: (event, { api }) => {
          if (!(event.target as Element).closest("[role=option]")) api.viewport.pointerdown(event)
        },
        click: (event, { api }) => {
          if (!(event.target as Element).closest("[role=option], [role=dialog]"))
            api.clearSelection("outside-press", event)
        },
      },
      bind: (el, { api }) => {
        const observer = new ResizeObserver(() => api.measure())
        observer.observe(el)
        // Focus and find in page may scroll a clipped element; the viewport owns position.
        const unscroll = () => el.scrollTo?.(0, 0)
        el.addEventListener("scroll", unscroll)
        const unpan = api.viewport.bindPan(el)
        return () => {
          observer.disconnect()
          el.removeEventListener("scroll", unscroll)
          unpan()
        }
      },
    }),
    world: slot<{}, { view: TimelineView }>({
      role: "listbox",
      keys: { none: "The blocks handle keys." },
      attrs: () => ({ "aria-multiselectable": "true" }),
      state: (state) => ({ view: viewOf(state) }),
      live: live((state: TimelineState) => ({
        style: `transform: translate(${state.viewport.x}px, ${state.viewport.y}px)`,
      })),
    }),
    block: slot<BlockProps>({
      role: "option",
      focus: "roving",
      keys: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " ", "Escape"],
      props: { value: "string" },
      attrs: (state, part) => ({
        tabindex: part.api.roving.tabIndex(state, part),
        "aria-selected": String(state.selected.includes(part.key)),
        "data-dragging": state.draft?.key === part.key ? "" : undefined,
      }),
      press: ({ api, key }, event) => api.press(key, event),
      on: {
        keydown: (event, { el, api, key }) => api.keydown(event, el!, key),
        pointerdown: (event, { el, api, key }) => api.pointerdown(event, key, el!),
      },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
    handle: slot<{ value: string; row: string; edge: string }>({
      props: { value: "string", row: "string", edge: "string" },
      attrs: (_state, { props, api }) => ({
        "aria-hidden": "true",
        ...api.resize.handleAttrs(props.edge as "w" | "e"),
      }),
      on: {
        pointerdown: (event, { el, api, props }) => {
          event.stopPropagation()
          api.startDrag(event, props.row, props.edge as "w" | "e", el!)
        },
      },
    }),
    content: popupContent(slot),
    title: popupTitle(slot),
    close: popupClose(slot),
  }),
  agent: { actions: ["today", "zoomBy"] },
})
