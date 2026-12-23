import { describe, expect, it, vi, afterEach } from "vitest"
import { createApp } from "./app.js"
import { addWorkdays, isIsoDate, nextWeekday, startOfNextWeek, weekdayOf, workingDaysFrom } from "./dates.js"
import type { GenerateTimeline } from "./timeline.js"
import { cleanTimelineUpdates, laneKeyOf, validateTimelineRequest, RequestError } from "./timeline.js"
import type { AgentTimelineRequest } from "./types.js"
import type { Generate } from "./generate.js"

// 2026-12-23 is a Wednesday.
const TODAY = "2026-12-23"

function baseRequest(overrides: Partial<AgentTimelineRequest> = {}): AgentTimelineRequest {
  return {
    prompt: "Shorten low-value tasks to 1 hour",
    today: TODAY,
    rows: [
      { id: "r1", cells: { category: "Late" }, scheduledDate: TODAY, durationHours: 4 },
      { id: "r2", cells: { category: "Recently due" }, scheduledDate: TODAY, durationHours: 4 },
      { id: "r3", cells: {}, scheduledDate: TODAY, durationHours: 4 },
    ],
    targetRowIds: ["r1", "r2"],
    columns: [{ key: "category", label: "Category", type: "text" }],
    ...overrides,
  }
}

const noFill: Generate = async function* () {}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("date helpers", () => {
  it("accepts only real YYYY-MM-DD dates", () => {
    expect(isIsoDate("2026-12-23")).toBe(true)
    expect(isIsoDate("2024-02-29")).toBe(true)
    expect(isIsoDate("2026-02-30")).toBe(false)
    expect(isIsoDate("2026-13-01")).toBe(false)
    expect(isIsoDate("2026-2-3")).toBe(false)
    expect(isIsoDate("23/12/2026")).toBe(false)
    expect(isIsoDate(20261223)).toBe(false)
  })

  it("knows weekdays (0 = Sunday)", () => {
    expect(weekdayOf("2026-12-23")).toBe(3)
    expect(weekdayOf("2026-12-27")).toBe(0)
  })

  it("adds working days, skipping weekends in both directions", () => {
    expect(addWorkdays("2026-12-23", 2)).toBe("2026-12-25")
    expect(addWorkdays("2026-12-25", 1)).toBe("2026-12-28")
    expect(addWorkdays("2026-12-26", 1)).toBe("2026-12-29")
    expect(addWorkdays("2026-12-28", -1)).toBe("2026-12-25")
    expect(addWorkdays("2026-12-23", 0)).toBe("2026-12-23")
  })

  it("finds the next weekday, and a week later when asked to skip today", () => {
    expect(nextWeekday("2026-12-23", 4)).toBe("2026-12-24")
    expect(nextWeekday("2026-12-24", 4)).toBe("2026-12-24")
    expect(nextWeekday("2026-12-24", 4, true)).toBe("2026-12-31")
  })

  it("finds Monday of next week from any day, including Sunday", () => {
    expect(startOfNextWeek("2026-12-23")).toBe("2026-12-28")
    expect(startOfNextWeek("2026-12-27")).toBe("2026-12-28")
    expect(startOfNextWeek("2026-12-28")).toBe("2027-01-04")
  })

  it("lists working days from a date", () => {
    expect(workingDaysFrom("2026-12-26", 3)).toEqual(["2026-12-28", "2026-12-29", "2026-12-30"])
  })
})

