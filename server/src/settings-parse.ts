import { DEFAULT_BATCH, MAX_BATCH, MIN_BATCH, type AgentSettings, type ModelOption, type Provider, type SettingsUpdate } from "./settings-types.js"
import { PROVIDERS, type ModelCatalog } from "./models.js"

export type ParseOutcome =
  | {
      ok: true
      update: SettingsUpdate
      /** At least one clause was recognised, including ones that change nothing. */
      understood: boolean
      /** Clauses asking for what is already set, such as "turn on auto-approve" when it is on. */
      already: string[]
    }
  | { ok: false; error: string }

type Field = keyof AgentSettings

// Phrases for the two switches. Lowercased and with curly apostrophes already straightened.
const AUTO = String.raw`(?:auto[- ]?approv(?:e|al|als)?|automatic approvals?)(?: for low[- ]risk(?: changes)?)?`
const DRY = String.raw`dry[- ]?run(?: mode)?|preview(?: only| mode)?`
const FIELD = String.raw`(?:${AUTO}|${DRY})`
const SEP = String.raw`(?:\s*,\s*|\s+and\s+|\s*&\s*|\s+or\s+)`
/** One or more switch phrases joined by commas or "and", such as "dry run and auto-approve". */
const GROUP = String.raw`${FIELD}(?:${SEP}(?:the\s+)?${FIELD})*`
const ON_VERB = String.raw`turn on|switch on|enable|activate|start`
const OFF_VERB = String.raw`turn off|switch off|disable|deactivate|stop`

const RESET = /\breset (?:all |the |my )*(?:settings|defaults|everything)\b|\breset to defaults\b/
const NEGATED = new RegExp(String.raw`\b(?:don'?t|do not|never|without|no)\s+(?:(?:turn on|enable|use|have|run)\s+)?(?:the\s+)?(${GROUP})`, "g")
const VERB_GROUP = new RegExp(String.raw`\b(${ON_VERB}|${OFF_VERB})\s+(?:the\s+)?(${GROUP})`, "g")
const GROUP_STATE = new RegExp(String.raw`\b(${GROUP})\s+(on|off)\b`, "g")
const GO_LIVE = /\bgo live\b|\bfor real\b|\bapply (?:the )?changes (?:for real|live)\b/g
const PREVIEW_ONLY = /\bpreview (?:only|mode)\b/g
const BATCH_SET = /\bbatch(?:es)?(?:\s+size)?\s*(?:to|of|at|=|:|is)?\s*(\d+(?:\.\d+)?)\b/g
const BATCH_PER = /\b(\d+(?:\.\d+)?)\s+(?:rows?\s+)?(?:per|a|each)\s+(?:batch|run|time)\b/g
const BATCH_AT_A_TIME = /\b(\d+(?:\.\d+)?)\s+(?:rows?\s+)?at a time\b/g
const BATCH_STEP =
  /\bbatch(?:es)?\s+(?:size\s+)?(?:a bit\s+|much\s+|a little\s+)?(smaller|bigger|larger)\b|\b(smaller|bigger|larger)\s+batch(?:es)?\b|\b(reduce|lower|decrease|shrink|raise|increase|grow)\s+(?:the\s+)?batch(?:es|\s+size)?\b/g
const MODEL_WORDS: Record<Provider, RegExp> = {
  openai: /\b(gpt|openai|chatgpt)\b/g,
  anthropic: /\b(claude|anthropic|haiku)\b/g,
  gemini: /\b(gemini|google)\b/g,
}
const MODEL_CONTEXT = /(?:\bto|\buse|\busing|\bwith|\bmodel|\bswitch|\bon|\bset|\bpick|\bchoose)\s+(?:the\s+|a\s+)?(?:model\s+)?$/

/** Runs `re` over `text`, reports each match, then blanks the matches so later rules can't see them. */
function consume(text: string, re: RegExp, onMatch: (m: RegExpMatchArray) => void): string {
  const spans: [number, number][] = []
  for (const m of text.matchAll(new RegExp(re.source, "g"))) {
    onMatch(m)
    spans.push([m.index!, m.index! + m[0].length])
  }
  let out = text
  for (const [from, to] of spans) out = out.slice(0, from) + " ".repeat(to - from) + out.slice(to)
  return out
}

function fieldOf(phrase: string): Field {
  return /dry|preview/.test(phrase) ? "dryRun" : "autoApprove"
}

/** The switches named in a group, in order. */
function fieldsIn(group: string): Field[] {
  return group.split(new RegExp(SEP)).map((part) => fieldOf(part))
}

const onOff = (value: boolean) => (value ? "on" : "off")

