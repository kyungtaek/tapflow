import { useRef } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { queryKeys } from '@/lib/queries'
import type { WorkspaceSettings } from '@/lib/types'

export function NetworkInspectionSetting({ enabled }: { enabled: boolean }) {
  const client = useQueryClient()
  const pending = useRef(false)
  const change = useMutation({
    mutationFn: async (allow: boolean) => {
      const form = new FormData()
      form.set('network_inspection_enabled', String(allow))
      const response = await fetch('/api/v1/settings', { method: 'PATCH', credentials: 'include', body: form })
      if (!response.ok) throw new Error('Update failed')
      return allow
    },
    onSuccess: async (allow) => {
      await client.cancelQueries({ queryKey: queryKeys.settings })
      client.setQueryData<WorkspaceSettings>(queryKeys.settings, (previous) =>
        previous ? { ...previous, network_inspection_enabled: allow } : previous)
      await client.invalidateQueries({ queryKey: queryKeys.settings })
    },
    onError: () => toast.error('Could not update network inspection'),
    onSettled: () => { pending.current = false },
  })
  return <Card>
    <CardHeader><CardTitle>Network inspection</CardTitle></CardHeader>
    <CardContent className="flex items-start justify-between gap-4">
      <div className="grid gap-1">
        <Label htmlFor="network-inspection">Allow network inspection</Label>
        <p className="text-sm text-muted-foreground" id="network-inspection-help">
          Let testers inspect their app’s HTTP requests and responses in supported iOS and Android QA sessions. Turning this off ends active captures.
        </p>
      </div>
      <Switch id="network-inspection" aria-describedby="network-inspection-help" checked={enabled}
        aria-disabled={change.isPending} onCheckedChange={(allow) => {
          if (pending.current) return
          pending.current = true
          change.mutate(allow)
        }} />
    </CardContent>
  </Card>
}
