import {
  DEFAULT_BATCH,
  MAX_BATCH,
  MIN_BATCH,
  type AgentSettings,
  type ModelOption,
  type ModelsResponse,
  type SettingsUpdate,
} from "../types/settings"

const STORAGE_KEY = "opscanvas.settings"

/** Used before the server has answered, and when it can't be reached. */
export const fallbackModels: ModelsResponse = {
  models: [
    { id: "gpt-6-luna", label: "GPT-6 Luna", provider: "openai", available: true },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: "anthropic", available: true },
    { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", provider: "gemini", available: true },
  ],
  defaultModel: "gpt-6-luna",
  mock: false,
}

export const defaultSettings: AgentSettings = {
  model: "gpt-6-luna",
  batchSize: DEFAULT_BATCH,
  autoApprove: false,
  dryRun: false,
}

const MAX_MODEL_ID_LENGTH = 80

/** Reads each field on its own, so one bad value doesn't reset the others. Never throws. */
export function loadSettings(): AgentSettings {
  let stored: unknown
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return { ...defaultSettings }
    stored = JSON.parse(raw)
  } catch {
    return { ...defaultSettings }
  }
  if (typeof stored !== "object" || stored === null) return { ...defaultSettings }
  const fields = stored as Record<string, unknown>

  const { model, batchSize, autoApprove, dryRun } = fields
  return {
    model:
      typeof model === "string" && model.trim() !== "" && model.length <= MAX_MODEL_ID_LENGTH
        ? model.trim()
        : defaultSettings.model,
    batchSize: typeof batchSize === "number" && Number.isFinite(batchSize) ? clampBatch(batchSize) : defaultSettings.batchSize,
    autoApprove: typeof autoApprove === "boolean" ? autoApprove : defaultSettings.autoApprove,
    dryRun: typeof dryRun === "boolean" ? dryRun : defaultSettings.dryRun,
  }
}

/** Never throws: storage can be full, blocked or missing. */
export function saveSettings(settings: AgentSettings): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Settings then last for this visit only.
  }
}

/** A whole number from MIN_BATCH to MAX_BATCH. Anything that isn't a number gives the default. */
export function clampBatch(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_BATCH
  return Math.min(MAX_BATCH, Math.max(MIN_BATCH, Math.round(n)))
}

/** Returns the same object when its model is listed and available; else swaps in the default model. */
export function fitModel(settings: AgentSettings, models: ModelsResponse): AgentSettings {
  const known = models.models.find((option) => option.id === settings.model)
  if (known?.available) return settings
  return { ...settings, model: models.defaultModel }
}

const KEY_LABELS: Record<keyof AgentSettings, string> = {
  model: "Model",
  batchSize: "batch size",
  autoApprove: "auto-approve",
  dryRun: "dry run",
}

/** A short summary of an update, such as "Model: Gemini 3.5 Flash-Lite, batch size: 20, auto-approve: on". */
export function describeUpdate(update: SettingsUpdate, models: ModelOption[]): string {
  const parts: string[] = []
  if (update.model !== undefined) {
    const label = models.find((option) => option.id === update.model)?.label ?? update.model
    parts.push(`${KEY_LABELS.model}: ${label}`)
  }
  if (update.batchSize !== undefined) parts.push(`${KEY_LABELS.batchSize}: ${update.batchSize}`)
  if (update.autoApprove !== undefined) parts.push(`${KEY_LABELS.autoApprove}: ${update.autoApprove ? "on" : "off"}`)
  if (update.dryRun !== undefined) parts.push(`${KEY_LABELS.dryRun}: ${update.dryRun ? "on" : "off"}`)
  return parts.length ? parts.join(", ") : "No settings changed"
}

const MODEL_WORD =
  "(?:gpt|claude|gemini|haiku|sonnet|opus|flash|luna|openai|anthropic|google)"
/** Model names: a word, then hyphen parts such as "-6-luna" or "-2.5-flash", then one of a few suffixes. */
const MODEL_NAME = `${MODEL_WORD}(?:[-.][\\w.]+)*(?:\\s+(?:[\\d.]+|flash|lite|mini|pro|luna|haiku|sonnet|opus)(?:-[\\w.]+)*)*`
const TAIL = "(?:\\s*$|\\s*[,.;]|\\s+and\\b|\\s+(?:instead|please)\\b)"

const FIRST_CLAUSE: RegExp[] = [
  // "switch to gemini", "use claude", "switch the model to gpt-6-luna", "set model to ..."
  new RegExp(`^(?:switch to|use|set model to|switch model to|change model to|set the model to|switch the model to)\\s+${MODEL_NAME}${TAIL}`),
  // "set batch size to 20", "change batch to 10", "batch size 10"
  /^(?:set|change|make|raise|lower|increase|decrease|reduce)\s+(?:the\s+)?batch(?:es|\s+size)?\s+(?:to\s+)?(?:\d|smaller|bigger|larger)/,
  /^(?:raise|lower|increase|decrease|reduce)\s+(?:the\s+)?batch size\b/,
  /^batch size\b/,
  // "20 rows per batch"
  /^(?:send\s+)?\d+\s+rows?\s+(?:per\s+batch|at a time)\b/,
  // "turn on auto-approve", "turn off dry run", "switch on dry-run", "enable auto approve", "disable dry run"
  /^(?:turn|switch)\s+(?:on|off)\s+(?:the\s+)?(?:auto[- ]?approve|dry[- ]?run)\b/,
  /^(?:turn|switch)\s+(?:the\s+)?(?:auto[- ]?approve|dry[- ]?run)\s+(?:on|off)\b/,
  /^(?:enable|disable)\s+(?:the\s+)?(?:auto[- ]?approve|dry[- ]?run)\b/,
  // "dry run on", "auto-approve off"
  /^(?:auto[- ]?approve|dry[- ]?run)\s+(?:on|off)\b/,
  /^(?:don't|do not|stop|start|no)\s+(?:auto[- ]?approv(?:e|ing|al)|dry[- ]?run)\b/,
  /^(?:preview only|go live)(?:\s*$|\s*[,.;]|\s+and\b)/,
  /^reset (?:the )?settings\b/,
]

const LEAD_IN = /^(?:(?:please|can you|could you|would you|now|also)\s+)+/

/**
 * Whether a prompt typed in the agent bar is about the settings rather than the sheet.
 * The first clause decides, so it has to be a settings clause.
 */
export function looksLikeSettings(prompt: string): boolean {
  const text = prompt.trim().toLowerCase().replace(LEAD_IN, "")
  if (!text) return false
  return FIRST_CLAUSE.some((pattern) => pattern.test(text))
}
