function base() {
  return (import.meta.env.VITE_API_BASE_URL ?? "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api$/, "")
    .replace(/\/+$/, "")
}

/** `path` starts with "/api/". */
export const apiUrl = (path: string) => base() + path

const remoteUnreachable = "Can't reach the agent server. Check your connection and try again."

export const unreachableMessage = () =>
  base() ? remoteUnreachable : "Can't reach the agent server. Check that it's running on port 8787."

/** For an error reply that says nothing itself, as the dev proxy's does when nothing is behind it. */
export const statusMessage = (status: number) =>
  base() ? remoteUnreachable : `Agent server error (${status}). Check that it's running on port 8787.`