describe("validateTimelineRequest", () => {
  const body = () => ({
    prompt: "Shorten low-value tasks to 1 hour",
    today: TODAY,
    rows: [{ id: "r1", cells: { amount: "100" }, scheduledDate: TODAY, durationHours: 4 }],
    targetRowIds: ["r1"],
  })

  it("accepts a valid body and keeps optional columns", () => {
    const parsed = validateTimelineRequest({ ...body(), columns: [{ key: "a", label: "A", type: "text" }] })
    expect(parsed).toEqual({
      ...body(),
      columns: [{ key: "a", label: "A", type: "text" }],
    })
    expect(validateTimelineRequest(body())).not.toBeTypeOf("string")
  })

  it("rejects a non-object body", () => {
    expect(validateTimelineRequest([])).toBe("Body must be a JSON object.")
    expect(validateTimelineRequest(null)).toBe("Body must be a JSON object.")
  })

  it("rejects an empty prompt", () => {
    expect(validateTimelineRequest({ ...body(), prompt: "   " })).toBe("prompt must be a non-empty string.")
  })

  it("rejects today that is not a real date", () => {
    expect(validateTimelineRequest({ ...body(), today: "2026-02-30" })).toMatch(/^today must be a real date/)
    expect(validateTimelineRequest({ ...body(), today: undefined })).toMatch(/^today must be/)
  })

  it("rejects a row scheduledDate that is not a real date", () => {
    const b = body()
    b.rows[0]!.scheduledDate = "2026-13-01"
    expect(validateTimelineRequest(b)).toBe("rows[0].scheduledDate must be a real date in YYYY-MM-DD format.")
  })

  it("rejects durationHours that is not a positive number", () => {
    for (const bad of [0, -1, "3", Number.NaN, null]) {
      const b = body()
      b.rows[0]!.durationHours = bad as number
      expect(validateTimelineRequest(b)).toBe("rows[0].durationHours must be a positive number.")
    }
  })

  it("rejects more than 1000 target rows, and allows exactly 1000", () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `r${i}`)
    expect(validateTimelineRequest({ ...body(), targetRowIds: ids })).toBe(
      "Too many target rows (1001). The limit is 1000; select fewer rows.",
    )
    expect(validateTimelineRequest({ ...body(), targetRowIds: ids.slice(0, 1000) })).not.toBeTypeOf("string")
  })

  it("rejects a bad columns list", () => {
    expect(validateTimelineRequest({ ...body(), columns: [{ key: "a", label: "A", type: "date" }] })).toMatch(
      /^columns\[0\]\.type must be one of/,
    )
  })
})

describe("laneKeyOf", () => {
  it("prefers a category column, then an owner or assignee", () => {
    expect(laneKeyOf(baseRequest())).toBe("category")
    expect(
      laneKeyOf(
        baseRequest({
          columns: [{ key: "owner", label: "Owner", type: "text" }],
          rows: [{ id: "r1", cells: { owner: "Ana" }, scheduledDate: TODAY, durationHours: 1 }],
        }),
      ),
    ).toBe("owner")
    expect(laneKeyOf(baseRequest({ columns: [], rows: [{ id: "r1", cells: { amount: "1" }, scheduledDate: TODAY, durationHours: 1 }] }))).toBeUndefined()
  })
})

describe("cleanTimelineUpdates", () => {
  it("returns nothing for a non-array", () => {
    expect(cleanTimelineUpdates(null, baseRequest())).toEqual([])
    expect(cleanTimelineUpdates({ rowId: "r1" }, baseRequest())).toEqual([])
  })

  it("keeps only target rows that exist, and skips non-objects", () => {
    const raw = [
      { rowId: "r3", durationHours: 2 },
      { rowId: "ghost", durationHours: 2 },
      "x",
      null,
      { durationHours: 2 },
      { rowId: "r1", durationHours: 2 },
    ]
    expect(cleanTimelineUpdates(raw, baseRequest())).toEqual([{ rowId: "r1", durationHours: 2 }])
  })

  it("merges to one update per row, later fields winning", () => {
    const raw = [
      { rowId: "r1", durationHours: 2 },
      { rowId: "r1", category: "Early", scheduledDate: "2026-12-24" },
      { rowId: "r1", durationHours: 3 },
    ]
    expect(cleanTimelineUpdates(raw, baseRequest())).toEqual([
      { rowId: "r1", scheduledDate: "2026-12-24", durationHours: 3, category: "Early" },
    ])
  })

  it("moves weekend dates to the following Monday", () => {
    const raw = [
      { rowId: "r1", scheduledDate: "2026-12-26" }, // Saturday
      { rowId: "r2", scheduledDate: "2026-12-27" }, // Sunday
    ]
    expect(cleanTimelineUpdates(raw, baseRequest())).toEqual([
      { rowId: "r1", scheduledDate: "2026-12-28" },
      { rowId: "r2", scheduledDate: "2026-12-28" },
    ])
  })

  it("drops invalid dates", () => {
    const raw = ["2026-02-30", "soon", 20261223, "2026-12-23T00:00:00Z"].map((scheduledDate) => ({
      rowId: "r1",
      scheduledDate,
    }))
    expect(cleanTimelineUpdates(raw, baseRequest())).toEqual([])
  })

  it("rounds hours to the half hour, clamps to 0.5-40, and accepts numeric strings", () => {
    const cases: [unknown, number | undefined][] = [
      [1.3, 1.5],
      [0.2, 0.5],
      [100, 40],
      ["2", 2],
      [" 3.5 ", 3.5],
      ["abc", undefined],
      [0, undefined],
      [-3, undefined],
      ["  ", undefined],
    ]
    for (const [input, expected] of cases) {
      const out = cleanTimelineUpdates([{ rowId: "r1", durationHours: input }], baseRequest())
      expect(out).toEqual(expected === undefined ? [] : [{ rowId: "r1", durationHours: expected }])
    }
  })

  it("trims categories and drops empty ones", () => {
    expect(cleanTimelineUpdates([{ rowId: "r1", category: "  Follow up  " }], baseRequest())).toEqual([
      { rowId: "r1", category: "Follow up" },
    ])
    expect(cleanTimelineUpdates([{ rowId: "r1", category: "   " }], baseRequest())).toEqual([])
  })

  it("drops fields equal to the row's current value, and updates with nothing left", () => {
    const req = baseRequest()
    expect(
      cleanTimelineUpdates(
        [{ rowId: "r1", scheduledDate: TODAY, durationHours: 4, category: "Late" }],
        req,
      ),
    ).toEqual([])
    expect(cleanTimelineUpdates([{ rowId: "r1", scheduledDate: TODAY, durationHours: 2 }], req)).toEqual([
      { rowId: "r1", durationHours: 2 },
    ])
  })

  it("drops a row whose merged result equals its current values", () => {
    const raw = [
      { rowId: "r1", durationHours: 2 },
      { rowId: "r1", durationHours: 4 },
    ]
    expect(cleanTimelineUpdates(raw, baseRequest())).toEqual([])
  })
})

