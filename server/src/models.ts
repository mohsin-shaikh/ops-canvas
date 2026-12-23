import { MAX_BATCH, MIN_BATCH, type ModelOption, type ModelsResponse, type Provider } from "./settings-types.js"

export type Env = Record<string, string | undefined>

/** Reads an env var. Empty or whitespace-only values count as unset. */
export function envValue(env: Env, name: string): string | undefined {
  const value = env[name]?.trim()
  return value ? value : undefined
}

export interface ProviderInfo {
  label: string
  keyEnv: string
  /** OpenAI-compatible base URL. */
  baseURL: string
}

export const PROVIDERS: Record<Provider, ProviderInfo> = {
  openai: { label: "OpenAI", keyEnv: "OPENAI_API_KEY", baseURL: "https://api.openai.com/v1" },
  anthropic: { label: "Anthropic", keyEnv: "ANTHROPIC_API_KEY", baseURL: "https://api.anthropic.com/v1/" },
  gemini: {
    label: "Google Gemini",
    keyEnv: "GEMINI_API_KEY",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
  },
}

/** Order matters: the default model is the first provider with a key. */
const PROVIDER_ORDER: Provider[] = ["openai", "anthropic", "gemini"]

const BUILT_IN_MODELS: { id: string; label: string; provider: Provider }[] = [
  { id: "gpt-6-luna", label: "GPT-6 Luna", provider: "openai" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: "anthropic" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", provider: "gemini" },
]

export const OPENAI_DEFAULT_MODEL = "gpt-6-luna"

export interface ModelCatalog {
  models: ModelOption[]
  defaultModel: string
  /** No provider key is set. Every model is answered by the built-in mock. */
  mock: boolean
  find(id: string): ModelOption | undefined
  response(): ModelsResponse
}

/** Builds the model list from env values only. Keys are read for availability and never returned. */
export function buildCatalog(env: Env): ModelCatalog {
  const hasKey = (provider: Provider) => envValue(env, PROVIDERS[provider].keyEnv) !== undefined
  const mock = PROVIDER_ORDER.every((p) => !hasKey(p))

  const openaiModel = envValue(env, "OPENAI_MODEL")
  const models: ModelOption[] = BUILT_IN_MODELS.map((m) => {
    const id = m.provider === "openai" && openaiModel ? openaiModel : m.id
    const label = m.provider === "openai" && openaiModel ? openaiModel : m.label
    return { id, label, provider: m.provider, available: mock || hasKey(m.provider) }
  })

  const firstAvailable = PROVIDER_ORDER.map((p) => models.find((m) => m.provider === p && m.available)).find(Boolean)
  const defaultModel = firstAvailable?.id ?? models[0]!.id

  return {
    models,
    defaultModel,
    mock,
    find: (id) => models.find((m) => m.id === id),
    response: () => ({ models: models.map((m) => ({ ...m })), defaultModel, mock }),
  }
}

/** Per-model request parameters. The only place that decides what a model is sent. */
export interface ModelRequestParams {
  temperature?: number
  reasoning_effort?: "none"
}

export function requestParams(modelId: string): ModelRequestParams {
  if (modelId.startsWith("gpt-4")) return { temperature: 0.2 }
  if (modelId === "gpt-6-luna") return { reasoning_effort: "none" }
  return {}
}

/** Known model ids, for error messages. */
export function knownModelList(catalog: ModelCatalog): string {
  return catalog.models.map((m) => m.id).join(", ")
}

/**
 * Checks the optional model and batchSize of a run request. Returns the
 * fields to add, or a readable error.
 */
export function validateRunOptions(
  body: Record<string, unknown>,
  catalog: ModelCatalog,
): { model?: string; batchSize?: number } | string {
  const out: { model?: string; batchSize?: number } = {}

  if (body.model !== undefined) {
    if (typeof body.model !== "string") return "model must be a model id string."
    const model = catalog.find(body.model)
    if (!model) return `Unknown model "${body.model}". Known models: ${knownModelList(catalog)}.`
    if (!model.available) return `${model.label} needs ${PROVIDERS[model.provider].keyEnv} on the server.`
    out.model = model.id
  }

  if (body.batchSize !== undefined) {
    const n = body.batchSize
    if (typeof n !== "number" || !Number.isInteger(n) || n < MIN_BATCH || n > MAX_BATCH) {
      return `Batch size must be from ${MIN_BATCH} to ${MAX_BATCH}.`
    }
    out.batchSize = n
  }

  return out
}
