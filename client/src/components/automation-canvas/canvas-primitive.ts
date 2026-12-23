import {
  announce,
  createChange,
  createPopup,
  createResize,
  createRovingFocus,
  createSelection,
  createViewport,
  definePrimitive,
  live,
  popupClose,
  popupContent,
  popupState,
  popupTitle,
  type ChangeDetails,
  type PopupState,
  type ResizeDraft,
  type Viewport,
} from "@ui-sdk/core"
import { popoverPreset } from "@ui-sdk/core/popover"
import { addNode, connectError, freeSpot, NODE_HEIGHT, NODE_WIDTH, removeNodes } from "../../lib/workflow"
import type { NodeKind, Workflow, WorkflowNode } from "../../types/workflow"
import {
  applyEdit,
  boundsOf,
  curve,
  defaults,
  detour,
  edgeEnds,
  GRID,
  inPort,
  kindNames,
  neighbour,
  nodeAt,
  outPort,
  readingOrder,
  snap,
  type NodeFields,
} from "./canvas-model"

const FIT_PADDING = { top: 68, left: 32, right: 32, bottom: 56 }
const REVEAL_PADDING = { top: 68, left: 24, right: 24, bottom: 56 }

type EditReason = "drag" | "keyboard" | "form-submit" | "item-press"
type SelectReason = "item-press" | "list-navigation" | "escape-key" | "outside-press" | "drag"

export type CanvasOptions = {
  workflow: Workflow
  selected: string[]
  onWorkflowChange?: (workflow: Workflow, details: ChangeDetails<EditReason>) => void
  onSelectedChange?: (selected: string[], details: ChangeDetails<SelectReason>) => void
  onOpenChange?: (open: boolean, details: ChangeDetails<any>) => void
}

/** A connection being pulled out of an output port. */
type Link = { from: string; x: number; y: number; over: string | null; valid: Set<string> }

export type CanvasState = PopupState & {
  workflow: Workflow
  selected: string[]
  focused: string | null
  viewport: Viewport
  draft: ResizeDraft | null
  /** The steps the drag in progress carries. */
  carried: string[]
  link: Link | null
  edge: string | null
  message: string
}

const find = (workflow: Workflow, id: string | null | undefined) => workflow.nodes.find((node) => node.id === id)

const byId = new WeakMap<WorkflowNode[], Map<string, WorkflowNode>>()
function nodeMap(nodes: WorkflowNode[]) {
  let map = byId.get(nodes)
  if (!map) byId.set(nodes, (map = new Map(nodes.map((node) => [node.id, node]))))
  return map
}

/** How far the drag in progress has moved a step. */
function offset({ draft, carried, workflow }: CanvasState, id: string) {
  const from = draft && carried.includes(id) ? nodeMap(workflow.nodes).get(draft.key) : undefined
  return from ? { x: draft!.box.x - from.x, y: draft!.box.y - from.y } : { x: 0, y: 0 }
}

/** An edge's two ends where they show now, or `null` once either step is gone. */
export function edgeGeometry(state: CanvasState, key: string) {
  const [from, to] = edgeEnds(key)
  const map = nodeMap(state.workflow.nodes)
  const a = map.get(from)
  const b = map.get(to)
  if (!a || !b) return null
  const move = (node: WorkflowNode) => {
    const by = offset(state, node.id)
    return { x: node.x + by.x, y: node.y + by.y }
  }
  const ends = { a: outPort(move(a)), b: inPort(move(b)) }
  const others = state.workflow.nodes.filter((node) => node !== a && node !== b)
  return { ...ends, low: detour(others.map(move), ends.a, ends.b) }
}

const pathAttrs = (d: string) => ({ d, style: `d: path("${d}")` })

