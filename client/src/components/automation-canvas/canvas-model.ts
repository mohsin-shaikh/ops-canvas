import {
  connectError,
  describeCondition,
  NODE_HEIGHT,
  NODE_WIDTH,
} from "../../lib/workflow"
import type { ActionOperation, FlowStep, NodeKind, Workflow, WorkflowNode } from "../../types/workflow"
import type { OpsColumn } from "../../types/workspace"

export const GRID = 8
export const snap = (value: number) => Math.round(value / GRID) * GRID

export const kindNames: Record<NodeKind, string> = {
  trigger: "Trigger",
  filter: "Filter",
  model: "Model",
  action: "Action",
}

export const operations: Record<ActionOperation, { name: string; detail: string }> = {
  flag: { name: "Flag for review", detail: "Flags rows for review" },
  export: { name: "Export summary", detail: "Downloads a CSV" },
  slack: { name: "Send Slack alert (simulated)", detail: "Simulated, nothing is sent" },
}

export const defaults: Record<NodeKind, Omit<WorkflowNode, "id" | "x" | "y">> = {
  trigger: { kind: "trigger", label: "New trigger" },
  filter: { kind: "filter", label: "New filter" },
  model: { kind: "model", label: "Ask the agent", prompt: "" },
  action: { kind: "action", label: "Flag for review", operation: "flag" },
}

export function detailOf(node: WorkflowNode, columns: OpsColumn[]) {
  if (node.kind === "action") return operations[node.operation ?? "flag"].detail
  if (node.kind === "model")
    return node.prompt || (node.outputs?.length ? `Fills ${node.outputs.join(", ")}` : "Fills empty cells")
  return describeCondition(node.condition, columns)
}

// Big counts are shortened so they fit on the card.
const count = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })
const rowCount = (value: number) => (value < 10_000 ? value.toLocaleString("en-US") : count.format(value))

export const rowsText = (step: FlowStep | undefined) =>
  step?.status === "done" && step.rowsIn !== undefined && step.rowsOut !== undefined
    ? `${rowCount(step.rowsIn)} → ${rowCount(step.rowsOut)} rows`
    : undefined

export function nodeName(node: WorkflowNode, workflow: Workflow, step?: FlowStep) {
  const next = workflow.edges
    .filter((edge) => edge.from === node.id)
    .map((edge) => workflow.nodes.find((item) => item.id === edge.to)?.label)
    .filter(Boolean)
  const status = !step
    ? ""
    : step.status === "active"
      ? "running"
      : step.status === "error"
        ? `failed${step.detail ? `: ${step.detail}` : ""}`
        : step.status === "done"
          ? ["done", rowsText(step)?.replace("→", "to")].filter(Boolean).join(", ")
          : "waiting"
  return [kindNames[node.kind], node.label, next.length ? `leads to ${next.join(" and ")}` : "", status]
    .filter(Boolean)
    .join(", ")
}

export const inPort = (node: { x: number; y: number }) => ({ x: node.x, y: node.y + NODE_HEIGHT / 2 })
export const outPort = (node: { x: number; y: number }) => ({ x: node.x + NODE_WIDTH, y: node.y + NODE_HEIGHT / 2 })

/** How far down a line must run to pass under the cards between its ends; undefined when none are in the way. */
export function detour(cards: { x: number; y: number }[], a: { x: number; y: number }, b: { x: number; y: number }) {
  let low: number | undefined
  for (const card of cards) {
    const middle = card.x + NODE_WIDTH / 2
    // Only cards with room for the line to turn on both sides.
    if (card.x < a.x + TURN || card.x + NODE_WIDTH > b.x - TURN) continue
    const t = (middle - a.x) / (b.x - a.x)
    const y = a.y + (b.y - a.y) * t * t * (3 - 2 * t)
    if (y > card.y - 4 && y < card.y + NODE_HEIGHT + 4) low = Math.max(low ?? -Infinity, card.y + NODE_HEIGHT + 24)
  }
  return low
}

const TURN = 48

