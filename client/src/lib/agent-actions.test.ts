import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CellRef, CellUpdate, OpsGridHandle, Sheet } from "../types/workspace"
import { createAgentRunner, selectionTargets, type RunnerJob } from "./agent-actions"

const targets: CellRef[] = [
  { rowId: "1", columnKey: "a" },
  { rowId: "1", columnKey: "b" },
  { rowId: "2", columnKey: "a" },
]
const reply: CellUpdate[] = targets.map((cell, i) => ({ ...cell, value: `v${i}` }))

function setup(respond: () => Promise<Response> = async () => Response.json(reply)) {
  const applied: CellUpdate[] = []
  let job!: RunnerJob
  const grid: OpsGridHandle = {
    applyUpdate: (update) => void applied.push(update),
    select: () => {},
    clearSelection: () => {},
    focusCell: () => {},
  }
  const request = vi.fn(respond)
  vi.stubGlobal("fetch", request)
  const runner = createAgentRunner({ getGrid: () => grid, onChange: (next) => (job = next) })
  const start = () => runner.start({ prompt: "go", rows: [], targets })
  return { runner, start, applied, request, job: () => job }
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("agent runner", () => {
  it("applies updates one at a time and refuses a second job", async () => {
    const { start, applied, job, request } = setup()
    expect(start()).toBe(true)
    expect(start()).toBe(false)
    await tick()
    expect(applied).toHaveLength(1)
    expect(job()).toMatchObject({ status: "running", filled: 1, total: 3 })
    await tick(180)
    expect(applied).toHaveLength(2)
    await tick(180)
    expect(applied).toEqual(reply)
    expect(job()).toMatchObject({ status: "done", filled: 3, total: 3 })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("pauses and resumes, including while waiting for the server", async () => {
    const { runner, start, applied, job } = setup()
    start()
    runner.pause()
    await tick(1000)
    expect(applied).toHaveLength(0)
    expect(job()).toMatchObject({ status: "paused", total: 3 })
    runner.resume()
    await tick(180)
    expect(applied).toHaveLength(1)
    runner.pause()
    await tick(1000)
    expect(applied).toHaveLength(1)
    runner.resume()
    await tick(360)
    expect(job().status).toBe("done")
  })

  it("stops and aborts the request", async () => {
    const { runner, start, applied, job, request } = setup()
    start()
    await tick()
    runner.stop()
    await tick(1000)
    expect(applied).toHaveLength(1)
    expect(job().status).toBe("idle")
    const init = (request.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect(init.signal?.aborted).toBe(true)
  })

  it("skips cells the user edits during the job", async () => {
    const { runner, start, applied, job } = setup()
    start()
    runner.noteUserEdit(targets[1]!)
    await tick(1000)
    expect(applied.map((u) => u.value)).toEqual(["v0", "v2"])
    expect(job()).toMatchObject({ status: "done", filled: 2, total: 2, skipped: 1 })
  })

  it("drops updates outside the targets and malformed entries", async () => {
    const { start, applied, job } = setup(async () =>
      Response.json([{ rowId: "2", columnKey: "b", value: "no" }, { rowId: "1" }, null, reply[0]])
    )
    start()
    await tick(1000)
    expect(applied).toEqual([reply[0]])
    expect(job()).toMatchObject({ status: "done", total: 1 })
  })

  it.each([
    [async () => Response.json({ error: "Prompt too long" }, { status: 400 }), "Prompt too long"],
    [async () => new Response("", { status: 500 }), "Agent server error (500)"],
    [async () => Promise.reject(new TypeError("failed")), "Can't reach the agent server"],
    [async () => Response.json({ updates: [] }), "unexpected response"],
  ])("reports errors readably", async (respond, message) => {
    const { start, job } = setup(respond)
    start()
    await tick(1000)
    expect(job().status).toBe("error")
    expect(job().error).toContain(message)
    expect(start()).toBe(true)
  })
})

it("targets selected cells, or the empty cells of selected rows", () => {
  const sheet: Sheet = {
    name: "s",
    columns: [
      { key: "a", label: "A", type: "text", width: 1 },
      { key: "b", label: "B", type: "text", width: 1 },
    ],
    rows: [{ id: "1", cells: { a: "x", b: "" } }],
  }
  expect(selectionTargets(sheet, { rowIds: ["1"], cells: [] })).toEqual([{ rowId: "1", columnKey: "b" }])
  expect(selectionTargets(sheet, { rowIds: ["1"], cells: [targets[0]!] })).toEqual([targets[0]])
})
