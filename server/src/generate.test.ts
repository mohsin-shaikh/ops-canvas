import { describe, expect, it } from "vitest"
import { mockGenerate } from "./generate.js"
import type { AgentFillRequest, CellUpdate } from "./types.js"

describe("mockGenerate", () => {
  it("yields nothing and returns when the signal is already aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    const req: AgentFillRequest = {
      prompt: "Flag large invoices",
      rows: [{ id: "r1", cells: { amount: "9000", flag: "" } }],
      targetRowIds: ["r1"],
      targetColumnKeys: ["flag"],
    }
    const updates: CellUpdate[] = []
    for await (const update of mockGenerate(req, controller.signal)) updates.push(update)
    expect(updates).toEqual([])
  })
})
