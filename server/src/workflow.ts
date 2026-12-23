import { isRecord, isStringArray, parseColumns, type ColumnSpec } from "./validate.js"
import type {
  ActionOperation,
  AgentWorkflowRequest,
  Condition,
  ConditionOp,
  NewNode,
  NodeKind,
  NodePatch,
  WorkflowEdge,
  WorkflowMutation,
  WorkflowNode,
} from "./workflow-types.js"

/** Turns a workflow command into mutations. Output is cleaned by cleanWorkflowMutations before it is sent. */
export type GenerateWorkflow = (req: AgentWorkflowRequest, signal: AbortSignal) => Promise<WorkflowMutation[]>

export const MAX_WORKFLOW_NODES = 200
export const MAX_WORKFLOW_EDGES = 1000
const MAX_LABEL = 80
const MAX_PROMPT = 2000
const MAX_OUTPUTS = 10

const NODE_KINDS: readonly NodeKind[] = ["trigger", "filter", "model", "action"]
const CONDITION_OPS: readonly ConditionOp[] = ["gt", "gte", "lt", "lte", "eq", "neq", "contains", "empty", "not_empty"]
const NUMERIC_OPS: readonly ConditionOp[] = ["gt", "gte", "lt", "lte"]
const OPERATIONS: readonly ActionOperation[] = ["flag", "export", "slack"]

function oneOf<T extends string>(v: unknown, options: readonly T[]): v is T {
  return typeof v === "string" && (options as readonly string[]).includes(v)
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v)
}

/** Checks the shape of a condition. Column and value rules are applied by cleanCondition. */
function conditionError(v: unknown, where: string): string | undefined {
  if (!isRecord(v)) return `${where} must be an object.`
  if (typeof v.columnKey !== "string") return `${where}.columnKey must be a string.`
  if (!oneOf(v.op, CONDITION_OPS)) return `${where}.op must be one of ${CONDITION_OPS.join(", ")}.`
  if (typeof v.value !== "string") return `${where}.value must be a string.`
  return undefined
}

function nodeError(v: unknown, i: number): string | undefined {
  const where = `workflow.nodes[${i}]`
  if (!isRecord(v)) return `${where} must be an object.`
  if (typeof v.id !== "string" || v.id === "") return `${where}.id must be a non-empty string.`
  if (!oneOf(v.kind, NODE_KINDS)) return `${where}.kind must be one of ${NODE_KINDS.join(", ")}.`
  if (typeof v.label !== "string") return `${where}.label must be a string.`
  if (!isFiniteNumber(v.x) || !isFiniteNumber(v.y)) return `${where}.x and ${where}.y must be finite numbers.`
  if (v.condition !== undefined) {
    const err = conditionError(v.condition, `${where}.condition`)
    if (err) return err
  }
  if (v.prompt !== undefined && typeof v.prompt !== "string") return `${where}.prompt must be a string.`
  if (v.outputs !== undefined && !isStringArray(v.outputs)) return `${where}.outputs must be an array of strings.`
  if (v.operation !== undefined && !oneOf(v.operation, OPERATIONS)) {
    return `${where}.operation must be one of ${OPERATIONS.join(", ")}.`
  }
  return undefined
}

/** Returns the parsed request, or a readable error message. */
export function validateWorkflowRequest(body: unknown): AgentWorkflowRequest | string {
  if (!isRecord(body)) return "Body must be a JSON object."
  const { prompt, workflow, selectedNodeIds, columns } = body

  if (typeof prompt !== "string" || prompt.trim() === "") return "prompt must be a non-empty string."
  if (!isRecord(workflow)) return "workflow must be an object."
  const { nodes, edges } = workflow
  if (!Array.isArray(nodes)) return "workflow.nodes must be an array."
  if (!Array.isArray(edges)) return "workflow.edges must be an array."
  if (nodes.length > MAX_WORKFLOW_NODES) {
    return `Too many steps (${nodes.length}). The limit is ${MAX_WORKFLOW_NODES}.`
  }
  if (edges.length > MAX_WORKFLOW_EDGES) {
    return `Too many connections (${edges.length}). The limit is ${MAX_WORKFLOW_EDGES}.`
  }

  const ids = new Set<string>()
  for (let i = 0; i < nodes.length; i++) {
    const err = nodeError(nodes[i], i)
    if (err) return err
    const id = (nodes[i] as { id: string }).id
    if (ids.has(id)) return `workflow.nodes[${i}].id "${id}" is used by more than one step.`
    ids.add(id)
  }
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]
    if (!isRecord(edge) || typeof edge.from !== "string" || typeof edge.to !== "string") {
      return `workflow.edges[${i}] must have string from and to.`
    }
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      return `workflow.edges[${i}] connects a step that isn't in the workflow.`
    }
  }

  if (!isStringArray(selectedNodeIds)) return "selectedNodeIds must be an array of strings."
  if (columns === undefined) return "columns must be an array."
  const parsedColumns = parseColumns(columns)
  if (typeof parsedColumns === "string") return parsedColumns

  return {
    prompt,
    workflow: { nodes: nodes as WorkflowNode[], edges: edges as WorkflowEdge[] },
    selectedNodeIds,
    columns: parsedColumns ?? [],
  }
}

