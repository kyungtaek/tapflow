import { createConnection } from 'node:net'
import type { NetworkInspectionEntry } from '@tapflowio/protocol'
import { isNetworkInspectionEntry } from '@tapflowio/protocol/validate'

// The protocol allows a 96 KiB entry. Leave room for its NDJSON envelope.
const MAX_LINE_BYTES = 97 * 1024

export function openInspectionLease(
  path: string,
  target: { udid: string; bundleId: string; executablePath: string },
  signal: AbortSignal,
  onReady: () => void,
  onEntry: (entry: NetworkInspectionEntry) => void,
  onError: (message: string) => void,
): void {
  const socket = createConnection({ path, signal })
  const line = Buffer.allocUnsafe(MAX_LINE_BYTES)
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  let length = 0
  let ready = false
  let failed = false
  const fail = (message: string) => {
    if (failed || signal.aborted) return
    failed = true
    socket.destroy()
    onError(message)
  }
  socket.once('connect', () => {
    if (!signal.aborted) socket.write(JSON.stringify({ ...target, ackReady: true }) + '\n')
  })
  socket.on('error', () => fail('Network inspection service unavailable'))
  socket.once('close', () => fail('Network inspection service disconnected'))
  socket.on('data', (chunk: Buffer) => {
    let start = 0
    while (start < chunk.length && !signal.aborted && !failed) {
      const newline = chunk.indexOf(10, start)
      const end = newline < 0 ? chunk.length : newline
      if (length + end - start > MAX_LINE_BYTES) return fail('Network inspection service sent an oversized record')
      length += chunk.copy(line, length, start, end)
      if (newline < 0) return
      let record: unknown
      try {
        record = JSON.parse(utf8.decode(line.subarray(0, length)))
      } catch {
        return fail('Invalid network inspection service record')
      }
      if (typeof record !== 'object' || record === null) return fail('Invalid network inspection service record')
      if ('error' in record && typeof record.error === 'string') return fail(record.error.slice(0, 512))
      if ('ready' in record) {
        if (ready || record.ready !== true || Object.keys(record).length !== 1) return fail('Invalid network inspection acknowledgement')
        ready = true
        onReady()
      } else {
        if (!('entry' in record) || !isNetworkInspectionEntry(record.entry)) return fail('Invalid network inspection service entry')
        if (!ready) return fail('Network inspection service has not confirmed this capture')
        onEntry(record.entry)
      }
      length = 0
      start = newline + 1
    }
  })
}
