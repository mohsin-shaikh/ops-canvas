import OpenAI from "openai"
import { describeProviderError, logProviderError } from "./openai.js"
import type { AskModel } from "./settings.js"
import { RequestError } from "./timeline.js"
import { PROVIDERS, buildCatalog, envValue, requestParams, type Env, type ModelCatalog, type ModelRequestParams } from "./models.js"
import type { ModelOption, Provider } from "./settings-types.js"

export interface LlmTarget {
  model: ModelOption
  /** The env var that holds this provider's key, for error messages. */
  keyEnv: string
  client: OpenAI
  params: ModelRequestParams
}

export interface LlmPool {
  catalog: ModelCatalog
  /** The target for a model id, or the default model. Throws RequestError for unknown or keyless models. */
  target(modelId?: string): LlmTarget
}

export interface LlmPoolOptions {
  /** Overrides the base URL per provider. Tests point these at a local fake server. */
  baseURLs?: Partial<Record<Provider, string>>
  /** SDK retry count for transient errors. Tests set this to 0. */
  maxRetries?: number
}

/** One SDK client per provider, created on first use. */
export function createLlmPool(env: Env, options: LlmPoolOptions = {}): LlmPool {
  const catalog = buildCatalog(env)
  const baseURLs: Record<Provider, string> = {
    openai: envValue(env, "OPENAI_BASE_URL") ?? PROVIDERS.openai.baseURL,
    anthropic: PROVIDERS.anthropic.baseURL,
    gemini: PROVIDERS.gemini.baseURL,
    ...options.baseURLs,
  }
  const clients = new Map<Provider, OpenAI>()

  function clientFor(provider: Provider): OpenAI {
    const existing = clients.get(provider)
    if (existing) return existing
    const apiKey = envValue(env, PROVIDERS[provider].keyEnv)
    if (!apiKey) throw new RequestError(`${PROVIDERS[provider].label} needs ${PROVIDERS[provider].keyEnv} on the server.`)
    const client = new OpenAI({ apiKey, baseURL: baseURLs[provider], maxRetries: options.maxRetries })
    clients.set(provider, client)
    return client
  }

  return {
    catalog,
    target(modelId) {
      const id = modelId ?? catalog.defaultModel
      const model = catalog.find(id)
      if (!model) {
        throw new RequestError(`Unknown model "${id}". Known models: ${catalog.models.map((m) => m.id).join(", ")}.`)
      }
      if (!model.available) {
        throw new RequestError(`${model.label} needs ${PROVIDERS[model.provider].keyEnv} on the server.`)
      }
      return {
        model,
        keyEnv: PROVIDERS[model.provider].keyEnv,
        client: clientFor(model.provider),
        params: requestParams(model.id),
      }
    },
  }
}

/** A plain chat completion for the settings fallback. */
export function createAskModel(pool: LlmPool): AskModel {
  return async (system, user, modelId, signal) => {
    const target = pool.target(modelId)
    try {
      const completion = await target.client.chat.completions.create(
        {
          model: target.model.id,
          ...target.params,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        },
        { signal },
      )
      return completion.choices[0]?.message?.content ?? ""
    } catch (err) {
      logProviderError(err, target.model.provider)
      throw new Error(describeProviderError(err, target))
    }
  }
}