/** Trimmed text, cut to max characters. Undefined when nothing is left. */
function cleanText(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined
  const text = v.trim().slice(0, max).trim()
  return text === "" ? undefined : text
}

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "")

/** A column key, or a column label, matched ignoring case and punctuation. Returns the key. */
export function resolveColumnKey(ref: unknown, columns: ColumnSpec[]): string | undefined {
  if (typeof ref !== "string") return undefined
  if (columns.some((c) => c.key === ref)) return ref
  const wanted = plain(ref)
  if (wanted === "") return undefined
  return columns.find((c) => plain(c.label) === wanted || plain(c.key) === wanted)?.key
}

/** A condition with a real column and a value that fits its operator. Undefined when it can't apply. */
export function cleanCondition(raw: unknown, columns: ColumnSpec[]): Condition | undefined {
  if (!isRecord(raw) || !oneOf(raw.op, CONDITION_OPS)) return undefined
  const columnKey = resolveColumnKey(raw.columnKey, columns)
  if (columnKey === undefined) return undefined
  const op = raw.op
  if (op === "empty" || op === "not_empty") return { columnKey, op, value: "" }

  let value: string
  if (typeof raw.value === "number" && Number.isFinite(raw.value)) value = String(raw.value)
  else if (typeof raw.value === "string") value = raw.value.trim()
  else return undefined

  if (NUMERIC_OPS.includes(op)) {
    const digits = value.replace(/[$,\s]/g, "")
    const n = Number(digits)
    if (digits === "" || !Number.isFinite(n)) return undefined
    value = String(n)
  }
  if (value === "") return undefined
  return { columnKey, op, value }
}

/**
 * The fields a node's kind may carry, each checked. Unknown or misplaced
 * fields are dropped. The label is checked too, so the result may lack it.
 */
function cleanFields(kind: NodeKind, raw: Record<string, unknown>, columns: ColumnSpec[]): NodePatch {
  const out: NodePatch = {}
  const label = cleanText(raw.label, MAX_LABEL)
  if (label !== undefined) out.label = label
  if (kind === "trigger" || kind === "filter") {
    const condition = cleanCondition(raw.condition, columns)
    if (condition) out.condition = condition
  }
  if (kind === "model") {
    const prompt = cleanText(raw.prompt, MAX_PROMPT)
    if (prompt !== undefined) out.prompt = prompt
    if (isStringArray(raw.outputs)) {
      const outputs = [...new Set(raw.outputs.map((o) => cleanText(o, MAX_LABEL)).filter((o) => o !== undefined))]
      if (outputs.length > 0) out.outputs = outputs.slice(0, MAX_OUTPUTS)
    }
  }
  if (kind === "action" && oneOf(raw.operation, OPERATIONS)) out.operation = raw.operation
  return out
}

/** True when `to` can reach `from` by following edges, so connecting from -> to would close a loop. */
export function reaches(edges: WorkflowEdge[], start: string, goal: string): boolean {
  const seen = new Set<string>([start])
  const queue = [start]
  while (queue.length) {
    const id = queue.pop()!
    if (id === goal) return true
    for (const edge of edges) {
      if (edge.from === id && !seen.has(edge.to)) {
        seen.add(edge.to)
        queue.push(edge.to)
      }
    }
  }
  return false
}

/**
 * Makes generator output safe to apply. Each mutation is checked against the
 * graph as it would be after the mutations before it, so an id made by an
 * earlier add_node is valid later and a removed one is not. Anything that
 * can't apply is dropped.
 */
