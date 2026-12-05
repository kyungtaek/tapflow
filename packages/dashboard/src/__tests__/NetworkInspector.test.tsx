import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserInbound, BrowserToRelay, NetworkInspectionEntry } from '@tapflowio/protocol'
import { NetworkInspector } from '@/components/device/NetworkInspector'

function mountInspector() {
  const listeners = new Set<(msg: BrowserInbound) => void>()
  const listen = (fn: (msg: BrowserInbound) => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
  const send = vi.fn<(msg: BrowserToRelay) => boolean>(() => true)
  const deliver = (msg: BrowserInbound) => act(() => { for (const fn of listeners) fn(msg) })
  const view = render(<NetworkInspector sessionId="s" send={send} listen={listen} />)
  const subscription = send.mock.calls[0]?.[0]
  if (subscription?.type !== 'network:subscribe') throw new Error('expected a subscription')
  return { deliver, send, requestId: subscription.requestId, unmount: view.unmount }
}

const pending: NetworkInspectionEntry = { id: 'first', startedAt: '2026-12-05T00:00:00Z', method: 'GET',
  url: 'https://example.test/first', requestHeaders: {}, responseHeaders: {} }

describe('session network inspector', () => {
  it('clears locally while keeping filters and capturing new requests on the same watch', async () => {
    const { deliver, send, requestId, unmount } = mountInspector()
    deliver({ type: 'network:started', sessionId: 's', watchId: 'watch', requestId })
    expect(screen.getByRole('status')).toHaveTextContent(/new connections/i)
    const entry = (row: NetworkInspectionEntry, sessionId = 's', watchId = 'watch') =>
      deliver({ type: 'network:entry', sessionId, watchId, entry: row })
    entry({ ...pending, requestStart: true })
    fireEvent.click(await screen.findByRole('button', { name: /example.test\/first/ }))
    fireEvent.change(screen.getByLabelText('Domain'), { target: { value: 'example.test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByText('0 of 0 requests')).toBeVisible()
    expect(screen.getByLabelText('Domain')).toHaveValue('example.test')
    expect(send.mock.calls).toEqual([[{ type: 'network:subscribe', sessionId: 's', requestId }]])

    // request emits a second pending snapshot when an upload completes, before response or error.
    entry({ ...pending, requestBody: 'upload' })
    entry({ ...pending, status: 204 })
    entry({ ...pending, error: 'Request failed' })
    entry({ ...pending, requestStart: true }, 'elsewhere')
    entry({ ...pending, requestStart: true }, 's', 'another-watch')
    const next = { ...pending, id: 'next', url: 'https://example.test/next' }
    entry({ ...next, requestStart: true })
    entry({ ...next, status: 201 })
    expect(await screen.findByRole('button', { name: /example.test\/next/ })).toHaveTextContent('201')
    expect(screen.getByText('1 of 1 requests')).toBeVisible()
    deliver({ type: 'network:stopped', sessionId: 's', watchId: 'watch' })
    expect(screen.getByRole('status')).toHaveTextContent('Capture stopped')
    expect(screen.getByRole('button', { name: 'Save HAR' })).toBeDisabled()
    unmount()
    expect(send.mock.calls.at(-1)?.[0]).toEqual({ type: 'network:unsubscribe', sessionId: 's' })
  })

  it('keeps a terminal backpressure reason through subsequent stop and stale events', async () => {
    const { deliver, requestId } = mountInspector()
    deliver({ type: 'network:started', sessionId: 's', watchId: 'w', requestId })
    deliver({ type: 'network:entry', sessionId: 's', watchId: 'w', entry: pending })
    expect(await screen.findByText(pending.url)).toBeVisible()
    deliver({ type: 'network:inspection-error', sessionId: 's', watchId: 'w', message: 'Capture stopped under backpressure' })
    deliver({ type: 'network:stopped', sessionId: 's', watchId: 'w' })
    deliver({ type: 'network:started', sessionId: 's', watchId: 'w', requestId })
    deliver({ type: 'network:entry', sessionId: 's', watchId: 'w', entry: pending })
    expect(screen.getByRole('status')).toHaveTextContent('Capture stopped under backpressure')
    expect(screen.getByText('0 of 0 requests')).toBeVisible()
  })

  it('accepts a setup error addressed only to the pending request', () => {
    const { deliver, requestId } = mountInspector()
    deliver({ type: 'network:inspection-error', sessionId: 's', message: 'Old error', requestId: 'old' })
    expect(screen.getByRole('status')).toHaveTextContent('Starting capture')
    deliver({ type: 'network:inspection-error', sessionId: 's', message: 'Collector unavailable', requestId })
    deliver({ type: 'network:started', sessionId: 's', watchId: 'w', requestId })
    expect(screen.getByRole('status')).toHaveTextContent('Collector unavailable')
  })
})
