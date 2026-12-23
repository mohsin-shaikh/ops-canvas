import { describe, expect, it, vi, afterEach } from "vitest"
import { createApp } from "./app.js"
import { buildCatalog } from "./models.js"
import { cleanModelSettings, validateSettingsRequest, type AskModel, type Schedule } from "./settings.js"
import type { AgentSettings } from "./settings-types.js"
import type { Generate } from "./generate.js"

const OFF: AgentSettings = { model: "gpt-6-luna", batchSize: 25, autoApprove: false, dryRun: false }
const KEYED = buildCatalog({ OPENAI_API_KEY: "k", ANTHROPIC_API_KEY: "k" })
const MOCK = buildCatalog({})
const EXAMPLE = 'Try "Switch to Gemini, set batch size to 20, and turn on auto-approve" or "Turn on dry run".'

/** Fires the timer at once, so a model that never answers times out without waiting. */
const firesNow: Schedule = (run) => {
  run()
  return () => {}
}
/** Never fires, so the model's answer is the only outcome. */
const neverFires: Schedule = () => () => {}

const noFill: Generate = async function* () {}

function app(options: Parameters<typeof createApp>[3] = {}) {
  return createApp(noFill, undefined, undefined, { schedule: neverFires, ...options })
}

async function settings(body: unknown, instance = app(), raw?: string): Promise<Response> {
  return instance.request("/api/agent-settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ?? JSON.stringify(body),
  })
}

