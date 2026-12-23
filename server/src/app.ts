import { Hono, type Context } from "hono"
import { HTTPException } from "hono/http-exception"
import { bodyLimit } from "hono/body-limit"
import { cors } from "hono/cors"
import { streamSSE } from "hono/streaming"
import { buildCatalog, validateRunOptions, type ModelCatalog } from "./models.js"
import type { Generate } from "./generate.js"
import { createRateLimiter } from "./rate-limit.js"
import { realSchedule, resolveSettingsCommand, validateSettingsRequest, type AskModel, type Schedule } from "./settings.js"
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
const MAX_BODY_BYTES = 10 * 1024 * 1024

export interface AppOptions {
  catalog: ModelCatalog
  /** Exact origins allowed by CORS. ["*"] allows any origin. */
  clientOrigins: string[]
  /** Per client, per minute, on POST /api/*. 0 turns the limit off. */
  rateLimitPerMinute: number
  /** Read the client IP from the last x-forwarded-for entry. Only behind a proxy you control. */
  trustProxy: boolean
  clock: () => number
  schedule: Schedule
  /** Asks a model for a settings command the parser can't read. Without it, such commands get a 400. */
  askModel?: AskModel
}

/** The client IP: the last x-forwarded-for entry when trusted, else the socket (Node), else cf-connecting-ip (Workers). */
function clientKey(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header("x-forwarded-for")?.split(",").pop()?.trim()
    if (forwarded) return forwarded
  }
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  const socket = env?.incoming?.socket?.remoteAddress
  if (socket) return socket
  return c.req.header("cf-connecting-ip")?.trim() || "unknown"
}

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
 * Builds the HTTP app around the generators. Tests pass fakes and call
 * app.request() without listening on a port.
 */
export function createApp(
  generate: Generate,
  generateTimeline: GenerateTimeline = mockGenerateTimeline,
  generateWorkflow: GenerateWorkflow = mockGenerateWorkflow,
  options: Partial<AppOptions> = {},
) {
  const opts: AppOptions = {
    catalog: buildCatalog({}),
    clientOrigins: ["http://localhost:5173"],
    rateLimitPerMinute: 0,
    trustProxy: false,
    clock: Date.now,
    schedule: realSchedule,
    ...options,
  }
  const { catalog } = opts
  const app = new Hono()

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    console.error("Unhandled error:", err instanceof Error ? err.message : "unknown")
    return c.json({ error: "Internal server error." }, 500)
  })

  const allowed = opts.clientOrigins
  app.use(
    "/api/*",
    cors({
      origin: allowed.includes("*") ? "*" : (origin) => (allowed.includes(origin) ? origin : null),
      exposeHeaders: ["Retry-After"],
    }),
  )

  if (opts.rateLimitPerMinute > 0) {
    const limiter = createRateLimiter(opts.rateLimitPerMinute)
    app.use("/api/*", async (c, next) => {
      if (c.req.method !== "POST") return next()
      const wait = limiter.hit(clientKey(c, opts.trustProxy), opts.clock())
      if (wait !== undefined) {
        c.header("Retry-After", String(wait))
        return c.json({ error: `Too many requests. Wait ${wait} second${wait === 1 ? "" : "s"} and try again.` }, 429)
      }
      return next()
    })
  }

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json({ error: "Request body is too large. The limit is 10 MB." }, 413),
    }),
  )

  app.get("/api/health", (c) => c.json({ ok: true }))

  app.get("/api/models", (c) => c.json(catalog.response()))

  app.post("/api/agent-fill", async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: "Request body must be valid JSON." }, 400)
    }

    const parsed = validateFillRequest(body)
    if (typeof parsed === "string") return c.json({ error: parsed }, 400)
    const run = validateRunOptions(isRecord(body) ? body : {}, catalog)
    if (typeof run === "string") return c.json({ error: run }, 400)
    const request: AgentFillRequest = { ...parsed, ...run }

    return streamSSE(c, async (stream) => {
      // Aborted when the client disconnects, from either the SSE stream or the request.
      const controller = new AbortController()
      const abort = () => controller.abort()
      stream.onAbort(abort)
      c.req.raw.signal.addEventListener("abort", abort, { once: true })

      try {
        for await (const update of generate(request, controller.signal)) {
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

    const checked = validateTimelineRequest(body)
    if (typeof checked === "string") return c.json({ error: checked }, 400)
    const run = validateRunOptions(isRecord(body) ? body : {}, catalog)
    if (typeof run === "string") return c.json({ error: run }, 400)
    const parsed = { ...checked, ...run }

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

    const checked = validateWorkflowRequest(body)
    if (typeof checked === "string") return c.json({ error: checked }, 400)
    const run = validateRunOptions(isRecord(body) ? body : {}, catalog)
    if (typeof run === "string") return c.json({ error: run }, 400)
    const parsed = { ...checked, ...run }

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

  app.post("/api/agent-settings", async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: "Request body must be valid JSON." }, 400)
    }

    const parsed = validateSettingsRequest(body)
    if (typeof parsed === "string") return c.json({ error: parsed }, 400)

    const result = await resolveSettingsCommand(parsed, {
      catalog,
      askModel: opts.askModel,
      schedule: opts.schedule,
    })
    if (result.status === 200) return c.json(result.body)
    return c.json({ error: result.error }, result.status)
  })

  app.all("/api/*", (c) => c.json({ error: "Not found." }, 404))

  return app
}