export function curve(a: { x: number; y: number }, b: { x: number; y: number }, low?: number) {
  if (low !== undefined) {
    const half = TURN / 2
    return (
      `M ${a.x} ${a.y} C ${a.x + half} ${a.y}, ${a.x + half} ${low}, ${a.x + TURN} ${low} ` +
      `L ${b.x - TURN} ${low} C ${b.x - half} ${low}, ${b.x - half} ${b.y}, ${b.x} ${b.y}`
    )
  }
  // A step behind its source needs longer handles, so the line leaves and arrives level.
  const bend = b.x >= a.x ? Math.max(32, (b.x - a.x) / 2) : Math.min(160, 48 + (a.x - b.x) / 4)
  return `M ${a.x} ${a.y} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}`
}

export const edgeKey = (from: string, to: string) => JSON.stringify([from, to])
export const edgeEnds = (key: string) => JSON.parse(key) as [string, string]

export const readingOrder = (nodes: WorkflowNode[]) => [...nodes].sort((a, b) => a.x - b.x || a.y - b.y)

export function boundsOf(nodes: WorkflowNode[]) {
  return {
    left: Math.min(...nodes.map((n) => n.x)),
    top: Math.min(...nodes.map((n) => n.y)),
    right: Math.max(...nodes.map((n) => n.x + NODE_WIDTH)),
    bottom: Math.max(...nodes.map((n) => n.y + NODE_HEIGHT)),
  }
}

/** The step under a canvas point, its ports included; later nodes paint on top. */
export function nodeAt(nodes: WorkflowNode[], x: number, y: number) {
  return nodes.findLast(
    (n) => x >= n.x - 14 && x <= n.x + NODE_WIDTH + 14 && y >= n.y - 4 && y <= n.y + NODE_HEIGHT + 4
  )
}

/** Where an arrow key goes: along the edges sideways, else the nearest step that way. */
export function neighbour({ nodes, edges }: Workflow, id: string, key: string) {
  const from = nodes.find((node) => node.id === id)
  if (!from) return undefined
  if (key === "Home") return readingOrder(nodes)[0]
  if (key === "End") return readingOrder(nodes).at(-1)
  const [dx, dy] = key === "ArrowLeft" ? [-1, 0] : key === "ArrowRight" ? [1, 0] : key === "ArrowUp" ? [0, -1] : [0, 1]
  const closest = (list: WorkflowNode[]) => {
    let best: WorkflowNode | undefined
    let score = Infinity
    for (const node of list) {
      const along = (node.x - from.x) * dx! + (node.y - from.y) * dy!
      const across = Math.abs((node.x - from.x) * dy!) + Math.abs((node.y - from.y) * dx!)
      if (node.id !== id && along > 0 && along + across * 2 < score) [best, score] = [node, along + across * 2]
    }
    return best
  }
  if (dx) {
    const linked = edges
      .filter((edge) => (dx > 0 ? edge.from : edge.to) === id)
      .map((edge) => nodes.find((node) => node.id === (dx > 0 ? edge.to : edge.from))!)
      .filter(Boolean)
      .sort((a, b) => Math.abs(a.y - from.y) - Math.abs(b.y - from.y))
    if (linked[0]) return linked[0]
  }
  return closest(nodes)
}

export type NodeFields = Pick<WorkflowNode, "label" | "condition" | "prompt" | "outputs" | "operation">

/**
 * Applies what the form changed, against the workflow as it is now, so a field
 * or connection someone else changed meanwhile isn't overwritten.
 */
export function applyEdit(
  workflow: Workflow,
  id: string,
  patch: Partial<NodeFields>,
  connect: string[],
  disconnect: string[]
) {
  let next: Workflow = workflow
  if (Object.keys(patch).length) {
    next = {
      ...next,
      nodes: next.nodes.map((node) => {
        if (node.id !== id) return node
        const merged = { ...node, ...patch }
        for (const key of Object.keys(patch) as (keyof NodeFields)[]) if (merged[key] === undefined) delete merged[key]
        return merged
      }),
    }
  }
  const kept = next.edges.filter((edge) => edge.from !== id || !disconnect.includes(edge.to))
  if (kept.length !== next.edges.length) next = { ...next, edges: kept }
  for (const to of connect)
    if (!connectError(next, id, to)) next = { ...next, edges: [...next.edges, { from: id, to }] }
  return next
}
