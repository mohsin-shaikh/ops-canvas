import { RequestError } from "./timeline.js"
import type { ColumnSpec } from "./validate.js"
import { reaches, type GenerateWorkflow } from "./workflow.js"
import type {
  ActionOperation,
  AgentWorkflowRequest,
  Condition,
  ConditionOp,
  NewNode,
  NodeKind,
  NodePatch,
  Workflow,
  WorkflowMutation,
  WorkflowNode,
} from "./workflow-types.js"

export const UNRECOGNIZED_WORKFLOW_COMMAND =
  'I didn\'t understand that workflow command. Try "Add a filter for amounts over $10,000 before the Slack alert", "Connect Summarize to Export Summary" or "Remove the filter".'

const KINDS: readonly NodeKind[] = ["trigger", "filter", "model", "action"]
/** Words that carry no meaning when matching a step by name. */
const STOP = new Set([
  "the", "a", "an", "step", "steps", "node", "nodes", "alert", "to", "of", "for", "on", "in", "my", "this", "that",
  "called", "named", "please", "and", "with", "it", "its", "new", "another", "one", "as",
])
/** Words that name a kind of step in a command, e.g. "threshold" means a filter. */
const SYNONYMS: Record<string, string> = { threshold: "filter", condition: "filter", rule: "filter" }
const SMALL_WORDS = new Set(["a", "an", "and", "for", "in", "of", "on", "or", "the", "to", "with"])
const SYMBOLS: Partial<Record<ConditionOp, string>> = { gt: ">", gte: "≥", lt: "<", lte: "≤" }
const NUMERIC_OPS: readonly ConditionOp[] = ["gt", "gte", "lt", "lte"]

const SUMMARY_PROMPT = "Summarize each row's notes in one short line, using only what the row says."
const CATEGORY_PROMPT = "Pick the best category for each row from its own cells."
const DRAFT_PROMPT = "Review each row and write a short, specific next step."

/** Lowercase words, numbers kept whole ("10,000" -> "10000"), stop words removed, a trailing s dropped. */
function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, "$1")
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "" && !STOP.has(w))
    .map(stem)
}

const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)

function queryTokens(phrase: string): string[] {
  return [...new Set(tokens(phrase).map((t) => SYNONYMS[t] ?? t))]
}

/** A step's label words, its kind and its operation: "slack" finds the Slack alert. */
function nodeTokens(node: WorkflowNode): Set<string> {
  const words = [...tokens(node.label), node.kind]
  if (node.operation) words.push(node.operation)
  return new Set(words)
}

const stepList = (wf: Workflow) => wf.nodes.map((n) => `"${n.label}"`).join(", ") || "none"
const columnList = (columns: ColumnSpec[]) => columns.map((c) => `"${c.label}"`).join(", ") || "none"

/**
 * The step a phrase names. Undefined when nothing matches. A tie between steps
 * is an error that names them, except that "the filter" with several filters
 * picks the selected one.
 */
function findStep(phrase: string, wf: Workflow, selected: string[]): WorkflowNode | undefined {
  const query = queryTokens(phrase)
  if (query.length === 0) return undefined
  const matches = wf.nodes.filter((node) => {
    const have = nodeTokens(node)
    return query.every((t) => have.has(t))
  })
  if (matches.length <= 1) return matches[0]

  const generic = query.every((t) => KINDS.includes(t as NodeKind))
  if (generic) {
    const picked = matches.find((n) => selected.includes(n.id))
    if (picked) return picked
    throw new RequestError(`More than one step matches "${phrase.trim()}": ${stepNames(matches)}. Select the one you mean.`)
  }
  const extra = (n: WorkflowNode) => nodeTokens(n).size - query.length
  const least = Math.min(...matches.map(extra))
  const best = matches.filter((n) => extra(n) === least)
  if (best.length === 1) return best[0]
  throw new RequestError(`More than one step matches "${phrase.trim()}": ${stepNames(best)}. Say which one you mean.`)
}

const stepNames = (nodes: WorkflowNode[]) => nodes.map((n) => `"${n.label}"`).join(", ")

