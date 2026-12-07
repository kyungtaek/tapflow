import { useState, type ReactNode } from 'react'

const zoomLevels = [50, 75, 100, 125, 150, 200] as const

export function SimulatorDisplay({ children }: { children: ReactNode }) {
  const [zoom, setZoom] = useState(100)

  return (
    <div className="flex shrink-0 flex-col items-center gap-2">
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        Display zoom
        <select className="rounded-md border bg-background px-2 py-1 text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          value={zoom} onChange={event => setZoom(Number(event.target.value))}>
          {zoomLevels.map(percent => <option key={percent} value={percent}>{percent}%</option>)}
        </select>
      </label>
      <div style={{ zoom: zoom / 100 }}>{children}</div>
    </div>
  )
}
