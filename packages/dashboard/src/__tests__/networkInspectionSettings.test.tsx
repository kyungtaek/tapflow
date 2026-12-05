import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withQuery } from './withQuery'
import { NetworkInspectionSetting } from '@/components/settings/NetworkInspectionSetting'

afterEach(() => vi.unstubAllGlobals())

describe('network inspection settings', () => {
  it('saves the admin toggle through the settings API', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    vi.stubGlobal('fetch', fetch)
    render(withQuery(<NetworkInspectionSetting enabled={false} />))
    const toggle = screen.getByRole('switch', { name: 'Allow network inspection' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await act(async () => { fireEvent.click(toggle) })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/v1/settings', expect.objectContaining({ method: 'PATCH' })))
    const args = vi.mocked(globalThis.fetch).mock.calls[0]
    expect((args?.[1]?.body as FormData).get('network_inspection_enabled')).toBe('true')
  })
})
