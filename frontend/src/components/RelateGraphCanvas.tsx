import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Maximize2, Minus, Plus, RotateCcw } from 'lucide-react'
import { Orb } from '@/components/aicss/Orb'
import {
  RelateGraphEngine,
  toneForLabel,
  type GraphEdgeStyle,
  type GraphLayoutMode,
} from '../lib/relateGraph'
import type { NormalizedGraphEdge, NormalizedGraphNode } from '../types/api'

const LAYOUT_MODE_KEY = 'audit-trail.graphLayoutMode'

function readStoredLayoutMode(): GraphLayoutMode {
  try {
    return window.localStorage.getItem(LAYOUT_MODE_KEY) === 'classic'
      ? 'classic'
      : 'clean'
  } catch {
    return 'clean'
  }
}

function storeLayoutMode(mode: GraphLayoutMode): void {
  try {
    window.localStorage.setItem(LAYOUT_MODE_KEY, mode)
  } catch {
    /* storage unavailable: choice just is not remembered */
  }
}

interface RelateGraphCanvasProps {
  nodes: NormalizedGraphNode[]
  edges: NormalizedGraphEdge[]
  selectedKey: string | null
  loading?: boolean
  loadingMessage?: string | null
  canResetOverview?: boolean
  onResetOverview?: () => void
  onSelectNode: (node: NormalizedGraphNode | null) => void
}

