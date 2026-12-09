import {
  analyzeGeometry,
  collapseFanout,
  computeCleanLayout,
  type GeometryStats,
  type GraphLayoutMode,
  type LayoutResult,
  type StackInfo,
  type ViewEdge,
  type ViewNode,
} from './graphLayout'
import type {
  GraphPayload,
  NormalizedGraphEdge,
  NormalizedGraphNode,
  RawGraphNode,
} from '../types/api'

const FONT_SANS =
  '"Noto Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'

export interface Palette {
  bg: string
  s2: string
  brandSoft: string
  ink: string
  mute: string
  line: string
  brand: string
  edgeMuted: string
  edgeHot: string
  danger: string
  warn: string
  tones: [string, string, string, string]
}

function readPalette(): Palette {
  const cs = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string) =>
    cs.getPropertyValue(name).trim() || fallback
  const mute = v('--ink-muted', '#a1a1aa')
  const brand = v('--brand', '#38bdf8')
  return {
    bg: v('--surface-0', '#111114'),
    s2: v('--surface-2', '#1f1f23'),
    brandSoft: v('--brand-soft', '#132836'),
    ink: v('--ink', '#f4f4f5'),
    mute,
    line: v('--line-strong', '#3f3f46'),
    brand,
    edgeMuted: v('--canvas-edge', mute),
    edgeHot: v('--canvas-edge-hot', brand),
    danger: v('--danger', '#fb7185'),
    warn: v('--warn', '#fbbf24'),
    tones: [
      brand,
      v('--rel', '#818cf8'),
      v('--brand-hover', '#bae6fd'),
      v('--success', '#4ade80'),
    ],
  }
}

/** Deterministic palette tone hash matching relatedb.ai LiveGraph (t*31+c >>> 0). */
export function toneForLabel(label: string, tones?: readonly string[]): string {
  const palette = tones ?? ['#8fe3e8', '#9aaaff', '#d6f7f8', '#1f5961']
  let h = 0
  for (const ch of label || 'x') {
    h = (h * 31 + ch.charCodeAt(0)) >>> 0
  }
  return palette[h % palette.length]
}

/** FDA Data Dashboard inspection classification carried on Inspection nodes (OAI/VAI/NAI). */
export function nodeClassification(node: {
  type?: string
  properties?: Record<string, unknown>
}): string | null {
  if (node.type !== 'Inspection') return null
  const raw = node.properties?.classification
  if (typeof raw !== 'string') return null
  const cls = raw.trim().toUpperCase()
  return cls === 'OAI' || cls === 'VAI' || cls === 'NAI' ? cls : null
}

/** Injunction / Seizure tag carried on ComplianceAction nodes (FDA Data Dashboard). */
export function nodeActionTag(node: {
  type?: string
  properties?: Record<string, unknown>
}): string | null {
  if (node.type !== 'ComplianceAction') return null
  const raw = node.properties?.action_type
  if (typeof raw !== 'string') return null
  const t = raw.trim().toLowerCase()
  return t === 'injunction' ? 'Injunction' : t === 'seizure' ? 'Seizure' : null
}

