import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createAskModel, createLlmPool } from "./llm.js"
import { buildCatalog, requestParams } from "./models.js"
import { createOpenAITimelineGenerate } from "./timeline-openai.js"
import type { AgentTimelineRequest } from "./types.js"
import { RequestError } from "./timeline.js"

// ---- Fake providers: one server, one path prefix per provider --------------------------

interface Seen {
  path: string
  body: Record<string, unknown>
  auth: string | undefined
}

let server: Server
let base: string
let seen: Seen[]
let status: number
let reply: string

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ""
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")))
    req.on("end", () => {
      seen.push({ path: req.url ?? "", body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}, auth: req.headers.authorization })
      res.writeHead(status, { "content-type": "application/json" })
      res.end(
        status === 200
          ? JSON.stringify({
              id: "c1",
              object: "chat.completion",
              created: 0,
              model: "fake",
              choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
            })
          : JSON.stringify({ error: { message: "Incorrect API key provided: sk-live-SECRET999", type: "invalid_request_error", code: "invalid_api_key" } }),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  seen = []
  status = 200
  reply = '{"rowId":"r1","durationHours":2}'
  vi.spyOn(console, "error").mockImplementation(() => {})
})

const ALL_KEYS = { OPENAI_API_KEY: "sk-openai-1", ANTHROPIC_API_KEY: "sk-ant-1", GEMINI_API_KEY: "sk-gem-1" }

/** Every provider points at the fake server under its own path, as the real base URLs do. */
function pool(env: Record<string, string | undefined> = ALL_KEYS) {
  return createLlmPool(env, {
    maxRetries: 0,
    baseURLs: {
      openai: `${base}/openai/v1`,
      anthropic: `${base}/anthropic/v1/`,
      gemini: `${base}/gemini/v1beta/openai/`,
    },
  })
}

const REQUEST: AgentTimelineRequest = {
  prompt: "Make it two hours",
  today: "2026-12-23",
  rows: [{ id: "r1", cells: {}, scheduledDate: "2026-12-23", durationHours: 4 }],
  targetRowIds: ["r1"],
}

const signal = () => new AbortController().signal

// ---- Per-model request parameters ----------------------------------------------------

describe("requestParams", () => {
  it("sends reasoning_effort none and no temperature to gpt-6-luna", () => {
    expect(requestParams("gpt-6-luna")).toEqual({ reasoning_effort: "none" })
  })

  it("sends temperature 0.2 only to gpt-4 ids", () => {
    expect(requestParams("gpt-4o-mini")).toEqual({ temperature: 0.2 })
    expect(requestParams("claude-haiku-5-5")).toEqual({})
    expect(requestParams("gemini-3.5-flash-lite")).toEqual({})
  })
})

describe("provider requests", () => {
  it("sends gpt-6-luna with reasoning_effort none and no temperature, to the OpenAI path", async () => {
    await createOpenAITimelineGenerate(pool())(REQUEST, signal())
    expect(seen[0]?.path).toBe("/openai/v1/chat/completions")
    expect(seen[0]?.body.model).toBe("gpt-6-luna")
    expect(seen[0]?.body.reasoning_effort).toBe("none")
    expect(seen[0]?.body).not.toHaveProperty("temperature")
    expect(seen[0]?.auth).toBe("Bearer sk-openai-1")
  })

  it("sends claude-haiku-5-5 with no temperature and no reasoning_effort, to Anthropic's compatible path", async () => {
    await createOpenAITimelineGenerate(pool())({ ...REQUEST, model: "claude-haiku-5-5" }, signal())
    expect(seen[0]?.path).toBe("/anthropic/v1/chat/completions")
    expect(seen[0]?.body.model).toBe("claude-haiku-5-5")
    expect(seen[0]?.body).not.toHaveProperty("temperature")
    expect(seen[0]?.body).not.toHaveProperty("reasoning_effort")
    expect(seen[0]?.auth).toBe("Bearer sk-ant-1")
  })

  it("sends gemini-3.5-flash-lite with no temperature to Gemini's compatible path", async () => {
    await createOpenAITimelineGenerate(pool())({ ...REQUEST, model: "gemini-3.5-flash-lite" }, signal())
    expect(seen[0]?.path).toBe("/gemini/v1beta/openai/chat/completions")
    expect(seen[0]?.body.model).toBe("gemini-3.5-flash-lite")
    expect(seen[0]?.body).not.toHaveProperty("temperature")
    expect(seen[0]?.auth).toBe("Bearer sk-gem-1")
  })

  it("sends temperature 0.2 when OPENAI_MODEL is a gpt-4 id", async () => {
    const p = createLlmPool({ OPENAI_API_KEY: "sk-openai-1", OPENAI_MODEL: "gpt-4o-mini" }, { maxRetries: 0, baseURLs: { openai: `${base}/openai/v1` } })
    await createOpenAITimelineGenerate(p)(REQUEST, signal())
    expect(seen[0]?.body.model).toBe("gpt-4o-mini")
    expect(seen[0]?.body.temperature).toBe(0.2)
    expect(seen[0]?.body).not.toHaveProperty("reasoning_effort")
  })

  it("uses the request's model, and the default when none is given", async () => {
    const p = pool()
    await createOpenAITimelineGenerate(p)(REQUEST, signal())
    await createOpenAITimelineGenerate(p)({ ...REQUEST, model: "gemini-3.5-flash-lite" }, signal())
    expect(seen.map((s) => s.body.model)).toEqual(["gpt-6-luna", "gemini-3.5-flash-lite"])
  })

  it("answers the settings fallback through the same client, with no temperature for Claude", async () => {
    reply = '{"dryRun": true}'
    const out = await createAskModel(pool())("system", "user", "claude-haiku-5-5", signal())
    expect(out).toBe('{"dryRun": true}')
    expect(seen[0]?.path).toBe("/anthropic/v1/chat/completions")
    expect(seen[0]?.body).not.toHaveProperty("temperature")
  })
})

