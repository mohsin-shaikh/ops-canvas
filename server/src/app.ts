import { Hono } from "hono"
import { cors } from "hono/cors"
import { streamSSE } from "hono/streaming"
import type { Generate } from "./generate.js"
import { mockGenerateTimeline } from "./timeline-mock.js"
import {
  RequestError,
  cleanTimelineUpdates,
  validateTimelineRequest,
  type GenerateTimeline,
} from "./timeline.js"
import { isRecord, isStringArray, parseColumns, parseRows } from "./validate.js"
import type { AgentFillRequest } from "./types.js"
import { mockGenerateWorkflow } from "./workflow-mock.js"
import { cleanWorkflowMutations, validateWorkflowRequest, type GenerateWorkflow } from "./workflow.js"

const MAX_TARGET_CELLS = 5000

/** Returns the parsed request, or a readable error message. */
function validateFillRequest(body: unknown): AgentFillRequest | string {
  if (!isRecord(body)) return "Body must be a JSON object."
  const { prompt, rows, targetRowIds, targetColumnKeys, columns } = body

  if (typeof prompt !== "string" || prompt.trim() === "") return "prompt must be a non-empty string."

  const parsedRows = parseRows(rows)
  if (typeof parsedRows === "string") return parsedRows

  if (!isStringArray(targetRowIds)) return "targetRowIds must be an array of strings."
  if (!isStringArray(targetColumnKeys)) return "targetColumnKeys must be an array of strings."

  const parsedColumns = parseColumns(columns)
  if (typeof parsedColumns === "string") return parsedColumns

  const cellCount = targetRowIds.length * targetColumnKeys.length
  if (cellCount > MAX_TARGET_CELLS) {
    return `Too many target cells (${cellCount}). The limit is ${MAX_TARGET_CELLS}; select fewer rows or columns.`
  }

  return {
    prompt,
    rows: parsedRows,
    targetRowIds,
    targetColumnKeys,
    ...(parsedColumns ? { columns: parsedColumns } : {}),
  }
}

/**
 * Builds the HTTP app around a Generate. Tests pass a fake Generate and call
 * app.request() without listening on a port.
 */
export function createApp(
  generate: Generate,
  generateTimeline: GenerateTimeline = mockGenerateTimeline,
  generateWorkflow: GenerateWorkflow = mockGenerateWorkflow,
) {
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

  app.post("/api/agent-timeline", async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: "Request body must be valid JSON." }, 400)
    }

    const parsed = validateTimelineRequest(body)
    if (typeof parsed === "string") return c.json({ error: parsed }, 400)

    const controller = new AbortController()
    const abort = () => controller.abort()
    c.req.raw.signal.addEventListener("abort", abort, { once: true })

    try {
      const updates = await generateTimeline(parsed, controller.signal)
      return c.json(cleanTimelineUpdates(updates, parsed))
    } catch (err) {
      if (controller.signal.aborted) return c.json({ error: "Request was cancelled." }, 408)
      // Readable problems with the command itself, such as an unrecognized prompt.
      if (err instanceof RequestError) return c.json({ error: err.message }, 400)
      const message = err instanceof Error ? err.message : "Unknown error"
      console.error("agent-timeline failed:", message)
      return c.json({ error: `Agent timeline failed: ${message}` }, 502)
    } finally {
      c.req.raw.signal.removeEventListener("abort", abort)
    }
  })

  app.post("/api/agent-workflow", async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: "Request body must be valid JSON." }, 400)
    }

    const parsed = validateWorkflowRequest(body)
    if (typeof parsed === "string") return c.json({ error: parsed }, 400)

    const controller = new AbortController()
    const abort = () => controller.abort()
    c.req.raw.signal.addEventListener("abort", abort, { once: true })

    try {
      const mutations = await generateWorkflow(parsed, controller.signal)
      return c.json(cleanWorkflowMutations(mutations, parsed))
    } catch (err) {
      if (controller.signal.aborted) return c.json({ error: "Request was cancelled." }, 408)
      // Readable problems with the command itself, such as an unrecognized command.
      if (err instanceof RequestError) return c.json({ error: err.message }, 400)
      const message = err instanceof Error ? err.message : "Unknown error"
      console.error("agent-workflow failed:", message)
      return c.json({ error: `Agent workflow failed: ${message}` }, 502)
    } finally {
      c.req.raw.signal.removeEventListener("abort", abort)
    }
  })

  return app
}
