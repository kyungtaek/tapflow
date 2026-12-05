import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserInbound, BrowserToRelay, NetworkInspectionEntry } from '@tapflowio/protocol'
import { NetworkInspector } from '@/components/device/NetworkInspector'

describe('session network inspector', () => {
  it('clears the remote subscription and rejects old, foreign and revoked entries', async () => {
    const listeners = new Set<(msg: BrowserInbound) => void>()
    const listen = (fn: (msg: BrowserInbound) => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
    const send = vi.fn<(msg: BrowserToRelay) => boolean>(() => true)
    const deliver = (msg: BrowserInbound) => act(() => { for (const fn of listeners) fn(msg) })
    const latestRequest = () => {
      const msg = send.mock.calls.at(-1)?.[0]
      if (msg?.type !== 'network:subscribe') throw new Error('expected a subscription')
      return msg.requestId
    }
    const row: NetworkInspectionEntry = { id: 'id', startedAt: '2026-12-05T00:00:00Z', method: 'GET',
      url: 'https://example.test/probe', status: 200, requestHeaders: {}, responseHeaders: {} }
    render(<NetworkInspector sessionId="s" send={send} listen={listen} />)
    fireEvent.click(screen.getByRole('button', { name: 'Network traffic' }))
    const requestId = latestRequest()
    deliver({ type: 'network:started', sessionId: 's', watchId: 'old', requestId })
    deliver({ type: 'network:entry', sessionId: 's', watchId: 'old', entry: row })
    expect(await screen.findByText(row.url)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    const next = latestRequest()
    expect(next).not.toBe(requestId)
    deliver({ type: 'network:started', sessionId: 's', watchId: 'old', requestId })
    deliver({ type: 'network:entry', sessionId: 's', watchId: 'old', entry: row })
    deliver({ type: 'network:started', sessionId: 's', watchId: 'new', requestId: next })
    deliver({ type: 'network:entry', sessionId: 'elsewhere', watchId: 'new', entry: row })
    expect(screen.queryByText(row.url)).toBeNull()
    deliver({ type: 'network:entry', sessionId: 's', watchId: 'new', entry: row })
    expect(await screen.findByText(row.url)).toBeVisible()
    deliver({ type: 'network:stopped', sessionId: 's', watchId: 'new' })
    expect(screen.queryByText(row.url)).toBeNull()
    expect(screen.getByRole('button', { name: 'Save HAR' })).toBeDisabled()
  })
})
