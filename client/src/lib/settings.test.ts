import { afterEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_BATCH, type AgentSettings, type ModelsResponse } from "../types/settings"
import {
  clampBatch,
  defaultSettings,
  describeUpdate,
  fallbackModels,
  fitModel,
  loadSettings,
  looksLikeSettings,
  saveSettings,
} from "./settings"

const KEY = "opscanvas.settings"

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe("defaults and fallback models", () => {
  it("has three models, all available, with gpt-6-luna as the default", () => {
    expect(fallbackModels.models.map((m) => m.id)).toEqual(["gpt-6-luna", "claude-haiku-5-5", "gemini-3.5-flash-lite"])
    expect(fallbackModels.models.every((m) => m.available)).toBe(true)
    expect(fallbackModels.mock).toBe(false)
    expect(fallbackModels.defaultModel).toBe("gpt-6-luna")
  })

  it("starts with the default batch size and both switches off", () => {
    expect(defaultSettings).toEqual({ model: "gpt-6-luna", batchSize: DEFAULT_BATCH, autoApprove: false, dryRun: false })
  })
})

describe("loadSettings and saveSettings", () => {
  it("returns the defaults when nothing is stored", () => {
    expect(loadSettings()).toEqual(defaultSettings)
  })

  it("round-trips saved settings", () => {
    const settings: AgentSettings = { model: "claude-haiku-5-5", batchSize: 20, autoApprove: true, dryRun: true }
    saveSettings(settings)
    expect(loadSettings()).toEqual(settings)
  })

  it("validates each field on its own, keeping the good ones", () => {
    localStorage.setItem(KEY, JSON.stringify({ model: 42, batchSize: 20, autoApprove: "yes", dryRun: true }))
    expect(loadSettings()).toEqual({ ...defaultSettings, batchSize: 20, dryRun: true })
  })

  it("clamps a stored batch size into range", () => {
    localStorage.setItem(KEY, JSON.stringify({ batchSize: 500 }))
    expect(loadSettings().batchSize).toBe(50)
    localStorage.setItem(KEY, JSON.stringify({ batchSize: -3 }))
    expect(loadSettings().batchSize).toBe(5)
  })

  it("falls back per field for an empty or over-long model id", () => {
    localStorage.setItem(KEY, JSON.stringify({ model: "   ", autoApprove: true }))
    expect(loadSettings()).toEqual({ ...defaultSettings, autoApprove: true })
    localStorage.setItem(KEY, JSON.stringify({ model: "x".repeat(200) }))
    expect(loadSettings().model).toBe(defaultSettings.model)
  })

  it("returns the defaults for corrupt JSON, a non-object, or null", () => {
    for (const raw of ["{not json", "42", "null", '"text"']) {
      localStorage.setItem(KEY, raw)
      expect(loadSettings()).toEqual(defaultSettings)
    }
  })

  it("never throws when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full")
    })
    expect(loadSettings()).toEqual(defaultSettings)
    expect(() => saveSettings(defaultSettings)).not.toThrow()
  })
})

describe("clampBatch", () => {
  it("keeps values in range and makes them whole numbers", () => {
    expect(clampBatch(1)).toBe(5)
    expect(clampBatch(5)).toBe(5)
    expect(clampBatch(12.4)).toBe(12)
    expect(clampBatch(12.6)).toBe(13)
    expect(clampBatch(50)).toBe(50)
    expect(clampBatch(99)).toBe(50)
  })

  it("gives the default for values that aren't numbers", () => {
    expect(clampBatch(Number.NaN)).toBe(DEFAULT_BATCH)
    expect(clampBatch(Number.POSITIVE_INFINITY)).toBe(DEFAULT_BATCH)
  })
})

describe("fitModel", () => {
  it("returns the same object when the model is listed and available", () => {
    const settings = { ...defaultSettings, model: "claude-haiku-5-5" }
    expect(fitModel(settings, fallbackModels)).toBe(settings)
  })

  it("swaps in the default model when the model is unknown", () => {
    expect(fitModel({ ...defaultSettings, model: "mystery" }, fallbackModels).model).toBe("gpt-6-luna")
  })

  it("swaps in the default model when the model is unavailable", () => {
    const models: ModelsResponse = {
      ...fallbackModels,
      models: fallbackModels.models.map((m) => (m.id === "gemini-3.5-flash-lite" ? { ...m, available: false } : m)),
    }
    const settings = { ...defaultSettings, model: "gemini-3.5-flash-lite", autoApprove: true }
    expect(fitModel(settings, models)).toEqual({ ...settings, model: "gpt-6-luna" })
  })
})

describe("describeUpdate", () => {
  it("names the model by its label and gives the other values", () => {
    expect(
      describeUpdate({ model: "gemini-3.5-flash-lite", batchSize: 20, autoApprove: true }, fallbackModels.models)
    ).toBe("Model: Gemini 3.5 Flash-Lite, batch size: 20, auto-approve: on")
  })

  it("uses the id for an unknown model and says off for switched-off values", () => {
    expect(describeUpdate({ model: "mystery", dryRun: false }, fallbackModels.models)).toBe("Model: mystery, dry run: off")
  })

  it("says so when nothing changed", () => {
    expect(describeUpdate({}, fallbackModels.models)).toBe("No settings changed")
  })
})

describe("looksLikeSettings", () => {
  const settingPrompts = [
    "Switch to Gemini, set batch size to 20, and turn on auto-approve",
    "use claude",
    "switch to gpt-6-luna",
    "batch size 10",
    "20 rows per batch",
    "turn off dry run",
    "dry run on",
    "disable auto approve",
    "preview only",
    "reset settings",
    "Please switch to Gemini",
    "Can you turn on dry run",
  ]
  const sheetPrompts = [
    "Categorize these rows, flag anything over $5,000",
    "Turn on the flag for overdue rows",
    "Set category to Gemini",
    "Add a filter before the Slack alert",
    "Push all overdue follow-ups from today to Thursday",
    "approve invoices under $500",
    "Summarize what Claude said in the notes",
    "use the notes to draft a reply",
    "set the amount threshold to 2500",
    "Draft a note about our batch of 20 rows",
    "use claude to summarize the overdue invoices",
    "",
    "   ",
  ]

  it.each(settingPrompts)("is about settings: %s", (prompt) => {
    expect(looksLikeSettings(prompt)).toBe(true)
  })

  it.each(sheetPrompts)("is about the sheet: %s", (prompt) => {
    expect(looksLikeSettings(prompt)).toBe(false)
  })
})

describe("looksLikeSettings: more wordings", () => {
  it.each(["switch to claude 3.5 haiku", "don't auto-approve", "go live", "20 rows at a time", "make batches smaller"])(
    "accepts %s",
    (prompt) => expect(looksLikeSettings(prompt)).toBe(true),
  )
  it.each(["change the batch column to 5", "go live date is empty, fill it", "use google reviews to score"])(
    "leaves %s to the sheet",
    (prompt) => expect(looksLikeSettings(prompt)).toBe(false),
  )
})
