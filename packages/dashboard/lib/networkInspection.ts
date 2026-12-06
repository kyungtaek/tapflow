import type { BrowserInbound } from './types'

export type InspectionEntry = Extract<BrowserInbound, { type: 'network:entry' }>['entry']
export interface InspectionFilters {
  domain: string
  url: string
  status: string
  keyword: string
}

const encoder = new TextEncoder()

export class InspectionBuffer {
  private entries = new Map<string, { row: InspectionEntry; bytes: number }>()
  private bytes = 0
  private requireStart = false

  constructor(private readonly maxBytes = 16 * 1024 * 1024) {}

  clear(): void {
    this.entries.clear()
    this.bytes = 0
    this.requireStart = true
  }

  add(row: InspectionEntry): boolean {
    const previous = this.entries.get(row.id)
    // Late updates must not re-open cleared or evicted rows.
    if (this.requireStart && !previous && !row.requestStart) return false
    const bytes = encoder.encode(JSON.stringify(row)).length
    this.bytes += bytes - (previous?.bytes ?? 0)
    this.entries.set(row.id, { row, bytes })
    while (this.entries.size > 1000 || this.bytes > this.maxBytes) {
      const oldest = this.entries.values().next().value
      if (!oldest) break
      this.entries.delete(oldest.row.id)
      this.bytes -= oldest.bytes
      this.requireStart = true
    }
    return true
  }

  rows(): InspectionEntry[] {
    return Array.from(this.entries.values(), ({ row }) => row)
  }
}

function parseUrl(raw: string): URL | null {
  try { return new URL(raw) } catch { return null }
}

export function matchesFilters(row: InspectionEntry, filters: InspectionFilters): boolean {
  const domain = filters.domain.trim().toLowerCase()
  if (domain && !parseUrl(row.url)?.hostname.toLowerCase().includes(domain)) return false
  if (!row.url.toLowerCase().includes(filters.url.trim().toLowerCase())) return false
  const status = filters.status.trim()
  if (status && String(row.status ?? '') !== status) return false
  const keyword = filters.keyword.trim().toLowerCase()
  if (!keyword) return true
  const text = [row.method, row.url, row.error, row.requestBody, row.responseBody,
    ...Object.entries(row.requestHeaders).flat(), ...Object.entries(row.responseHeaders).flat()]
  return text.some((part) => part?.toLowerCase().includes(keyword))
}

function header(headers: Record<string, string>, name: string): string {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? ''
}

function harHeaders(headers: Record<string, string>) {
  // Older collectors included full URLs in redirect and referrer headers.
  return Object.entries(headers)
    .filter(([name]) => !/^(Location|Referer|Referrer)$/i.test(name))
    .map(([name, value]) => ({ name, value }))
}

export function toHar(rows: InspectionEntry[]) {
  return { log: {
    version: '1.2', creator: { name: 'tapflow', version: '1' },
    entries: rows.map((row) => {
      const url = parseUrl(row.url)
      const queryString = Array.from(url?.searchParams ?? [], ([name, value]) => ({ name, value }))
      return {
        startedDateTime: row.startedAt, time: row.durationMs ?? 0,
        request: {
          method: row.method, url: row.url, httpVersion: '', cookies: [], headers: harHeaders(row.requestHeaders),
          queryString, headersSize: -1, bodySize: -1,
          ...(row.requestBody !== undefined && { postData: { mimeType: row.requestMimeType ?? header(row.requestHeaders, 'content-type'), text: row.requestBody } }),
        },
        response: {
          status: row.status ?? 0, statusText: '', httpVersion: '', cookies: [], headers: harHeaders(row.responseHeaders),
          content: { size: -1, mimeType: row.responseMimeType ?? header(row.responseHeaders, 'content-type'), text: row.responseBody },
          redirectURL: '', headersSize: -1, bodySize: -1,
        },
        cache: {}, timings: { send: 0, wait: row.durationMs ?? 0, receive: 0 },
        ...(row.error && { _error: row.error }), ...(row.truncated && { _truncated: true }),
      }
    }),
  } }
}
