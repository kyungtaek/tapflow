import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setImmediate, setTimeout } from 'node:timers/promises'
import type { NetworkInspectionEntry } from '@tapflowio/protocol'
import { isInspectionLogPath, isNetworkInspectionEntry } from '@tapflowio/protocol/validate'

export class HarInspectionError extends Error {}

const MAX_BYTES = 4 * 1024 * 1024
const MAX_ENTRIES = 1000
const PREVIEW_LIMIT = 8192
const SECRET = /authorization|cookie|password|passwd|secret|token|api[-_]?key|credential|signature|session/i
const DRAIN_POLL_MS = 25
const DRAIN_BUDGET_MS = 2000
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function redactParams(params: URLSearchParams): string {
  const result = new URLSearchParams()
  for (const [key, value] of params) result.append(key, SECRET.test(key) ? '[redacted]' : value)
  return result.toString()
}

function publicUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 8192) return
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    url.username = ''
    url.password = ''
    url.hash = ''
    if (url.search) url.search = redactParams(url.searchParams)
    return url.href
  } catch { return }
}

function headers(raw: unknown): Record<string, string> {
  const entries: Array<[string, string]> = []
  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, 24)) {
      const pair = object(item)
      if (typeof pair?.name !== 'string' || !pair.name || typeof pair.value !== 'string') continue
      if (/^(location|referer|referrer|__proto__|constructor|prototype)$/i.test(pair.name)) continue
      entries.push([pair.name.slice(0, 128), SECRET.test(pair.name) ? '[redacted]' : pair.value.slice(0, 384)])
    }
  }
  return Object.fromEntries(entries)
}

function mimeType(raw: unknown): string | undefined {
  const mime = object(raw)?.mimeType
  if (typeof mime !== 'string') return
  const type = mime.split(';', 1)[0].trim().toLowerCase()
  if (type.length <= 127 && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type)) return type
}

function body(raw: unknown, media: string | undefined): { text?: string; truncated?: boolean } {
  const part = object(raw)
  if (!part || typeof part.text !== 'string') return {}
  if (!part.text) return { text: '' }
  if (part.encoding || Buffer.byteLength(part.text) > PREVIEW_LIMIT) return { truncated: true }
  let text: string
  try {
    if (media === 'application/json' || media?.endsWith('+json')) {
      const value: unknown = JSON.parse(part.text)
      text = JSON.stringify(value, (key: string, child: unknown) => SECRET.test(key) ? '[redacted]' : child)
    } else if (media === 'application/x-www-form-urlencoded') {
      text = redactParams(new URLSearchParams(part.text))
    } else if (media?.startsWith('text/')) {
      text = part.text
    } else return { truncated: true }
  } catch { return { truncated: true } }
  return { text: text.slice(0, PREVIEW_LIMIT), truncated: text.length > PREVIEW_LIMIT }
}

type HarFields = Omit<NetworkInspectionEntry, 'id' | 'requestStart'>

function inspectionEntry(raw: unknown): HarFields | undefined {
  const har = object(raw)
  const req = object(har?.request)
  const res = object(har?.response)
  if (har?.response !== undefined && !res) return
  if (!har || !req || typeof req.method !== 'string' || typeof har.startedDateTime !== 'string') return
  const url = publicUrl(req.url)
  if (!url) return
  const requestMimeType = mimeType(req.postData)
  const responseMimeType = mimeType(res?.content)
  const request = body(req.postData, requestMimeType)
  const response = body(res?.content, responseMimeType)
  return {
    startedAt: har.startedDateTime, method: req.method, url,
    requestHeaders: headers(req.headers), responseHeaders: headers(res?.headers),
    ...(requestMimeType && { requestMimeType }), ...(responseMimeType && { responseMimeType }),
    ...(typeof har.time === 'number' && har.time >= 0 && { durationMs: har.time }),
    ...(typeof res?.status === 'number' && res.status !== 0 && { status: res.status }),
    ...(request.text !== undefined && { requestBody: request.text }),
    ...(response.text !== undefined && { responseBody: response.text }),
    ...(typeof har._error === 'string' && har._error.length > 0 && { error: 'Request failed' }),
    ...((request.truncated || response.truncated || har._truncated === true) && { truncated: true }),
  }
}

// A response can fill in on a later save. Its identity uses only request fields, never the response or a HAR extension.
function requestKey(entry: HarFields): string {
  return createHash('sha256').update(JSON.stringify([entry.startedAt, entry.method, entry.url])).digest('hex')
}

async function rows(entries: unknown[], signal?: AbortSignal): Promise<NetworkInspectionEntry[]> {
  const retained: Array<{ entry: HarFields; key: string }> = []
  const counts = new Map<string, number>()
  const first = Math.max(0, entries.length - MAX_ENTRIES)
  for (let i = first; i < entries.length; i++) {
    if (i % 256 === 0) await setImmediate(undefined, { signal })
    const entry = inspectionEntry(entries[i])
    if (!entry) continue
    const key = requestKey(entry)
    retained.push({ entry, key })
    counts.set(key, 0)
  }
  // Count earlier occurrences so identical requests keep their ordinal when the 1000-row window slides.
  for (let i = 0; i < first && counts.size; i++) {
    if (i % 256 === 0) await setImmediate(undefined, { signal })
    const entry = inspectionEntry(entries[i])
    if (!entry) continue
    const key = requestKey(entry)
    const count = counts.get(key)
    if (count !== undefined) counts.set(key, count + 1)
  }
  return retained.map(({ entry, key }) => {
    const ordinal = counts.get(key)!
    counts.set(key, ordinal + 1)
    return { ...entry, id: key + '-' + ordinal }
  }).filter(row => isNetworkInspectionEntry({ ...row, requestStart: true }))
}

