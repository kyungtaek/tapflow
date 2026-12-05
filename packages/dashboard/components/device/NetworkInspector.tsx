import { useEffect, useId, useState } from 'react'
import type { BrowserInbound, BrowserToRelay } from '@tapflowio/protocol'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { InspectionBuffer, matchesFilters, toHar, type InspectionEntry, type InspectionFilters } from '@/lib/networkInspection'
import { newRequestId } from '@/lib/requestId'

interface Props {
  sessionId: string
  send: (msg: BrowserToRelay) => boolean
  listen: (listener: (msg: BrowserInbound) => void) => () => void
}

function downloadHar(entries: InspectionEntry[]) {
  const blob = new Blob([JSON.stringify(toHar(entries))], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'tapflow-network.har'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Headers({ values }: { values: Record<string, string> }) {
  return <dl className="grid gap-1 break-all font-mono text-xs">
    {Object.entries(values).map(([key, value]) => <div key={key}><dt className="inline font-semibold">{key} </dt><dd className="inline">{value}</dd></div>)}
  </dl>
}

function Capture({ sessionId, send, listen, onClear }: Props & { onClear: () => void }) {
  const [rows, setRows] = useState<InspectionEntry[]>([])
  const [message, setMessage] = useState('Starting capture…')
  const [selected, setSelected] = useState<string | null>(null)
  const [filters, setFilters] = useState<InspectionFilters>({ domain: '', url: '', status: '', keyword: '' })
  useEffect(() => {
    const requestId = newRequestId()
    let watch: string | undefined
    let buffer = new InspectionBuffer()
    let frame: number | undefined
    const cancelFrame = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
    }
    const unlisten = listen((msg) => {
      if (!('sessionId' in msg) || msg.sessionId !== sessionId) return
      if (msg.type === 'network:started' && msg.requestId === requestId) {
        watch = msg.watchId
        setMessage('Listening for requests')
      } else if (msg.type === 'network:entry' && watch && msg.watchId === watch) {
        buffer.add(msg.entry)
        if (frame === undefined) frame = requestAnimationFrame(() => {
          frame = undefined
          setRows(buffer.rows())
        })
      } else if ((msg.type === 'network:stopped' && msg.watchId === watch)
        || (msg.type === 'network:inspection-error' && (msg.watchId ? msg.watchId === watch : msg.requestId === requestId))) {
        watch = undefined
        cancelFrame()
        buffer = new InspectionBuffer()
        setRows([])
        setMessage(msg.type === 'network:stopped' ? 'Capture stopped' : msg.message)
      }
    })
    send({ type: 'network:subscribe', sessionId, requestId })
    return () => {
      cancelFrame()
      unlisten()
      send({ type: 'network:unsubscribe', sessionId })
    }
  }, [sessionId, listen, send])

  const shown = rows.filter((row) => matchesFilters(row, filters))
  const detail = shown.find((row) => row.id === selected)
  return <div className="mt-3 grid gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <span role="status" className="mr-auto text-sm">{message}</span>
      <Button variant="outline" size="sm" disabled={!rows.length} onClick={() => downloadHar(rows)}>Save HAR</Button>
      <Button variant="outline" size="sm" disabled={!rows.length} onClick={onClear}>Clear</Button>
    </div>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {([['domain', 'Domain'], ['url', 'URL'], ['status', 'HTTP status'], ['keyword', 'Keyword']] as const).map(([key, label]) =>
        <label key={key} className="grid gap-1 text-xs">{label}<Input value={filters[key]} type="search"
          onChange={(e) => setFilters({ ...filters, [key]: e.target.value })} /></label>)}
    </div>
    <p className="text-xs text-muted-foreground">{shown.length} of {rows.length} requests</p>
    <div className="max-h-64 overflow-auto">
      {shown.map((row) => <button key={row.id} type="button" aria-expanded={selected === row.id}
        className="flex w-full items-baseline gap-2 border-b px-2 py-2 text-left font-mono text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => setSelected(selected === row.id ? null : row.id)}>
        <span className="w-12 shrink-0">{row.method}</span><span className="min-w-0 flex-1 break-all">{row.url}</span>
        <span>{row.status ?? (row.error ? 'Failed' : 'Pending')}</span>
      </button>)}
    </div>
    {detail && <section aria-label="Request details" className="grid max-h-72 gap-2 overflow-auto rounded-md border p-3">
      <p className="break-all font-mono text-xs">{detail.startedAt}{detail.durationMs !== undefined && ' · ' + detail.durationMs + ' ms'}</p>
      <h3 className="text-sm font-semibold">Request headers</h3><Headers values={detail.requestHeaders} />
      {detail.requestBody !== undefined && <><h3 className="text-sm font-semibold">Request body</h3><pre className="whitespace-pre-wrap break-all text-xs">{detail.requestBody}</pre></>}
      <h3 className="text-sm font-semibold">Response headers</h3><Headers values={detail.responseHeaders} />
      {detail.responseBody !== undefined && <><h3 className="text-sm font-semibold">Response body</h3><pre className="whitespace-pre-wrap break-all text-xs">{detail.responseBody}</pre></>}
      {detail.error && <p className="text-sm text-destructive">{detail.error}</p>}
      {detail.truncated && <p className="text-xs text-muted-foreground">Content truncated</p>}
    </section>}
  </div>
}

export function NetworkInspector(props: Props) {
  const [open, setOpen] = useState(false)
  const [generation, setGeneration] = useState(0)
  const id = useId()
  return <section aria-label="Network inspection" className="mt-4 w-full max-w-3xl min-w-0 rounded-xl border bg-card p-3">
    <Button size="sm" variant="outline" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>Network traffic</Button>
    <div id={id}>{open && <Capture key={generation} {...props} onClear={() => setGeneration((n) => n + 1)} />}</div>
  </section>
}
