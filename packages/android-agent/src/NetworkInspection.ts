import { spawn } from 'node:child_process'
import path from 'node:path'
import { findOnPath, readInspectionRecords } from '@tapflowio/agent-core/utils'
import type { NetworkInspectionEntry } from '@tapflowio/protocol'
import { UIDUMP_JAR } from './AdbWrapper.js'
import { getAdbPath, isExecutableFile } from './sdk.js'

export const INSPECTION_RECOVERY = 'The worker could not confirm restoration of the Android proxy. Run InspectionGateway --recover on this emulator, then complete a capture or restart the Android agent.'

export function inspectionCommand(): string | undefined {
  const command = process.env.TAPFLOW_ANDROID_INSPECTION_COMMAND
  return command && path.isAbsolute(command) && isExecutableFile(command) ? command : undefined
}

/** Resolves after the worker exits so the next watch cannot race the guest proxy restoration. */
export async function runInspectionWorker(
  command: string, serial: string, deviceId: string, bundleId: string, signal: AbortSignal,
  onReady: () => void, onEntry: (entry: NetworkInspectionEntry) => void, onError: (message: string) => void,
): Promise<'unused' | 'restored' | 'unconfirmed'> {
  if (signal.aborted) return 'unused'
  const adb = getAdbPath()
  const adbPath = path.basename(adb) === adb ? findOnPath(adb) : adb
  if (!adbPath) throw new Error('Could not resolve the adb executable')
  const child = spawn(command, [
    '--serial', serial, '--avd', deviceId, '--package', bundleId, '--adb', path.resolve(adbPath), '--helper', UIDUMP_JAR,
  ], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  let killTimer: NodeJS.Timeout | undefined
  const stop = () => {
    // EOF lets the worker put the guest settings back before exiting, even if the agent itself disappears.
    child.stdin.end()
    // The worker allows six seconds for guest teardown, then five more to remove the adb reverse mapping.
    killTimer = setTimeout(() => {
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000).unref()
    }, 15_000).unref()
  }
  const fail = (message: string) => { if (!signal.aborted) onError(message) }
  signal.addEventListener('abort', stop, { once: true })
  child.once('error', () => fail('Could not start the Android network inspection worker'))
  child.stdin.on('error', () => fail('Android network inspection worker disconnected'))
  child.stdout.on('error', () => fail('Could not read the Android network inspection worker'))
  let ready = false
  readInspectionRecords(child.stdout, signal, () => {
    ready = true
    onReady()
  }, onEntry, fail)
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
  signal.removeEventListener('abort', stop)
  clearTimeout(killTimer)
  // The gateway can fail to restore a partially installed route before it announces readiness.
  // Exit 74 is reserved for that failure. A signal can interrupt the same window.
  if (code === 74 || code === null || (ready && code !== 0)) {
    fail(INSPECTION_RECOVERY)
    return 'unconfirmed'
  }
  fail('Android network inspection worker disconnected')
  return ready ? 'restored' : 'unused'
}
