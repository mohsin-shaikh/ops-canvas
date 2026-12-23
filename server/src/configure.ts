import { createApp } from "./app.js"
import { mockGenerate } from "./generate.js"
import { createAskModel, createLlmPool } from "./llm.js"
import { buildCatalog, envValue, type Env } from "./models.js"
import { createOpenAIGenerate } from "./openai.js"
import { realSchedule } from "./settings.js"
import { mockGenerateTimeline } from "./timeline-mock.js"
import { createOpenAITimelineGenerate } from "./timeline-openai.js"
import { mockGenerateWorkflow } from "./workflow-mock.js"
import { createOpenAIWorkflowGenerate } from "./workflow-openai.js"

const DEFAULT_CLIENT_ORIGIN = "http://localhost:5173"
const DEFAULT_RATE_LIMIT = 60

/** CLIENT_ORIGIN: comma separated. Trailing slashes are dropped. Only the exact value "*" allows any origin. */
export function parseClientOrigins(value: string | undefined): string[] {
  const raw = value?.trim() || DEFAULT_CLIENT_ORIGIN
  if (raw === "*") return ["*"]
  return raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter((origin) => origin !== "")
}

/** RATE_LIMIT_PER_MINUTE: a whole number, 0 turns the limit off. Anything else uses the default. */
export function parseRateLimit(value: string | undefined): number {
  if (value === undefined) return DEFAULT_RATE_LIMIT
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_RATE_LIMIT
}

/** Builds the app from env values only. Without any provider key, every request uses the mocks. */
export function buildApp(env: Env) {
  const catalog = buildCatalog(env)
  const base = {
    catalog,
    clientOrigins: parseClientOrigins(envValue(env, "CLIENT_ORIGIN")),
    rateLimitPerMinute: parseRateLimit(envValue(env, "RATE_LIMIT_PER_MINUTE")),
    trustProxy: envValue(env, "TRUST_PROXY") === "true",
    clock: Date.now,
    schedule: realSchedule,
  }

  if (catalog.mock) {
    return createApp(mockGenerate, mockGenerateTimeline, mockGenerateWorkflow, base)
  }

  const pool = createLlmPool(env)
  return createApp(createOpenAIGenerate(pool), createOpenAITimelineGenerate(pool), createOpenAIWorkflowGenerate(pool), {
    ...base,
    askModel: createAskModel(pool),
  })
}
