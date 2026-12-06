import { mkdtemp, realpath, writeFile, rm, rename, mkdir, symlink, link, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { HarInspectionFile, watchHarFile } from '../NetworkInspection.js'

const sample = {
  startedDateTime: '2026-12-05T10:20:00.000Z', time: 23,
  request: { method: 'POST', url: 'https://user:secret@example.com/a?token=secret&q=ok#secret',
    headers: [{ name: 'Authorization', value: 'secret' }, { name: 'Location', value: 'secret' }],
    postData: { mimeType: 'application/x-www-form-urlencoded', text: 'password=secret&qty=2' } },
  response: { status: 201, headers: [], content: { mimeType: 'application/json', text: '{"items":[{"access_token":"secret","qty":2}]}' } },
}
const archive = (entries: unknown[]) => JSON.stringify({ log: { version: '1.2', entries } })

describe('HAR file inspection', () => {
  let root: string
  let file: string
  let reader: HarInspectionFile
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'tapflow-har-')))
    file = join(root, 'Documents', 'capture.har')
    await mkdir(join(root, 'Documents'))
    reader = new HarInspectionFile(root, 'Documents/capture.har')
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('reads existing entries, redacts previews, strips extension fields, and preserves identical requests', async () => {
    await writeFile(file, archive([sample, { ...sample, _id: 'app-controlled' }]))
    const rows = await reader.poll()
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map(row => row.id)).size).toBe(2)
    expect(rows[0]).toMatchObject({
      requestStart: true, method: 'POST', url: 'https://example.com/a?token=%5Bredacted%5D&q=ok', status: 201, durationMs: 23,
      requestHeaders: { Authorization: '[redacted]' }, responseHeaders: {},
      requestMimeType: 'application/x-www-form-urlencoded', responseMimeType: 'application/json',
      requestBody: 'password=%5Bredacted%5D&qty=2', responseBody: '{"items":[{"access_token":"[redacted]","qty":2}]}',
    })
    expect(JSON.stringify(rows)).not.toContain('secret')
    expect(await reader.poll()).toEqual([])
    await writeFile(file + '.new', archive([sample, sample, sample, null]))
    await rename(file + '.new', file)
    const more = await reader.poll()
    expect(more).toHaveLength(1)
    const replay = await new HarInspectionFile(root, 'Documents/capture.har').poll()
    expect([...rows, ...more].map(row => row.id)).toEqual(replay.map(row => row.id))
  })

  it('marks only new requests as starts, so Clear ignores a completion while untouched rows keep their IDs', async () => {
    const pending = { ...sample, time: -1, response: { status: 0 } }
    await writeFile(file, archive([sample, pending]))
    const [first, second] = await reader.poll()
    expect(second).toMatchObject({ requestStart: true })
    expect(second.error).toBeUndefined()
    await writeFile(file, archive([sample, sample, sample]))
    const [completed, fresh] = await reader.poll()
    expect(completed.id).toBe(second.id)
    expect(completed.status).toBe(201)
    expect(completed.requestStart).toBeUndefined()
    expect(fresh.requestStart).toBe(true)
    expect(new Set([first.id, second.id, fresh.id]).size).toBe(3)
    await writeFile(file, archive([sample, sample, sample]))
    expect(await reader.poll()).toEqual([])
  })

  it('waits for room before advancing to the next entry and aborts an active wait', async () => {
    await writeFile(file, archive([sample, sample]))
    const controller = new AbortController()
    const attempts: string[] = []
    const waits: number[] = []
    await watchHarFile(reader, controller.signal, () => {}, entry => {
      attempts.push(entry.id)
      return attempts.length === 2
    }, async (ms) => {
      waits.push(ms)
      if (waits.length === 2) controller.abort()
    })
    expect(attempts).toHaveLength(3)
    expect(attempts[0]).toBe(attempts[1])
    expect(attempts[2]).not.toBe(attempts[1])
    expect(waits).toEqual([25, 25])
  })

  it('ends a persistently blocked capture with an actionable error', async () => {
    await writeFile(file, archive([sample]))
    let waited = 0
    await expect(watchHarFile(reader, new AbortController().signal, () => {}, () => false,
      async (ms) => { waited += ms })).rejects.toThrow(/relay is too slow/)
    expect(waited).toBe(2000)
  })

  it('survives creation and partial rewrites and reads a valid truncated replacement', async () => {
    expect(await reader.poll()).toEqual([])
    await writeFile(file, '{')
    expect(await reader.poll()).toEqual([])
    await writeFile(file, archive([sample, sample]))
    expect(await reader.poll()).toHaveLength(2)
    await writeFile(file, archive([{ ...sample, request: { method: 'GET', url: 'https://example.org/' } }]))
    expect(await reader.poll()).toMatchObject([{ method: 'GET' }])
    await writeFile(file, 'not a HAR')
    await reader.poll()
    await reader.poll()
    await expect(reader.poll()).rejects.toThrow(/valid HAR/)
  })

  it('limits the archive and keeps the last 1000 entries', async () => {
    await writeFile(file, archive(Array.from({ length: 1002 }, (_, i) => ({
      ...sample, request: { method: 'GET', url: 'https://example.org/' + i },
    }))))
    const rows = await reader.poll()
    expect(rows).toHaveLength(1000)
    expect(rows[0]?.url).toBe('https://example.org/2')
    await truncate(file, 4 * 1024 * 1024 + 1)
    await expect(reader.poll()).rejects.toThrow(/4 MiB/)
  })

  it('keeps identical requests distinct as the 1000-entry window moves', async () => {
    const log = Array.from({ length: 1001 }, () => sample)
    await writeFile(file, archive(log))
    const first = await reader.poll()
    expect(first).toHaveLength(1000)
    await writeFile(file, archive([...log, sample]))
    const extra = await reader.poll()
    expect(extra).toHaveLength(1)
    expect(new Set([...first, ...extra].map(row => row.id)).size).toBe(1001)
  })

  it('omits unreadable, encoded and oversized previews, and suppresses raw transport errors', async () => {
    const entries = ['{broken', 'x'.repeat(8193), 'c2VjcmV0'].map((text, i) => ({
      ...sample, _error: 'raw private diagnostic', response: { status: 0, content: {
        mimeType: 'application/json', text, ...(i === 2 && { encoding: 'base64' }),
      } },
    }))
    await writeFile(file, archive([42, ...entries]))
    const result = await reader.poll()
    expect(result.map(({ responseBody, error, truncated }) => ({ responseBody, error, truncated }))).toEqual(
      entries.map(() => ({ responseBody: undefined, error: 'Request failed', truncated: true })),
    )
  })

  it.each(['leaf symlink', 'ancestor symlink', 'hard link'] as const)('rejects a %s before returning a host record', async (kind) => {
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'tapflow-other-')))
    try {
      const hostFile = join(outside, 'capture.har')
      await writeFile(hostFile, archive([sample]))
      if (kind === 'leaf symlink') await symlink(hostFile, file)
      else if (kind === 'hard link') await link(hostFile, file)
      else {
        await rm(join(root, 'Documents'), { recursive: true })
        await symlink(outside, join(root, 'Documents'))
      }
      await expect(reader.poll()).rejects.toThrow(/regular file|safely open/)
    } finally { await rm(outside, { recursive: true, force: true }) }
  })
})
