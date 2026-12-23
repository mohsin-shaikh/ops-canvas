import { serve } from "@hono/node-server"
import { createApp } from "./app.js"
import { mockGenerate, type Generate } from "./generate.js"
import { createOpenAIGenerate } from "./openai.js"
import { mockGenerateTimeline } from "./timeline-mock.js"
import { createOpenAITimelineGenerate } from "./timeline-openai.js"
import type { GenerateTimeline } from "./timeline.js"

/** Reads an env var. Empty or whitespace-only values count as unset. */
function env(name: string): string | undefined {
  const value = process.env[name]?.trim()
  return value ? value : undefined
}

const apiKey = env("OPENAI_API_KEY")
let generate: Generate
let generateTimeline: GenerateTimeline
if (apiKey) {
  const baseURL = env("OPENAI_BASE_URL")
  const model = env("OPENAI_MODEL") ?? "gpt-4o-mini"
  const options = { apiKey, baseURL, model }
  generate = createOpenAIGenerate(options)
  generateTimeline = createOpenAITimelineGenerate(options)
  console.log(
    `LLM: OpenAI-compatible${baseURL ? ` at ${baseURL}` : ""}, model ${model}`,
  )
} else {
  generate = mockGenerate
  generateTimeline = mockGenerateTimeline
  console.log("LLM: mock (set OPENAI_API_KEY in server/.env to use a real model)")
}

const PORT = Number(process.env.PORT) || 8787
const app = createApp(generate, generateTimeline)

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`OpsCanvas server listening on http://localhost:${info.port}`)
})
