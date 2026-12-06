import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function HarPathField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <div className="grid gap-2">
    <Label htmlFor="network-har-path">Network HAR file</Label>
    <Input id="network-har-path" value={value} onChange={(e) => onChange(e.target.value)} maxLength={1024}
      placeholder="Library/Caches/tapflow/network.har" aria-describedby="network-har-help" />
    <p id="network-har-help" className="text-sm text-muted-foreground">
      Optional. Enter the path where your app writes its HAR file, relative to its iOS data container.
    </p>
  </div>
}