export const canvas = definePrimitive({
  name: "automation-canvas",
  options: {
    workflow: "value",
    selected: "value",
    onWorkflowChange: "callback",
    onSelectedChange: "callback",
    onOpenChange: "callback",
  },
  controlled: ["workflow", "selected"],
  state: (options: CanvasOptions): CanvasState => ({
    ...popupState({}),
    workflow: options.workflow,
    selected: options.selected,
    focused: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    draft: null,
    carried: [],
    link: null,
    edge: null,
    message: "",
  }),
  sync: (options) => ({ workflow: options.workflow, selected: options.selected }),
  live: ["viewport", "draft", "link"],
  api: (context) => {
    const { store } = context
    const change = createChange(context)
    const popup = createPopup(context, { preset: popoverPreset })
    const flow = () => store.get().workflow
    const surface = () => context.element("surface")

    const viewport = createViewport(context, {
      key: "viewport",
      surface,
      minZoom: () => 0.1,
      maxZoom: () => 2,
      set: (value, details) => change("viewport", value, details),
    })

    let fitted = false
    const fit = () => {
      const { nodes } = flow()
      if (!nodes.length || !surface()?.clientWidth) return false
      viewport.fit(boundsOf(nodes), { padding: FIT_PADDING })
      return true
    }
    const fitOnce = () => {
      if (!fitted) fitted = fit()
    }

    const reveal = (nodes: WorkflowNode[]) => {
      if (nodes.length && surface()?.clientWidth) viewport.reveal(boundsOf(nodes), { padding: REVEAL_PADDING })
    }

    let messageTimer: ReturnType<typeof setTimeout> | undefined
    context.onDestroy(() => clearTimeout(messageTimer))
    const say = (message: string) => {
      clearTimeout(messageTimer)
      store.set({ message })
      messageTimer = setTimeout(() => store.set({ message: "" }), 5000)
    }

    const commit = (next: Workflow, reason: EditReason, event?: Event) =>
      next !== flow() && change("workflow", next, { reason, event })

    const roving = createRovingFocus<CanvasState, { value: string }>(context, {
      slot: "node",
      key: "focused",
      preferred: (item) => item.key === (known()[0] ?? readingOrder(flow().nodes)[0]?.id),
      move: (event, { from }) =>
        ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
          ? (neighbour(flow(), from.key, event.key)?.id ?? from.key)
          : undefined,
    })

    const known = () => store.get().selected.filter((id) => nodeMap(flow().nodes).has(id))
    const selection = createSelection<CanvasOptions, CanvasState, "selected", SelectReason>(context, {
      key: "selected",
      set: (value, details) => change("selected", value, details),
      order: () => readingOrder(flow().nodes).map((node) => node.id),
      multiple: () => true,
    })
    const selectEdge = (edge: string | null) => {
      if (store.get().edge !== edge) store.set({ edge })
    }
    const clear = (reason: SelectReason, event: Event) => {
      selectEdge(null)
      selection.setAnchor(null)
      if (store.get().selected.length) change("selected", [], { reason, event })
    }

    /** The steps a key press or drag on `id` acts on. */
    const group = (id: string) => {
      const selected = known()
      return selected.includes(id) ? selected : [id]
    }

    const moveBy = (ids: string[], dx: number, dy: number) => ({
      ...flow(),
      nodes: flow().nodes.map((node) =>
        ids.includes(node.id) ? { ...node, x: node.x + dx, y: node.y + dy } : node
      ),
    })

    const resize = createResize(context, {
      boxes: (state) =>
        Object.fromEntries(
          state.workflow.nodes.map((node) => [
            node.id,
            { x: node.x, y: node.y, width: NODE_WIDTH, height: NODE_HEIGHT },
          ])
        ),
      draft: "draft",
      scale: () => viewport.get().zoom,
      snap: (box) => ({ ...box, x: snap(box.x), y: snap(box.y) }),
      set: (value, { event }) => {
        const { carried } = store.get()
        const node = find(flow(), dragging)
        const box = node && value[node.id]
        if (!node || !box) return false
        const done = commit(moveBy(carried, box.x - node.x, box.y - node.y), "drag", event)
        if (done && !carried.every((id) => store.get().selected.includes(id)))
          selection.choose(node.id, { reason: "drag", event })
        return done
      },
      label: (key) => find(flow(), key)?.label,
      message: ({ label }) => `${label} moved.`,
    })
    let dragging: string | undefined

    let follow: { reveal?: string; focus?: string } = {}
    const remove = (ids: string[], event: Event) => {
      const next = removeNodes(flow(), ids)
      if (next === flow()) return
      const gone = find(flow(), ids[0])!
      const nearest = [...next.nodes].sort(
        (a, b) => Math.hypot(a.x - gone.x, a.y - gone.y) - Math.hypot(b.x - gone.x, b.y - gone.y)
      )[0]
      follow = { focus: nearest?.id }
      if (commit(next, "keyboard", event)) {
        announce(ids.length === 1 ? `${gone.label} deleted.` : `${ids.length} steps deleted.`)
        clear("item-press", event)
      }
    }

    const removeEdge = (key: string, event?: Event) => {
      const [from, to] = edgeEnds(key)
      const next = { ...flow(), edges: flow().edges.filter((e) => e.from !== from || e.to !== to) }
      if (next.edges.length === flow().edges.length) return
      if (commit(next, "item-press", event)) {
        announce("Connection removed.")
        selectEdge(null)
        roving.focus(from)
      }
    }

    const connect = (from: string, to: string, event: Event) => {
      const error = connectError(flow(), from, to)
      if (error) return say(error)
      if (commit({ ...flow(), edges: [...flow().edges, { from, to }] }, "drag", event)) {
        say("")
        announce(`Connected ${find(flow(), from)?.label} to ${find(flow(), to)?.label}.`)
      }
    }

    let stopLink: (() => void) | undefined
    let linked = false
    context.onDestroy(() => stopLink?.())
    const startLink = (event: PointerEvent, from: string) => {
      if (event.button !== 0 || !find(flow(), from)) return
      event.preventDefault()
      event.stopPropagation()
      stopLink?.()
      selectEdge(null)
      popup.close()
      const start = { x: event.clientX, y: event.clientY }
      const valid = new Set(
        flow().nodes.filter((node) => !connectError(flow(), from, node.id)).map((node) => node.id)
      )
      let moved = false
      const move = (next: PointerEvent) => {
        moved ||= Math.hypot(next.clientX - start.x, next.clientY - start.y) > 4
        if (!moved) return
        const at = viewport.toCanvas(next.clientX, next.clientY)
        const over = nodeAt(flow().nodes, at.x, at.y)?.id ?? null
        store.set({ link: { from, ...at, over, valid } })
      }
      const end = (next?: PointerEvent) => {
        const { link } = store.get()
        stopLink?.()
        if (!moved) return
        // The click that follows a drag must not clear the selection.
        linked = true
        setTimeout(() => (linked = false))
        if (next && link?.over && link.over !== from) connect(from, link.over, next)
        else if (next && link?.over && at(next)) say("A step can't connect to itself.")
      }
      // Back on its own port is letting go; on its own card is a mistake worth naming.
      const at = (next: PointerEvent) => {
        const node = find(flow(), from)!
        const point = viewport.toCanvas(next.clientX, next.clientY)
        return Math.hypot(point.x - outPort(node).x, point.y - outPort(node).y) > 24
      }
      const up = (next: PointerEvent) => end(next)
      const cancel = () => end()
      const key = (next: KeyboardEvent) => {
        if (next.key !== "Escape") return
        next.preventDefault()
        next.stopPropagation()
        end()
      }
      window.addEventListener("pointermove", move)
      window.addEventListener("pointerup", up)
      window.addEventListener("pointercancel", cancel)
      window.addEventListener("keydown", key, true)
      stopLink = () => {
        window.removeEventListener("pointermove", move)
        window.removeEventListener("pointerup", up)
        window.removeEventListener("pointercancel", cancel)
        window.removeEventListener("keydown", key, true)
        stopLink = undefined
        store.set({ link: null })
      }
    }

    const open = (id: string) => {
      const anchor = context.element("node", id)
      if (anchor) void popup.open({ payload: id, anchor })
    }

    const press = (id: string, event?: Event) => {
      const mouse = event as MouseEvent | undefined
      selectEdge(null)
      roving.focus(id)
      if (mouse?.shiftKey || mouse?.metaKey || mouse?.ctrlKey)
        selection.toggle(id, { reason: "item-press", event: mouse })
      else {
        selection.choose(id, { reason: "item-press", event: mouse })
        open(id)
      }
    }

    const keydown = (event: KeyboardEvent, el: HTMLElement, id: string) => {
      if (event.target !== el || event.defaultPrevented || store.get().draft) return
      if (event.metaKey || event.ctrlKey) return
      if (event.altKey) {
        const dx = event.key === "ArrowLeft" ? -GRID : event.key === "ArrowRight" ? GRID : 0
        const dy = event.key === "ArrowUp" ? -GRID : event.key === "ArrowDown" ? GRID : 0
        if (!dx && !dy) return
        event.preventDefault()
        follow = { reveal: id }
        commit(moveBy(group(id), dx, dy), "keyboard", event)
        return
      }
      const moved = roving.keydown(event, el)
      if (moved) {
        const node = find(flow(), moved.key)
        if (node) reveal([node])
        return
      }
      if (event.key === "Enter") {
        event.preventDefault()
        open(id)
      } else if (event.key === " ") {
        event.preventDefault()
        selection.toggle(id, { reason: "item-press", event })
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault()
        if (store.get().edge) return removeEdge(store.get().edge!, event)
        const selected = known()
        remove(selected.length ? selected : [id], event)
      }
    }

    /** Puts a new step after the selected one, else in a free spot in view. */
    const add = (kind: NodeKind, event?: Event) => {
      const current = flow()
      const selected = known()
      const source = selected.length === 1 && kind !== "trigger" ? selected[0] : undefined
      const view = viewport.visible()
      const at = surface()?.clientWidth
        ? freeSpot(
            current.nodes,
            snap((view.left + view.right - NODE_WIDTH) / 2),
            snap((view.top + view.bottom - NODE_HEIGHT) / 2)
          )
        : undefined
      const next = addNode(current, defaults[kind], source ? { after: source } : { at })
      const added = next.nodes.find((node) => !nodeMap(current.nodes).has(node.id))
      if (!added) return undefined
      // The first step replaces the empty state, menu and all, so nothing else would take focus.
      if (!current.nodes.length) follow = { focus: added.id }
      if (!commit(next, "item-press", event)) return undefined
      change("selected", [added.id], { reason: "item-press", event })
      announce(`${kindNames[kind]} step added.`)
      return added.id
    }

    const save = (id: string, patch: Partial<NodeFields>, to: string[], from: string[], event?: Event) => {
      commit(applyEdit(flow(), id, patch, to, from), "form-submit", event)
      popup.close()
      roving.focus(id)
    }

    const destroy = (id: string, event?: Event) => {
      popup.close()
      remove([id], event ?? new Event("delete"))
    }

    let seen = store.get()
    context.onDestroy(
      store.subscribe(() => {
        const state = store.get()
        const before = seen
        seen = state
        if (state.draft && !before.draft) {
          dragging = state.draft.key
          store.set({ carried: group(state.draft.key) })
        }
        if (state.workflow === before.workflow) return
        const map = nodeMap(state.workflow.nodes)
        const old = nodeMap(before.workflow.nodes)
        const added = state.workflow.nodes.filter((node) => !old.has(node.id))
        if (state.open && !map.has(state.payload as string)) popup.close()
        if (state.edge) {
          const [from, to] = edgeEnds(state.edge)
          if (!state.workflow.edges.some((e) => e.from === from && e.to === to)) selectEdge(null)
        }
        if (state.focused && !map.has(state.focused)) store.set({ focused: null })
        const { reveal: moved, focus } = follow
        follow = {}
        roving.check()
        // The new nodes and their elements arrive with this render.
        queueMicrotask(() => {
          if (focus && map.has(focus)) roving.focus(focus)
          if (!fitted) return fitOnce()
          const target = moved ? map.get(moved) : undefined
          reveal(target ? [target] : added)
        })
      })
    )

    return {
      ...popup,
      viewport,
      resize,
      roving,
      press,
      keydown,
      add,
      save,
      destroy,
      say,
      startLink,
      removeEdge,
      clear,
      fit,
      fitOnce,
      nodeElement: (id: unknown) => (typeof id === "string" ? (context.element("node", id) ?? null) : null),
      menuTrigger: () => context.element("root")?.querySelector<HTMLElement>("[aria-haspopup=menu]") ?? null,
      justLinked: () => linked,
      selectEdge(key: string) {
        popup.close()
        store.set({ edge: key })
        // Delete and Backspace then reach the canvas, from the edge's own button.
        queueMicrotask(() => context.element("edgeRemove")?.focus())
      },
      startDrag(event: PointerEvent, id: string, el: HTMLElement) {
        if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey) return
        resize.pointerdown(event, id, "move", el)
      },
    }
  },
  slots: (slot) => ({
    root: slot({
      on: {
        keydown: (event, { api, store }) => {
          const target = event.target as HTMLElement
          if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
          if (target.closest("input, textarea, select, [role=dialog], [role=menu]")) return
          const { edge } = store.get()
          if (edge && (event.key === "Delete" || event.key === "Backspace")) {
            event.preventDefault()
            return api.removeEdge(edge, event)
          }
          if (event.key === "Escape" && (edge || store.get().selected.length)) {
            event.preventDefault()
            return api.clear("escape-key", event)
          }
          if (!target.closest("[data-canvas-area]")) return
          if (event.key === "0") {
            event.preventDefault()
            api.fit()
          } else api.viewport.keydown(event)
        },
      },
    }),
    surface: slot({
      attrs: () => ({ tabindex: "-1", "data-canvas-area": "" }),
      live: live((state: CanvasState) => {
        const { x, y, zoom } = state.viewport
        const size = 16 * zoom
        return {
          style: `background-position: ${x}px ${y}px; background-size: ${size}px ${size}px`,
          "data-far": zoom < 0.5 ? "" : undefined,
        }
      }),
      on: {
        wheel: (event, { api }) => api.viewport.wheel(event),
        pointerdown: (event, { el, api }) => {
          if ((event.target as Element).closest("[role=option], [data-edge], button")) return
          el?.focus({ preventScroll: true })
          api.viewport.pointerdown(event)
        },
        click: (event, { api }) => {
          if (api.justLinked()) return
          if (!(event.target as Element).closest("[role=option], [data-edge], button")) api.clear("outside-press", event)
        },
      },
      bind: (el, { api }) => {
        const observer = new ResizeObserver(() => api.fitOnce())
        observer.observe(el)
        api.fitOnce()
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
    world: slot({
      live: live((state: CanvasState) => ({
        style: `transform: translate(${state.viewport.x}px, ${state.viewport.y}px) scale(${state.viewport.zoom})`,
        "data-still": state.draft ? "" : undefined,
      })),
    }),
    list: slot({
      role: "listbox",
      keys: { none: "The steps handle keys." },
      attrs: () => ({ "aria-multiselectable": "true" }),
    }),
    node: slot<{ value: string }>({
      role: "option",
      focus: "roving",
      keys: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " ", "Delete", "Backspace"],
      props: { value: "string" },
      attrs: (state, part) => ({
        tabindex: part.api.roving.tabIndex(state, part),
        "aria-selected": String(state.selected.includes(part.key)),
        "data-canvas-area": "",
      }),
      live: live((state: CanvasState, { key }: { key: string }) => {
        const by = offset(state, key)
        const { link } = state
        return {
          style: `--dx: ${by.x}px; --dy: ${by.y}px`,
          "data-dragging": state.draft && state.carried.includes(key) ? "" : undefined,
          "data-target": !link || link.from === key
            ? undefined
            : link.valid.has(key)
              ? link.over === key ? "over" : "valid"
              : link.over === key ? "invalid" : undefined,
        }
      }),
      press: ({ api, key }, event) => api.press(key, event),
      on: {
        keydown: (event, { el, api, key }) => api.keydown(event, el!, key),
        pointerdown: (event, { el, api, key }) => api.startDrag(event, key, el!),
      },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
    port: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ "aria-hidden": "true", style: "touch-action: none" }),
      on: {
        pointerdown: (event, { api, key }) => api.startLink(event, key),
        click: (event) => event.stopPropagation(),
      },
    }),
    edge: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (state, { key }) => ({ "data-selected": state.edge === key ? "" : undefined }),
      live: live((state: CanvasState, { key }: { key: string }) => {
        const ends = edgeGeometry(state, key)
        return ends ? pathAttrs(curve(ends.a, ends.b, ends.low)) : {}
      }),
    }),
    edgeHit: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ "data-edge": "", "aria-hidden": "true" }),
      live: live((state: CanvasState, { key }: { key: string }) => {
        const ends = edgeGeometry(state, key)
        return ends ? pathAttrs(curve(ends.a, ends.b, ends.low)) : {}
      }),
      on: { click: (event, { api, key }) => api.selectEdge(key) },
    }),
    linkLine: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((state: CanvasState) => {
        const from = state.link && find(state.workflow, state.link.from)
        if (!from) return { d: "" }
        const { over, valid, x, y } = state.link!
        const target = over && valid.has(over) ? find(state.workflow, over) : undefined
        return { d: curve(outPort(from), target ? inPort(target) : { x, y }) }
      }),
    }),
    edgeRemove: slot({
      attrs: () => ({ type: "button", "data-edge": "" }),
      live: live((state: CanvasState) => {
        const ends = state.edge ? edgeGeometry(state, state.edge) : null
        return ends ? { style: `left: ${(ends.a.x + ends.b.x) / 2}px; top: ${ends.low ?? (ends.a.y + ends.b.y) / 2}px` } : {}
      }),
      on: {
        click: (event, { api, store }) => {
          const { edge } = store.get()
          if (edge) api.removeEdge(edge, event)
        },
      },
    }),
    overlay: slot<{}, { edge: string | null; message: string }>({
      state: (state) => ({ edge: state.edge, message: state.message }),
    }),
    content: popupContent(slot),
    title: popupTitle(slot),
    close: popupClose(slot),
  }),
  agent: { actions: ["fit", "add"] },
})