describe("POST /api/agent-timeline", () => {
  const post = (body: unknown, generateTimeline?: GenerateTimeline) =>
    createApp(noFill, generateTimeline).request("/api/agent-timeline", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })

  const validBody = () => ({
    prompt: "Shorten low-value tasks to 1 hour",
    today: TODAY,
    rows: [{ id: "r1", cells: { category: "Late" }, scheduledDate: TODAY, durationHours: 4 }],
    targetRowIds: ["r1"],
  })

  it("returns 400 for invalid JSON", async () => {
    const res = await post("{not json")
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Request body must be valid JSON." })
  })

  it("returns 400 for a bad shape", async () => {
    const res = await post({ ...validBody(), today: "2026-02-30" })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(/^today must be a real date/)
  })

  it("returns the generator's updates as a bare cleaned array", async () => {
    const generate: GenerateTimeline = async () => [
      { rowId: "r1", scheduledDate: "2026-12-26" },
      { rowId: "ghost", durationHours: 2 },
    ]
    const res = await post({ ...validBody(), rows: [{ ...validBody().rows[0]!, scheduledDate: "2026-12-24" }] }, generate)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([{ rowId: "r1", scheduledDate: "2026-12-28" }])
  })

  it("maps a provider failure to 502 with a readable message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const generate: GenerateTimeline = async () => {
      throw new Error("The AI provider rejected the API key. Check OPENAI_API_KEY in server/.env.")
    }
    const res = await post(validBody(), generate)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({
      error: "Agent timeline failed: The AI provider rejected the API key. Check OPENAI_API_KEY in server/.env.",
    })
  })

  it("maps a RequestError to 400 with its message", async () => {
    const generate: GenerateTimeline = async () => {
      throw new RequestError("Nope, try again.")
    }
    const res = await post(validBody(), generate)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Nope, try again." })
  })

  it("uses the mock by default, which rejects an unknown command with 400 and two examples", async () => {
    const res = await post({ ...validBody(), prompt: "Make it pretty" })
    expect(res.status).toBe(400)
    const { error } = (await res.json()) as { error: string }
    expect(error).toContain('"Push all overdue follow-ups from today to Thursday"')
    expect(error).toContain('"Shorten low-value tasks to 1 hour"')
  })

  it("aborts the generator's signal when the client disconnects", async () => {
    let seen: AbortSignal | undefined
    const generate: GenerateTimeline = (_req, signal) =>
      new Promise((_resolve, reject) => {
        seen = signal
        signal.addEventListener("abort", () => reject(new Error("aborted")))
      })
    const controller = new AbortController()
    const pending = Promise.resolve(createApp(noFill, generate).request("/api/agent-timeline", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody()),
      signal: controller.signal,
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    controller.abort()
    await pending.catch(() => null)
    expect(seen?.aborted).toBe(true)
  })
})
