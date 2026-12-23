import { Hono } from "hono"
import { cors } from "hono/cors"
import { streamSSE } from "hono/streaming"
import type { Generate } from "./generate.js"
import type { AgentFillRequest, ColumnType, OpsRow } from "./types.js"

const MAX_TARGET_CELLS = 5000
const COLUMN_TYPES: readonly ColumnType[] = ["text", "number", "currency", "boolean"]

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string")
}

function isColumnType(v: unknown): v is ColumnType {
  return typeof v === "string" && (COLUMN_TYPES as readonly string[]).includes(v)
}

/** Returns the parsed request, or a readable error message. */
function validateFillRequest(body: unknown): AgentFillRequest | string {
  if (!isRecord(body)) return "Body must be a JSON object."
  const { prompt, rows, targetRowIds, targetColumnKeys, columns } = body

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

  let parsedColumns: AgentFillRequest["columns"]
  if (columns !== undefined) {
    if (!Array.isArray(columns)) return "columns must be an array when given."
    parsedColumns = []
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i]
      if (!isRecord(col)) return `columns[${i}] must be an object.`
      if (typeof col.key !== "string") return `columns[${i}].key must be a string.`
      if (typeof col.label !== "string") return `columns[${i}].label must be a string.`
      if (!isColumnType(col.type)) {
        return `columns[${i}].type must be one of "text", "number", "currency" or "boolean".`
      }
      parsedColumns.push({ key: col.key, label: col.label, type: col.type })
    }
  }

  const cellCount = targetRowIds.length * targetColumnKeys.length
  if (cellCount > MAX_TARGET_CELLS) {
    return `Too many target cells (${cellCount}). The limit is ${MAX_TARGET_CELLS}; select fewer rows or columns.`
  }

  return {
    prompt,
    rows: rows as OpsRow[],
    targetRowIds,
    targetColumnKeys,
    ...(parsedColumns ? { columns: parsedColumns } : {}),
  }
}

/**
 * Builds the HTTP app around a Generate. Tests pass a fake Generate and call
 * app.request() without listening on a port.
 */
export function createApp(generate: Generate) {
  const app = new Hono()

  app.use("/api/*", cors({ origin: "http://localhost:5173" }))

  app.get("/api/health", (c) => c.json({ ok: true }))

  app.post("/api/agent-fill", async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: "Request body must be valid JSON." }, 400)
    }

    const parsed = validateFillRequest(body)
    if (typeof parsed === "string") return c.json({ error: parsed }, 400)

    return streamSSE(c, async (stream) => {
      // Aborted when the client disconnects, from either the SSE stream or the request.
      const controller = new AbortController()
      const abort = () => controller.abort()
      stream.onAbort(abort)
      c.req.raw.signal.addEventListener("abort", abort, { once: true })

      try {
        for await (const update of generate(parsed, controller.signal)) {
          if (controller.signal.aborted) break
          await stream.writeSSE({ event: "cell-update", data: JSON.stringify(update) })
        }
        if (!controller.signal.aborted) {
          await stream.writeSSE({ event: "done", data: "{}" })
        }
      } catch (err) {
        // A client disconnect is not an error. Nothing can be written to a closed stream.
        if (controller.signal.aborted) return
        const message = err instanceof Error ? err.message : "Unknown error"
        console.error("agent-fill failed:", message)
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({ error: `Agent fill failed: ${message}` }),
        })
      } finally {
        c.req.raw.signal.removeEventListener("abort", abort)
      }
    })
  })

  return app
}