describe("pool", () => {
  it("reuses one client per provider", () => {
    const p = pool()
    expect(p.target("claude-haiku-5-5").client).toBe(p.target("claude-haiku-5-5").client)
    expect(p.target("gpt-6-luna").client).not.toBe(p.target("claude-haiku-5-5").client)
  })

  it("picks the first provider with a key as the default", () => {
    expect(buildCatalog({ GEMINI_API_KEY: "k", ANTHROPIC_API_KEY: "k" }).defaultModel).toBe("claude-haiku-5-5")
    expect(buildCatalog({ GEMINI_API_KEY: "k" }).defaultModel).toBe("gemini-3.5-flash-lite")
    expect(buildCatalog({}).defaultModel).toBe("gpt-6-luna")
  })

  it("uses OPENAI_MODEL in place of the openai id and label", () => {
    const catalog = buildCatalog({ OPENAI_API_KEY: "k", OPENAI_MODEL: "gpt-4o-mini" })
    expect(catalog.models[0]).toEqual({ id: "gpt-4o-mini", label: "gpt-4o-mini", provider: "openai", available: true })
    expect(catalog.defaultModel).toBe("gpt-4o-mini")
  })

  it("refuses an unknown model, listing the known ones", () => {
    expect(() => pool().target("gpt-9")).toThrow(RequestError)
    expect(() => pool().target("gpt-9")).toThrow('Unknown model "gpt-9". Known models: gpt-6-luna, claude-haiku-5-5, gemini-3.5-flash-lite.')
  })

  it("refuses a model whose provider has no key, naming that key", () => {
    const p = pool({ OPENAI_API_KEY: "k" })
    expect(() => p.target("gemini-3.5-flash-lite")).toThrow("Gemini 3.5 Flash-Lite needs GEMINI_API_KEY on the server.")
  })
})

describe("provider errors name the right key and model", () => {
  it("names ANTHROPIC_API_KEY for a rejected Anthropic key, without leaking the key", async () => {
    status = 401
    const err = await createOpenAITimelineGenerate(pool())({ ...REQUEST, model: "claude-haiku-5-5" }, signal()).then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(err?.message).toBe("The AI provider rejected the API key. Check ANTHROPIC_API_KEY on the server.")
    expect(err?.message).not.toContain("SECRET999")
  })

  it("names GEMINI_API_KEY for a rejected Gemini key", async () => {
    status = 401
    const err = await createOpenAITimelineGenerate(pool())({ ...REQUEST, model: "gemini-3.5-flash-lite" }, signal()).then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(err?.message).toContain("GEMINI_API_KEY")
    expect(err?.message).not.toContain("OPENAI_API_KEY")
  })

  it("keeps the OpenAI wording for a rejected OpenAI key", async () => {
    status = 401
    const err = await createOpenAITimelineGenerate(pool())(REQUEST, signal()).then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(err?.message).toBe("The AI provider rejected the API key. Check OPENAI_API_KEY on the server.")
  })

  it("names the model a provider does not know, and the OpenAI setting only for OpenAI", async () => {
    status = 404
    const claude = await createOpenAITimelineGenerate(pool())({ ...REQUEST, model: "claude-haiku-5-5" }, signal()).then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(claude?.message).toBe('The AI provider doesn\'t know the model "claude-haiku-5-5".')
    const openai = await createOpenAITimelineGenerate(pool())(REQUEST, signal()).then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(openai?.message).toBe('The AI provider doesn\'t know the model "gpt-6-luna". Check OPENAI_MODEL on the server.')
  })
})
