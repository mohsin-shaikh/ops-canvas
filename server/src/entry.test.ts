import { readFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { app } from "./index.js"
import { buildApp } from "./configure.js"
import worker from "./worker.js"

const SRC = dirname(fileURLToPath(import.meta.url))

/** Every relative import reachable from a file, by reading the source. Package imports are not followed. */
async function reachableFiles(entry: string): Promise<Map<string, string>> {
  const seen = new Map<string, string>()
  const queue = [resolve(SRC, entry)]
  while (queue.length > 0) {
    const file = queue.shift()!
    if (seen.has(file)) continue
    const text = await readFile(file, "utf8")
    seen.set(file, text)
    for (const m of text.matchAll(/(?:import|export)\s[^;]*?from\s+"(\.[^"]+)"/g)) {
      queue.push(resolve(dirname(file), m[1]!.replace(/\.js$/, ".ts")))
    }
  }
  return seen
}

describe("buildApp", () => {
  it("answers every request from the mock when no key is set", async () => {
    const res = await buildApp({}).request("/api/models")
    expect(((await res.json()) as { mock: boolean }).mock).toBe(true)
  })

  it("reads CLIENT_ORIGIN and the provider keys from the env values given", async () => {
    const instance = buildApp({ OPENAI_API_KEY: "sk-test", CLIENT_ORIGIN: "https://ops.example.com/" })
    const models = (await (await instance.request("/api/models")).json()) as { mock: boolean; defaultModel: string }
    expect(models.mock).toBe(false)
    expect(models.defaultModel).toBe("gpt-6-luna")
    const cors = await instance.request("/api/health", { headers: { origin: "https://ops.example.com" } })
    expect(cors.headers.get("access-control-allow-origin")).toBe("https://ops.example.com")
  })
})

describe("index.ts", () => {
  it("exports the app, which answers without starting a server", async () => {
    const res = await app.request("/api/health")
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe("worker.ts", () => {
  it("serves requests through fetch(request, env)", async () => {
    const res = await worker.fetch(new Request("http://localhost/api/health"), {})
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it("uses cf-connecting-ip as the client key, so the limit applies per visitor", async () => {
    const instance = buildApp({ RATE_LIMIT_PER_MINUTE: "1" })
    const post = (ip: string) =>
      instance.request("/api/agent-settings", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ prompt: "" }),
      })
    expect((await post("198.51.100.1")).status).toBe(400)
    expect((await post("198.51.100.2")).status).toBe(400)
    expect((await post("198.51.100.1")).status).toBe(429)
  })

  it("imports no Node-only module anywhere in its own import graph", async () => {
    const files = await reachableFiles("worker.ts")
    expect(files.size).toBeGreaterThan(5)
    for (const [file, text] of files) {
      expect(text, file).not.toMatch(/from\s+["']node:/)
      expect(text, file).not.toMatch(/from\s+["']@hono\/node-server/)
      expect(text, file).not.toMatch(/from\s+["']fs["']/)
      expect(text, file).not.toMatch(/from\s+["']\.\/index\.js["']/)
    }
  })
})
