import { useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Grip } from 'lucide-react'

interface Size { width: number; height: number }

export function ResizableSimulatorTools({ children, expanded }: { children: ReactNode; expanded: boolean }) {
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<({ x: number; y: number } & Size) | null>(null)
  const [size, setSize] = useState<Size | null>(null)
  const currentSize = () => ({
    width: panel.current?.offsetWidth || size?.width || 480,
    height: panel.current?.offsetHeight || size?.height || 640,
  })
  const resize = (width: number, height: number) => setSize({
    width: Math.max(300, Math.min(width, 960, window.innerWidth)),
    height: Math.max(280, Math.min(height, window.innerHeight - 96)),
  })

  return <div ref={panel} role="region" aria-label="Simulator tools" style={expanded && size ? size : undefined}
    className={cn('relative mt-3 shrink-0 rounded-xl border bg-background',
      expanded ? '[container-type:size] h-[640px] max-h-[max(280px,calc(100dvh-96px))] w-[clamp(300px,calc(100cqw-560px),480px)] pb-7' : 'w-[300px]')}>
    <div className="flex h-full flex-col gap-3 overflow-auto p-3.5 [&>*]:shrink-0">{children}</div>
    {expanded && <button type="button" aria-label="Resize simulator tools" title="Resize simulator tools (drag or use arrow keys)"
      className="absolute bottom-0.5 right-0.5 flex size-7 touch-none cursor-nwse-resize items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return
        drag.current = { x: event.clientX, y: event.clientY, ...currentSize() }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        const start = drag.current
        if (start && event.currentTarget.hasPointerCapture(event.pointerId)) {
          resize(start.width + event.clientX - start.x, start.height + event.clientY - start.y)
        }
      }}
      onLostPointerCapture={() => { drag.current = null }}
      onKeyDown={event => {
        const { width, height } = currentSize()
        switch (event.key) {
          case 'ArrowLeft': resize(width - 24, height); break
          case 'ArrowRight': resize(width + 24, height); break
          case 'ArrowUp': resize(width, height - 24); break
          case 'ArrowDown': resize(width, height + 24); break
          default: return
        }
        event.preventDefault()
        event.stopPropagation()
      }}>
      <Grip aria-hidden="true" className="size-4" />
    </button>}
  </div>
}
