import type {
  Condition,
  NewNode,
  NodeKind,
  Workflow,
  WorkflowEdge,
  WorkflowMutation,
  WorkflowNode,
} from "../types/workflow"
import type { OpsColumn, OpsRow, Sheet } from "../types/workspace"

export const NODE_WIDTH = 224
export const NODE_HEIGHT = 92
/** Distance between the left edges of two connected steps. */
export const STEP_X = NODE_WIDTH + 72
export const STEP_Y = NODE_HEIGHT + 48

const hasEdge = (edges: WorkflowEdge[], from: string, to: string) =>
  edges.some((edge) => edge.from === from && edge.to === to)

/** Every node downstream of `ids`, not counting `ids` unless a path leads back. */
export function descendants(edges: WorkflowEdge[], ids: string[]): Set<string> {
  const next = Map.groupBy(edges, (edge) => edge.from)
  const found = new Set<string>()
  const queue = [...ids]
  while (queue.length) {
    for (const { to } of next.get(queue.pop()!) ?? []) {
      if (found.has(to)) continue
      found.add(to)
      queue.push(to)
    }
  }
  return found
}

/** Why the connection isn't allowed, or undefined when it is. */
export function connectError({ nodes, edges }: Workflow, from: string, to: string): string | undefined {
  const target = nodes.find((node) => node.id === to)
  if (!target || !nodes.some((node) => node.id === from)) return "That step no longer exists."
  if (from === to) return "A step can't connect to itself."
  if (target.kind === "trigger") return "A trigger starts the flow, so nothing can lead into it."
  if (hasEdge(edges, from, to)) return "These steps are already connected."
  if (descendants(edges, [to]).has(from)) return "That connection would make a loop."
}

/** The nodes a trigger reaches, each after everything that feeds it. */
export function runOrder({ nodes, edges }: Workflow): WorkflowNode[] {
  const triggers = nodes.filter((node) => node.kind === "trigger").map((node) => node.id)
  const reached = descendants(edges, triggers)
  for (const id of triggers) reached.add(id)
  const live = edges.filter((edge) => reached.has(edge.from) && reached.has(edge.to))
  const waiting = new Map([...reached].map((id) => [id, 0]))
  for (const { to } of live) waiting.set(to, waiting.get(to)! + 1)

  const order: WorkflowNode[] = []
  let ready = nodes.filter((node) => waiting.get(node.id) === 0)
  while (ready.length) {
    // Left to right, so steps on separate branches light up in reading order.
    ready.sort((a, b) => a.x - b.x || a.y - b.y)
    const node = ready.shift()!
    order.push(node)
    for (const { from, to } of live) {
      if (from !== node.id) continue
      const left = waiting.get(to)! - 1
      waiting.set(to, left)
      if (!left) ready = [...ready, nodes.find((item) => item.id === to)!]
    }
  }
  return order
}

const overlaps = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < NODE_WIDTH + 16 && Math.abs(a.y - b.y) < NODE_HEIGHT + 16

/** The closest free spot at or below a position. */
export function freeSpot(nodes: WorkflowNode[], x: number, y: number) {
  const spot = { x, y }
  while (nodes.some((node) => overlaps(node, spot))) spot.y += STEP_Y
  return spot
}

function uniqueId(nodes: WorkflowNode[], kind: NodeKind) {
  const taken = new Set(nodes.map((node) => node.id))
  let n = nodes.length + 1
  while (taken.has(`${kind}-${n}`)) n++
  return `${kind}-${n}`
}

export interface AddOptions {
  before?: string
  after?: string
  /** Where an unconnected node goes. */
  at?: { x: number; y: number }
}

