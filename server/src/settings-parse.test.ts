import { describe, expect, it } from "vitest"
import { buildCatalog, type ModelCatalog } from "./models.js"
import { parseSettingsCommand } from "./settings-parse.js"
import type { AgentSettings, SettingsUpdate } from "./settings-types.js"

const OFF: AgentSettings = { model: "gpt-6-luna", batchSize: 25, autoApprove: false, dryRun: false }
const ALL_KEYS = buildCatalog({ OPENAI_API_KEY: "k", ANTHROPIC_API_KEY: "k", GEMINI_API_KEY: "k" })
const MOCK = buildCatalog({})

/** Parses and returns the update, failing the test on a 400-style result. */
function update(prompt: string, current: AgentSettings = OFF, catalog: ModelCatalog = ALL_KEYS): SettingsUpdate {
  const out = parseSettingsCommand(prompt, current, catalog)
  if (!out.ok) throw new Error(`expected an update, got error: ${out.error}`)
  return out.update
}

function error(prompt: string, current: AgentSettings = OFF, catalog: ModelCatalog = ALL_KEYS): string {
  const out = parseSettingsCommand(prompt, current, catalog)
  if (out.ok) throw new Error(`expected an error, got ${JSON.stringify(out.update)}`)
  return out.error
}

/** The "already" notes of a command that changes nothing. */
function already(prompt: string, current: AgentSettings = OFF, catalog: ModelCatalog = ALL_KEYS): string[] {
  const out = parseSettingsCommand(prompt, current, catalog)
  if (!out.ok) throw new Error(`expected a result, got error: ${out.error}`)
  return out.already
}

const ON_ALL: AgentSettings = { ...OFF, autoApprove: true, dryRun: true }

describe("parseSettingsCommand: several clauses in one sentence", () => {
  it("handles the plan's sentence", () => {
    expect(update("Switch to Gemini, set batch size to 20, and turn on auto-approve")).toEqual({
      model: "gemini-3.5-flash-lite",
      batchSize: 20,
      autoApprove: true,
    })
  })

  it("handles the same clauses in another order and with 'and' alone", () => {
    expect(update("turn on auto-approve and set batch size to 12 and use claude")).toEqual({
      autoApprove: true,
      batchSize: 12,
      model: "claude-haiku-5-5",
    })
  })

  it("applies two switches from one verb", () => {
    expect(update("disable dry run and auto-approve", { ...OFF, dryRun: true, autoApprove: true })).toEqual({
      dryRun: false,
      autoApprove: false,
    })
  })

  it("applies the clauses it understands and skips the rest", () => {
    expect(update("set batch size to 10 and make the sheet purple")).toEqual({ batchSize: 10 })
  })
})

describe("parseSettingsCommand: models", () => {
  // Each case starts from a different model, so the switch is a real change.
  it.each([
    ["use claude", "claude-haiku-5-5"],
    ["switch to gpt", "gpt-6-luna"],
    ["switch to gemini", "gemini-3.5-flash-lite"],
    ["Use GPT-6 Luna", "gpt-6-luna"],
    ["switch to claude-haiku-5-5", "claude-haiku-5-5"],
    ["switch to Gemini 3.5 Flash-Lite", "gemini-3.5-flash-lite"],
    ["switch to gpt-4o-mini", "gpt-6-luna"],
    ["switch to claude 3.5 haiku", "claude-haiku-5-5"],
    ["use gemini 2.5 flash", "gemini-3.5-flash-lite"],
    ["switch from gpt to gemini", "gemini-3.5-flash-lite"],
  ])("%s -> %s", (prompt, id) => {
    const from = id === "gpt-6-luna" ? "claude-haiku-5-5" : "gpt-6-luna"
    expect(update(prompt, { ...OFF, model: from })).toEqual({ model: id })
  })

  it("reports a model without a key with the key's name", () => {
    const catalog = buildCatalog({ OPENAI_API_KEY: "k" })
    expect(error("use claude", OFF, catalog)).toBe("Claude Haiku 5.5 needs ANTHROPIC_API_KEY on the server.")
  })

  it("says the model is already selected", () => {
    expect(update("use gpt", OFF)).toEqual({})
    expect(already("use gpt", OFF)).toEqual(["GPT-6 Luna is already selected."])
  })
})

