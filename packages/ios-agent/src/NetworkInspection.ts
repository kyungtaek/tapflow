import { createConnection } from 'node:net'
import type { NetworkInspectionEntry } from '@tapflowio/protocol'
import { readInspectionRecords } from '@tapflowio/agent-core/utils'

export function openInspectionLease(
  path: string,
  target: { udid: string; bundleId: string; executablePath: string },
  signal: AbortSignal,
  onReady: () => void,
  onEntry: (entry: NetworkInspectionEntry) => void,
  onError: (message: string) => void,
): void {
  const socket = createConnection({ path, signal })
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
  readInspectionRecords(socket, signal, onReady, onEntry, fail)
}
