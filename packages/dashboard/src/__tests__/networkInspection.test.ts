import { describe, expect, it } from 'vitest'
import { InspectionBuffer, matchesFilters, toHar, type InspectionEntry } from '@/lib/networkInspection'

function entry(id: string): InspectionEntry {
  return {
    id, startedAt: '2026-12-05T00:00:00Z', method: 'POST', url: 'https://api.example.test/profile?region=sg',
    status: 201, requestHeaders: { 'Content-Type': 'application/json' }, responseHeaders: { 'content-type': 'application/json' },
    requestBody: '{"id":7}', responseBody: '{"result":"created"}', durationMs: 21,
  }
}

describe('network inspection', () => {
  it('updates a request in place and evicts oldest entries when full', () => {
    const buffer = new InspectionBuffer()
    for (let i = 0; i < 1000; i++) buffer.add(entry(String(i)))
    buffer.add({ ...entry('3'), status: 503 })
    expect(buffer.rows()[3]?.status).toBe(503)
    buffer.add(entry('1000'))
    expect(buffer.add(entry('0'))).toBe(false)
    const entries = buffer.rows()
    expect(entries).toHaveLength(1000)
    expect(entries[0]?.id).toBe('1')
    expect(entries.at(-1)?.id).toBe('1000')
  })

  it('bounds large entries by aggregate bytes', () => {
    const a = entry('a')
    const buffer = new InspectionBuffer(new TextEncoder().encode(JSON.stringify(a)).length + 1)
    buffer.add(a)
    buffer.add(entry('b'))
    const rows = buffer.rows()
    expect(rows.map((row) => row.id)).toEqual(['b'])
  })

  it('combines all four filters and searches body text', () => {
    const filters = { domain: 'Example.test', url: '/profile', status: '201', keyword: 'CREATED' }
    expect(matchesFilters(entry('1'), filters)).toBe(true)
    expect(matchesFilters(entry('1'), { ...filters, domain: 'profile' })).toBe(false)
    expect(matchesFilters(entry('1'), { ...filters, status: '404' })).toBe(false)
  })

  it('omits URL-bearing headers from older collectors in every HAR field', () => {
    const row = entry('1')
    const har = toHar([{ ...row,
      requestHeaders: { ...row.requestHeaders, Referer: 'https://outside.test/request-secret' },
      responseHeaders: { ...row.responseHeaders, LOCATION: 'https://outside.test/redirect-secret', rEfErReR: 'https://outside.test/referrer-secret' },
    }]).log.entries[0]
    expect(har?.request.headers).toEqual([{ name: 'Content-Type', value: 'application/json' }])
    expect(har?.response.headers).toEqual([{ name: 'content-type', value: 'application/json' }])
    expect(har?.response.redirectURL).toBe('')
  })

  it('preserves body media types saved by the app when its HAR omitted Content-Type headers', () => {
    const source = { ...entry('1'), requestMimeType: 'application/json', responseMimeType: 'text/plain',
      requestHeaders: {}, responseHeaders: {} }
    const exported = toHar([source]).log.entries[0]
    expect(exported?.request.postData?.mimeType).toBe('application/json')
    expect(exported?.response.content.mimeType).toBe('text/plain')
  })

  it('exports query strings, header pairs, bodies and elapsed time in HAR 1.2', () => {
    const har = toHar([entry('1')]).log
    expect(har.version).toBe('1.2')
    expect(har.entries[0]).toMatchObject({ time: 21, request: {
      queryString: [{ name: 'region', value: 'sg' }], postData: { text: '{"id":7}' },
    }, response: { content: { mimeType: 'application/json', text: '{"result":"created"}' }, status: 201 } })
  })
})
