// Mirrored in server/src/settings-types.ts. Keep the two in sync by hand.

export type Provider = "openai" | "anthropic" | "gemini"

export interface ModelOption {
  id: string
  /** Such as "GPT-6 Luna". */
  label: string
  provider: Provider
  /** Whether the server has a key for its provider. Always true with the mock. */
  available: boolean
}

/** GET /api/models */
export interface ModelsResponse {
  models: ModelOption[]
  defaultModel: string
  /** No provider key is set, so answers come from the built-in mock. */
  mock: boolean
}

export const MIN_BATCH = 5
export const MAX_BATCH = 50
export const DEFAULT_BATCH = 25

export interface AgentSettings {
  /** A ModelOption id. */
  model: string
  /** Rows sent to the model at a time, MIN_BATCH to MAX_BATCH. A run still covers every target row. */
  batchSize: number
  /** Skips review for changes that fill an empty text or yes/no cell. They can still be undone. */
  autoApprove: boolean
  /** Shows what a run would change without changing the sheet, until it is applied or discarded. */
  dryRun: boolean
}

/** POST /api/agent-settings. The reply is a SettingsUpdate with only the fields that change. */
export interface AgentSettingsRequest {
  prompt: string
  settings: AgentSettings
}

export type SettingsUpdate = Partial<AgentSettings>

/** Added to the body of agent-fill, agent-timeline and agent-workflow. Both are optional there. */
export interface RunOptions {
  model?: string
  batchSize?: number
}
