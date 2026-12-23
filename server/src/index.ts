import { serve } from "@hono/node-server"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { mockGenerate, type Generate } from "./generate.js"
import type { AgentFillRequest, OpsRow } from "./types.js"

// To use a real LLM, write a Generate that calls OpenAI/Anthropic/Gemini with req and maps
// the reply to CellUpdate[], then point this line at it (about 10 lines).
const generate: Generate = mockGenerate

const MAX_TARGET_CELLS = 5000
const PORT = Number(process.env.PORT) || 8787

const app = new Hono()

app.use("/api/*", cors({ origin: "http://localhost:5173" }))

app.get("/api/health", (c) => c.json({ ok: true }))

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string")
}

/** Returns the parsed request, or a readable error message. */
function validateFillRequest(body: unknown): AgentFillRequest | string {
  if (!isRecord(body)) return "Body must be a JSON object."
  const { prompt, rows, targetRowIds, targetColumnKeys } = body

  if (typeof prompt !== "string" || prompt.trim() === "") return "prompt must be a non-empty string."

  if (!Array.isArray(rows)) return "rows must be an array."
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!isRecord(row) || typeof row.id !== "string") return `rows[${i}] must have a string id.`
    if (!isRecord(row.cells)) return `rows[${i}].cells must be an object.`
    for (const [key, value] of Object.entries(row.cells)) {
      if (typeof value !== "string") return `rows[${i}].cells.${key} must be a string.`
    }
  }

  if (!isStringArray(targetRowIds)) return "targetRowIds must be an array of strings."
  if (!isStringArray(targetColumnKeys)) return "targetColumnKeys must be an array of strings."

  const cellCount = targetRowIds.length * targetColumnKeys.length
  if (cellCount > MAX_TARGET_CELLS) {
    return `Too many target cells (${cellCount}). The limit is ${MAX_TARGET_CELLS}; select fewer rows or columns.`
  }

  return {
    prompt,
    rows: rows as OpsRow[],
    targetRowIds,
    targetColumnKeys,
  }
}

app.post("/api/agent-fill", async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: "Request body must be valid JSON." }, 400)
  }

  const parsed = validateFillRequest(body)
  if (typeof parsed === "string") return c.json({ error: parsed }, 400)

  try {
    const updates = await generate(parsed)
    return c.json(updates)
  } catch (err) {
    console.error("agent-fill failed:", err)
    const message = err instanceof Error ? err.message : "Unknown error"
    return c.json({ error: `Agent fill failed: ${message}` }, 500)
  }
})

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`OpsCanvas server listening on http://localhost:${info.port}`)
})
