/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Origin of the deployed agent server. Unset or blank: relative URLs, through the Vite proxy. */
  readonly VITE_API_BASE_URL?: string
}