export function cleanWorkflowMutations(raw: unknown, req: AgentWorkflowRequest): WorkflowMutation[] {
  if (!Array.isArray(raw)) return []
  const { columns } = req
  const nodes = new Map<string, WorkflowNode>(req.workflow.nodes.map((n) => [n.id, { ...n }]))
  let edges: WorkflowEdge[] = req.workflow.edges.map((e) => ({ ...e }))
  // Generator id -> the id the node actually got, for ids that were missing or taken.
  const renamed = new Map<string, string>()
  const out: WorkflowMutation[] = []

  const resolve = (ref: unknown): string | undefined => {
    if (typeof ref !== "string") return undefined
    const id = renamed.get(ref) ?? ref
    return nodes.has(id) ? id : undefined
  }
  const hasEdge = (from: string, to: string) => edges.some((e) => e.from === from && e.to === to)
  const freshId = (kind: NodeKind) => {
    let n = nodes.size + 1
    while (nodes.has(`${kind}-${n}`)) n++
    return `${kind}-${n}`
  }

  for (const item of raw) {
    if (!isRecord(item) || typeof item.action !== "string") continue

    switch (item.action) {
      case "add_node": {
        const node = item.node
        if (!isRecord(node) || !oneOf(node.kind, NODE_KINDS) || nodes.size >= MAX_WORKFLOW_NODES) break
        const kind = node.kind
        const fields = cleanFields(kind, node, columns)
        const label = fields.label
        if (label === undefined) break
        // Without its condition the step would let every row through.
        if (fields.condition === undefined && isRecord(node.condition) && (kind === "filter" || kind === "trigger")) break

        const wanted = typeof node.id === "string" ? node.id : ""
        let id: string
        if (wanted !== "" && !nodes.has(wanted)) {
          id = wanted
          renamed.delete(wanted)
        } else {
          id = freshId(kind)
          if (wanted !== "") renamed.set(wanted, id)
        }

        let before = resolve(item.before)
        if (before !== undefined && nodes.get(before)!.kind === "trigger") before = undefined
        // A trigger starts the flow, so nothing can feed it.
        const after = before === undefined && kind !== "trigger" ? resolve(item.after) : undefined

        // Same splice as the client: `before` takes every edge into the target, `after` every edge out of it.
        let added: WorkflowEdge[] = []
        let removed: WorkflowEdge[] = []
        if (before !== undefined) {
          const entering = edges.filter((e) => e.to === before)
          if (kind !== "trigger") {
            removed = entering
            added = entering.map((e) => ({ from: e.from, to: id }))
          }
          added.push({ from: id, to: before })
        } else if (after !== undefined) {
          const leaving = edges.filter((e) => e.from === after)
          removed = leaving
          added = [{ from: after, to: id }, ...leaving.map((e) => ({ from: id, to: e.to }))]
        }
        if (edges.length - removed.length + added.length > MAX_WORKFLOW_EDGES) break

        edges = [...edges.filter((e) => !removed.includes(e)), ...added]
        const created: NewNode = { ...fields, id, kind, label }
        nodes.set(id, { ...created, x: 0, y: 0 })
        out.push({
          action: "add_node",
          node: created,
          ...(before !== undefined ? { before } : {}),
          ...(after !== undefined ? { after } : {}),
        })
        break
      }

      case "remove_node": {
        const id = resolve(item.nodeId)
        if (id === undefined) break
        const sources = edges.filter((e) => e.to === id).map((e) => e.from)
        const targets = edges.filter((e) => e.from === id).map((e) => e.to)
        edges = edges.filter((e) => e.from !== id && e.to !== id)
        for (const from of sources) {
          for (const to of targets) {
            if (!hasEdge(from, to)) edges.push({ from, to })
          }
        }
        nodes.delete(id)
        out.push({ action: "remove_node", nodeId: id })
        break
      }

      case "connect": {
        const from = resolve(item.from)
        const to = resolve(item.to)
        if (from === undefined || to === undefined) break
        if (from === to || nodes.get(to)!.kind === "trigger") break
        if (hasEdge(from, to) || reaches(edges, to, from)) break
        if (edges.length >= MAX_WORKFLOW_EDGES) break
        edges.push({ from, to })
        out.push({ action: "connect", from, to })
        break
      }

      case "disconnect": {
        const from = resolve(item.from)
        const to = resolve(item.to)
        if (from === undefined || to === undefined || !hasEdge(from, to)) break
        edges = edges.filter((e) => e.from !== from || e.to !== to)
        out.push({ action: "disconnect", from, to })
        break
      }

      case "update_node": {
        const id = resolve(item.nodeId)
        const node = id === undefined ? undefined : nodes.get(id)
        if (id === undefined || !node || !isRecord(item.patch)) break
        const cleaned = cleanFields(node.kind, item.patch, columns)
        const patch: NodePatch = {}
        for (const key of Object.keys(cleaned) as (keyof NodePatch)[]) {
          // Patches that set a field to what it already is are dropped.
          if (JSON.stringify(cleaned[key]) !== JSON.stringify(node[key])) Object.assign(patch, { [key]: cleaned[key] })
        }
        if (Object.keys(patch).length === 0) break
        nodes.set(id, { ...node, ...patch })
        out.push({ action: "update_node", nodeId: id, patch })
        break
      }
    }
  }
  return out
}