async function openWithoutSymlinks(path: string): Promise<FileHandle> {
  // Darwin's O_NOFOLLOW_ANY checks every component during the kernel's lookup. Node only names O_NOFOLLOW,
  // which protects the leaf. A realpath/lstat check followed by a new lookup would race an app's rename.
  if (process.platform === 'darwin') return open(path, constants.O_RDONLY | constants.O_NONBLOCK | 0x20000000)
  if (process.platform !== 'linux') throw new HarInspectionError('Unsupported HAR filesystem')
  // Linux CI exercises the same guarantee with each directory pinned by its descriptor.
  const parts = path.split('/').filter(Boolean)
  let parent = await open('/', OPEN_FLAGS | constants.O_DIRECTORY)
  try {
    for (const part of parts.slice(0, -1)) {
      const next = await open('/proc/self/fd/' + parent.fd + '/' + part, OPEN_FLAGS | constants.O_DIRECTORY)
      await parent.close()
      parent = next
    }
    return await open('/proc/self/fd/' + parent.fd + '/' + parts.at(-1)!, OPEN_FLAGS)
  } finally { await parent.close() }
}

function revision(stat: BigIntStats): string {
  if (!stat.isFile() || stat.nlink !== 1n) throw new HarInspectionError('The HAR must be a regular file with a single link')
  if (stat.size > BigInt(MAX_BYTES)) throw new HarInspectionError('The HAR file exceeds the 4 MiB inspection limit')
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

export class HarInspectionFile {
  private readonly path: string
  private previous = new Map<string, string>()
  private accepted?: string
  private incomplete?: string
  private retries = 0

  constructor(container: string, logPath: string) {
    if (!isAbsolute(container) || !isInspectionLogPath(logPath)) throw new HarInspectionError('Invalid app-relative HAR path')
    this.path = join(container, logPath)
  }

  async poll(signal?: AbortSignal): Promise<NetworkInspectionEntry[]> {
    signal?.throwIfAborted()
    let file: FileHandle
    try { file = await openWithoutSymlinks(this.path) } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new HarInspectionError('Could not safely open the configured HAR in the installed app')
    }
    try {
      const stat = await file.stat({ bigint: true })
      const version = revision(stat)
      if (version === this.accepted) return []
      if (version === this.incomplete) {
        if (++this.retries >= 2) throw new HarInspectionError('The file is not a valid HAR 1.2 archive with log.entries')
        return []
      }
      const data = Buffer.alloc(Number(stat.size))
      let offset = 0
      while (offset < data.length) {
        const { bytesRead } = await file.read(data, offset, data.length - offset, offset)
        if (!bytesRead) return []
        offset += bytesRead
      }
      if (revision(await file.stat({ bigint: true })) !== version) return []
      let entries: unknown
      try {
        const doc: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
        const log = object(object(doc)?.log)
        if (log?.version === '1.2') entries = log.entries
      } catch { /* An in-place writer may not have finished its JSON yet. */ }
      if (!Array.isArray(entries)) {
        this.incomplete = version
        this.retries = 0
        return []
      }
      const snapshot = await rows(entries, signal)
      const revisions = new Map<string, string>()
      const changed: NetworkInspectionEntry[] = []
      for (const row of snapshot) {
        const current = createHash('sha256').update(JSON.stringify(row)).digest('hex')
        revisions.set(row.id, current)
        const previous = this.previous.get(row.id)
        if (previous === undefined) changed.push({ ...row, requestStart: true })
        else if (previous !== current) changed.push(row)
      }
      this.previous = revisions
      this.accepted = version
      return changed
    } finally { await file.close() }
  }
}

export async function watchHarFile(
  file: HarInspectionFile, signal: AbortSignal, onReady: () => void, send: (entry: NetworkInspectionEntry) => boolean,
  sleep: (ms: number, signal: AbortSignal) => Promise<void> = (ms, signal) => setTimeout(ms, undefined, { signal }),
): Promise<void> {
  let ready = false
  while (!signal.aborted) {
    const added = await file.poll(signal)
    if (signal.aborted) return
    if (!ready) { ready = true; onReady() }
    for (const entry of added) {
      if (signal.aborted) return
      let waited = 0
      while (!send(entry)) {
        if (signal.aborted) return
        if (waited >= DRAIN_BUDGET_MS) throw new HarInspectionError('Network inspection stopped because the relay is too slow')
        await sleep(DRAIN_POLL_MS, signal)
        if (signal.aborted) return
        waited += DRAIN_POLL_MS
      }
      // Let the socket flush a large initial snapshot and let unwatch interrupt delivery.
      await setImmediate()
    }
    await sleep(1000, signal)
  }
}
