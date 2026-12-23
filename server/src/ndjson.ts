/** One parsed NDJSON object. The caller checks the shape of each field. */
export type JsonRecord = Record<string, unknown>

function isRecord(v: unknown): v is JsonRecord {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/**
 * Parses one complete line. Returns [] for blank lines, markdown fences and
 * malformed JSON, so the caller never has to handle those.
 */
export function parseNdjsonLine(line: string): JsonRecord[] {
  const trimmed = line.trim() // also removes the \r of CRLF line endings
  if (trimmed === "" || trimmed.startsWith("```")) return []
  try {
    const value: unknown = JSON.parse(trimmed)
    return isRecord(value) ? [value] : []
  } catch {
    return []
  }
}

/**
 * Incremental NDJSON parser. Feed it text chunks as they arrive, in any split;
 * it returns each object as soon as its line is complete. Call flush() at the
 * end of the stream to parse a final line that has no trailing newline.
 */
export class NdjsonParser {
  private pending = ""

  push(chunk: string): JsonRecord[] {
    this.pending += chunk
    const lines = this.pending.split("\n")
    this.pending = lines.pop() ?? ""
    return lines.flatMap(parseNdjsonLine)
  }

  flush(): JsonRecord[] {
    const rest = this.pending
    this.pending = ""
    return parseNdjsonLine(rest)
  }
}