function compactCardLabel(raw: string, maxLen = 28): string {
  const clean = (raw || '').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

function cleanNodeProps(raw: RawGraphNode): Record<string, unknown> {
  const props: Record<string, unknown> = {}
  if (raw.properties && typeof raw.properties === 'object') {
    for (const [k, val] of Object.entries(raw.properties)) {
      if (k.toLowerCase().includes('embedding')) continue
      if (Array.isArray(val) && val.length > 32 && typeof val[0] === 'number') {
        continue
      }
      props[k] = val
    }
  }
  return props
}

/** Normalize either `{nodes, edges}` (agent) or `{nodes, relationships}` (/api/graph/*). */
export function normalizeGraphPayload(payload?: GraphPayload | null): {
  nodes: NormalizedGraphNode[]
  edges: NormalizedGraphEdge[]
} {
  if (!payload || !Array.isArray(payload.nodes)) {
    return { nodes: [], edges: [] }
  }

  const nodeMap = new Map<string, NormalizedGraphNode>()
  for (const raw of payload.nodes) {
    if (!raw) continue
    const key = String(raw.key || raw.id || '').trim()
    if (!key) continue

    const props = cleanNodeProps(raw)
    const type = String(raw.type || raw.label || 'Node').trim()
    const rawName = String(
      raw.name || raw.caption || props.name || props.caption || key,
    ).trim()

    const linkedInspId =
      raw.linked_inspection_id ??
      (typeof props.linked_inspection_id === 'string'
        ? props.linked_inspection_id
        : null)

    const inspId =
      (raw.inspection_id ??
        (props.inspection_id as string | undefined) ??
        linkedInspId) ||
      (type === 'Inspection'
        ? String(props.id || key.replace(/^Inspection:/, ''))
        : null)

    const feiRaw =
      raw.fei_number ??
      (props.fei_number as string | undefined) ??
      (props.fei as string | undefined) ??
      null

    const pdfPageRaw = raw.pdf_page ?? props.pdf_page
    const pdfPageEndRaw = raw.pdf_page_end ?? props.pdf_page_end
    const daysRaw = raw.days_after_483 ?? props.days_after_483

    const normalized: NormalizedGraphNode = {
      key,
      name: rawName,
      type,
      properties: props,
      inspection_id: inspId ? String(inspId) : null,
      linked_inspection_id: linkedInspId ? String(linkedInspId) : null,
      fei_number: feiRaw ? String(feiRaw).replace(/^FEI:/i, '') : null,
      pdf_stem:
        raw.pdf_stem ??
        (typeof props.pdf_stem === 'string' ? props.pdf_stem : null),
      pdf_page:
        typeof pdfPageRaw === 'number' && Number.isFinite(pdfPageRaw)
          ? pdfPageRaw
          : typeof pdfPageRaw === 'string' && /^\d+$/.test(pdfPageRaw)
            ? Number(pdfPageRaw)
            : null,
      pdf_page_end:
        typeof pdfPageEndRaw === 'number' && Number.isFinite(pdfPageEndRaw)
          ? pdfPageEndRaw
          : typeof pdfPageEndRaw === 'string' && /^\d+$/.test(pdfPageEndRaw)
            ? Number(pdfPageEndRaw)
            : null,
      pdf_available: Boolean(raw.pdf_available ?? props.pdf_available),
      fda_media_url:
        raw.fda_media_url ??
        (typeof props.fda_media_url === 'string' ? props.fda_media_url : null),
      source_url:
        raw.source_url ??
        (typeof props.source_url === 'string' ? props.source_url : null),
      days_after_483:
        typeof daysRaw === 'number' && Number.isFinite(daysRaw) ? daysRaw : null,
      text_preview:
        raw.text_preview ??
        (typeof props.text_preview === 'string' ? props.text_preview : null),
      has_local_text:
        typeof raw.has_local_text === 'boolean'
          ? raw.has_local_text
          : typeof props.has_local_text === 'boolean'
            ? props.has_local_text
            : undefined,
      issuing_office:
        raw.issuing_office ??
        (typeof props.issuing_office === 'string' ? props.issuing_office : null),
      subject:
        raw.subject ??
        (typeof props.subject === 'string' ? props.subject : null),
      marcs_id:
        raw.marcs_id ??
        (typeof props.marcs_id === 'string' ? props.marcs_id : null),
      warning_letter_id:
        raw.warning_letter_id ??
        (typeof props.warning_letter_id === 'string'
          ? props.warning_letter_id
          : null),
    }

    if (!nodeMap.has(key)) {
      nodeMap.set(key, normalized)
    }
  }

  const rawEdges = payload.edges ?? payload.relationships ?? []
  const edgeSeen = new Set<string>()
  const edges: NormalizedGraphEdge[] = []

  for (const edge of rawEdges) {
    if (!edge) continue
    const a = String(edge.a ?? edge.from ?? '').trim()
    const b = String(edge.b ?? edge.to ?? '').trim()
    const rel = String(edge.rel ?? edge.type ?? edge.caption ?? '').trim()
    if (!a || !b || !nodeMap.has(a) || !nodeMap.has(b)) continue
    const sig = `${a}|${b}|${rel}`
    if (edgeSeen.has(sig)) continue
    edgeSeen.add(sig)
    edges.push({ a, b, rel, properties: edge.properties })
  }

  return { nodes: Array.from(nodeMap.values()), edges }
}

export type GraphEdgeStyle = 'curved' | 'ortho'
export type { GraphLayoutMode } from './graphLayout'

interface EngineEdge {
  a: number
  b: number
  rel: string
  count?: number
}

function chipLabel(e: EngineEdge): string {
  return e.count && e.count > 1 && e.rel ? `${e.rel} ×${e.count}` : e.rel
}

interface Point2D {
  x: number
  y: number
}

interface CardBox {
  cx: number
  cy: number
  w: number
  h: number
}

interface CubicSegment {
  p0: Point2D
  cp1: Point2D
  cp2: Point2D
  p3: Point2D
}

interface EdgeState {
  e: EngineEdge
  A: CardBox
  B: CardBox
  hz: boolean
  sgn: number
  hot: boolean
  pa: number
  pb: number
  V: Array<[number, number]>
  S: Array<[number, number, number, number]>
}

interface RoutedEdge {
  e: EngineEdge
  pts: Array<[number, number]>
  hot: boolean
}

interface CurvedEdgeState {
  idx: number
  e: EngineEdge
  A: CardBox
  B: CardBox
  hz: boolean
  sgn: number
  hot: boolean
  pa: number
  pb: number
  pairRank: number
  pairCount: number
  segs: CubicSegment[]
}

const CHIP_SAMPLE_FRACTIONS = [0.5, 0.42, 0.58, 0.34, 0.66]

function evalCubic(seg: CubicSegment, t: number): Point2D {
  const mt = 1 - t
  const mt2 = mt * mt
  const t2 = t * t
  const w0 = mt2 * mt
  const w1 = 3 * mt2 * t
  const w2 = 3 * mt * t2
  const w3 = t2 * t
  return {
    x: w0 * seg.p0.x + w1 * seg.cp1.x + w2 * seg.cp2.x + w3 * seg.p3.x,
    y: w0 * seg.p0.y + w1 * seg.cp1.y + w2 * seg.cp2.y + w3 * seg.p3.y,
  }
}

function evalSegmentedCurveAt(segs: CubicSegment[], u: number): Point2D {
  if (!segs.length) return { x: 0, y: 0 }
  if (segs.length === 1) return evalCubic(segs[0], u)
  const scaled = Math.max(0, Math.min(segs.length - 1e-6, u * segs.length))
  const idx = Math.floor(scaled)
  return evalCubic(segs[idx], scaled - idx)
}

/** True when another card sits wholly between the two facing anchors. */
function wholeCardBetween(boxes: CardBox[], ia: number, ib: number): boolean {
  const a = boxes[ia]
  const b = boxes[ib]
  const left = a.cx < b.cx ? a : b
  const right = a.cx < b.cx ? b : a
  const x0 = left.cx + left.w / 2
  const x1 = right.cx - right.w / 2
  return boxes.some(
    (o, i) => i !== ia && i !== ib && o.cx - o.w / 2 > x0 + 4 && o.cx + o.w / 2 < x1 - 4,
  )
}

/** True when two cards sit in different columns, so a horizontal link can join them. */
function hasLinkGap(a: CardBox, b: CardBox): boolean {
  return a.cx + a.w / 2 + 12 < b.cx - b.w / 2 || b.cx + b.w / 2 + 12 < a.cx - a.w / 2
}

/** True when another card sits in a column strictly between the two cards. */
function layerSkips(boxes: CardBox[], ia: number, ib: number): boolean {
  const a = boxes[ia]
  const b = boxes[ib]
  const lo = Math.min(a.cx, b.cx)
  const hi = Math.max(a.cx, b.cx)
  return boxes.some((o, i) => i !== ia && i !== ib && o.cx > lo + 4 && o.cx < hi - 4)
}

/**
 * One smooth cubic chain through pts: centripetal Catmull-Rom converted to
 * Beziers (tangent continuous at every waypoint), horizontal at both ends.
 */
function flowCurve(pts: Point2D[], alpha = 0.5): CubicSegment[] {
  const n = pts.length
  const first = { x: 2 * pts[0].x - pts[1].x, y: pts[1].y }
  const last = { x: 2 * pts[n - 1].x - pts[n - 2].x, y: pts[n - 2].y }
  const P = [first, ...pts, last]
  const segs: CubicSegment[] = []
  for (let i = 0; i + 1 < n; i++) {
    const p0 = P[i]
    const p1 = P[i + 1]
    const p2 = P[i + 2]
    const p3 = P[i + 3]
    const d1 = Math.max(Math.hypot(p1.x - p0.x, p1.y - p0.y) ** alpha, 1e-3)
    const d2 = Math.max(Math.hypot(p2.x - p1.x, p2.y - p1.y) ** alpha, 1e-3)
    const d3 = Math.max(Math.hypot(p3.x - p2.x, p3.y - p2.y) ** alpha, 1e-3)
    const a1 = 2 * d1 * d1 + 3 * d1 * d2 + d2 * d2
    const a2 = 2 * d3 * d3 + 3 * d3 * d2 + d2 * d2
    const k1 = 3 * d1 * (d1 + d2)
    const k2 = 3 * d3 * (d3 + d2)
    let cp1 = {
      x: (d1 * d1 * p2.x - d2 * d2 * p0.x + a1 * p1.x) / k1,
      y: (d1 * d1 * p2.y - d2 * d2 * p0.y + a1 * p1.y) / k1,
    }
    let cp2 = {
      x: (d3 * d3 * p1.x - d2 * d2 * p3.x + a2 * p2.x) / k2,
      y: (d3 * d3 * p1.y - d2 * d2 * p3.y + a2 * p2.y) / k2,
    }
    if (i === 0) cp1 = { x: cp1.x, y: p1.y }
    if (i + 2 === n) cp2 = { x: cp2.x, y: p2.y }
    segs.push({ p0: p1, cp1, cp2, p3: p2 })
  }
  return segs
}

function curveHitsCard(segs: CubicSegment[], boxes: CardBox[], pad: number): boolean {
  const per = 28
  for (const sg of segs) {
    for (let i = 0; i <= per; i++) {
      const t = i / per
      if (sg === segs[0] && t < 0.05) continue
      if (sg === segs[segs.length - 1] && t > 0.95) continue
      const pt = evalCubic(sg, t)
      for (const b of boxes) {
        if (Math.abs(pt.x - b.cx) < b.w / 2 + pad && Math.abs(pt.y - b.cy) < b.h / 2 + pad)
          return true
      }
    }
  }
  return false
}

function paintSquareCap(c: CanvasRenderingContext2D, x: number, y: number): void {
  c.fillRect(x - 2.5, y - 2.5, 5, 5)
}

function paintArrowhead(
  c: CanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  angle: number,
): void {
  const len = 6
  const hw = 3.1
  c.save()
  c.translate(tipX, tipY)
  c.rotate(angle)
  c.beginPath()
  c.moveTo(0, 0)
  c.lineTo(-len, -hw)
  c.lineTo(-len, hw)
  c.closePath()
  c.fill()
  c.restore()
}

export class RelateGraphEngine {
  private canvas: HTMLCanvasElement
  private stage: HTMLElement
  private ctx: CanvasRenderingContext2D

  private srcNodes: NormalizedGraphNode[] = []
  private srcEdges: NormalizedGraphEdge[] = []
  private nodes: Array<ViewNode & { displayName: string }> = []
  private layoutMode: GraphLayoutMode = 'clean'
  private collapseEnabled = true
  private expanded: Set<string> = new Set()
  private stacks: Map<string, StackInfo> = new Map()
  private memberToStack: Map<string, string> = new Map()
  private cleanLayout: LayoutResult | null = null
  private cleanFailed = false
  private layoutToken = 0
  private layoutPromise: Promise<void> = Promise.resolve()
  private chipBundles: Set<string> = new Set()
  private edges: Array<EngineEdge> = []
  private birth: Record<string, number> = {}
  private target: Record<string, Point2D> = {}
  private drawn: Record<string, Point2D> = {}
  private pinned: Record<string, Point2D> = {}
  private lastBoxes: CardBox[] = []

  private width = 0
  private height = 0
  private scale = 1
  private userZoom = 1
  private panX = 0
  private panY = 0

  private hoveredKey: string | null = null
  private selectedKey: string | null = null
  private draggingKey: string | null = null
  private edgeStyle: GraphEdgeStyle = 'curved'
  private reducedMotion: boolean

  private resizeTimer: number | null = null
  private rafId: number | null = null
  private resizeObserver: ResizeObserver
  private themeObserver: MutationObserver

  constructor(canvas: HTMLCanvasElement, stage: HTMLElement) {
    this.canvas = canvas
    this.stage = stage
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Could not obtain 2D context for RelateGraph canvas.')
    }
    this.ctx = context
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer)
      this.resizeTimer = window.setTimeout(() => {
        this.resize()
        this.fit()
        this.scheduleDraw()
      }, 60)
    })
    this.resizeObserver.observe(stage)

    this.themeObserver = new MutationObserver(() => this.scheduleDraw())
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (this.layoutMode === 'clean' && this.nodes.length) this.requestCleanLayout()
        this.fit()
        this.scheduleDraw()
      })
    }

    this.resize()
  }

  destroy(): void {
    if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer)
    if (this.rafId !== null) cancelAnimationFrame(this.rafId)
    this.resizeObserver.disconnect()
    this.themeObserver.disconnect()
  }

  setSelectedKey(key: string | null): void {
    if (this.selectedKey === key) return
    this.selectedKey = key
    const stackKey = key ? this.memberToStack.get(key) : undefined
    if (stackKey && !this.expanded.has(stackKey)) {
      // Selecting a card hidden inside a stack reveals it.
      this.expanded.add(stackKey)
      this.pinned = {}
      this.rebuildView()
      return
    }
    this.scheduleDraw()
  }

  setHoveredKey(key: string | null): void {
    if (this.hoveredKey === key) return
    this.hoveredKey = key
    this.scheduleDraw()
  }

  setDraggingKey(key: string | null): void {
    if (this.draggingKey === key) return
    this.draggingKey = key
    this.scheduleDraw()
  }

  getEdgeStyle(): GraphEdgeStyle {
    return this.edgeStyle
  }

  setEdgeStyle(style: GraphEdgeStyle): void {
    if (this.edgeStyle === style) return
    this.edgeStyle = style
    this.scheduleDraw()
  }

  getScale(): number {
    return this.scale * this.userZoom
  }

  resetView(): void {
    this.userZoom = 1
    this.panX = 0
    this.panY = 0
    this.fit()
    this.scheduleDraw()
  }

  resetLayout(): void {
    this.pinned = {}
    this.userZoom = 1
    this.panX = 0
    this.panY = 0
    this.fit()
    this.scheduleDraw()
  }

  moveNodeByScreenDelta(key: string, dxScreen: number, dyScreen: number): boolean {
    const idx = this.nodes.findIndex((n) => n.key === key)
    if (idx < 0) return false
    const total = this.scale * this.userZoom || 1
    const cur = this.pinned[key] ?? this.target[key] ?? this.drawn[key]
    if (!cur) return false

    const desiredX = cur.x + dxScreen / total
    const desiredY = cur.y + dyScreen / total
    const clamped = this.resolveCardOverlap(idx, desiredX, desiredY, cur.x, cur.y)

    this.pinned[key] = clamped
    this.target[key] = clamped
    this.drawn[key] = { ...clamped }
    this.scheduleDraw()
    return true
  }

  private resolveCardOverlap(
    idx: number,
    desiredX: number,
    desiredY: number,
    prevX: number,
    prevY: number,
  ): Point2D {
    const CLEARANCE = 12
    const dragSize = this.nodeSize(this.nodes[idx])
    const hw = dragSize.w / 2
    const hh = dragSize.h / 2

    const otherBoxes = this.nodes.map((nd, j) => {
      if (j === idx) return null
      const pos = this.pinned[nd.key] ?? this.target[nd.key] ?? this.drawn[nd.key]
      if (!pos) return null
      const sz = this.nodeSize(nd)
      return { cx: pos.x, cy: pos.y, hw: sz.w / 2, hh: sz.h / 2 }
    })

    const hasOverlap = (cx: number, cy: number) =>
      otherBoxes.some(
        (ob) =>
          ob !== null &&
          Math.abs(cx - ob.cx) < hw + ob.hw + CLEARANCE - 0.5 &&
          Math.abs(cy - ob.cy) < hh + ob.hh + CLEARANCE - 0.5,
      )

    let x = desiredX
    let y = desiredY

    for (let iter = 0; iter < 5; iter++) {
      let adjusted = false
      for (const ob of otherBoxes) {
        if (!ob) continue
        const reqX = hw + ob.hw + CLEARANCE
        const reqY = hh + ob.hh + CLEARANCE
        const dx = x - ob.cx
        const dy = y - ob.cy
        const ox = reqX - Math.abs(dx)
        const oy = reqY - Math.abs(dy)
        if (ox > 0 && oy > 0) {
          adjusted = true
          if (ox < oy) {
            const dir = dx !== 0 ? Math.sign(dx) : prevX >= ob.cx ? 1 : -1
            x = ob.cx + dir * reqX
          } else {
            const dir = dy !== 0 ? Math.sign(dy) : prevY >= ob.cy ? 1 : -1
            y = ob.cy + dir * reqY
          }
        }
      }
      if (!adjusted) break
    }

    if (hasOverlap(x, y)) {
      if (!hasOverlap(desiredX, prevY)) {
        return { x: desiredX, y: prevY }
      }
      if (!hasOverlap(prevX, desiredY)) {
        return { x: prevX, y: desiredY }
      }
      return { x: prevX, y: prevY }
    }
    return { x, y }
  }

  zoomBy(factor: number, anchorX?: number, anchorY?: number): void {
    const cx = anchorX ?? this.width / 2
    const cy = anchorY ?? this.height / 2
    const prevTotal = this.scale * this.userZoom
    const nextUserZoom = Math.min(4.5, Math.max(0.5, this.userZoom * factor))
    const nextTotal = this.scale * nextUserZoom
    const worldX = (cx - this.panX) / prevTotal
    const worldY = (cy - this.panY) / prevTotal
    this.userZoom = nextUserZoom
    this.panX = cx - worldX * nextTotal
    this.panY = cy - worldY * nextTotal
    this.scheduleDraw()
  }

  panBy(dx: number, dy: number): void {
    this.panX += dx
    this.panY += dy
    this.scheduleDraw()
  }

  hitTest(clientX: number, clientY: number): NormalizedGraphNode | null {
    if (!this.nodes.length || !this.lastBoxes.length) return null
    const rect = this.canvas.getBoundingClientRect()
    const sx = clientX - rect.left
    const sy = clientY - rect.top
    const total = this.scale * this.userZoom
    const wx = (sx - this.panX) / total
    const wy = (sy - this.panY) / total

    const matchesBox = (box: CardBox | undefined) =>
      Boolean(
        box &&
          Math.abs(wx - box.cx) <= box.w / 2 &&
          Math.abs(wy - box.cy) <= box.h / 2,
      )

    // Prefer selected/hovered top-z nodes first, then reverse paint order
    for (const key of [this.selectedKey, this.hoveredKey]) {
      if (!key) continue
      const idx = this.nodes.findIndex((n) => n.key === key)
      if (idx >= 0 && matchesBox(this.lastBoxes[idx])) {
        return this.nodes[idx]
      }
    }

    for (let i = this.nodes.length - 1; i >= 0; i--) {
      if (matchesBox(this.lastBoxes[i])) {
        return this.nodes[i]
      }
    }
    return null
  }

  private nodeSize(node: {
    displayName: string
    type: string
    properties?: Record<string, unknown>
    stack?: StackInfo
  }): {
    w: number
    h: number
  } {
    const c = this.ctx
    c.font = `500 13.5px ${FONT_SANS}`
    const nameW = c.measureText(node.displayName).width * 1.06
    c.font = `500 11px ${FONT_SANS}`
    let typeW = c.measureText(node.type || '').width * 1.08
    const cls = nodeClassification(node)
    if (cls) {
      c.font = `600 10px ${FONT_SANS}`
      typeW += 6 + c.measureText(cls).width + 10
    }
    const badge = node.stack ? 40 : 0
    return { w: Math.max(108, Math.max(nameW, typeW) + 46 + badge), h: 46 }
  }

  resize(): void {
    this.width = this.stage.clientWidth
    this.height = this.stage.clientHeight
    if (!this.width || !this.height) return
    const dpr = Math.min(devicePixelRatio || 1, 2)
    this.canvas.width = this.width * dpr
    this.canvas.height = this.height * dpr
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.target = {}
    this.drawn = {}
    this.fit()
  }

  setData(
    nodes: NormalizedGraphNode[],
    edges: NormalizedGraphEdge[],
    selectedKey?: string | null,
  ): void {
    const prevKeys = new Set(this.srcNodes.map((n) => n.key))
    const nextKeys = new Set(nodes.map((n) => n.key))
    const sameGraph =
      prevKeys.size === nextKeys.size && nodes.every((n) => prevKeys.has(n.key))
    if (!sameGraph) {
      this.pinned = {}
      this.expanded = new Set()
    }
    this.srcNodes = nodes
    this.srcEdges = edges
    if (selectedKey !== undefined) {
      this.selectedKey = selectedKey
    }
    this.rebuildView()
  }

  /** Rebuild the drawn graph (collapse + edge index) from the source data. */
  private rebuildView(): void {
    const now = performance.now()
    const nextBirth: Record<string, number> = {}
    const nextDrawn: Record<string, Point2D> = {}

    let viewNodes: ViewNode[] = this.srcNodes
    let viewEdges: ViewEdge[] = this.srcEdges
    this.stacks = new Map()
    this.memberToStack = new Map()
    if (this.layoutMode === 'clean' && this.collapseEnabled) {
      let v = collapseFanout(this.srcNodes, this.srcEdges, this.expanded)
      // A selected member inside a collapsed stack must stay visible.
      const hidden = this.selectedKey
        ? v.memberToStack.get(this.selectedKey)
        : undefined
      if (hidden && !v.stacks.get(hidden)?.expanded) {
        this.expanded.add(hidden)
        v = collapseFanout(this.srcNodes, this.srcEdges, this.expanded)
      }
      viewNodes = v.nodes
      viewEdges = v.edges
      this.stacks = v.stacks
      this.memberToStack = v.memberToStack
    }

    this.nodes = viewNodes.map((n) => {
      const birthTime = this.birth[n.key] ?? now
      nextBirth[n.key] = birthTime
      if (this.drawn[n.key]) {
        nextDrawn[n.key] = this.drawn[n.key]
      }
      return {
        ...n,
        displayName: n.stack ? n.name : compactCardLabel(n.name, 26),
      }
    })
    this.birth = nextBirth
    this.drawn = nextDrawn

    const indexOf: Record<string, number> = {}
    this.nodes.forEach((n, i) => {
      indexOf[n.key] = i
    })

    const edgeSeen = new Set<string>()
    this.edges = []
    for (const e of viewEdges) {
      const a = indexOf[e.a]
      const b = indexOf[e.b]
      if (a === undefined || b === undefined) continue
      const sig = `${a}|${b}|${e.rel}`
      if (edgeSeen.has(sig)) continue
      edgeSeen.add(sig)
      this.edges.push({ a, b, rel: e.rel || '', count: e.count })
    }

    if (this.selectedKey && !(this.selectedKey in indexOf)) {
      this.selectedKey = null
    }

    this.userZoom = 1
    this.panX = 0
    this.panY = 0
    this.cleanLayout = null
    this.cleanFailed = false
    if (this.layoutMode === 'clean') {
      this.requestCleanLayout()
    } else {
      this.layoutToken++
      this.layoutPromise = Promise.resolve()
    }
    this.fit()
    this.scheduleDraw()
  }

  private requestCleanLayout(): void {
    const token = ++this.layoutToken
    const input = {
      nodes: this.nodes.map((nd) => ({ type: nd.type, ...this.nodeSize(nd) })),
      edges: this.edges.map((e) => ({ a: e.a, b: e.b })),
    }
    this.layoutPromise = computeCleanLayout(input)
      .then((res) => {
        if (token !== this.layoutToken) return
        this.cleanLayout = res
        this.fit()
        // Layout changes are instant (routes match the cards), no glide.
        this.nodes.forEach((nd) => {
          const t = this.target[nd.key]
          if (t) this.drawn[nd.key] = { ...t }
        })
        this.scheduleDraw()
      })
      .catch(() => {
        if (token !== this.layoutToken) return
        this.cleanFailed = true
        this.fit()
        this.scheduleDraw()
      })
  }

  /**
   * Headless measurement used by the layout tests: lays the graph out in the
   * given mode, runs the real edge renderer against a recording context and
   * counts edge-edge crossings and edge-through-card hits.
   */
  static async measure(
    nodes: NormalizedGraphNode[],
    edges: NormalizedGraphEdge[],
    mode: GraphLayoutMode,
    opts: { style?: GraphEdgeStyle; collapse?: boolean } = {},
  ): Promise<GeometryStats> {
    const canvas = document.createElement('canvas')
    const stage = document.createElement('div')
    Object.defineProperty(stage, 'clientWidth', { value: 1600 })
    Object.defineProperty(stage, 'clientHeight', { value: 900 })
    const eng = new RelateGraphEngine(canvas, stage)
    try {
      eng.reducedMotion = true
      eng.edgeStyle = opts.style ?? 'curved'
      eng.collapseEnabled = opts.collapse !== false
      eng.layoutMode = mode
      eng.setData(nodes, edges)
      await eng.layoutReady()
      if (mode === 'clean' && eng.cleanFailed) throw new Error('ELK layout failed')

      const real = eng.ctx
      const lines: Array<Array<[number, number]>> = []
      let cur: Array<[number, number]> = []
      const sample = (
        from: [number, number],
        pts: number[],
      ): Array<[number, number]> => {
        const out: Array<[number, number]> = []
        const n = 24
        for (let i = 1; i <= n; i++) {
          const t = i / n
          const mt = 1 - t
          if (pts.length === 6) {
            out.push([
              mt ** 3 * from[0] + 3 * mt * mt * t * pts[0] + 3 * mt * t * t * pts[2] + t ** 3 * pts[4],
              mt ** 3 * from[1] + 3 * mt * mt * t * pts[1] + 3 * mt * t * t * pts[3] + t ** 3 * pts[5],
            ])
          } else {
            out.push([
              mt * mt * from[0] + 2 * mt * t * pts[0] + t * t * pts[2],
              mt * mt * from[1] + 2 * mt * t * pts[1] + t * t * pts[3],
            ])
          }
        }
        return out
      }
      const rec = new Proxy(real, {
        get(target, prop) {
          const val = Reflect.get(target, prop, target)
          if (typeof val !== 'function') return val
          return (...args: number[]) => {
            switch (prop) {
              case 'beginPath':
                cur = []
                break
              case 'moveTo':
                cur = [[args[0], args[1]]]
                break
              case 'lineTo':
                cur.push([args[0], args[1]])
                break
              case 'bezierCurveTo':
              case 'quadraticCurveTo':
                if (cur.length) cur.push(...sample(cur[cur.length - 1], args))
                break
              case 'stroke':
                if (cur.length >= 2) lines.push(cur)
                cur = []
                break
              default:
            }
            return (val as (...a: number[]) => unknown).apply(target, args)
          }
        },
        set(target, prop, value) {
          return Reflect.set(target, prop, value, target)
        },
      })
      eng.ctx = rec
      eng.draw(performance.now())
      eng.ctx = real
      return analyzeGeometry(eng.lastBoxes, lines)
    } finally {
      eng.destroy()
    }
  }

  /** Resolves once the current layout (if async) has been applied. */
  async layoutReady(): Promise<void> {
    for (;;) {
      const current = this.layoutPromise
      await current
      if (current === this.layoutPromise) return
    }
  }

  getLayoutMode(): GraphLayoutMode {
    return this.layoutMode
  }

  setLayoutMode(mode: GraphLayoutMode): void {
    if (this.layoutMode === mode) return
    this.layoutMode = mode
    this.pinned = {}
    if (this.srcNodes.length) this.rebuildView()
  }

  isStackNode(node: { key: string } | null | undefined): boolean {
    return Boolean(node && this.stacks.has(node.key))
  }

  /** Expand or collapse a fan-out stack card. */
  toggleStack(key: string): boolean {
    if (!this.stacks.has(key)) return false
    if (this.expanded.has(key)) this.expanded.delete(key)
    else this.expanded.add(key)
    this.pinned = {}
    this.rebuildView()
    return true
  }

  private useClean(): boolean {
    return this.layoutMode === 'clean' && this.cleanLayout !== null
  }

  private cleanWorld(): ReturnType<RelateGraphEngine['computeWorldLayout']> {
    const lay = this.cleanLayout!
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    this.nodes.forEach((nd, i) => {
      const p = lay.positions[i]
      const s = this.nodeSize(nd)
      minX = Math.min(minX, p.x - s.w / 2)
      maxX = Math.max(maxX, p.x + s.w / 2)
      minY = Math.min(minY, p.y - s.h / 2)
      maxY = Math.max(maxY, p.y + s.h / 2)
    })
    return {
      positions: lay.positions,
      minX: minX - 48,
      maxX: maxX + 48,
      minY: minY - 48,
      maxY: maxY + 48,
    }
  }

  private computeWorldLayout(): {
    positions: Point2D[]
    minX: number
    maxX: number
    minY: number
    maxY: number
  } {
    const nodes = this.nodes
    const edges = this.edges
    const n = nodes.length
    if (!n) {
      return { positions: [], minX: 0, maxX: 0, minY: 0, maxY: 0 }
    }

    const PAD_X = 48
    const PAD_Y = 48
    const COL_GAP = 220
    const CARD_H = 46
    const ROW_PITCH = 80 // 46px card height + 34px guaranteed open gap
    const COMPONENT_GAP = 72 // extra open vertical separation between individual 483 clusters

    const sizes = nodes.map((nd) => this.nodeSize(nd))
    const depth = nodes.map(() => 0)
    for (let pass = 0; pass < Math.min(n, 6); pass++) {
      let changed = false
      for (const e of edges) {
        if (e.a !== e.b && depth[e.a] + 1 < n && depth[e.b] < depth[e.a] + 1) {
          depth[e.b] = depth[e.a] + 1
          changed = true
        }
      }
      if (!changed) break
    }

    const layerCount = Math.max(...depth) + 1
    const adj: number[][] = nodes.map(() => [])
    edges.forEach((e) => {
      adj[e.a].push(e.b)
      adj[e.b].push(e.a)
    })

    // Global column X coordinates so all bands align cleanly left-to-right with generous COL_GAP
    const allLayers: number[][] = Array.from({ length: layerCount }, () => [])
    nodes.forEach((_, i) => allLayers[depth[i]].push(i))
    const colMaxW = allLayers.map((L) =>
      L.length ? Math.max(...L.map((idx) => sizes[idx].w)) : 104,
    )
    const layerX: number[] = new Array(layerCount).fill(0)
    layerX[0] = PAD_X + colMaxW[0] / 2
    for (let li = 1; li < layerCount; li++) {
      layerX[li] =
        layerX[li - 1] + colMaxW[li - 1] / 2 + COL_GAP + colMaxW[li] / 2
    }

    // Partition into connected components so each individual 483 cluster gets its own clean vertical band
    const visited = new Uint8Array(n)
    const components: number[][] = []
    for (let i = 0; i < n; i++) {
      if (visited[i]) continue
      const comp: number[] = []
      const queue: number[] = [i]
      visited[i] = 1
      while (queue.length) {
        const cur = queue.shift()!
        comp.push(cur)
        for (const nb of adj[cur]) {
          if (!visited[nb]) {
            visited[nb] = 1
            queue.push(nb)
          }
        }
      }
      components.push(comp)
    }
    // Larger clusters first, preserving original node order as tie-breaker
    components.sort((a, b) => b.length - a.length || a[0] - b[0])

    const y = new Array<number>(n).fill(0)
    let cursorY = PAD_Y

    for (const comp of components) {
      const compLayers: number[][] = Array.from({ length: layerCount }, () => [])
      for (const idx of comp) {
        compLayers[depth[idx]].push(idx)
      }

      const order: Record<number, number> = {}
      const reindex = () =>
        compLayers.forEach((L) =>
          L.forEach((idx, t) => {
            order[idx] = t
          }),
        )
      reindex()

      const bary = (idx: number, filter: (j: number) => boolean) => {
        const nb = adj[idx].filter(filter)
        return nb.length
          ? nb.reduce((s, j) => s + order[j], 0) / nb.length
          : order[idx]
      }

      for (let pass = 0; pass < 3; pass++) {
        for (let li = 1; li < layerCount; li++) {
          compLayers[li].sort(
            (a, b) =>
              bary(a, (j) => depth[j] < li) - bary(b, (j) => depth[j] < li),
          )
          reindex()
        }
        for (let li = layerCount - 2; li >= 0; li--) {
          compLayers[li].sort(
            (a, b) =>
              bary(a, (j) => depth[j] > li) - bary(b, (j) => depth[j] > li),
          )
          reindex()
        }
      }

      const maxCompLayerLen = Math.max(1, ...compLayers.map((L) => L.length))
      const loBound = cursorY + CARD_H / 2
      const maxSpan = Math.max(0, (maxCompLayerLen - 1) * ROW_PITCH)
      const hiBound = loBound + maxSpan
      const midY = (loBound + hiBound) / 2

      compLayers.forEach((L) => {
        if (!L.length) return
        const start = midY - ((L.length - 1) * ROW_PITCH) / 2
        L.forEach((idx, t) => {
          y[idx] = start + t * ROW_PITCH
        })
      })

      const refine = (li: number, filter: (j: number) => boolean) => {
        const L = compLayers[li]
        if (!L.length) return
        const mean = L.map((idx) => {
          const nb = adj[idx].filter(filter)
          return nb.length
            ? nb.reduce((s, j) => s + y[j], 0) / nb.length
            : y[idx]
        })

        const out = new Array<number>(L.length)
        out[0] = Math.max(loBound, mean[0])
        for (let t = 1; t < L.length; t++) {
          out[t] = Math.max(mean[t], out[t - 1] + ROW_PITCH)
        }

        if (out[L.length - 1] > hiBound) {
          out[L.length - 1] = hiBound
          for (let t = L.length - 2; t >= 0; t--) {
            out[t] = Math.min(out[t], out[t + 1] - ROW_PITCH)
          }
        }

        L.forEach((idx, t) => {
          y[idx] = out[t]
        })
      }

      for (let pass = 0; pass < 2; pass++) {
        for (let li = 1; li < layerCount; li++) refine(li, (j) => depth[j] < li)
        for (let li = layerCount - 2; li >= 0; li--)
          refine(li, (j) => depth[j] > li)
      }

      const compBottom = hiBound + CARD_H / 2
      cursorY = compBottom + COMPONENT_GAP
    }

    const positions: Point2D[] = new Array(n)
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity

    allLayers.forEach((L, li) =>
      L.forEach((idx) => {
        const cx = layerX[li]
        const cy = y[idx]
        positions[idx] = { x: cx, y: cy }
        const hw = sizes[idx].w / 2
        const hh = sizes[idx].h / 2
        if (cx - hw < minX) minX = cx - hw
        if (cx + hw > maxX) maxX = cx + hw
        if (cy - hh < minY) minY = cy - hh
        if (cy + hh > maxY) maxY = cy + hh
      }),
    )

    return {
      positions,
      minX: minX - PAD_X,
      maxX: maxX + PAD_X,
      minY: minY - PAD_Y,
      maxY: maxY + PAD_Y,
    }
  }

  fit(): void {
    if (!this.width || !this.height || !this.nodes.length) return
    const lay = this.useClean() ? this.cleanWorld() : this.computeWorldLayout()

    const nextTarget: Record<string, Point2D> = {}
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity

    this.nodes.forEach((nd, i) => {
      const slot = this.pinned[nd.key] ?? lay.positions[i]
      if (!slot) return
      nextTarget[nd.key] = slot
      const sz = this.nodeSize(nd)
      const hw = sz.w / 2
      const hh = sz.h / 2
      if (slot.x - hw < minX) minX = slot.x - hw
      if (slot.x + hw > maxX) maxX = slot.x + hw
      if (slot.y - hh < minY) minY = slot.y - hh
      if (slot.y + hh > maxY) maxY = slot.y + hh
    })

    const PAD = 36
    const bMinX = Number.isFinite(minX) ? minX - PAD : lay.minX
    const bMaxX = Number.isFinite(maxX) ? maxX + PAD : lay.maxX
    const bMinY = Number.isFinite(minY) ? minY - PAD : lay.minY
    const bMaxY = Number.isFinite(maxY) ? maxY + PAD : lay.maxY

    const TOP_INSET = 64
    const BOT_INSET = 42
    const availW = Math.max(120, this.width - 24)
    const availH = Math.max(120, this.height - TOP_INSET - BOT_INSET)

    const worldW = Math.max(1, bMaxX - bMinX)
    const worldH = Math.max(1, bMaxY - bMinY)
    const rawScale = Math.min(1, availW / worldW, availH / worldH)
    this.scale = Math.min(1, Math.max(0.18, rawScale))
    this.userZoom = 1

    const worldCenterX = (bMinX + bMaxX) / 2
    const worldCenterY = (bMinY + bMaxY) / 2
    this.panX = this.width / 2 - worldCenterX * this.scale
    this.panY = TOP_INSET + availH / 2 - worldCenterY * this.scale

    this.target = nextTarget
  }

  private scheduleDraw(): void {
    if (this.rafId !== null) return
    this.rafId = requestAnimationFrame((t) => {
      this.rafId = null
      this.draw(t)
    })
  }

  private draw(now = performance.now()): void {
    const c = this.ctx
    const W = this.width
    const H = this.height
    if (!W || !H) return

    const pal = readPalette()
    const nodes = this.nodes
    const edges = this.edges

    c.clearRect(0, 0, W, H)
    c.fillStyle = pal.bg
    c.fillRect(0, 0, W, H)

    if (!nodes.length) return
    // Clean layout is async: show the stage empty until ELK has answered.
    if (this.layoutMode === 'clean' && !this.cleanLayout && !this.cleanFailed) {
      return
    }
    this.chipBundles = new Set()

    c.textAlign = 'center'
    c.save()
    c.translate(this.panX, this.panY)
    c.scale(this.scale * this.userZoom, this.scale * this.userZoom)

    let moving = false
    const boxes: CardBox[] = nodes.map((nd) => {
      const t = this.target[nd.key] || { x: W / 2, y: H / 2 }
      const p =
        this.drawn[nd.key] || (this.drawn[nd.key] = { x: t.x, y: t.y })
      if (this.reducedMotion || this.draggingKey === nd.key) {
        p.x = t.x
        p.y = t.y
      } else {
        p.x += (t.x - p.x) * 0.16
        p.y += (t.y - p.y) * 0.16
        if (Math.abs(t.x - p.x) + Math.abs(t.y - p.y) > 0.6) moving = true
      }
      const s = this.nodeSize(nd)
      return { cx: p.x, cy: p.y, w: s.w, h: s.h }
    })
    this.lastBoxes = boxes

    const labelChips: Array<[number, number, number]> = []
    const draggingIdx = this.draggingKey
      ? nodes.findIndex((nd) => nd.key === this.draggingKey)
      : -1
    const hoveredIdx = this.hoveredKey
      ? nodes.findIndex((nd) => nd.key === this.hoveredKey)
      : -1
    const selectedIdx = this.selectedKey
      ? nodes.findIndex((nd) => nd.key === this.selectedKey)
      : -1
    const focusIndex =
      draggingIdx >= 0
        ? draggingIdx
        : hoveredIdx >= 0
          ? hoveredIdx
          : selectedIdx >= 0
            ? selectedIdx
            : nodes.reduce(
                (best, nd, i) =>
                  (this.birth[nd.key] || 0) >= (this.birth[nodes[best].key] || 0)
                    ? i
                    : best,
                0,
              )
    const hasExplicitFocus =
      draggingIdx >= 0 || hoveredIdx >= 0 || selectedIdx >= 0

    // Clean mode: edges follow the ELK routes while a card still sits where ELK
    // put it; edges touching a dragged / gliding card fall back to live routing.
    let liveEdges: EngineEdge[] = edges
    const flowItems: Array<{
      e: EngineEdge
      route: Array<[number, number]> | null
      rev?: boolean
    }> = []
    if (this.useClean()) {
      const lay = this.cleanLayout!
      const routed: RoutedEdge[] = []
      const linkEdges: EngineEdge[] = []
      const busEdges: EngineEdge[] = []
      liveEdges = []
      const isForward = (a: CardBox, b: CardBox) =>
        a.cx + a.w / 2 + 12 < b.cx - b.w / 2
      edges.forEach((e, idx) => {
        const route = lay.routes[idx]
        const A = boxes[e.a]
        const B = boxes[e.b]
        const adjacent =
          !!A && !!B && hasLinkGap(A, B) && !layerSkips(boxes, e.a, e.b)
        if (this.edgeStyle === 'curved' && !!A && !!B && hasLinkGap(A, B) && !wholeCardBetween(boxes, e.a, e.b)) {
          linkEdges.push(e)
          return
        }
        if (this.edgeStyle === 'ortho' && adjacent) {
          busEdges.push(e)
          return
        }
        const pa = lay.positions[e.a]
        const pb = lay.positions[e.b]
        const settled =
          route &&
          A &&
          B &&
          Math.hypot(A.cx - pa.x, A.cy - pa.y) < 0.75 &&
          Math.hypot(B.cx - pb.x, B.cy - pb.y) < 0.75
        if (route && settled) {
          if (this.edgeStyle === 'curved' && isForward(A, B)) {
            flowItems.push({ e, route })
            return
          }
          if (this.edgeStyle === 'curved' && isForward(B, A)) {
            flowItems.push({ e, route, rev: true })
            return
          }
          routed.push({
            e,
            pts: route,
            hot: e.a === focusIndex || e.b === focusIndex,
          })
        } else if (this.edgeStyle === 'curved' && A && B && isForward(A, B)) {
          flowItems.push({ e, route: null })
        } else if (this.edgeStyle === 'curved' && A && B && isForward(B, A)) {
          flowItems.push({ e, route: null, rev: true })
        } else {
          liveEdges.push(e)
        }
      })
      this.drawBusEdgesAndChips(
        c,
        pal,
        busEdges,
        boxes,
        focusIndex,
        hasExplicitFocus,
        labelChips,
      )
      this.drawLinkEdgesAndChips(
        c,
        pal,
        linkEdges,
        boxes,
        focusIndex,
        hasExplicitFocus,
        labelChips,
      )
      this.drawFlowEdgesAndChips(
        c,
        pal,
        flowItems,
        routed,
        boxes,
        focusIndex,
        hasExplicitFocus,
        labelChips,
      )
      this.drawRoutedEdgesAndChips(
        c,
        pal,
        routed,
        boxes,
        hasExplicitFocus,
        labelChips,
      )
    }

    if (liveEdges.length) {
      if (this.edgeStyle === 'curved') {
        this.drawCurvedEdgesAndChips(
          c,
          pal,
          liveEdges,
          boxes,
          focusIndex,
          hasExplicitFocus,
          labelChips,
        )
      } else {
        this.drawOrthoEdgesAndChips(
          c,
          pal,
          liveEdges,
          boxes,
          focusIndex,
          hasExplicitFocus,
          labelChips,
        )
      }
    }

    // Paint node cards with 260ms quantized entry animation (hovered/selected on top)
    let animating = false
    const paintOrder = nodes
      .map((nd, i) => ({ nd, i }))
      .sort((a, b) => {
        const aTop =
          a.nd.key === this.selectedKey ||
          a.nd.key === this.hoveredKey ||
          a.nd.key === this.draggingKey
            ? 1
            : 0
        const bTop =
          b.nd.key === this.selectedKey ||
          b.nd.key === this.hoveredKey ||
          b.nd.key === this.draggingKey
            ? 1
            : 0
        return aTop - bTop
      })

    paintOrder.forEach(({ nd, i }) => {
      const prog = this.reducedMotion
        ? 1
        : Math.min(1, (now - (this.birth[nd.key] || 0)) / 260)
      if (prog < 1) animating = true
      const q = this.reducedMotion ? 1 : Math.ceil(prog * 4) / 4
      const { cx, cy, w, h } = boxes[i]
      const sc = 0.86 + 0.14 * q
      const isSelected = nd.key === this.selectedKey
      const isDragging = nd.key === this.draggingKey
      const isHovered = nd.key === this.hoveredKey
      const isFocusDefault =
        !this.selectedKey &&
        !this.hoveredKey &&
        !this.draggingKey &&
        i === focusIndex

      c.save()
      c.globalAlpha = q
      c.translate(cx, cy)
      c.scale(sc, sc)

      if (nd.stack && !nd.stack.expanded) {
        // Two faux cards peeking above the main card read as a stack.
        for (const k of [2, 1]) {
          c.fillStyle = pal.s2
          c.strokeStyle = pal.line
          c.lineWidth = 1
          c.beginPath()
          c.roundRect(-w / 2 + k * 5, -h / 2 - k * 4, w - k * 10, h, 8)
          c.fill()
          c.stroke()
        }
      }

      c.fillStyle = isSelected || isDragging ? pal.brandSoft : pal.s2
      c.beginPath()
      c.roundRect(-w / 2, -h / 2, w, h, 8)
      c.fill()

      c.strokeStyle =
        isSelected || isDragging
          ? pal.brand
          : isHovered || isFocusDefault
            ? pal.ink
            : pal.line
      c.lineWidth = isSelected || isDragging ? 1.5 : 1
      c.beginPath()
      c.roundRect(-w / 2 + 0.5, -h / 2 + 0.5, w - 1, h - 1, 8)
      c.stroke()

      c.fillStyle = toneForLabel(nd.type, pal.tones)
      c.beginPath()
      c.roundRect(-w / 2 + 14, -h / 2 + 15, 8, 8, 2.5)
      c.fill()

      c.textAlign = 'left'
      c.fillStyle = isSelected ? pal.brand : pal.ink
      c.font = `500 13.5px ${FONT_SANS}`
      c.fillText(nd.displayName, -w / 2 + 32, -3)

      c.fillStyle = pal.mute
      c.font = `500 11px ${FONT_SANS}`
      c.fillText(nd.type || '', -w / 2 + 32, 13)

      // Classification tag (FDA Data Dashboard OAI/VAI/NAI) on Inspection cards.
      const cls = nodeClassification(nd) ?? nodeActionTag(nd)
      if (cls) {
        c.font = `500 11px ${FONT_SANS}`
        const typeW = c.measureText(nd.type || '').width * 1.08
        c.font = `600 10px ${FONT_SANS}`
        const tagW = c.measureText(cls).width + 10
        const tagX = -w / 2 + 32 + typeW + 6
        const tagColor =
          cls === 'OAI' || cls === 'Injunction' || cls === 'Seizure'
            ? pal.danger
            : cls === 'VAI'
              ? pal.warn
              : pal.mute
        c.save()
        c.globalAlpha = q * 0.16
        c.fillStyle = tagColor
        c.beginPath()
        c.roundRect(tagX, 13 - 10, tagW, 14, 4)
        c.fill()
        c.restore()
        c.strokeStyle = tagColor
        c.lineWidth = 1
        c.beginPath()
        c.roundRect(tagX + 0.5, 13 - 10 + 0.5, tagW - 1, 13, 4)
        c.stroke()
        c.fillStyle = tagColor
        c.fillText(cls, tagX + 5, 13)
      }
      if (nd.stack) {
        // Count badge (brand outline while the stack is expanded).
        const txt = `×${nd.stack.count}`
        c.font = `600 11px ${FONT_SANS}`
        const bw = c.measureText(txt).width + 14
        const bx = w / 2 - 10 - bw
        c.fillStyle = pal.bg
        c.beginPath()
        c.roundRect(bx, -10, bw, 20, 10)
        c.fill()
        c.strokeStyle = nd.stack.expanded ? pal.brand : pal.line
        c.lineWidth = 1
        c.beginPath()
        c.roundRect(bx + 0.5, -9.5, bw - 1, 19, 10)
        c.stroke()
        c.fillStyle = nd.stack.expanded ? pal.brand : pal.ink
        c.textAlign = 'center'
        c.fillText(txt, bx + bw / 2, 4)
      }
      c.textAlign = 'center'
      c.restore()
    })

    c.restore()
    this.publishState(boxes)
    if (animating || moving) {
      this.scheduleDraw()
    }
  }

  /** Expose layout state on the canvas element (read by the E2E audit). */
  private publishState(boxes: CardBox[]): void {
    const d = this.canvas.dataset
    d.layoutMode = this.layoutMode
    d.edgeStyle = this.edgeStyle
    d.viewNodes = String(this.nodes.length)
    d.stackCount = String(this.stacks.size)
    d.collapsedStacks = String(
      [...this.stacks.values()].filter((st) => !st.expanded).length,
    )
    const total = this.scale * this.userZoom
    const centers: Array<{ key: string; x: number; y: number }> = []
    this.nodes.forEach((nd, i) => {
      if (!nd.stack) return
      centers.push({
        key: nd.key,
        x: this.panX + boxes[i].cx * total,
        y: this.panY + boxes[i].cy * total,
      })
    })
    d.stackCenters = JSON.stringify(centers)
  }

  /**
   * Clean + Curved: Palantir-style flow. One cubic Bezier per edge, leaving the
   * source's right-middle anchor and entering the target's left-middle anchor
   * (all edges of a card share that single anchor, so hubs read as a fan).
   * Edges that skip layers thread the ELK corridor through 1-2 waypoints. Stroke
   * width encodes bundle weight. A curve that would touch a card falls back to
   * the rounded ELK route (still smooth).
   */
  /**
   * Curved style: every edge is ONE cubic Bezier with horizontal tangents at both
   * ends (xm = midpoint of x0 and x1 for both control points), so there are no
   * joints and no corners. Edges leaving a card share one anchor at the middle of
   * its side and enter the other card at the middle of its facing side.
   */
  private drawLinkEdgesAndChips(
    c: CanvasRenderingContext2D,
    pal: Palette,
    items: EngineEdge[],
    boxes: CardBox[],
    focusIndex: number,
    hasExplicitFocus: boolean,
    labelChips: Array<[number, number, number]>,
  ): void {
    if (!items.length) return
    const pairCount = new Map<string, number>()
    const pairSeen = new Map<string, number>()
    const pairKey = (e: EngineEdge) => `${Math.min(e.a, e.b)}|${Math.max(e.a, e.b)}`
    items.forEach((e) => pairCount.set(pairKey(e), (pairCount.get(pairKey(e)) ?? 0) + 1))
    const links = items.map((e) => {
      const A = boxes[e.a]
      const B = boxes[e.b]
      const dir = A.cx < B.cx ? 1 : -1
      const k = pairKey(e)
      const n = pairCount.get(k) ?? 1
      const rank = pairSeen.get(k) ?? 0
      pairSeen.set(k, rank + 1)
      const dy = n > 1 ? (rank - (n - 1) / 2) * 7 : 0
      const x0 = A.cx + (dir * A.w) / 2
      const x1 = B.cx - (dir * B.w) / 2
      const xm = (x0 + x1) / 2
      const seg: CubicSegment = {
        p0: { x: x0, y: A.cy },
        cp1: { x: xm, y: A.cy },
        cp2: { x: xm, y: B.cy + dy },
        p3: { x: x1, y: B.cy + dy },
      }
      const hot = e.a === focusIndex || e.b === focusIndex
      const width = Math.min(2.2, 1.1 + 0.2 * Math.max(0, (e.count || 1) - 1))
      return { e, segs: [seg], hot, width }
    })
    const ordered = [...links].sort(
      (a, b) => Number(a.hot) - Number(b.hot) || b.width - a.width,
    )
    ordered.forEach((f) => {
      c.strokeStyle = f.hot ? (hasExplicitFocus ? pal.edgeHot : pal.ink) : pal.ink
      c.globalAlpha = f.hot ? 0.95 : 0.5
      c.lineWidth = f.hot ? f.width + 0.5 : f.width
      c.lineCap = 'round'
      const sg = f.segs[0]
      c.beginPath()
      c.moveTo(sg.p0.x, sg.p0.y)
      c.bezierCurveTo(sg.cp1.x, sg.cp1.y, sg.cp2.x, sg.cp2.y, sg.p3.x, sg.p3.y)
      c.stroke()
      c.lineCap = 'butt'
      c.globalAlpha = 1
    })
    this.paintEdgeChips(
      c,
      pal,
      ordered.map((f) => ({
        rel: chipLabel(f.e),
        bundle: `${f.e.a}|${f.e.rel}`,
        hot: f.hot,
        candidates: [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7].map((u) =>
          evalSegmentedCurveAt(f.segs, u),
        ),
        hitsOther: () => false,
      })),
      boxes,
      labelChips,
      hasExplicitFocus,
    )
  }

  /**
   * Ortho style: bus routing. Edges leaving a card share one short stub and ONE
   * vertical spine at a fixed offset; each child branches off the spine with a
   * rounded quarter-circle elbow into a straight horizontal run to its card.
   * A child level with the parent gets a straight line. Open chevron arrowheads.
   */
  private drawBusEdgesAndChips(
    c: CanvasRenderingContext2D,
    pal: Palette,
    items: EngineEdge[],
    boxes: CardBox[],
    focusIndex: number,
    hasExplicitFocus: boolean,
    labelChips: Array<[number, number, number]>,
  ): void {
    if (!items.length) return
    const R = 10
    const groups = new Map<string, EngineEdge[]>()
    for (const e of items) {
      const dir = boxes[e.a].cx < boxes[e.b].cx ? 1 : -1
      const k = `${e.a}|${dir}`
      const g = groups.get(k)
      if (g) g.push(e)
      else groups.set(k, [e])
    }
    interface Bus {
      e: EngineEdge
      hot: boolean
      dir: number
      x0: number
      y0: number
      xs: number
      x1: number
      y1: number
    }
    const buses: Bus[] = []
    const pairSeen = new Map<string, number>()
    const pairCount = new Map<string, number>()
    const pairKey = (e: EngineEdge) => `${Math.min(e.a, e.b)}|${Math.max(e.a, e.b)}`
    items.forEach((e) => pairCount.set(pairKey(e), (pairCount.get(pairKey(e)) ?? 0) + 1))
    groups.forEach((g, k) => {
      const dir = Number(k.split('|')[1])
      const A = boxes[g[0].a]
      const x0 = A.cx + (dir * A.w) / 2
      const ys = g.map((e) => boxes[e.b].cy)
      const lo = Math.min(...ys, A.cy) - 4
      const hi = Math.max(...ys, A.cy) + 4
      const minGap = Math.min(
        ...g.map((e) => Math.abs(boxes[e.b].cx - (dir * boxes[e.b].w) / 2 - x0)),
      )
      let off = Math.max(8, Math.min(12, minGap / 2))
      // Keep the spine clear of wider cards sharing the parent's column.
      boxes.forEach((b, i) => {
        if (i === g[0].a || g.some((e) => e.b === i)) return
        if (b.cy + b.h / 2 < lo || b.cy - b.h / 2 > hi) return
        const near = dir > 0 ? b.cx - b.w / 2 : b.cx + b.w / 2
        const far = dir > 0 ? b.cx + b.w / 2 : b.cx - b.w / 2
        if (dir * (near - x0) < off + 6 && dir * (far - x0) > -1) {
          off = Math.max(off, dir * (far - x0) + 14)
        }
      })
      if (off > minGap - 12) off = Math.max(8, minGap / 2)
      g.forEach((e) => {
        const B = boxes[e.b]
        const pk = pairKey(e)
        const n = pairCount.get(pk) ?? 1
        const rank = pairSeen.get(pk) ?? 0
        pairSeen.set(pk, rank + 1)
        const dy = n > 1 ? (rank - (n - 1) / 2) * 7 : 0
        buses.push({
          e,
          hot: e.a === focusIndex || e.b === focusIndex,
          dir,
          x0,
          y0: A.cy,
          xs: x0 + dir * off,
          x1: B.cx - (dir * B.w) / 2,
          y1: B.cy + dy,
        })
      })
    })
    const ordered = [...buses].sort((a, b) => Number(a.hot) - Number(b.hot))
    ordered.forEach((b) => {
      const stroke = b.hot ? (hasExplicitFocus ? pal.edgeHot : pal.ink) : pal.edgeMuted
      c.strokeStyle = stroke
      c.globalAlpha = b.hot ? 0.94 : 0.7
      c.lineWidth = b.hot ? 1.6 : 1.25
      c.lineJoin = 'round'
      c.lineCap = 'round'
      c.beginPath()
      c.moveTo(b.x0, b.y0)
      const dy = b.y1 - b.y0
      if (Math.abs(dy) < 0.5) {
        c.lineTo(b.x1 - b.dir * 5, b.y1)
      } else {
        const sy = Math.sign(dy)
        const r = Math.min(R, Math.abs(dy) / 2, Math.abs(b.xs - b.x0), Math.abs(b.x1 - b.xs) - 5)
        c.lineTo(b.xs - b.dir * r, b.y0)
        c.quadraticCurveTo(b.xs, b.y0, b.xs, b.y0 + sy * r)
        c.lineTo(b.xs, b.y1 - sy * r)
        c.quadraticCurveTo(b.xs, b.y1, b.xs + b.dir * r, b.y1)
        c.lineTo(b.x1 - b.dir * 5, b.y1)
      }
      c.stroke()
      // Open chevron arrowhead at the child end only.
      c.beginPath()
      c.moveTo(b.x1 - b.dir * 5, b.y1 - 3.2)
      c.lineTo(b.x1, b.y1)
      c.lineTo(b.x1 - b.dir * 5, b.y1 + 3.2)
      c.stroke()
      c.lineCap = 'butt'
      c.globalAlpha = 1
    })
    this.paintEdgeChips(
      c,
      pal,
      ordered.map((b) => ({
        rel: chipLabel(b.e),
        bundle: `${b.e.a}|${b.e.rel}`,
        hot: b.hot,
        candidates: [0.55, 0.65, 0.45, 0.75, 0.35].map((u) => ({
          x: b.xs + b.dir * (Math.abs(b.x1 - b.xs) * u),
          y: b.y1,
        })),
        hitsOther: () => false,
      })),
      boxes,
      labelChips,
      hasExplicitFocus,
    )
  }

  private drawFlowEdgesAndChips(
    c: CanvasRenderingContext2D,
    pal: Palette,
    items: Array<{ e: EngineEdge; route: Array<[number, number]> | null; rev?: boolean }>,
    routedFallback: RoutedEdge[],
    boxes: CardBox[],
    focusIndex: number,
    hasExplicitFocus: boolean,
    labelChips: Array<[number, number, number]>,
  ): void {
    if (!items.length) return
    interface Flow {
      e: EngineEdge
      segs: CubicSegment[]
      hot: boolean
      width: number
    }
    const flows: Flow[] = []
    for (const it of items) {
      const ia = it.rev ? it.e.b : it.e.a
      const ib = it.rev ? it.e.a : it.e.b
      const A = boxes[ia]
      const B = boxes[ib]
      const hot = it.e.a === focusIndex || it.e.b === focusIndex
      const width = Math.min(2.2, 1.1 + 0.2 * Math.max(0, (it.e.count || 1) - 1))
      const p0 = { x: A.cx + A.w / 2, y: A.cy }
      const p3 = { x: B.cx - B.w / 2, y: B.cy }
      const skips = boxes.some(
        (b, i) => i !== ia && i !== ib && b.cx > p0.x + 4 && b.cx < p3.x - 4,
      )
      const r: Array<[number, number]> = []
      const routePts = it.rev ? [...(it.route ?? [])].reverse() : (it.route ?? [])
      for (const q of routePts) {
        const l = r[r.length - 1]
        if (!l || Math.hypot(l[0] - q[0], l[1] - q[1]) > 0.5) r.push(q)
      }
      // Waypoint ladder taken from the ELK corridor: interior horizontal
      // runs only, then every interior run (vertical jogs too).
      const mids = (horizOnly: boolean): Point2D[] => {
        const out: Point2D[] = []
        for (let i = 1; i + 2 < r.length; i++) {
          const horiz = Math.abs(r[i][1] - r[i + 1][1]) < 0.5
          if (horizOnly && !horiz) continue
          const mx = (r[i][0] + r[i + 1][0]) / 2
          const my = (r[i][1] + r[i + 1][1]) / 2
          const prev = out[out.length - 1]
          if (mx > p0.x + 8 && mx < p3.x - 8 && (!prev || mx > prev.x + 6)) {
            out.push({ x: mx, y: my })
          }
        }
        if (out.length > 4) {
          return [0, 1, 2, 3].map((k) => out[Math.round((k * (out.length - 1)) / 3)])
        }
        return out
      }
      const ladder: Point2D[][] = [[]]
      if (r.length) {
        if (skips) ladder.push(mids(true))
        ladder.push(mids(false))
      }
      let segs: CubicSegment[] | null = null
      for (const way of ladder) {
        for (const alpha of [0.5, 1, 0]) {
          const cand = flowCurve([p0, ...way, p3], alpha)
          if (!curveHitsCard(cand, boxes, 5)) {
            segs = cand
            break
          }
        }
        if (segs) break
      }
      if (!segs) {
        if (it.route) routedFallback.push({ e: it.e, pts: it.route, hot })
        else segs = flowCurve([p0, p3])
        if (!segs) continue
      }
      flows.push({ e: it.e, segs, hot, width })
    }

    // Heavy bundles underneath, thin edges on top, hot edges last.
    const ordered = [...flows].sort(
      (a, b) => Number(a.hot) - Number(b.hot) || b.width - a.width,
    )
    ordered.forEach((f) => {
      c.strokeStyle = f.hot ? (hasExplicitFocus ? pal.edgeHot : pal.ink) : pal.ink
      c.globalAlpha = f.hot ? 0.95 : 0.5
      c.lineWidth = f.hot ? f.width + 0.5 : f.width
      c.lineCap = 'round'
      c.beginPath()
      c.moveTo(f.segs[0].p0.x, f.segs[0].p0.y)
      f.segs.forEach((sg) =>
        c.bezierCurveTo(sg.cp1.x, sg.cp1.y, sg.cp2.x, sg.cp2.y, sg.p3.x, sg.p3.y),
      )
      c.stroke()
      c.lineCap = 'butt'
      c.globalAlpha = 1
    })

    this.paintEdgeChips(
      c,
      pal,
      ordered.map((f) => ({
        rel: chipLabel(f.e),
        bundle: `${f.e.a}|${f.e.rel}`,
        hot: f.hot,
        candidates: [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7].map((u) =>
          evalSegmentedCurveAt(f.segs, u),
        ),
        hitsOther: () => false,
      })),
      boxes,
      labelChips,
      hasExplicitFocus,
    )
  }

  /**
   * Draw ELK routes. Ortho: orthogonal runs with small rounded corners and
   * arrowheads. Curved: the SAME routes (so no card is crossed and nodes do not
   * move) with every corner rounded over half of each adjoining run, which turns
   * the staircase into smooth flowing S-curves.
   */
  private drawRoutedEdgesAndChips(
    c: CanvasRenderingContext2D,
    pal: Palette,
    routed: RoutedEdge[],
    boxes: CardBox[],
    hasExplicitFocus: boolean,
    labelChips: Array<[number, number, number]>,
  ): void {
    if (!routed.length) return
    const curvy = this.edgeStyle === 'curved'
    const clean = routed.map((r) => {
      const pts: Array<[number, number]> = []
      for (const p of r.pts) {
        const last = pts[pts.length - 1]
        if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.5) pts.push(p)
      }
      return { ...r, pts }
    })
    const ordered = [...clean].sort((a, b) => Number(a.hot) - Number(b.hot))
    // Dense polyline of what is drawn (chip placement / collision checks).
    const sampled = new Map<(typeof ordered)[number], Array<[number, number]>>()

    ordered.forEach((r) => {
      const pts = r.pts
      if (pts.length < 2) return
      const stroke = r.hot
        ? hasExplicitFocus
          ? pal.edgeHot
          : pal.ink
        : pal.edgeMuted
      c.strokeStyle = stroke
      c.globalAlpha = r.hot ? 0.94 : curvy ? 0.7 : 0.65
      c.lineWidth = r.hot ? 1.6 : curvy ? 1.35 : 1.25
      c.lineJoin = 'round'
      c.beginPath()
      c.moveTo(pts[0][0], pts[0][1])
      const dense: Array<[number, number]> = [pts[0]]
      let cursor: [number, number] = pts[0]
      for (let i = 1; i < pts.length - 1; i++) {
        const [px, py] = pts[i - 1]
        const [cx, cy] = pts[i]
        const [nx, ny] = pts[i + 1]
        const d1 = Math.hypot(cx - px, cy - py)
        const d2 = Math.hypot(nx - cx, ny - cy)
        const rr = curvy ? Math.min(d1, d2) / 2 : Math.min(14, d1 / 2, d2 / 2)
        if (rr < 0.5) {
          c.lineTo(cx, cy)
          dense.push([cx, cy])
          cursor = [cx, cy]
        } else {
          const sx = cx - ((cx - px) / d1) * rr
          const sy = cy - ((cy - py) / d1) * rr
          const ex = cx + ((nx - cx) / d2) * rr
          const ey = cy + ((ny - cy) / d2) * rr
          c.lineTo(sx, sy)
          c.quadraticCurveTo(cx, cy, ex, ey)
          const steps = Math.max(2, Math.ceil(rr / 6))
          dense.push([sx, sy])
          for (let k = 1; k <= steps; k++) {
            const t = k / steps
            const mt = 1 - t
            dense.push([
              mt * mt * sx + 2 * mt * t * cx + t * t * ex,
              mt * mt * sy + 2 * mt * t * cy + t * t * ey,
            ])
          }
          cursor = [ex, ey]
        }
      }
      void cursor
      const end = pts[pts.length - 1]
      c.lineTo(end[0], end[1])
      dense.push(end)
      c.stroke()
      sampled.set(r, dense)
      c.fillStyle = stroke
      const prev = pts[pts.length - 2]
      paintArrowhead(c, end[0], end[1], Math.atan2(end[1] - prev[1], end[0] - prev[0]))
      c.globalAlpha = 1
    })

    const segsOf = (pts: Array<[number, number]>) => {
      const out: Array<[number, number, number, number]> = []
      for (let i = 0; i + 1 < pts.length; i++) {
        out.push([pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]])
      }
      return out
    }
    const allSegs = ordered.map((r) => ({ r, S: segsOf(sampled.get(r) ?? r.pts) }))
    // Point on a segment closest to (x, y): distance test for chip collisions.
    const nearSeg = (
      sg: [number, number, number, number],
      x: number,
      y: number,
      half: number,
    ): boolean => {
      if (
        Math.max(sg[0], sg[2]) < x - half - 3 ||
        Math.min(sg[0], sg[2]) > x + half + 3 ||
        Math.max(sg[1], sg[3]) < y - 11 ||
        Math.min(sg[1], sg[3]) > y + 11
      )
        return false
      // Clip the segment to the chip's vertical band and test x overlap.
      const dy = sg[3] - sg[1]
      let t0 = 0
      let t1 = 1
      if (Math.abs(dy) > 1e-6) {
        const ta = (y - 11 - sg[1]) / dy
        const tb = (y + 11 - sg[1]) / dy
        t0 = Math.max(0, Math.min(ta, tb))
        t1 = Math.min(1, Math.max(ta, tb))
        if (t0 > t1) return false
      }
      const xa = sg[0] + (sg[2] - sg[0]) * t0
      const xb = sg[0] + (sg[2] - sg[0]) * t1
      return Math.max(xa, xb) > x - half - 3 && Math.min(xa, xb) < x + half + 3
    }

    this.paintEdgeChips(
      c,
      pal,
      allSegs.map(({ r, S }) => {
        const label = chipLabel(r.e)
        const cand: Array<{ x: number; y: number; len: number }> = []
        const twApprox = label.length * 6
        if (curvy) {
          // Candidates along the drawn curve, flattest stretches first.
          let total = 0
          const lens = S.map((sg) => {
            const l = Math.hypot(sg[2] - sg[0], sg[3] - sg[1])
            total += l
            return l
          })
          for (const f of [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, 0.15, 0.85]) {
            let want = total * f
            for (let i = 0; i < S.length; i++) {
              if (want <= lens[i] || i === S.length - 1) {
                const t = lens[i] ? Math.min(1, want / lens[i]) : 0
                const sg = S[i]
                const slope =
                  Math.abs(sg[3] - sg[1]) / Math.max(1e-6, Math.abs(sg[2] - sg[0]))
                cand.push({
                  x: sg[0] + (sg[2] - sg[0]) * t,
                  y: sg[1] + (sg[3] - sg[1]) * t,
                  len: -Math.min(slope, 3) * 100 - Math.abs(f - 0.5) * 40,
                })
                break
              }
              want -= lens[i]
            }
          }
        } else {
          S.forEach((sg) => {
            const len = Math.abs(sg[2] - sg[0])
            if (Math.abs(sg[3] - sg[1]) > 0.5 || len < twApprox + 28) return
            for (const f of [0.5, 0.36, 0.64, 0.24, 0.76]) {
              cand.push({ x: sg[0] + (sg[2] - sg[0]) * f, y: sg[1], len })
            }
          })
        }
        cand.sort((p, q) => q.len - p.len)
        return {
          rel: label,
          bundle: `${r.e.a}|${r.e.rel}`,
          hot: r.hot,
          candidates: cand.map(({ x, y }) => ({ x, y })),
          hitsOther: (x: number, y: number, half: number) =>
            allSegs.some((o) => o.r !== r && o.S.some((sg) => nearSeg(sg, x, y, half))),
        }
      }),
      boxes,
      labelChips,
      hasExplicitFocus,
    )
  }

  private drawCurvedEdgesAndChips(
    c: CanvasRenderingContext2D,
    pal: Palette,
    edges: Array<EngineEdge>,
    boxes: CardBox[],
    focusIndex: number,
    hasExplicitFocus: boolean,
    labelChips: Array<[number, number, number]>,
  ): void {
    const pairCounts: Record<string, number> = {}
    const pairSeen: Record<string, number> = {}
    edges.forEach((e) => {
      const pk = `${Math.min(e.a, e.b)}|${Math.max(e.a, e.b)}`
      pairCounts[pk] = (pairCounts[pk] || 0) + 1
    })

    const states: Array<CurvedEdgeState | null> = edges.map((e, idx) => {
      const A = boxes[e.a]
      const B = boxes[e.b]
      if (!A || !B) return null
      const pk = `${Math.min(e.a, e.b)}|${Math.max(e.a, e.b)}`
      const pairRank = pairSeen[pk] || 0
      pairSeen[pk] = pairRank + 1

      const dx = B.cx - A.cx
      const dy = B.cy - A.cy
      const horizClear = Math.abs(dx) - (A.w + B.w) / 2
      const hz = e.a === e.b || (Math.abs(dx) >= 40 && horizClear >= 4)

      return {
        idx,
        e,
        A,
        B,
        hz,
        sgn: (hz ? (dx >= 0 ? 1 : -1) : dy >= 0 ? 1 : -1),
        hot: e.a === focusIndex || e.b === focusIndex,
        pa: 0,
        pb: 0,
        pairRank,
        pairCount: pairCounts[pk],
        segs: [],
      }
    })

    // Subtle ±6px port fan-out sorted cleanly by target/source cross coordinate
    const portGroups: Record<
      string,
      Array<{
        st: CurvedEdgeState
        end: 'pa' | 'pb'
        sortCross: number
        tieMain: number
        maxHalf: number
      }>
    > = {}
    states.forEach((st) => {
      if (!st || st.e.a === st.e.b) return
      const { A, B, hz, sgn } = st
      const maxHalfA = Math.min(6, Math.max(0, (hz ? A.h : A.w) / 2 - 10))
      const maxHalfB = Math.min(6, Math.max(0, (hz ? B.h : B.w) / 2 - 10))
      const kA = `${st.e.a}|${hz}|${sgn}`
      const kB = `${st.e.b}|${hz}|${-sgn}`
      ;(portGroups[kA] = portGroups[kA] || []).push({
        st,
        end: 'pa',
        sortCross: hz ? B.cy : B.cx,
        tieMain: hz ? B.cx : B.cy,
        maxHalf: maxHalfA,
      })
      ;(portGroups[kB] = portGroups[kB] || []).push({
        st,
        end: 'pb',
        sortCross: hz ? A.cy : A.cx,
        tieMain: hz ? A.cx : A.cy,
        maxHalf: maxHalfB,
      })
    })

    Object.values(portGroups).forEach((group) => {
      const cnt = group.length
      if (!cnt) return
      if (cnt === 1) {
        group[0].st[group[0].end] = 0
        return
      }
      group.sort(
        (p, q) =>
          p.sortCross - q.sortCross ||
          p.tieMain - q.tieMain ||
          p.st.idx - q.st.idx,
      )
      const maxHalf = group[0].maxHalf
      group.forEach((g, t) => {
        const frac = t / (cnt - 1) - 0.5
        g.st[g.end] = frac * 2 * maxHalf
      })
    })

    // Simple Palantir-style direct S-curve cubic Bezier flow
    states.forEach((st) => {
      if (!st) return
      const { A, B, hz, sgn, pairRank, pairCount } = st

      if (st.e.a === st.e.b) {
        const topY = A.cy - A.h / 2
        const p0 = { x: A.cx - 12, y: topY }
        const p3 = { x: A.cx + 12, y: topY }
        const cp1 = { x: A.cx - 16, y: topY - 28 }
        const cp2 = { x: A.cx + 16, y: topY - 28 }
        st.segs = [{ p0, cp1, cp2, p3 }]
        return
      }

      const dx = B.cx - A.cx
      const dy = B.cy - A.cy
      const p0: Point2D = hz
        ? { x: A.cx + sgn * (A.w / 2), y: A.cy + st.pa }
        : { x: A.cx + st.pa, y: A.cy + sgn * (A.h / 2) }
      const p3: Point2D = hz
        ? { x: B.cx - sgn * (B.w / 2), y: B.cy + st.pb }
        : { x: B.cx + st.pb, y: B.cy - sgn * (B.h / 2) }

      const pairBow = (pairRank - (pairCount - 1) / 2) * 36
      if (hz) {
        const handle = Math.max(42, Math.min(160, Math.abs(dx) * 0.48))
        st.segs = [
          {
            p0,
            cp1: { x: p0.x + sgn * handle, y: p0.y + pairBow },
            cp2: { x: p3.x - sgn * handle, y: p3.y + pairBow },
            p3,
          },
        ]
      } else {
        const handle = Math.max(42, Math.min(160, Math.abs(dy) * 0.48))
        st.segs = [
          {
            p0,
            cp1: { x: p0.x + pairBow, y: p0.y + sgn * handle },
            cp2: { x: p3.x + pairBow, y: p3.y - sgn * handle },
            p3,
          },
        ]
      }
    })

    const orderedStates = states
      .filter((st): st is CurvedEdgeState => st !== null && st.segs.length > 0)
      .sort((a, b) => Number(a.hot) - Number(b.hot))

    orderedStates.forEach((st) => {
      const seg = st.segs[0]
      const stroke = st.hot
        ? hasExplicitFocus
          ? pal.edgeHot
          : pal.ink
        : pal.edgeMuted
      c.strokeStyle = stroke
      c.globalAlpha = st.hot ? 0.94 : 0.65
      c.lineWidth = st.hot ? 1.6 : 1.25
      c.beginPath()
      c.moveTo(seg.p0.x, seg.p0.y)
      c.bezierCurveTo(
        seg.cp1.x,
        seg.cp1.y,
        seg.cp2.x,
        seg.cp2.y,
        seg.p3.x,
        seg.p3.y,
      )
      c.stroke()

      const tx = seg.p3.x - seg.cp2.x
      const ty = seg.p3.y - seg.cp2.y
      const fallbackX = seg.p3.x - seg.p0.x
      const fallbackY = seg.p3.y - seg.p0.y
      const angle = Math.atan2(
        Math.hypot(tx, ty) > 0.01 ? ty : fallbackY,
        Math.hypot(tx, ty) > 0.01 ? tx : fallbackX,
      )
      c.fillStyle = stroke
      paintArrowhead(c, seg.p3.x, seg.p3.y, angle)
      c.globalAlpha = 1
    })

    this.paintEdgeChips(
      c,
      pal,
      orderedStates.map((st) => ({
        rel: chipLabel(st.e),
        bundle: `${st.e.a}|${st.e.rel}`,
        hot: st.hot,
        candidates: CHIP_SAMPLE_FRACTIONS.map((u) =>
          evalSegmentedCurveAt(st.segs, u),
        ),
        hitsOther: () => false,
      })),
      boxes,
      labelChips,
      hasExplicitFocus,
    )
  }

  private drawOrthoEdgesAndChips(
    c: CanvasRenderingContext2D,
    pal: Palette,
    edges: Array<EngineEdge>,
    boxes: CardBox[],
    focusIndex: number,
    hasExplicitFocus: boolean,
    labelChips: Array<[number, number, number]>,
  ): void {
    const mainX = (b: CardBox, hz: boolean) => (hz ? b.cx : b.cy)
    const crossX = (b: CardBox, hz: boolean) => (hz ? b.cy : b.cx)
    const halfMain = (b: CardBox, hz: boolean) => (hz ? b.w : b.h) / 2
    const halfCross = (b: CardBox, hz: boolean) => (hz ? b.h : b.w) / 2

    const states: Array<EdgeState | null> = edges.map((e) => {
      const A = boxes[e.a]
      const B = boxes[e.b]
      if (!A || !B) return null
      const dx = B.cx - A.cx
      const dy = B.cy - A.cy
      const hz = Math.abs(dx) >= (A.w + B.w) / 2 + 24
      return {
        e,
        A,
        B,
        hz,
        sgn: Math.sign(hz ? dx : dy) || 1,
        hot: e.a === focusIndex || e.b === focusIndex,
        pa: 0,
        pb: 0,
        V: [],
        S: [],
      }
    })

    const slots: Record<
      string,
      Array<{ st: EdgeState; end: 'pa' | 'pb'; d: number; hm: number; o: number }>
    > = {}
    states.forEach((st) => {
      if (!st) return
      const { A, B, hz, sgn } = st
      const dCross = crossX(B, hz) - crossX(A, hz)
      const hmA = halfCross(A, hz) - 8
      const hmB = halfCross(B, hz) - 8
      let da: number
      let db: number
      if (Math.abs(dCross) <= hmA + hmB) {
        const mid =
          (Math.max(crossX(A, hz) - hmA, crossX(B, hz) - hmB) +
            Math.min(crossX(A, hz) + hmA, crossX(B, hz) + hmB)) /
          2
        da = mid - crossX(A, hz)
        db = mid - crossX(B, hz)
      } else {
        da = Math.sign(dCross) * hmA
        db = -Math.sign(dCross) * hmB
      }
      const kA = `${st.e.a}|${hz}|${sgn}`
      const kB = `${st.e.b}|${hz}|${-sgn}`
      ;(slots[kA] = slots[kA] || []).push({
        st,
        end: 'pa',
        d: da,
        hm: hmA,
        o: crossX(B, hz),
      })
      ;(slots[kB] = slots[kB] || []).push({
        st,
        end: 'pb',
        d: db,
        hm: hmB,
        o: crossX(A, hz),
      })
    })

    Object.values(slots).forEach((group) => {
      group.sort((p, q) => p.d - q.d || p.o - q.o)
      const cnt = group.length
      const hm0 = group[0].hm
      const gap = cnt > 1 ? Math.min(11, (2 * hm0) / (cnt - 1)) : 0
      const out: number[] = []
      group.forEach((g, t) =>
        out.push(t ? Math.max(g.d, out[t - 1] + gap) : g.d),
      )
      const over = out[cnt - 1] - hm0
      if (over > 0) for (let t = 0; t < cnt; t++) out[t] -= over
      const under = -hm0 - out[0]
      if (under > 0) for (let t = 0; t < cnt; t++) out[t] += under
      group.forEach((g, t) => {
        g.st[g.end] = out[t]
      })
    })

    const mainChannels: Array<{ u: number; v0: number; v1: number }> = []
    const crossChannels: Array<{ v: number; u0: number; u1: number }> = []
    const rangesOverlap = (
      a0: number,
      a1: number,
      b0: number,
      b1: number,
      tol: number,
    ) =>
      Math.min(Math.max(a0, a1), Math.max(b0, b1)) + tol >
      Math.max(Math.min(a0, a1), Math.min(b0, b1))

    states
      .filter((st): st is EdgeState => st !== null)
      .sort(
        (p, q) =>
          Math.abs(mainX(q.B, q.hz) - mainX(q.A, q.hz)) -
          Math.abs(mainX(p.B, p.hz) - mainX(p.A, p.hz)),
      )
      .forEach((st) => {
        const { A, B, hz, sgn } = st
        const ax = mainX(A, hz) + sgn * halfMain(A, hz)
        const bx = mainX(B, hz) - sgn * halfMain(B, hz)
        const c1 = crossX(A, hz) + st.pa
        let c2 = crossX(B, hz) + st.pb
        if (Math.abs(c1 - c2) < 1.5) c2 = c1
        const lo = Math.min(c1, c2)
        const hi = Math.max(c1, c2)
        const mLo = Math.min(ax, bx) + 2
        const mHi = Math.max(ax, bx) - 2

        const blockers = boxes.filter(
          (b) =>
            b !== A &&
            b !== B &&
            mainX(b, hz) - halfMain(b, hz) < mHi &&
            mainX(b, hz) + halfMain(b, hz) > mLo &&
            crossX(b, hz) + halfCross(b, hz) + 8 > lo &&
            crossX(b, hz) - halfCross(b, hz) - 8 < hi,
        )

        let pts: Array<[number, number]>
        if (!blockers.length && c1 === c2) {
          pts = [
            [ax, c1],
            [bx, c2],
          ]
        } else if (blockers.length) {
          const cand = [c1, c2, (c1 + c2) / 2]
          blockers.forEach((b) => {
            cand.push(
              crossX(b, hz) - halfCross(b, hz) - 11,
              crossX(b, hz) + halfCross(b, hz) + 11,
            )
          })
          const t =
            cand
              .sort(
                (p, q) =>
                  Math.abs(p - c1) +
                  Math.abs(p - c2) -
                  (Math.abs(q - c1) + Math.abs(q - c2)),
              )
              .find(
                (v) =>
                  !blockers.some(
                    (b) => Math.abs(v - crossX(b, hz)) < halfCross(b, hz) + 6,
                  ) &&
                  !crossChannels.some(
                    (ch) =>
                      Math.abs(ch.v - v) < 6 &&
                      rangesOverlap(ch.u0, ch.u1, mLo, mHi, 4),
                  ),
              ) ??
            cand.find(
              (v) =>
                !blockers.some(
                  (b) => Math.abs(v - crossX(b, hz)) < halfCross(b, hz) + 6,
                ),
            ) ??
            cand[0]
          let n1 = 0
          let n2 = 0
          for (let q = 0; q < 16; q++) {
            n1 = ax + sgn * (16 + q * 6)
            if (
              !mainChannels.some(
                (ch) =>
                  Math.abs(ch.u - n1) < 6 &&
                  rangesOverlap(ch.v0, ch.v1, Math.min(c1, t), Math.max(c1, t), 4),
              )
            )
              break
          }
          for (let q = 0; q < 16; q++) {
            n2 = bx - sgn * (16 + q * 6)
            if (
              !mainChannels.some(
                (ch) =>
                  Math.abs(ch.u - n2) < 6 &&
                  rangesOverlap(ch.v0, ch.v1, Math.min(c2, t), Math.max(c2, t), 4),
              )
            )
              break
          }
          pts = [
            [ax, c1],
            [n1, c1],
            [n1, t],
            [n2, t],
            [n2, c2],
            [bx, c2],
          ]
          mainChannels.push(
            { u: n1, v0: Math.min(c1, t), v1: Math.max(c1, t) },
            { u: n2, v0: Math.min(c2, t), v1: Math.max(c2, t) },
          )
          crossChannels.push({ v: t, u0: Math.min(n1, n2), u1: Math.max(n1, n2) })
        } else {
          let mid = (ax + bx) / 2
          const room = Math.abs(bx - ax) / 2 - 12
          for (let q = 0, done = false; q < 30 && !done; q++) {
            const off = ((q + 1) >> 1) * 5 * (q % 2 ? 1 : -1)
            if (Math.abs(off) > Math.max(0, room)) continue
            const v = mid + off
            if (
              !mainChannels.some(
                (ch) =>
                  Math.abs(ch.u - v) < 5 &&
                  rangesOverlap(ch.v0, ch.v1, lo, hi, 4),
              )
            ) {
              mid = v
              done = true
            }
          }
          pts = [
            [ax, c1],
            [mid, c1],
            [mid, c2],
            [bx, c2],
          ]
          mainChannels.push({ u: mid, v0: lo, v1: hi })
        }
        st.V = pts.map(([mv, cv]) => (hz ? [mv, cv] : [cv, mv]))
        st.S = []
        for (let i = 0; i + 1 < st.V.length; i++) {
          st.S.push([st.V[i][0], st.V[i][1], st.V[i + 1][0], st.V[i + 1][1]])
        }
      })

    const orderedStates = states
      .filter((st): st is EdgeState => st !== null && st.V.length > 0)
      .sort((a, b) => Number(a.hot) - Number(b.hot))

    orderedStates.forEach((st) => {
      const V = st.V
      const stroke = st.hot
        ? hasExplicitFocus
          ? pal.brand
          : pal.ink
        : pal.mute
      c.strokeStyle = stroke
      c.globalAlpha = st.hot ? 0.9 : 0.45
      c.lineWidth = st.hot ? 1.5 : 1.25
      c.lineJoin = 'miter'
      c.beginPath()
      c.moveTo(V[0][0], V[0][1])
      for (let i = 1; i < V.length; i++) c.lineTo(V[i][0], V[i][1])
      c.stroke()
      c.fillStyle = stroke
      const end = V[V.length - 1]
      paintSquareCap(c, end[0], end[1])
      paintSquareCap(c, V[0][0], V[0][1])
      c.globalAlpha = 1
    })

    this.paintEdgeChips(
      c,
      pal,
      orderedStates.map((st) => {
        const cand: Array<{ x: number; y: number; len: number }> = []
        const twApprox = chipLabel(st.e).length * 6
        st.S.forEach((sg) => {
          const isH = sg[1] === sg[3]
          const len = Math.abs(isH ? sg[2] - sg[0] : sg[3] - sg[1])
          if (!isH || len < twApprox + 16) return
          for (const f of [0.5, 0.36, 0.64, 0.24, 0.76, 0.15, 0.85]) {
            cand.push({ x: sg[0] + (sg[2] - sg[0]) * f, y: sg[1], len })
          }
        })
        cand.sort((p, q) => q.len - p.len)

        return {
          rel: chipLabel(st.e),
          bundle: `${st.e.a}|${st.e.rel}`,
          hot: st.hot,
          candidates: cand.map(({ x, y }) => ({ x, y })),
          hitsOther: (x: number, y: number, half: number) =>
            states.some(
              (o) =>
                o &&
                o !== st &&
                o.S.some((sg) =>
                  sg[1] === sg[3]
                    ? Math.abs(sg[1] - y) < 12 &&
                      Math.max(sg[0], sg[2]) > x - half &&
                      Math.min(sg[0], sg[2]) < x + half
                    : Math.abs(sg[0] - x) < half + 3 &&
                      Math.max(sg[1], sg[3]) > y - 11 &&
                      Math.min(sg[1], sg[3]) < y + 11,
                ),
            ),
        }
      }),
      boxes,
      labelChips,
      hasExplicitFocus,
    )
  }

  private paintEdgeChips(
    c: CanvasRenderingContext2D,
    pal: Palette,
    items: Array<{
      rel: string
      bundle?: string
      hot: boolean
      candidates: Point2D[]
      hitsOther: (x: number, y: number, half: number) => boolean
    }>,
    boxes: CardBox[],
    labelChips: Array<[number, number, number]>,
    hasExplicitFocus: boolean,
  ): void {
    const chipOrder = [...items].sort((a, b) => Number(b.hot) - Number(a.hot))
    chipOrder.forEach((item) => {
      if (!item.rel || !item.candidates.length) return
      // Clean mode: one chip per (source, rel type) bundle; hot chips always show.
      const dedupe = this.layoutMode === 'clean' && item.bundle !== undefined
      if (dedupe && !item.hot && this.chipBundles.has(item.bundle!)) return
      c.font = `500 10px ${FONT_SANS}`
      const tw = c.measureText(item.rel).width
      const half = tw / 2 + 7

      const hitsBoxOrChip = (x: number, y: number) =>
        boxes.some(
          (b) =>
            Math.abs(x - b.cx) < b.w / 2 + half + 4 &&
            Math.abs(y - b.cy) < b.h / 2 + 10 + 4,
        ) ||
        labelChips.some(
          ([lx, ly, lw]) =>
            Math.abs(x - lx) < half + lw / 2 + 10 && Math.abs(y - ly) < 20,
        )

      let at = item.candidates.find(
        (p) => !hitsBoxOrChip(p.x, p.y) && !item.hitsOther(p.x, p.y, half),
      )
      if (!at && item.hot) {
        at = item.candidates.find((p) => !hitsBoxOrChip(p.x, p.y))
      }
      if (!at) return

      labelChips.push([at.x, at.y, tw])
      if (dedupe) this.chipBundles.add(item.bundle!)
      c.fillStyle = pal.bg
      c.beginPath()
      c.roundRect(at.x - tw / 2 - 6, at.y - 8.5, tw + 12, 17, 4)
      c.fill()
      c.strokeStyle = item.hot
        ? hasExplicitFocus
          ? pal.edgeHot
          : pal.ink
        : pal.line
      c.globalAlpha = item.hot ? 0.95 : 0.85
      c.lineWidth = 1
      c.beginPath()
      c.roundRect(at.x - tw / 2 - 5.5, at.y - 8, tw + 11, 16, 4)
      c.stroke()
      c.globalAlpha = 1
      c.fillStyle = item.hot ? pal.ink : pal.mute
      c.textAlign = 'center'
      c.fillText(item.rel, at.x, at.y + 3.5)
    })
  }
}

// Test hook: `?graphstats=1` exposes layout metrics to the browser test suite.
if (
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('graphstats')
) {
  ;(window as unknown as Record<string, unknown>).__relateGraphStats = {
    measure: (
      payload: GraphPayload,
      mode: GraphLayoutMode,
      opts?: { style?: GraphEdgeStyle; collapse?: boolean },
    ) => {
      const g = normalizeGraphPayload(payload)
      return RelateGraphEngine.measure(g.nodes, g.edges, mode, opts)
    },
  }
}