/** Finds which provider the text asks for, preferring a mention after "to", "use", "model" and similar words. */
function providerMentioned(text: string): Provider | undefined {
  const nrm = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `
  const mentions: { index: number; provider: Provider }[] = []
  for (const provider of Object.keys(MODEL_WORDS) as Provider[]) {
    for (const m of nrm.matchAll(MODEL_WORDS[provider])) mentions.push({ index: m.index!, provider })
  }
  if (mentions.length === 0) return undefined
  mentions.sort((a, b) => a.index - b.index)
  const preferred = mentions.find((m) => MODEL_CONTEXT.test(nrm.slice(0, m.index)))
  return (preferred ?? mentions[mentions.length - 1]!).provider
}

/**
 * Reads a settings command without a model. Understands several clauses in one
 * sentence, in any order, and returns only the fields that change.
 */
export function parseSettingsCommand(prompt: string, current: AgentSettings, catalog: ModelCatalog): ParseOutcome {
  let text = prompt.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim()
  let understood = false
  const target: Partial<Record<Field, unknown>> = {}
  const explicit = new Set<Field>()
  const set = (field: Field, value: unknown) => {
    target[field] = value
    explicit.add(field)
    understood = true
  }
  const already: string[] = []

  const isReset = RESET.test(text)
  if (isReset) {
    understood = true
    text = text.replace(new RegExp(RESET.source, "g"), " ")
  }

  text = consume(text, NEGATED, (m) => {
    for (const field of fieldsIn(m[1]!)) set(field, false)
  })
  text = consume(text, VERB_GROUP, (m) => {
    const value = new RegExp(`^(?:${ON_VERB})$`).test(m[1]!)
    for (const field of fieldsIn(m[2]!)) set(field, value)
  })
  text = consume(text, GROUP_STATE, (m) => {
    for (const field of fieldsIn(m[1]!)) set(field, m[2] === "on")
  })
  text = consume(text, GO_LIVE, () => set("dryRun", false))
  text = consume(text, PREVIEW_ONLY, () => set("dryRun", true))

  // Batch size. Each clause is checked against the range before anything is applied.
  const batchOf = (raw: string): number | string => {
    const n = Number(raw)
    if (!Number.isInteger(n)) return "Batch size must be a whole number."
    return n >= MIN_BATCH && n <= MAX_BATCH ? n : `Batch size must be from ${MIN_BATCH} to ${MAX_BATCH}.`
  }
  let batchError: string | undefined
  const takeBatch = (m: RegExpMatchArray) => {
    const n = batchOf(m[1]!)
    if (typeof n === "string") batchError ??= n
    else set("batchSize", n)
  }
  text = consume(text, BATCH_SET, takeBatch)
  text = consume(text, BATCH_PER, takeBatch)
  text = consume(text, BATCH_AT_A_TIME, takeBatch)
  if (batchError) return { ok: false, error: batchError }
  text = consume(text, BATCH_STEP, (m) => {
    const step = /^(?:smaller|reduce|lower|decrease|shrink)$/.test(m[1] ?? m[2] ?? m[3]!) ? -5 : 5
    const base = (target.batchSize as number | undefined) ?? current.batchSize
    set("batchSize", Math.min(MAX_BATCH, Math.max(MIN_BATCH, base + step)))
  })

  // Model. Any mention of a provider picks that provider's model.
  const provider = providerMentioned(text)
  if (provider) {
    understood = true
    const model: ModelOption | undefined = catalog.models.find((m) => m.provider === provider)
    if (model) {
      if (!model.available) {
        return { ok: false, error: `${model.label} needs ${PROVIDERS[provider].keyEnv} on the server.` }
      }
      set("model", model.id)
    }
  }

  // Start from the defaults on reset, then apply the explicit clauses over them.
  if (isReset) {
    target.model ??= catalog.defaultModel
    target.batchSize ??= DEFAULT_BATCH
    target.autoApprove ??= false
    target.dryRun ??= false
  }

  const update: SettingsUpdate = {}
  // In the order the controls appear, which is the order the client changes them.
  for (const field of ["model", "batchSize", "autoApprove", "dryRun"] as const) {
    const value = target[field]
    if (value === undefined) continue
    if (value === current[field]) {
      if (explicit.has(field)) already.push(alreadyMessage(field, value, catalog))
      continue
    }
    ;(update as Record<string, unknown>)[field] = value
  }
  if (isReset && Object.keys(update).length === 0 && explicit.size === 0) {
    already.push("Settings are already at their defaults.")
  }

  return { ok: true, update, understood, already }
}

function alreadyMessage(field: Field, value: unknown, catalog: ModelCatalog): string {
  if (field === "batchSize") return `Batch size is already ${value}.`
  if (field === "model") return `${catalog.find(String(value))?.label ?? String(value)} is already selected.`
  const name = field === "autoApprove" ? "Auto-approve" : "Dry-run mode"
  return `${name} is already ${onOff(value === true)}.`
}