const request = (prompt: string, settingsOverride: Partial<AgentSettings> = {}) => ({
  prompt,
  settings: { ...OFF, ...settingsOverride },
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("POST /api/agent-settings: requests", () => {
  it("rejects a body that is not JSON", async () => {
    const res = await settings(undefined, app(), "{nope")
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Request body must be valid JSON." })
  })

  it.each([
    [{ prompt: "", settings: OFF }, "prompt must be a non-empty string."],
    [{ prompt: "x".repeat(501), settings: OFF }, "prompt must be 500 characters or fewer."],
    [{ prompt: "turn on dry run" }, "settings must be an object."],
    [{ prompt: "turn on dry run", settings: { ...OFF, batchSize: 3 } }, "settings.batchSize must be a whole number from 5 to 50."],
    [{ prompt: "turn on dry run", settings: { ...OFF, batchSize: 10.5 } }, "settings.batchSize must be a whole number from 5 to 50."],
    [{ prompt: "turn on dry run", settings: { ...OFF, autoApprove: "yes" } }, "settings.autoApprove must be true or false."],
    [{ prompt: "turn on dry run", settings: { ...OFF, dryRun: 1 } }, "settings.dryRun must be true or false."],
    [{ prompt: "turn on dry run", settings: { ...OFF, model: 4 } }, "settings.model must be a model id string."],
  ])("rejects %j with a readable 400", async (body, message) => {
    const res = await settings(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: message })
  })

  it("validates the request on its own", () => {
    expect(validateSettingsRequest(request("use claude"))).toEqual(request("use claude"))
    expect(validateSettingsRequest(null)).toBe("Body must be a JSON object.")
  })
})

describe("POST /api/agent-settings: the parser answers first", () => {
  it("returns only the fields that change, without a key", async () => {
    const mock = await settings(request("Switch to Gemini, set batch size to 20, and turn on auto-approve"), app({ catalog: MOCK }))
    expect(mock.status).toBe(200)
    expect(await mock.json()).toEqual({ model: "gemini-3.5-flash-lite", batchSize: 20, autoApprove: true })
  })

  it("answers 400 when the chosen model has no key", async () => {
    const res = await settings(request("Switch to Gemini"), app({ catalog: KEYED }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Gemini 3.5 Flash-Lite needs GEMINI_API_KEY on the server." })
  })

  it("answers 400 with the message when nothing changes", async () => {
    const res = await settings(request("turn off dry run"), app({ catalog: MOCK }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Dry-run mode is already off." })
  })

  it("answers 400 for an out-of-range batch size", async () => {
    const res = await settings(request("set batch size to 80"), app({ catalog: MOCK }))
    expect(await res.json()).toEqual({ error: "Batch size must be from 5 to 50." })
  })
})

describe("POST /api/agent-settings: the model fallback", () => {
  it("asks no model and returns 400 with examples when there is no key", async () => {
    const askModel = vi.fn<AskModel>()
    const res = await settings(request("make it pretty"), app({ catalog: MOCK, askModel }))
    expect(res.status).toBe(400)
    expect((await res.json()) as { error: string }).toEqual({ error: expect.stringContaining(EXAMPLE) })
    expect(askModel).not.toHaveBeenCalled()
  })

  it("asks the chosen model with a JSON prompt and applies a clean reply", async () => {
    const calls: { modelId: string; user: string; signal: AbortSignal }[] = []
    const askModel: AskModel = async (system, user, modelId, signal) => {
      calls.push({ modelId, user, signal })
      expect(system).toContain("JSON")
      return '```json\n{"autoApprove": true, "batchSize": 40, "model": "gpt-6-luna", "unknown": 1}\n```'
    }
    const res = await settings(request("be quick and careful", { model: "claude-haiku-5-5" }), app({ catalog: KEYED, askModel }))
    expect(calls[0]?.modelId).toBe("claude-haiku-5-5")
    expect(calls[0]?.user).toContain('Command: "be quick and careful"')
    expect(res.status).toBe(200)
    // The reply's model differs from the chosen one, so it is a change too.
    expect(await res.json()).toEqual({ autoApprove: true, batchSize: 40, model: "gpt-6-luna" })
  })

  it("uses the default model when the chosen one has no key", async () => {
    const modelIds: string[] = []
    const askModel: AskModel = async (_s, _u, modelId) => {
      modelIds.push(modelId)
      return '{"dryRun": true}'
    }
    const catalog = buildCatalog({ ANTHROPIC_API_KEY: "k" })
    const res = await settings(request("make it safer", { model: "gpt-6-luna" }), app({ catalog, askModel }))
    expect(modelIds).toEqual(["claude-haiku-5-5"])
    expect(await res.json()).toEqual({ dryRun: true })
  })

  it("answers 400 with examples when the reply has no usable setting", async () => {
    const askModel: AskModel = async () => "Sorry, I can't do that."
    const res = await settings(request("make it pretty"), app({ catalog: KEYED, askModel }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: expect.stringContaining(EXAMPLE) })
  })

  it("answers 504 when the model is slower than the 10 second limit", async () => {
    const askModel: AskModel = () => new Promise(() => {})
    const res = await settings(request("make it pretty"), app({ catalog: KEYED, askModel, schedule: firesNow }))
    expect(res.status).toBe(504)
    expect(await res.json()).toEqual({ error: "The settings command took too long. Try a shorter command or use the controls." })
  })

  it("passes the 10 second limit to the scheduler", async () => {
    const delays: number[] = []
    const schedule: Schedule = (run, ms) => {
      delays.push(ms)
      return () => {}
    }
    const askModel: AskModel = async () => '{"dryRun": true}'
    await settings(request("make it safer"), app({ catalog: KEYED, askModel, schedule }))
    expect(delays).toEqual([10_000])
  })

  it("answers 502 with a readable message when the provider fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const askModel: AskModel = async () => {
      throw new Error("The AI provider rejected the API key. Check OPENAI_API_KEY on the server.")
    }
    const res = await settings(request("make it safer"), app({ catalog: KEYED, askModel }))
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({
      error: "Agent settings failed: The AI provider rejected the API key. Check OPENAI_API_KEY on the server.",
    })
  })
})

describe("cleanModelSettings", () => {
  it("drops unknown keys, models without a key, bad ranges and values that don't change", () => {
    const catalog = buildCatalog({ OPENAI_API_KEY: "k" })
    const reply = JSON.stringify({ model: "claude-haiku-5-5", batchSize: 4, autoApprove: "yes", dryRun: true, extra: true })
    expect(cleanModelSettings(reply, OFF, catalog)).toEqual({ dryRun: true })
    expect(cleanModelSettings('{"model":"gpt-6-luna","batchSize":25}', OFF, catalog)).toEqual({})
  })

  it("returns nothing for text that is not a JSON object", () => {
    expect(cleanModelSettings("[1,2]", OFF, KEYED)).toEqual({})
    expect(cleanModelSettings("not json", OFF, KEYED)).toEqual({})
  })
})
