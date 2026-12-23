export interface SseEvent {
  event: string
  data: string
}

/** Parses a text/event-stream body as it arrives. An event without its closing blank line is dropped. */
export async function* parseSse(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let event = ""
  let data: string[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      const lines = (buffer + decoder.decode(value, { stream: true })).split("\n")
      buffer = lines.pop() ?? ""
      for (const raw of lines) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw
        if (!line) {
          if (data.length) yield { event: event || "message", data: data.join("\n") }
          event = ""
          data = []
          continue
        }
        const colon = line.indexOf(":")
        if (colon === 0) continue // comment
        const field = colon < 0 ? line : line.slice(0, colon)
        const text = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "")
        if (field === "event") event = text
        else if (field === "data") data.push(text)
      }
    }
  } finally {
    // Does nothing to a finished stream; releases the connection if the consumer stopped early.
    await reader.cancel().catch(() => {})
  }
}
