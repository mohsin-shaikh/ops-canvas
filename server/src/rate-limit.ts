const WINDOW_MS = 60_000
/** Key for the total across all clients. Can't collide with an IP address. */
const ALL_CLIENTS = "*all*"
/** The total across all clients is this many times the per-client limit. */
const TOTAL_MULTIPLIER = 10

export interface RateLimiter {
  /** Records a request. Returns the seconds to wait when it is over a limit, else undefined. */
  hit(key: string, now: number): number | undefined
}

/** Fixed one-minute windows, in memory. Expired windows are swept, so memory stays bounded by recent clients. */
export function createRateLimiter(perMinute: number): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>()
  let nextSweep = 0

  const windowOf = (key: string, now: number) => {
    let w = windows.get(key)
    if (!w || now - w.start >= WINDOW_MS) {
      w = { start: now, count: 0 }
      windows.set(key, w)
    }
    return w
  }

  return {
    hit(key, now) {
      if (now >= nextSweep) {
        for (const [k, w] of windows) if (now - w.start >= WINDOW_MS) windows.delete(k)
        nextSweep = now + WINDOW_MS
      }
      const client = windowOf(key, now)
      const total = windowOf(ALL_CLIENTS, now)
      const blocked = client.count >= perMinute ? client : total.count >= perMinute * TOTAL_MULTIPLIER ? total : undefined
      if (blocked) return Math.max(1, Math.ceil((blocked.start + WINDOW_MS - now) / 1000))
      client.count++
      total.count++
      return undefined
    },
  }
}