/** Returns the same workflow when `before` can't take an input. */
export function addNode(
  workflow: Workflow,
  node: Omit<NewNode, "id"> & { id?: string },
  { before, after, at }: AddOptions = {}
): Workflow {
  const { nodes, edges } = workflow
  const id = node.id && !nodes.some((item) => item.id === node.id) ? node.id : uniqueId(nodes, node.kind)
  const target = nodes.find((item) => item.id === before)
  const source = target ? undefined : nodes.find((item) => item.id === after)
  if (target?.kind === "trigger" || (source && node.kind === "trigger")) return workflow

  if (!target && !source) {
    const right = Math.max(...nodes.map((item) => item.x), -STEP_X)
    const spot = freeSpot(nodes, at?.x ?? right + STEP_X, at?.y ?? nodes[0]?.y ?? 0)
    return { nodes: [...nodes, { ...node, id, ...spot }], edges }
  }

  const spliced = target
    ? edges.filter((edge) => edge.to === target.id)
    : edges.filter((edge) => edge.from === source!.id)
  // A trigger can feed the target but can't sit in the middle of an edge.
  const kept = node.kind === "trigger" ? edges : edges.filter((edge) => !spliced.includes(edge))
  const added: WorkflowEdge[] = target
    ? [
        ...(node.kind === "trigger" ? [] : spliced.map(({ from }) => ({ from, to: id }))),
        { from: id, to: target.id },
      ]
    : [{ from: source!.id, to: id }, ...spliced.map(({ to }) => ({ from: id, to }))]

  if (node.kind === "trigger") {
    const spot = freeSpot(nodes, target!.x - STEP_X, target!.y)
    return { nodes: [...nodes, { ...node, id, ...spot }], edges: [...kept, ...added] }
  }

  // Make room by moving the rest of the flow right, only as far as needed.
  const following = target ? [target] : spliced.map(({ to }) => nodes.find((item) => item.id === to)!)
  const previous = target ? spliced.map(({ from }) => nodes.find((item) => item.id === from)!) : [source!]
  const x = previous.length ? Math.max(...previous.map((item) => item.x)) + STEP_X : target!.x
  const y = (target ?? following[0] ?? source!).y
  const shift = following.length ? Math.max(0, x + STEP_X - Math.min(...following.map((item) => item.x))) : 0
  const moving = descendants(edges, following.map((item) => item.id))
  for (const item of following) moving.add(item.id)
  const moved = nodes.map((item) => (shift && moving.has(item.id) ? { ...item, x: item.x + shift } : item))
  return {
    nodes: [...moved, { ...node, id, ...freeSpot(moved, x, y) }],
    edges: [...kept, ...added],
  }
}

/** Removes nodes and joins what led into each to what followed it. */
export function removeNodes(workflow: Workflow, ids: string[]): Workflow {
  let { nodes, edges } = workflow
  for (const id of ids) {
    if (!nodes.some((node) => node.id === id)) continue
    const sources = edges.filter((edge) => edge.to === id).map((edge) => edge.from)
    const targets = edges.filter((edge) => edge.from === id).map((edge) => edge.to)
    nodes = nodes.filter((node) => node.id !== id)
    edges = edges.filter((edge) => edge.from !== id && edge.to !== id)
    for (const from of sources)
      for (const to of targets) if (!hasEdge(edges, from, to)) edges = [...edges, { from, to }]
  }
  return nodes === workflow.nodes ? workflow : { nodes, edges }
}

/** Connects two steps. One that had no connections moves next to the step it now follows. */
function connect({ nodes, edges }: Workflow, from: string, to: string): Workflow {
  const loose = !edges.some((edge) => edge.from === to || edge.to === to)
  const source = nodes.find((node) => node.id === from)!
  const others = nodes.filter((node) => node.id !== to)
  return {
    nodes: loose
      ? nodes.map((node) =>
          node.id === to ? { ...node, ...freeSpot(others, source.x + STEP_X, source.y) } : node
        )
      : nodes,
    edges: [...edges, { from, to }],
  }
}

/** Mutations that can't apply are skipped; the same object comes back when none do. */
export function applyMutations(workflow: Workflow, mutations: WorkflowMutation[]): Workflow {
  return mutations.reduce((current, mutation) => {
    switch (mutation.action) {
      case "add_node":
        return addNode(current, mutation.node, mutation)
      case "remove_node":
        return removeNodes(current, [mutation.nodeId])
      case "connect":
        return connectError(current, mutation.from, mutation.to)
          ? current
          : connect(current, mutation.from, mutation.to)
      case "disconnect":
        return hasEdge(current.edges, mutation.from, mutation.to)
          ? {
              ...current,
              edges: current.edges.filter((e) => e.from !== mutation.from || e.to !== mutation.to),
            }
          : current
      case "update_node":
        return current.nodes.some((node) => node.id === mutation.nodeId)
          ? {
              ...current,
              nodes: current.nodes.map((node) =>
                node.id === mutation.nodeId ? { ...node, ...mutation.patch } : node
              ),
            }
          : current
      default:
        return current
    }
  }, workflow)
}