export function RelateGraphCanvas({
  nodes,
  edges,
  selectedKey,
  loading = false,
  loadingMessage = null,
  canResetOverview = false,
  onResetOverview,
  onSelectNode,
}: RelateGraphCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<RelateGraphEngine | null>(null)

  const [hoveredNode, setHoveredNode] = useState<NormalizedGraphNode | null>(null)
  const [draggingNode, setDraggingNode] = useState(false)
  const [panning, setPanning] = useState(false)
  const [hasMovedNodes, setHasMovedNodes] = useState(false)
  const [edgeStyle, setEdgeStyle] = useState<GraphEdgeStyle>('curved')
  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>(readStoredLayoutMode)
  const layoutModeRef = useRef<GraphLayoutMode>(layoutMode)
  const selectedKeyRef = useRef<string | null>(selectedKey)
  const pointerStateRef = useRef<{
    active: boolean
    pointerId: number | null
    mode: 'drag-node' | 'pan-canvas' | null
    dragKey: string | null
    dragNode: NormalizedGraphNode | null
    startX: number
    startY: number
    lastX: number
    lastY: number
    moved: boolean
  }>({
    active: false,
    pointerId: null,
    mode: null,
    dragKey: null,
    dragNode: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
  })

  useEffect(() => {
    const canvas = canvasRef.current
    const stage = stageRef.current
    if (!canvas || !stage) return

    const engine = new RelateGraphEngine(canvas, stage)
    engine.setLayoutMode(layoutModeRef.current)
    engineRef.current = engine

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const factor = e.deltaY < 0 ? 1.12 : 0.89
      engine.zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top)
    }

    canvas.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      canvas.removeEventListener('wheel', handleWheel)
      engine.destroy()
      engineRef.current = null
    }
  }, [])

  useEffect(() => {
    setHasMovedNodes(false)
    engineRef.current?.setData(nodes, edges, selectedKeyRef.current)
  }, [nodes, edges])

  useEffect(() => {
    selectedKeyRef.current = selectedKey
    engineRef.current?.setSelectedKey(selectedKey)
  }, [selectedKey])

  useEffect(() => {
    engineRef.current?.setEdgeStyle(edgeStyle)
  }, [edgeStyle])

  useEffect(() => {
    layoutModeRef.current = layoutMode
    if (engineRef.current?.getLayoutMode() !== layoutMode) {
      engineRef.current?.setLayoutMode(layoutMode)
      setHasMovedNodes(false)
    }
  }, [layoutMode])

  const typeLegend = useMemo(() => {
    const counts = new Map<string, number>()
    for (const n of nodes) {
      const t = n.type || 'Node'
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    return Array.from(counts.entries()).map(([type, count]) => ({
      type,
      count,
      color: toneForLabel(type),
    }))
  }, [nodes])

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return
    const engine = engineRef.current
    const hit = engine ? engine.hitTest(e.clientX, e.clientY) : null
    e.currentTarget.setPointerCapture(e.pointerId)

    if (hit) {
      engine?.setDraggingKey(hit.key)
      pointerStateRef.current = {
        active: true,
        pointerId: e.pointerId,
        mode: 'drag-node',
        dragKey: hit.key,
        dragNode: hit,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false,
      }
      setDraggingNode(true)
      setPanning(false)
    } else {
      pointerStateRef.current = {
        active: true,
        pointerId: e.pointerId,
        mode: 'pan-canvas',
        dragKey: null,
        dragNode: null,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false,
      }
      setDraggingNode(false)
      setPanning(true)
    }
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const st = pointerStateRef.current
    const engine = engineRef.current
    if (!engine) return

    if (st.active && st.pointerId === e.pointerId) {
      const wasMoved = st.moved
      if (
        !wasMoved &&
        Math.hypot(e.clientX - st.startX, e.clientY - st.startY) >= 5
      ) {
        st.moved = true
      }
      if (st.moved) {
        const dx = wasMoved ? e.clientX - st.lastX : e.clientX - st.startX
        const dy = wasMoved ? e.clientY - st.lastY : e.clientY - st.startY
        if (st.mode === 'drag-node' && st.dragKey) {
          const movedNode = engine.moveNodeByScreenDelta(st.dragKey, dx, dy)
          if (movedNode) setHasMovedNodes(true)
        } else if (st.mode === 'pan-canvas') {
          engine.panBy(dx, dy)
        }
      }
      st.lastX = e.clientX
      st.lastY = e.clientY
      return
    }

    const hit = engine.hitTest(e.clientX, e.clientY)
    engine.setHoveredKey(hit?.key ?? null)
    setHoveredNode(hit)
  }

  const finishPointer = (
    e: ReactPointerEvent<HTMLCanvasElement>,
    allowClick: boolean,
  ) => {
    const st = pointerStateRef.current
    const engine = engineRef.current
    if (!st.active || st.pointerId !== e.pointerId) return

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const wasClick = allowClick && !st.moved
    const clickedNode = st.dragNode
    st.active = false
    st.pointerId = null
    st.mode = null
    st.dragKey = null
    st.dragNode = null
    engine?.setDraggingKey(null)
    setDraggingNode(false)
    setPanning(false)

    if (wasClick && engine) {
      const node = clickedNode ?? engine.hitTest(e.clientX, e.clientY)
      if (node && engine.isStackNode(node)) {
        // Fan-out stack card: click expands / collapses instead of inspecting.
        engine.toggleStack(node.key)
        setHasMovedNodes(false)
        return
      }
      onSelectNode(node)
    }
  }

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    finishPointer(e, true)
  }

  const handlePointerCancel = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    finishPointer(e, false)
  }

  const handlePointerLeave = () => {
    if (!pointerStateRef.current.active) {
      engineRef.current?.setHoveredKey(null)
      setHoveredNode(null)
    }
  }

  return (
    <div className="relative flex flex-col h-full min-h-[380px] bg-[var(--surface-0)]">
      {/* Graph Stage */}
      <div
        ref={stageRef}
        className="relative flex-1 min-h-0 overflow-hidden select-none"
      >
        <canvas
          ref={canvasRef}
          aria-label={`Interactive RelateGraph with ${nodes.length} nodes and ${edges.length} relationships`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onPointerLeave={handlePointerLeave}
          style={{
            cursor:
              draggingNode || panning
                ? 'grabbing'
                : hoveredNode
                  ? 'pointer'
                  : 'grab',
            touchAction: 'none',
          }}
          className="absolute inset-0 w-full h-full block"
        />

        {loading && nodes.length === 0 && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[var(--surface-0)]/95 p-6 text-center">
            <Orb variant="S5" size={28} label="Building RelateGraph" />
            <div className="space-y-1 max-w-sm">
              <p className="text-[13px] font-medium text-[var(--ink)] m-0">
                Building RelateGraph…
              </p>
              <p className="text-[11.5px] font-mono text-[var(--ink-muted)] m-0">
                {loadingMessage || 'Waiting for query results before plotting FEIs and records.'}
              </p>
            </div>
          </div>
        )}

        {!loading && nodes.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
            <p className="text-sm text-[var(--ink)] font-medium">
              No matching graph entities for this query.
            </p>
            <p className="mt-1 text-xs font-mono text-[var(--ink-muted)]">
              Run another question on the left or search RelateDB to visualize multi-hop evidence.
            </p>
          </div>
        )}

        {/* Top-Right Compact Zoom/Fit/Reset/Flow Toolbar */}
        {!(loading && nodes.length === 0) && (
        <div className="absolute top-3 right-3 z-10 flex items-center rounded-lg overflow-hidden border border-[var(--line-strong)] bg-[var(--surface-2)] shadow-sm">
          {canResetOverview && onResetOverview && (
            <button
              type="button"
              onClick={onResetOverview}
              className="px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3)] border-r border-[var(--line)] inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              Overview
            </button>
          )}
          <button
            type="button"
            onClick={() => engineRef.current?.zoomBy(0.85)}
            aria-label="Zoom out graph"
            className="p-1.5 text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3)] border-r border-[var(--line)] cursor-pointer transition-colors"
          >
            <Minus className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.zoomBy(1.18)}
            aria-label="Zoom in graph"
            className="p-1.5 text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3)] border-r border-[var(--line)] cursor-pointer transition-colors"
          >
            <Plus className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.resetView()}
            aria-label="Fit graph to view"
            className="px-2.5 py-1.5 text-[12px] font-medium text-[var(--brand)] hover:bg-[var(--surface-3)] inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <Maximize2 className="size-3" aria-hidden="true" />
            Fit
          </button>
          <button
            type="button"
            onClick={() => {
              engineRef.current?.resetLayout()
              setHasMovedNodes(false)
            }}
            aria-label="Reset node positions to canonical layout"
            title="Reset dragged nodes back to layered layout"
            className={`px-2.5 py-1.5 text-[12px] font-medium border-l border-[var(--line)] inline-flex items-center gap-1 cursor-pointer transition-colors ${
              hasMovedNodes
                ? 'text-[var(--brand)] hover:bg-[var(--surface-3)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3)]'
            }`}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            Reset
          </button>
          <button
            type="button"
            onClick={() => {
              const next: GraphLayoutMode = layoutMode === 'clean' ? 'classic' : 'clean'
              storeLayoutMode(next)
              setLayoutMode(next)
            }}
            aria-label={`Graph layout: ${layoutMode === 'clean' ? 'Clean' : 'Classic'}. Click to switch.`}
            aria-pressed={layoutMode === 'clean'}
            data-testid="graph-layout-toggle"
            data-layout-mode={layoutMode}
            title="Clean: crossing-minimised layered layout with grouped fan-outs. Classic: original layout."
            className={`px-2.5 py-1.5 text-[12px] font-medium border-l border-[var(--line)] inline-flex items-center cursor-pointer transition-colors ${
              layoutMode === 'clean'
                ? 'text-[var(--brand)] hover:bg-[var(--surface-3)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3)]'
            }`}
          >
            {layoutMode === 'clean' ? 'Clean' : 'Classic'}
          </button>
          <button
            type="button"
            onClick={() =>
              setEdgeStyle((prev) => (prev === 'curved' ? 'ortho' : 'curved'))
            }
            aria-label={`Edge routing mode: ${edgeStyle === 'curved' ? 'Curved' : 'Ortho'}. Click to switch.`}
            aria-pressed={edgeStyle === 'curved'}
            data-edge-style={edgeStyle}
            title="Curved: smooth flowing curves. Ortho: right-angle routes with rounded corners."
            className={`px-2.5 py-1.5 text-[12px] font-medium border-l border-[var(--line)] inline-flex items-center cursor-pointer transition-colors ${
              edgeStyle === 'curved'
                ? 'text-[var(--brand)] hover:bg-[var(--surface-3)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3)]'
            }`}
          >
            {edgeStyle === 'curved' ? 'Curved' : 'Ortho'}
          </button>
        </div>
        )}

        {/* Hover Status Hint */}
        {hoveredNode && !draggingNode && (
          <div className="pointer-events-none absolute bottom-3 left-3 z-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] px-2.5 py-1 text-[12px] text-[var(--ink)] shadow-sm">
            <span className="font-medium text-[var(--brand)]">{hoveredNode.type}</span>{' '}
            <span className="font-medium">{hoveredNode.name}</span>
            <span className="text-[var(--ink-muted)]">
              {' '}
              · {engineRef.current?.isStackNode(hoveredNode) ? 'click to expand / collapse' : 'click to inspect'} · drag to move
            </span>
          </div>
        )}
      </div>

      {/* Bottom Legend & Interaction Hint Strip */}
      <div className="border-t border-[var(--line)] bg-[var(--surface-1)] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
        <div className="flex flex-wrap items-center gap-3">
          {typeLegend.map((item) => (
            <span key={item.type} className="inline-flex items-center gap-1.5">
              <span
                className="size-2 rounded-[2px] inline-block shrink-0"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
              <span className="font-medium text-[var(--ink)]">{item.type}</span>
              <span className="font-mono tabular-nums">({item.count})</span>
            </span>
          ))}
        </div>
        <span className="text-[11px] text-[var(--ink-muted)]">
          Click node card for Inspector &amp; PDF · Drag nodes to rearrange · Scroll to zoom
        </span>
      </div>
    </div>
  )
}
