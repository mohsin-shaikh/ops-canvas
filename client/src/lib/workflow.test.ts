import { describe, expect, it } from "vitest"
import type { ConditionOp, Workflow } from "../types/workflow"
import { sampleSheet } from "./sample-data"
import {
  applyMutations, connectError, freeSpot, matches, NODE_WIDTH, removeNodes, runOrder, starterFlow,
} from "./workflow"

const flow = starterFlow(sampleSheet)
const pairs = (w: Workflow) => w.edges.map((e) => `${e.from}>${e.to}`).sort()
const filter = { id: "big", kind: "filter" as const, label: "Big" }

describe("workflow", () => {
  it("starts with four connected steps on the sheet's own columns", () => {
    expect(runOrder(flow).map((n) => n.kind)).toEqual(["trigger", "filter", "model", "action"])
    expect(flow.nodes[1]!.condition?.columnKey).toBe("amount")
    expect(flow.nodes[2]!.outputs).toEqual(["Category", "Follow-Up Action"])
  })

  it("splices before and after a step without overlap", () => {
    for (const mutation of [{ before: "action-4" }, { after: "model-3" }]) {
      const next = applyMutations(flow, [{ action: "add_node", node: filter, ...mutation }])
      expect(pairs(next)).toEqual(["big>action-4", "filter-2>model-3", "model-3>big", "trigger-1>filter-2"])
      const xs = runOrder(next).map((n) => n.x)
      expect(xs.every((x, i) => !i || x - xs[i - 1]! > NODE_WIDTH)).toBe(true)
    }
  })

  it("keeps ids unique and leaves triggers without inputs", () => {
    const twice = applyMutations(flow, [
      { action: "add_node", node: { ...filter, id: "model-3" }, after: "action-4" },
      { action: "add_node", node: filter, before: "trigger-1" },
    ])
    expect(twice.nodes).toHaveLength(5)
    expect(new Set(twice.nodes.map((n) => n.id)).size).toBe(5)
  })

  it("a second trigger feeds a step without taking over its inputs", () => {
    const next = applyMutations(flow, [
      { action: "add_node", node: { id: "t2", kind: "trigger", label: "T" }, before: "model-3" },
    ])
    expect(pairs(next)).toEqual([...pairs(flow), "t2>model-3"].sort())
  })

  it("joins the neighbours of a removed step", () => {
    expect(pairs(removeNodes(flow, ["filter-2"]))).toEqual(["model-3>action-4", "trigger-1>model-3"])
    expect(removeNodes(flow, ["nope"])).toBe(flow)
  })

  it("refuses loops, duplicates and inputs on a trigger", () => {
    expect(connectError(flow, "action-4", "filter-2")).toMatch(/loop/)
    expect(connectError(flow, "model-3", "action-4")).toMatch(/already/)
    expect(connectError(flow, "model-3", "trigger-1")).toMatch(/trigger/)
    expect(connectError(flow, "filter-2", "filter-2")).toMatch(/itself/)
    expect(applyMutations(flow, [{ action: "connect", from: "action-4", to: "filter-2" }])).toBe(flow)
    expect(connectError(flow, "filter-2", "action-4")).toBeUndefined()
  })

  it("orders a merge after both branches and leaves out unreachable steps", () => {
    const merged = applyMutations(flow, [
      { action: "connect", from: "trigger-1", to: "action-4" },
      { action: "add_node", node: filter },
    ])
    expect(runOrder(merged).map((n) => n.id)).toEqual(["trigger-1", "filter-2", "model-3", "action-4"])
  })

  it("places a newly connected step beside its source, on a row of its own", () => {
    const next = applyMutations(flow, [
      { action: "add_node", node: { id: "sum", kind: "model", label: "Summarize" } },
      { action: "connect", from: "model-3", to: "sum" },
    ])
    const at = (id: string) => next.nodes.find((n) => n.id === id)!
    expect(at("sum").x).toBe(at("action-4").x)
    expect(at("sum").y).toBeGreaterThan(at("action-4").y + 92)
  })

  it("finds a free spot", () => {
    expect(freeSpot(flow.nodes, 0, 0).y).toBeGreaterThan(0)
  })

  it("compares amounts, words and blanks", () => {
    const row = { id: "r", cells: { a: "$12,400.00", w: "Referral", e: "" } }
    const test = (columnKey: string, op: ConditionOp, value = "") =>
      matches(row, { columnKey, op, value })
    expect(test("a", "gt", "10,000")).toBe(true)
    expect(test("a", "lte", "10000")).toBe(false)
    expect(test("a", "eq", "12400")).toBe(true)
    expect(test("w", "contains", "refer")).toBe(true)
    expect(test("w", "eq", "referral")).toBe(true)
    expect(test("w", "gt", "1")).toBe(false)
    expect(test("e", "lt", "5")).toBe(false)
    expect(test("e", "neq", "x")).toBe(true)
    expect(test("missing", "empty")).toBe(true)
  })
})