describe("parseSettingsCommand: batch size", () => {
  it.each([
    ["batch size 10", 10],
    ["set batch size to 20", 20],
    ["20 rows per batch", 20],
    ["15 rows a time", 15],
    ["30 at a time", 30],
    ["batch size of 5", 5],
  ])("%s -> %i", (prompt, n) => {
    expect(update(prompt)).toEqual({ batchSize: n })
  })

  it("rejects an out-of-range batch size", () => {
    expect(error("set batch size to 80")).toBe("Batch size must be from 5 to 50.")
    expect(error("batch size 4")).toBe("Batch size must be from 5 to 50.")
  })

  it("steps smaller and bigger by 5, clamped to 5 to 50", () => {
    expect(update("make batches smaller")).toEqual({ batchSize: 20 })
    expect(update("make batches bigger")).toEqual({ batchSize: 30 })
    expect(update("smaller batches", { ...OFF, batchSize: 7 })).toEqual({ batchSize: 5 })
    expect(update("bigger batches", { ...OFF, batchSize: 48 })).toEqual({ batchSize: 50 })
  })

  it.each([
    ["make the batch size bigger", 30],
    ["reduce the batch size", 20],
    ["increase batch size to 40", 40],
  ])("%s", (prompt, batchSize) => {
    expect(update(prompt)).toEqual({ batchSize })
  })

  it("rejects a fraction", () => {
    expect(error("set batch size to 12.5")).toBe("Batch size must be a whole number.")
  })

  it("says the batch is already at the limit", () => {
    expect(already("make batches smaller", { ...OFF, batchSize: 5 })).toEqual(["Batch size is already 5."])
  })
})

describe("parseSettingsCommand: auto-approve and dry run", () => {
  it.each([
    ["enable auto-approve", { autoApprove: true }],
    ["turn on auto-approve", { autoApprove: true }],
    ["start auto approve", { autoApprove: true }],
    ["enable automatic approval", { autoApprove: true }],
    ["auto-approve on", { autoApprove: true }],
    ["don't auto-approve", { autoApprove: false }],
    ["stop auto approve", { autoApprove: false }],
    ["turn off auto-approve", { autoApprove: false }],
    ["disable automatic approvals", { autoApprove: false }],
    ["dry run on", { dryRun: true }],
    ["turn-dry-run off", { dryRun: false }],
    ["preview only", { dryRun: true }],
    ["go live", { dryRun: false }],
    ["apply changes for real", { dryRun: false }],
  ])("%s", (prompt, expected) => {
    // Start from the opposite state so every row is a real change.
    const turningOn = Object.values(expected).includes(true)
    expect(update(prompt, turningOn ? OFF : ON_ALL)).toEqual(expected)
  })

  it("turns dry run on and leaves auto-approve off", () => {
    expect(update("turn on dry run but leave auto-approve off", { ...OFF, autoApprove: true })).toEqual({
      dryRun: true,
      autoApprove: false,
    })
  })

  it("says a switch is already in that state", () => {
    expect(already("turn on auto-approve", OFF)).toEqual([])
    expect(update("turn on auto-approve", OFF)).toEqual({ autoApprove: true })
    expect(already("turn on auto-approve", { ...OFF, autoApprove: true })).toEqual(["Auto-approve is already on."])
    expect(already("turn off dry run", OFF)).toEqual(["Dry-run mode is already off."])
  })
})

describe("parseSettingsCommand: reset", () => {
  it("returns the defaults that differ", () => {
    const current = { model: "gemini-3.5-flash-lite", batchSize: 12, autoApprove: true, dryRun: true }
    expect(update("reset settings", current)).toEqual({
      model: "gpt-6-luna",
      batchSize: 25,
      autoApprove: false,
      dryRun: false,
    })
  })

  it("says so when already at the defaults", () => {
    expect(already("reset settings", OFF)).toEqual(["Settings are already at their defaults."])
  })
})

describe("parseSettingsCommand: nothing recognised", () => {
  it("is not understood for an unrelated sentence", () => {
    const out = parseSettingsCommand("make it pretty", OFF, ALL_KEYS)
    expect(out).toEqual({ ok: true, update: {}, understood: false, already: [] })
  })

  it("uses the mock catalog without error", () => {
    expect(update("use claude", OFF, MOCK)).toEqual({ model: "claude-haiku-5-5" })
  })
})
