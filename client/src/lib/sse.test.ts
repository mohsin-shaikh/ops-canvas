import { describe, expect, it, vi } from "vitest"
import { parseSse, type SseEvent } from "./sse"

const encode = (text: string) => new TextEncoder().encode(text)

function streamOf(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk))
      controller.close()
    },
  })
}

async function collect(stream: ReadableStream<Uint8Array>) {
  const events: SseEvent[] = []
  for await (const event of parseSse(stream)) events.push(event)
  return events
}

const source =
  ': hello\nevent: cell-update\ndata: {"v":"é€🎉"}\n\n:ping\n\ndata:one\ndata:  two\nid: 7\n\nevent: done\ndata: {}\n\n'
const expected = [
  { event: "cell-update", data: '{"v":"é€🎉"}' },
  { event: "message", data: "one\n two" },
  { event: "done", data: "{}" },
]

describe.each([
  ["LF", source],
  ["CRLF", source.replaceAll("\n", "\r\n")],
])("parseSse with %s", (_name, text) => {
  const bytes = encode(text)

  it("survives a split at every byte", async () => {
    for (let i = 0; i <= bytes.length; i++) {
      expect(await collect(streamOf(bytes.slice(0, i), bytes.slice(i)))).toEqual(expected)
    }
  })

  it("survives one byte per chunk", async () => {
    expect(await collect(streamOf(...Array.from(bytes, (byte) => Uint8Array.of(byte))))).toEqual(expected)
  })
})

it("drops an unterminated event", async () => {
  expect(await collect(streamOf(encode("data: a\n\nevent: done\ndata: {}\n")))).toEqual([
    { event: "message", data: "a" },
  ])
})

it("cancels the stream when the consumer stops", async () => {
  const cancel = vi.fn()
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(encode("data: a\n\ndata: b\n\n")),
    cancel,
  })
  for await (const _event of parseSse(stream)) break
  expect(cancel).toHaveBeenCalled()
})