function toNumber(value: string) {
  const plain = value.replace(/[$,\s]/g, "")
  return plain === "" ? NaN : Number(plain)
}

export function matches(row: OpsRow, condition: Condition | undefined): boolean {
  if (!condition) return true
  const cell = (row.cells[condition.columnKey] ?? "").trim()
  if (condition.op === "empty") return cell === ""
  if (condition.op === "not_empty") return cell !== ""
  const wanted = condition.value.trim()
  if (condition.op === "contains") return cell.toLowerCase().includes(wanted.toLowerCase())
  const a = toNumber(cell)
  const b = toNumber(wanted)
  if (condition.op === "eq" || condition.op === "neq") {
    const same = a === b || cell.toLowerCase() === wanted.toLowerCase()
    return same === (condition.op === "eq")
  }
  // A blank or a word is never more or less than a number.
  if (Number.isNaN(a) || Number.isNaN(b)) return false
  if (condition.op === "gt") return a > b
  if (condition.op === "gte") return a >= b
  if (condition.op === "lt") return a < b
  return a <= b
}

const opText: Record<Condition["op"], string> = {
  gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "is", neq: "is not",
  contains: "contains", empty: "is empty", not_empty: "is not empty",
}

export function describeCondition(condition: Condition | undefined, columns: OpsColumn[]): string {
  if (!condition) return "Every row"
  const column = columns.find((item) => item.key === condition.columnKey)
  const name = column?.label ?? `${condition.columnKey} (missing column)`
  if (condition.op === "empty" || condition.op === "not_empty") return `${name} ${opText[condition.op]}`
  const amount = toNumber(condition.value)
  const value =
    column?.type === "currency" && !Number.isNaN(amount)
      ? `$${amount.toLocaleString("en-US")}`
      : condition.value || "…"
  return `${name} ${opText[condition.op]} ${value}`
}

export function findColumn(columns: OpsColumn[], name: string) {
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "")
  return columns.find((column) => plain(column.label) === plain(name) || plain(column.key) === plain(name))
}

/** Lays steps out left to right and connects each to the next. */
export function chain(steps: Omit<NewNode, "id">[]): Workflow {
  const nodes = steps.map((step, i) => ({ ...step, id: `${step.kind}-${i + 1}`, x: i * STEP_X, y: 0 }))
  return {
    nodes,
    edges: nodes.slice(1).map((node, i) => ({ from: nodes[i]!.id, to: node.id })),
  }
}

/** A four-step flow that can run on this sheet's own columns. */
export function starterFlow({ columns }: Pick<Sheet, "columns">): Workflow {
  const column = (pattern: RegExp, types: string[]) =>
    columns.find((item) => pattern.test(item.label) && types.includes(item.type))
  const overdue = column(/overdue|late/i, ["number"])
  const amount = columns.find((item) => item.type === "currency")
  const known = ["Category", "Follow-Up Action", "Lead Tier", "Feeling", "Priority", "Next Step"]
    .map((name) => findColumn(columns, name)?.label)
    .filter((label) => label !== undefined)
  const plan = column(/^plan$/i, ["text"])
  const source = column(/^source$/i, ["text"])
  const first = columns[0]
  return chain([
    overdue
      ? {
          kind: "trigger",
          label: "Invoice Overdue > 30 Days",
          condition: { columnKey: overdue.key, op: "gt", value: "30" },
        }
      : { kind: "trigger", label: "New CSV Rows Imported" },
    amount
      ? {
          kind: "filter",
          label: `Filter ${amount.label.replace(/^invoice /i, "")} > $5,000`,
          condition: { columnKey: amount.key, op: "gt", value: "5000" },
        }
      : plan
        ? {
            kind: "filter",
            label: "Skip Free Plan",
            condition: { columnKey: plan.key, op: "neq", value: "Free" },
          }
        : {
            kind: "filter",
            label: source ? "Has a Source" : "Skip Blank Rows",
            condition: { columnKey: (source ?? first)?.key ?? "", op: "not_empty", value: "" },
          },
    {
      kind: "model",
      label: overdue ? "Categorize & Draft Follow-Up" : "Categorize & Suggest Next Step",
      prompt: "Categorize each row and draft a short, specific next step.",
      ...(known.length ? { outputs: known } : {}),
    },
    { kind: "action", label: "Send Slack Alert", operation: "slack" },
  ])
}
