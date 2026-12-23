import { describe, expect, it } from "vitest"
import { NdjsonParser, parseNdjsonLine } from "./ndjson.js"

const SAMPLE =
  '{"a":1}\r\n\n```json\nnot json\n{"b":2}\n```\n[1,2]\n"str"\n{"c":3,"d":"x\\ny"}\n{"e":4}'
const EXPECTED = [{ a: 1 }, { b: 2 }, { c: 3, d: "x\ny" }, { e: 4 }]

function parseAll(chunks: string[]): unknown[] {
  const parser = new NdjsonParser()
  const out: unknown[] = []
  for (const chunk of chunks) out.push(...parser.push(chunk))
  out.push(...parser.flush())
  return out
}

describe("parseNdjsonLine", () => {
  it("ignores blank lines, fences, malformed JSON and non-object values", () => {
    expect(parseNdjsonLine("")).toEqual([])
    expect(parseNdjsonLine("   \r")).toEqual([])
    expect(parseNdjsonLine("```json")).toEqual([])
    expect(parseNdjsonLine("```")).toEqual([])
    expect(parseNdjsonLine("{broken")).toEqual([])
    expect(parseNdjsonLine("[1,2]")).toEqual([])
    expect(parseNdjsonLine("42")).toEqual([])
    expect(parseNdjsonLine('{"a":1}\r')).toEqual([{ a: 1 }])
  })
})

describe("NdjsonParser", () => {
  it("parses the whole sample in one chunk", () => {
    expect(parseAll([SAMPLE])).toEqual(EXPECTED)
  })

  it("gives the same result for every single split point", () => {
    for (let i = 0; i <= SAMPLE.length; i++) {
      const result = parseAll([SAMPLE.slice(0, i), SAMPLE.slice(i)])
      expect(result, `split at ${i}`).toEqual(EXPECTED)
    }
  })

  it("gives the same result when fed one character at a time", () => {
    expect(parseAll(SAMPLE.split(""))).toEqual(EXPECTED)
  })

  it("splits CRLF across chunks without losing or duplicating lines", () => {
    const text = '{"a":1}\r\n{"b":2}\r\n'
    for (let i = 0; i <= text.length; i++) {
      expect(parseAll([text.slice(0, i), text.slice(i)]), `split at ${i}`).toEqual([{ a: 1 }, { b: 2 }])
    }
  })

  it("returns each object as soon as its line is complete", () => {
    const parser = new NdjsonParser()
    expect(parser.push('{"a":1}')).toEqual([])
    expect(parser.push("\n{\"b\"")).toEqual([{ a: 1 }])
    expect(parser.push(":2}\n")).toEqual([{ b: 2 }])
  })

  it("parses a final line with no trailing newline only on flush", () => {
    const parser = new NdjsonParser()
    expect(parser.push('{"a":1}')).toEqual([])
    expect(parser.flush()).toEqual([{ a: 1 }])
    expect(parser.flush()).toEqual([])
  })
})
