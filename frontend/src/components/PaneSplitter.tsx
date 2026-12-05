import {
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

interface PaneSplitterProps {
  orientation: 'vertical' | 'horizontal'
  label: string
  valueNow: number
  valueMin: number
  valueMax: number
  onDragStart?: () => void
  onDragDelta: (deltaPx: number) => void
  onDragEnd?: () => void
  onStepPercent: (deltaPct: number) => void
  onReset: () => void
  className?: string
}

export function PaneSplitter({
  orientation,
  label,
  valueNow,
  valueMin,
  valueMax,
  onDragStart,
  onDragDelta,
  onDragEnd,
  onStepPercent,
  onReset,
  className = '',
}: PaneSplitterProps) {
  const isVertical = orientation === 'vertical'
  const [dragging, setDragging] = useState(false)
  const ptrRef = useRef<{
    active: boolean
    pointerId: number | null
    lastCoord: number
  }>({ active: false, pointerId: null, lastCoord: 0 })

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    ptrRef.current = {
      active: true,
      pointerId: e.pointerId,
      lastCoord: isVertical ? e.clientX : e.clientY,
    }
    setDragging(true)
    onDragStart?.()
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = ptrRef.current
    if (!st.active || st.pointerId !== e.pointerId) return
    const nextCoord = isVertical ? e.clientX : e.clientY
    const delta = nextCoord - st.lastCoord
    if (delta !== 0) {
      st.lastCoord = nextCoord
      onDragDelta(delta)
    }
  }

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = ptrRef.current
    if (!st.active || st.pointerId !== e.pointerId) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    st.active = false
    st.pointerId = null
    setDragging(false)
    onDragEnd?.()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isVertical) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        onStepPercent(-2)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        onStepPercent(2)
      } else if (e.key === 'Home') {
        e.preventDefault()
        onStepPercent(-(valueNow - valueMin))
      } else if (e.key === 'End') {
        e.preventDefault()
        onStepPercent(valueMax - valueNow)
      }
    } else {
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        onStepPercent(2)
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        onStepPercent(-2)
      } else if (e.key === 'Home') {
        e.preventDefault()
        onStepPercent(valueMax - valueNow)
      } else if (e.key === 'End') {
        e.preventDefault()
        onStepPercent(-(valueNow - valueMin))
      }
    }
  }

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuemin={Math.round(valueMin)}
      aria-valuemax={Math.round(valueMax)}
      aria-valuenow={Math.round(valueNow)}
      tabIndex={0}
      data-dragging={dragging ? 'true' : 'false'}
      title={`${label} (drag to resize, double-click to reset)`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
      className={`pane-splitter ${
        isVertical ? 'pane-splitter--vertical' : 'pane-splitter--horizontal'
      } ${className}`}
    >
      <span className="pane-splitter-line" aria-hidden="true" />
      <span className="pane-splitter-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </div>
  )
}
