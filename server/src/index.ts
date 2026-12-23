import { realpathSync } from "node:fs"
import type { Server } from "node:http"
import { fileURLToPath } from "node:url"
import { serve } from "@hono/node-server"
import { buildApp } from "./configure.js"
import { buildCatalog, envValue } from "./models.js"

/** Importing this module does not listen on a port. Tests and serverless wrappers can use `app` directly. */
export const app = buildApp(process.env)

/** True only when this file is the script being run, not when it is imported. */
function isEntryPoint(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isEntryPoint()) {
  const port = Number(envValue(process.env, "PORT")) || 8787
  const catalog = buildCatalog(process.env)
  if (catalog.mock) {
    console.log("LLM: mock (set a provider key in server/.env to use a real model)")
  } else {
    const usable = catalog.models.filter((m) => m.available).map((m) => m.label)
    console.log(`LLM: ${usable.join(", ")}. Default: ${catalog.defaultModel}`)
  }

  const server = serve({ fetch: app.fetch, port }, (info) => {
    console.log(`OpsCanvas server listening on http://localhost:${info.port}`)
  }) as Server

  const stop = (signal: NodeJS.Signals) => {
    console.log(`${signal} received, shutting down.`)
    server.close(() => process.exit(0))
    // Streams and keep-alive sockets can hold close() open, so force them after a few seconds.
    setTimeout(() => {
      server.closeAllConnections()
      process.exit(0)
    }, 5000).unref()
  }
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
}