function requireStep(phrase: string, wf: Workflow, selected: string[]): WorkflowNode {
  const cleaned = phrase.trim().replace(/^["']|["'?]$/g, "")
  const node = findStep(cleaned, wf, selected)
  if (!node) throw new RequestError(`No step matches "${cleaned}". Steps: ${stepList(wf)}.`)
  return node
}

/** Title case for labels: first letter up, small words down. */
function titleCase(text: string): string {
  return text
    .trim()
    .split(/\s+/)
    .map((w, i) => {
      const lower = w.toLowerCase()
      if (i > 0 && SMALL_WORDS.has(lower)) return lower
      return w.charAt(0).toUpperCase() + w.slice(1)
    })
    .join(" ")
}

function cleanLabel(text: string): string {
  return text.trim().replace(/^["']|["'.!]$/g, "").trim().slice(0, 80)
}

/** The columns a phrase names, by label words, singular or plural. Longest name wins. */
function columnNamed(text: string, columns: ColumnSpec[]): ColumnSpec | undefined {
  const words = new Set(tokens(text))
  let best: ColumnSpec | undefined
  let bestSize = 0
  for (const column of columns) {
    const name = tokens(column.label.length ? column.label : column.key.replace(/_/g, " "))
    if (name.length > bestSize && name.every((t) => words.has(t))) {
      best = column
      bestSize = name.length
    }
  }
  return best
}

/** The column for money: a currency column, else one labelled like an amount. */
function amountColumn(columns: ColumnSpec[]): ColumnSpec | undefined {
  return (
    columns.find((c) => c.type === "currency") ??
    columns.find((c) => c.type !== "boolean" && /amount|total|balance|price|value/i.test(c.label))
  )
}

/** Operators in priority order. Each pattern runs on lowercase text. */
const CONDITION_PATTERNS: [ConditionOp, RegExp][] = [
  ["not_empty", /\b(?:is not empty|not empty|is filled|is set|is not blank)\b/],
  ["empty", /\b(?:is empty|is blank|is missing)\b/],
  ["neq", /\b(?:is not|isn't|does not equal|not equal to|!=)\b/],
  ["gte", /\b(?:at least|no less than|minimum of|>=|≥)\b/],
  ["lte", /\b(?:at most|no more than|up to|<=|≤)\b/],
  ["gt", /\b(?:over|above|more than|greater than|bigger than|larger than|exceeds|exceeding|>)\b/],
  ["lt", /\b(?:under|below|less than|fewer than|smaller than|<)\b/],
  ["contains", /\b(?:contains|containing|includes|mentions)\b/],
  ["eq", /\b(?:is|equals|equal to|=)\b/],
]

/** The first number in the text, with "k" as thousands. "$10,000" -> "10000". */
function firstNumber(text: string): string | undefined {
  const m = /\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i.exec(text)
  if (!m) return undefined
  const n = Number(m[1]!.replace(/,/g, "")) * (m[2] ? 1000 : 1)
  return Number.isFinite(n) ? String(n) : undefined
}

function columnsHint(columns: ColumnSpec[]): string {
  return `I couldn't find a column for that. Columns: ${columnList(columns)}.`
}

/** A condition from "amounts over $10,000", "where Source is Referral", "Plan contains Pro" or "Notes is empty". */
function parseCondition(text: string, columns: ColumnSpec[]): { column: ColumnSpec; condition: Condition } {
  const lower = text.toLowerCase()
  let op: ConditionOp | undefined
  let index = 0
  let end = 0
  for (const [candidate, pattern] of CONDITION_PATTERNS) {
    const m = pattern.exec(lower)
    if (!m) continue
    op = candidate
    index = m.index
    end = m.index + m[0].length
    break
  }
  if (!op) {
    throw new RequestError(
      'I couldn\'t tell what the filter should check. Try "amounts over $10,000", "where Source is Referral" or "Notes is empty".',
    )
  }

  const column =
    columnNamed(text.slice(0, index), columns) ??
    columnNamed(text, columns) ??
    (NUMERIC_OPS.includes(op) ? amountColumn(columns) : undefined)
  if (!column) throw new RequestError(columnsHint(columns))

  if (op === "empty" || op === "not_empty") return { column, condition: { columnKey: column.key, op, value: "" } }

  if (NUMERIC_OPS.includes(op)) {
    const value = firstNumber(text.slice(end)) ?? firstNumber(text)
    if (value === undefined) throw new RequestError("What amount should the filter use? For example, \"over $10,000\".")
    return { column, condition: { columnKey: column.key, op, value } }
  }

  const value = text.slice(end).trim().replace(/^["'“]+|["'”.!]+$/g, "").trim().slice(0, 80)
  if (value === "") throw new RequestError(`What should the ${column.label} be compared with?`)
  return { column, condition: { columnKey: column.key, op, value } }
}

/** "Filter Amount > $10,000", "Filter Source is Referral". The "Invoice" prefix is dropped, as in the starter flow. */
export function conditionLabel(column: ColumnSpec, c: Condition): string {
  const name = column.label.replace(/^invoice\s+/i, "")
  if (c.op === "empty") return `Filter ${name} is empty`
  if (c.op === "not_empty") return `Filter ${name} is not empty`
  if (c.op === "contains") return `Filter ${name} contains ${c.value}`
  if (c.op === "eq") return `Filter ${name} is ${c.value}`
  if (c.op === "neq") return `Filter ${name} is not ${c.value}`
  const n = Number(c.value)
  const shown = `${column.type === "currency" ? "$" : ""}${n.toLocaleString("en-US")}`
  return `Filter ${name} ${SYMBOLS[c.op]} ${shown}`
}

function kindOf(text: string): NodeKind | undefined {
  // A kind named outright wins over words that only hint at one.
  if (/\btrigger\b/i.test(text)) return "trigger"
  if (/\b(?:model|agent|ai)\b/i.test(text)) return "model"
  if (/\bfilter\b|\bwhere\b|\bonly\b|\b(?:over|under|above|below|more than|less than|greater than|at least|at most|contains|exceeding)\b|[<>=]/i.test(text)) {
    return "filter"
  }
  if (/\b(?:slack|exports?|flags?|alerts?|sends?|notify|notifies)\b/i.test(text)) return "action"
  if (/\bsummar|\bcategori|\bdraft|\bclassif|\bsuggest|\bwrites?\b/i.test(text)) return "model"
  return undefined
}

function operationOf(text: string): ActionOperation {
  if (/export/i.test(text)) return "export"
  if (/flag|review/i.test(text)) return "flag"
  return "slack"
}

const DEFAULT_OPERATION_LABEL: Record<ActionOperation, string> = {
  slack: "Send Slack Alert",
  export: "Export Summary",
  flag: "Flag for Review",
}

/** "drafts a reply" -> "draft a reply", so a label reads as an instruction. */
const VERB_S = /^(draft|write|suggest|flag|export|send|classif|categorize|summarize)s\b/i

/** A new step from the words of an add command. Position is handled by the caller. */
function buildStep(kind: NodeKind, body: string, columns: ColumnSpec[]): Omit<NewNode, "id"> {
  if (kind === "filter") {
    const { column, condition } = parseCondition(body, columns)
    return { kind, label: conditionLabel(column, condition), condition }
  }
  if (kind === "trigger") {
    const words = body.replace(/\btrigger\b/i, "").replace(/^\s*(?:for|on|when|that)\s+/i, "").trim()
    return { kind, label: words ? titleCase(words).slice(0, 80) : "New CSV Rows Imported" }
  }
  if (kind === "model") {
    if (/summar/i.test(body)) return { kind, label: "Summarize Notes", prompt: SUMMARY_PROMPT, outputs: ["Summary"] }
    const words = body.replace(/\b(?:model|agent|ai|step)\b/gi, "").trim().replace(/^(?:that|to|which)\s+/i, "").replace(VERB_S, "$1")
    if (!words) return { kind, label: "Draft Follow-Up", prompt: DRAFT_PROMPT }
    const label = titleCase(words).slice(0, 80)
    return { kind, label, prompt: `${words.charAt(0).toUpperCase()}${words.slice(1)}. ${DRAFT_PROMPT}` }
  }
  const operation = operationOf(body)
  const words = body
    .replace(/\b(?:step|node|action|new|a|an|the|to|that|which)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(VERB_S, "$1")
  return { kind: "action", label: words ? titleCase(words).slice(0, 80) : DEFAULT_OPERATION_LABEL[operation], operation }
}

/** A step to create when a connect command names one that doesn't exist yet. Undefined when the name says nothing known. */
function stepFromName(name: string): Omit<NewNode, "id"> | undefined {
  const label = titleCase(cleanLabel(name)).slice(0, 80)
  if (label === "") return undefined
  if (/slack|export|flag|alert|send|notify|email|review/i.test(name)) {
    return { kind: "action", label, operation: operationOf(name) }
  }
  if (/summar/i.test(name)) return { kind: "model", label, prompt: SUMMARY_PROMPT, outputs: ["Summary"] }
  if (/categori|classif|label|tag/i.test(name)) return { kind: "model", label, prompt: CATEGORY_PROMPT, outputs: ["Category"] }
  if (/draft|suggest|write/i.test(name)) return { kind: "model", label, prompt: DRAFT_PROMPT }
  return undefined
}

/** Splits "... before the Slack alert" or "... at the end" from the step's own words. */
function splitPosition(rest: string): { body: string; side?: "before" | "after"; target?: string; end: boolean } {
  const end = /\s+(?:at|to|on)\s+(?:the\s+)?(?:end|bottom)\b/i
  if (end.test(rest)) return { body: rest.replace(end, "").trim(), end: true }
  const m = /\s+(before|after)\s+(?:the\s+)?(.+)$/i.exec(rest)
  if (m) {
    return {
      body: rest.slice(0, m.index).trim(),
      side: m[1]!.toLowerCase() as "before" | "after",
      target: m[2]!.trim(),
      end: false,
    }
  }
  return { body: rest.trim(), end: false }
}

/** The step with no outgoing edge that sits furthest right. Undefined when there are no steps. */
function lastStep(wf: Workflow): WorkflowNode | undefined {
  const leaves = wf.nodes.filter((n) => !wf.edges.some((e) => e.from === n.id))
  return [...leaves].sort((a, b) => b.x - a.x || b.y - a.y)[0]
}

/** The model or filter steps that a trigger reaches, furthest right first. */
function lastFlowStep(wf: Workflow, exclude?: string): WorkflowNode | undefined {
  const reached = new Set(wf.nodes.filter((n) => n.kind === "trigger").map((n) => n.id))
  const queue = [...reached]
  while (queue.length) {
    const id = queue.pop()!
    for (const e of wf.edges) {
      if (e.from === id && !reached.has(e.to)) {
        reached.add(e.to)
        queue.push(e.to)
      }
    }
  }
  return wf.nodes
    .filter((n) => reached.has(n.id) && (n.kind === "model" || n.kind === "filter") && n.id !== exclude)
    .sort((a, b) => b.x - a.x || b.y - a.y)[0]
}

function addCommand(text: string, req: AgentWorkflowRequest): WorkflowMutation[] {
  const { workflow, selectedNodeIds, columns } = req
  const rest = text.replace(/^(?:a|an|another|one|new)\s+/i, "")
  const { body, side, target, end } = splitPosition(rest)
  const kind = kindOf(body)
  if (!kind) throw new RequestError(UNRECOGNIZED_WORKFLOW_COMMAND)

  const node = buildStep(kind, body, columns)
  const taken = new Set(workflow.nodes.map((n) => n.id))
  let n = workflow.nodes.length + 1
  while (taken.has(`${kind}-${n}`)) n++
  const id = `${kind}-${n}`

  let before: string | undefined
  let after: string | undefined
  if (side && target) {
    const step = requireStep(target, workflow, selectedNodeIds)
    if (side === "before") before = step.id
    else after = step.id
  } else if (end) {
    after = lastStep(workflow)?.id
  } else {
    const single = selectedNodeIds.length === 1 ? selectedNodeIds[0] : undefined
    const last = lastStep(workflow)
    if (single !== undefined && workflow.nodes.some((x) => x.id === single)) after = single
    // After the closing action a filter or model would change nothing.
    else if (last?.kind === "action" && (kind === "filter" || kind === "model")) before = last.id
    else after = last?.id
  }
  // A trigger starts the flow, so it never takes an input.
  if (kind === "trigger") after = undefined

  return [
    {
      action: "add_node",
      node: { ...node, id },
      ...(before !== undefined ? { before } : {}),
      ...(after !== undefined ? { after } : {}),
    },
  ]
}

function connectCommand(aText: string, bText: string, req: AgentWorkflowRequest): WorkflowMutation[] {
  const { workflow, selectedNodeIds } = req
  const a = findStep(aText, workflow, selectedNodeIds)
  const b = findStep(bText, workflow, selectedNodeIds)
  if (a && b) {
    if (a.id === b.id) throw new RequestError("A step can't connect to itself.")
    if (b.kind === "trigger") throw new RequestError(`"${b.label}" is a trigger, so nothing can lead into it.`)
    if (workflow.edges.some((e) => e.from === a.id && e.to === b.id)) {
      throw new RequestError(`"${a.label}" is already connected to "${b.label}".`)
    }
    if (reaches(workflow.edges, b.id, a.id)) {
      throw new RequestError(`"${b.label}" already leads to "${a.label}", so that connection would make a loop.`)
    }
  }

  const taken = new Set(workflow.nodes.map((n) => n.id))
  const nextId = (kind: NodeKind) => {
    let k = workflow.nodes.length + 1
    while (taken.has(`${kind}-${k}`)) k++
    const id = `${kind}-${k}`
    taken.add(id)
    return id
  }
  const out: WorkflowMutation[] = []

  let fromId = a?.id
  if (fromId === undefined) {
    const step = stepFromName(aText)
    if (!step) throw new RequestError(`No step matches "${aText.trim()}". Steps: ${stepList(workflow)}.`)
    fromId = nextId(step.kind)
    out.push({ action: "add_node", node: { ...step, id: fromId } })
    // Attach the new step to the flow so it gets rows, not just a dangling box.
    const attach = lastFlowStep(workflow, b?.id)
    if (attach) out.push({ action: "connect", from: attach.id, to: fromId })
  }

  let toId = b?.id
  if (toId === undefined) {
    const step = stepFromName(bText)
    if (!step) throw new RequestError(`No step matches "${bText.trim()}". Steps: ${stepList(workflow)}.`)
    toId = nextId(step.kind)
    out.push({ action: "add_node", node: { ...step, id: toId } })
  }
  out.push({ action: "connect", from: fromId, to: toId })
  return out
}

/** Makes the mutations for a command from the workflow. The route cleans them before they are sent. */
function interpret(req: AgentWorkflowRequest): WorkflowMutation[] {
  const text = req.prompt.trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "")
  const { workflow, selectedNodeIds } = req
  let m: RegExpExecArray | null

  if ((m = /^(?:please\s+)?(?:add|insert|put|create|include)\s+(.+)$/i.exec(text))) return addCommand(m[1]!, req)

  if ((m = /^(?:please\s+)?(?:only\s+)?(?:keep|allow|pass)\s+(?:only\s+)?(.+)$/i.exec(text))) {
    return addCommand(`filter for ${m[1]!}`, req)
  }

  if (/^(?:please\s+)?flag\s/i.test(text)) {
    const { side, target } = splitPosition(text)
    return addCommand(`flag for review${side ? ` ${side} ${target}` : ""}`, req)
  }

  if ((m = /^(?:please\s+)?(?:replace|swap)\s+(?:the\s+)?(.+?)\s+(?:with|for)\s+(?:(?:a|an|the)\s+)?(.+)$/i.exec(text))) {
    const old = requireStep(m[1]!, workflow, selectedNodeIds)
    const [added] = addCommand(`${m[2]!}`, { ...req, selectedNodeIds: [old.id] })
    return [added!, { action: "remove_node", nodeId: old.id }]
  }

  if ((m = /^(?:please\s+)?(?:connect|link|wire|join)\s+(.+?)\s+(?:to|with)\s+(.+)$/i.exec(text))) {
    return connectCommand(m[1]!, m[2]!, req)
  }

  if ((m = /^(?:please\s+)?(?:disconnect|unlink|detach)\s+(.+?)\s+(?:from|and)\s+(.+)$/i.exec(text))) {
    const a = requireStep(m[1]!, workflow, selectedNodeIds)
    const b = requireStep(m[2]!, workflow, selectedNodeIds)
    if (!workflow.edges.some((e) => e.from === a.id && e.to === b.id)) {
      throw new RequestError(`"${a.label}" isn't connected to "${b.label}".`)
    }
    return [{ action: "disconnect", from: a.id, to: b.id }]
  }

  if ((m = /^(?:please\s+)?(?:remove|delete)\s+(?:the\s+)?(.+)$/i.exec(text))) {
    return [{ action: "remove_node", nodeId: requireStep(m[1]!, workflow, selectedNodeIds).id }]
  }

  if ((m = /^(?:please\s+)?rename\s+(?:the\s+)?(.+?)\s+to\s+(.+)$/i.exec(text))) {
    const step = requireStep(m[1]!, workflow, selectedNodeIds)
    const label = cleanLabel(m[2]!)
    if (label === "") throw new RequestError("What should the new name be?")
    return [{ action: "update_node", nodeId: step.id, patch: { label } }]
  }

  if ((m = /^(?:please\s+)?(?:change|set|update)\s+(?:the\s+)?prompt\s+(?:of|for|on)\s+(?:the\s+)?(.+?)\s+to\s+(.+)$/i.exec(text))) {
    const step = requireStep(m[1]!, workflow, selectedNodeIds)
    if (step.kind !== "model") throw new RequestError(`"${step.label}" isn't a model step, so it has no prompt.`)
    return [{ action: "update_node", nodeId: step.id, patch: { prompt: m[2]!.trim() } }]
  }

  if ((m = /^(?:please\s+)?(?:change|set|update|make|raise|lower|increase|decrease|reduce)\s+(?:the\s+)?(.+?)\s+to\s+(.+)$/i.exec(text))) {
    return changeThreshold(m[1]!, m[2]!, req)
  }

  throw new RequestError(UNRECOGNIZED_WORKFLOW_COMMAND)
}

/** "change the filter to over $2,500", "set the amount threshold to 2500". */
function changeThreshold(target: string, value: string, req: AgentWorkflowRequest): WorkflowMutation[] {
  const { workflow, selectedNodeIds, columns } = req
  const number = firstNumber(value)
  if (number === undefined) throw new RequestError(UNRECOGNIZED_WORKFLOW_COMMAND)
  const step = requireStep(target, workflow, selectedNodeIds)
  if (step.kind !== "filter") throw new RequestError(`"${step.label}" isn't a filter, so it has no threshold to change.`)

  const old = step.condition
  const column = (old && columns.find((c) => c.key === old.columnKey)) ?? amountColumn(columns)
  if (!column) throw new RequestError(columnsHint(columns))

  const lower = value.toLowerCase()
  const fromWords: ConditionOp | undefined = /at least/.test(lower)
    ? "gte"
    : /at most/.test(lower)
      ? "lte"
      : /under|below|less than/.test(lower)
        ? "lt"
        : /over|above|more than|greater than/.test(lower)
          ? "gt"
          : undefined
  const op: ConditionOp = fromWords ?? (old && NUMERIC_OPS.includes(old.op) ? old.op : "gt")
  const condition: Condition = { columnKey: column.key, op, value: number }
  if (old && old.columnKey === condition.columnKey && old.op === condition.op && old.value === condition.value) {
    throw new RequestError(`"${step.label}" already uses that threshold.`)
  }

  const patch: NodePatch = { condition }
  if (/^filter\b/i.test(step.label)) patch.label = conditionLabel(column, condition)
  return [{ action: "update_node", nodeId: step.id, patch }]
}

/**
 * Deterministic stand-in for the LLM workflow generator. Reads a small set of
 * command phrasings (see UNRECOGNIZED_WORKFLOW_COMMAND).
 */
export const mockGenerateWorkflow: GenerateWorkflow = async (req) => interpret(req)
