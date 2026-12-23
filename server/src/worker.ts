import { buildApp } from "./configure.js"
import type { Env } from "./models.js"

// Cloudflare Workers entry. Must not import @hono/node-server or any node: module.
type App = ReturnType<typeof buildApp>

let app: App | undefined

export default {
  fetch(request: Request, env: Env): Response | Promise<Response> {
    app ??= buildApp(env)
    return app.fetch(request, env)
  },
}
