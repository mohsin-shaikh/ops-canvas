import { afterEach, expect, it, vi } from "vitest"
import { apiUrl, statusMessage, unreachableMessage } from "./api"

afterEach(() => void vi.unstubAllEnvs())

it.each([
  ["", "/api/agent-fill"],
  ["  ", "/api/agent-fill"],
  ["https://api.example.com", "https://api.example.com/api/agent-fill"],
  ["https://api.example.com/", "https://api.example.com/api/agent-fill"],
  ["https://api.example.com/api", "https://api.example.com/api/agent-fill"],
  ["https://api.example.com/api/", "https://api.example.com/api/agent-fill"],
])("builds a URL from the base %j", (base, url) => {
  vi.stubEnv("VITE_API_BASE_URL", base)
  expect(apiUrl("/api/agent-fill")).toBe(url)
})

it("mentions the local port only without a base URL", () => {
  vi.stubEnv("VITE_API_BASE_URL", "")
  expect(unreachableMessage()).toContain("port 8787")
  expect(statusMessage(502)).toContain("(502)")
  vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com")
  const remote = "Can't reach the agent server. Check your connection and try again."
  expect(unreachableMessage()).toBe(remote)
  expect(statusMessage(502)).toBe(remote)
})
