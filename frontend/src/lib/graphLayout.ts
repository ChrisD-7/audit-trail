// Pure (DOM-free) helpers for the "Clean" graph layout: fan-out collapse, role
// ranking, ELK layered layout, and geometry metrics (edge crossings and
// edge-through-card hits). Kept separate from the canvas renderer so it can be
// measured and tested without drawing.

import type { NormalizedGraphEdge, NormalizedGraphNode } from '../types/api'

export type GraphLayoutMode = 'clean' | 'classic'

export const STACK_MIN_CHILDREN = 6 // collapse when a group has more than 5 members

export interface StackInfo {
  /** Keys of the hidden member nodes. */
  memberKeys: string[]
  count: number
  expanded: boolean
  label: string
}

export interface ViewNode extends NormalizedGraphNode {
  stack?: StackInfo
}

export interface ViewEdge extends NormalizedGraphEdge {
  /** >1 when this edge stands for several collapsed edges. */
  count?: number
}

export interface CollapsedView {
  nodes: ViewNode[]
  edges: ViewEdge[]
  stacks: Map<string, StackInfo>
  /** member key -> stack key, for every collapsible group (expanded or not). */
  memberToStack: Map<string, string>
}

function plural(label: string, n: number): string {
  if (n === 1) return label
  if (/(s|x|ch|sh)$/i.test(label)) return `${label}es`
  return `${label}s`
}

/** Spaced display label for a type such as "WarningLetter" -> "Warning Letter". */
function spaced(label: string): string {
  return label.replace(/([a-z])([A-Z])/g, '$1 $2')
}

/**
 * Collapse fan-out: nodes of the same label that share an identical connection
 * signature (same neighbours via the same relationship types) and number more
 * than 5 are folded into one stack node ("10 Observations") with ONE edge per
 * shared connection. Expanded stacks keep a header card wired to the members.
 */
export function collapseFanout(
  nodes: NormalizedGraphNode[],
  edges: NormalizedGraphEdge[],
  expanded: ReadonlySet<string>,
): CollapsedView {
  const incident = new Map<string, string[]>()
  const addSig = (key: string, sig: string) => {
    const list = incident.get(key)
    if (list) list.push(sig)
    else incident.set(key, [sig])
  }
  for (const e of edges) {
    if (e.a === e.b) continue
    addSig(e.a, `o|${e.rel}|${e.b}`)
    addSig(e.b, `i|${e.rel}|${e.a}`)
  }

  const groups = new Map<string, NormalizedGraphNode[]>()
  for (const n of nodes) {
    const sigs = incident.get(n.key)
    if (!sigs || !sigs.length) continue
    const gk = `${n.type}#${[...sigs].sort().join('&')}`
    const list = groups.get(gk)
    if (list) list.push(n)
    else groups.set(gk, [n])
  }

  const stacks = new Map<string, StackInfo>()
  const memberToStack = new Map<string, string>()
  const stackNodes = new Map<string, ViewNode>()
  for (const [gk, members] of groups) {
    if (members.length < STACK_MIN_CHILDREN) continue
    const type = members[0].type
    const key = `stack|${type}|${gk.slice(type.length + 1)}`
    const info: StackInfo = {
      memberKeys: members.map((m) => m.key),
      count: members.length,
      expanded: expanded.has(key),
      label: type,
    }
    stacks.set(key, info)
    for (const m of members) memberToStack.set(m.key, key)
    stackNodes.set(key, {
      key,
      name: `${members.length} ${plural(spaced(type), members.length)}`,
      type,
      properties: {},
      stack: info,
    })
  }

  if (!stacks.size) {
    return { nodes, edges, stacks, memberToStack }
  }

  const outNodes: ViewNode[] = []
  const emittedStacks = new Set<string>()
  for (const n of nodes) {
    const sk = memberToStack.get(n.key)
    if (!sk) {
      outNodes.push(n)
      continue
    }
    if (!emittedStacks.has(sk)) {
      emittedStacks.add(sk)
      outNodes.push(stackNodes.get(sk)!)
    }
    if (stacks.get(sk)!.expanded) outNodes.push(n)
  }

  const outEdges: ViewEdge[] = []
  const bundled = new Map<string, ViewEdge>()
  for (const e of edges) {
    const sa = memberToStack.get(e.a)
    const sb = memberToStack.get(e.b)
    if (!sa && !sb) {
      outEdges.push(e)
      continue
    }
    // Every edge touching a member is bundled onto the stack node.
    const a = sa ?? e.a
    const b = sb ?? e.b
    const bk = `${a}|${b}|${e.rel}`
    const prior = bundled.get(bk)
    if (prior) {
      prior.count = (prior.count ?? 1) + 1
    } else {
      const edge: ViewEdge = { a, b, rel: e.rel, count: 1 }
      bundled.set(bk, edge)
      outEdges.push(edge)
    }
  }
  // Expanded stack: header -> each member (unlabelled), real edges are hidden.
  for (const [sk, info] of stacks) {
    if (!info.expanded) continue
    for (const mk of info.memberKeys) outEdges.push({ a: sk, b: mk, rel: '' })
  }
  return { nodes: outNodes, edges: outEdges, stacks, memberToStack }
}

/** Role-based layer rank: Establishment anchors, then Inspection/Firm, then the rest. */
export function layoutRank(type: string): number {
  switch (type) {
    case 'Establishment':
      return 0
    case 'Inspection':
    case 'Firm':
      return 1
    default:
      return 2
  }
}

/** Vertical order inside the last band: inspection detail first, enforcement after. */
const ENFORCEMENT = new Set([
  'WarningLetter',
  'ComplianceAction',
  'Recall',
  'ImportRefusal',
])

export interface LayoutResult {
  /** Card centre per input node index. */
  positions: Array<{ x: number; y: number }>
  /** Route per input edge index (world coords, source -> target) or null. */
  routes: Array<Array<[number, number]> | null>
}

interface ElkLike {
  layout(graph: unknown): Promise<any>
}

let elkPromise: Promise<ElkLike> | null = null

export function loadElk(): Promise<ElkLike> {
  if (!elkPromise) {
    elkPromise = import('elkjs/lib/elk.bundled.js')
      .then((m) => new (m.default as unknown as new () => ElkLike)())
      .catch((err) => {
        elkPromise = null
        throw err
      })
  }
  return elkPromise
}

export const ELK_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.randomSeed': '2',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.partitioning.activate': 'true',
  'elk.separateConnectedComponents': 'true',
  'elk.spacing.componentComponent': '56',
  'elk.spacing.nodeNode': '34',
  'elk.spacing.edgeNode': '26',
  'elk.spacing.edgeEdge': '14',
  'elk.layered.spacing.nodeNodeBetweenLayers': '230',
  'elk.layered.spacing.edgeNodeBetweenLayers': '28',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '14',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  'elk.layered.crossingMinimization.greedySwitch.type': 'TWO_SIDED',
  'elk.layered.crossingMinimization.greedySwitchHierarchical.type': 'TWO_SIDED',
  'elk.layered.crossingMinimization.greedySwitch.activationThreshold': '0',
  'elk.layered.considerModelOrder.strategy': 'NONE',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.nodePlacement.favorStraightEdges': 'true',
  'elk.layered.thoroughness': '100',
  'elk.layered.mergeEdges': 'false',
  'elk.layered.edgeRouting.selfLoopDistribution': 'EQUALLY',
}

export interface LayoutInput {
  nodes: Array<{ type: string; w: number; h: number }>
  edges: Array<{ a: number; b: number }>
}

/** ELK layered layout with role-based partitions. Node order = model order. */
export async function computeCleanLayout(input: LayoutInput): Promise<LayoutResult> {
  const elk = await loadElk()
  const { nodes, edges } = input

  // Model order: nodes grouped by role, enforcement after inspection detail, so
  // considerModelOrder keeps related cards together before crossing minimisation.
  const nodeOrder = nodes
    .map((nd, i) => ({ nd, i }))
    .sort((p, q) => {
      const rp = layoutRank(p.nd.type)
      const rq = layoutRank(q.nd.type)
      if (rp !== rq) return rp - rq
      const ep = ENFORCEMENT.has(p.nd.type) ? 1 : 0
      const eq = ENFORCEMENT.has(q.nd.type) ? 1 : 0
      return ep - eq || p.i - q.i
    })
    .map((o) => o.i)

  const swapped: boolean[] = []
  const elkEdges: Array<{ id: string; sources: string[]; targets: string[] }> = []
  const edgeIdOf: Array<string | null> = []
  edges.forEach((e, i) => {
    if (e.a === e.b) {
      edgeIdOf.push(null)
      swapped.push(false)
      return
    }
    // Reverse direction for layout only: edges point from the lower role rank
    // to the higher one so the hub / anchor lands in the first column.
    const rev = layoutRank(nodes[e.a].type) > layoutRank(nodes[e.b].type)
    swapped.push(rev)
    const id = `e${i}`
    edgeIdOf.push(id)
    elkEdges.push(
      rev
        ? { id, sources: [`n${e.b}`], targets: [`n${e.a}`] }
        : { id, sources: [`n${e.a}`], targets: [`n${e.b}`] },
    )
  })

  const graph = {
    id: 'root',
    layoutOptions: ELK_OPTIONS,
    children: nodeOrder.map((i) => ({
      id: `n${i}`,
      width: nodes[i].w,
      height: nodes[i].h,
      layoutOptions: {
        'elk.partitioning.partition': String(layoutRank(nodes[i].type)),
      },
    })),
    edges: elkEdges,
  }

  const out = await elk.layout(graph)
  const positions: Array<{ x: number; y: number }> = new Array(nodes.length)
  for (const c of out.children ?? []) {
    const i = Number(String(c.id).slice(1))
    positions[i] = { x: c.x + c.width / 2, y: c.y + c.height / 2 }
  }
  nodes.forEach((_, i) => {
    if (!positions[i]) positions[i] = { x: 0, y: 0 }
  })

  const byId = new Map<string, any>()
  for (const e of out.edges ?? []) byId.set(e.id, e)
  const routes = edges.map((_, i) => {
    const id = edgeIdOf[i]
    if (!id) return null
    const sec = byId.get(id)?.sections?.[0]
    if (!sec) return null
    const pts: Array<[number, number]> = [
      [sec.startPoint.x, sec.startPoint.y],
      ...((sec.bendPoints ?? []) as Array<{ x: number; y: number }>).map(
        (p) => [p.x, p.y] as [number, number],
      ),
      [sec.endPoint.x, sec.endPoint.y],
    ]
    return swapped[i] ? pts.reverse() : pts
  })
  return { positions, routes }
}

// ---------------------------------------------------------------------------
// Geometry metrics
// ---------------------------------------------------------------------------

export interface Box {
  cx: number
  cy: number
  w: number
  h: number
}

export interface GeometryStats {
  crossings: number
  throughCard: number
  edges: number
  nodes: number
}

type Pt = [number, number]

function distToBox(p: Pt, b: Box): number {
  const dx = Math.max(Math.abs(p[0] - b.cx) - b.w / 2, 0)
  const dy = Math.max(Math.abs(p[1] - b.cy) - b.h / 2, 0)
  return Math.hypot(dx, dy)
}

function segSeg(p1: Pt, p2: Pt, p3: Pt, p4: Pt): Pt | null {
  const d1x = p2[0] - p1[0]
  const d1y = p2[1] - p1[1]
  const d2x = p4[0] - p3[0]
  const d2y = p4[1] - p3[1]
  const den = d1x * d2y - d1y * d2x
  if (Math.abs(den) < 1e-9) return null
  const t = ((p3[0] - p1[0]) * d2y - (p3[1] - p1[1]) * d2x) / den
  const s = ((p3[0] - p1[0]) * d1y - (p3[1] - p1[1]) * d1x) / den
  if (t < 0 || t >= 1 || s < 0 || s >= 1) return null
  return [p1[0] + t * d1x, p1[1] + t * d1y]
}

function segHitsRect(a: Pt, b: Pt, r: { x0: number; y0: number; x1: number; y1: number }): boolean {
  // Liang-Barsky clip
  let t0 = 0
  let t1 = 1
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const p = [-dx, dx, -dy, dy]
  const q = [a[0] - r.x0, r.x1 - a[0], a[1] - r.y0, r.y1 - a[1]]
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return false
    } else {
      const u = q[i] / p[i]
      if (p[i] < 0) {
        if (u > t1) return false
        if (u > t0) t0 = u
      } else {
        if (u < t0) return false
        if (u < t1) t1 = u
      }
    }
  }
  return t1 - t0 > 1e-6
}

/**
 * Count edge-edge crossings and edge-through-card hits for drawn polylines.
 * An edge's own end cards (detected from its first/last point) are exempt, and
 * edges sharing an end card do not count crossings next to that card.
 */
export function analyzeGeometry(boxes: Box[], lines: Pt[][]): GeometryStats {
  const ends = lines.map((pl) => {
    const near = (p: Pt) => {
      let best = -1
      let bd = Infinity
      boxes.forEach((b, i) => {
        const d = distToBox(p, b)
        if (d < bd) {
          bd = d
          best = i
        }
      })
      return bd <= 8 ? best : -1
    }
    return [near(pl[0]), near(pl[pl.length - 1])] as [number, number]
  })

  let crossings = 0
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const shared = ends[i].filter((x) => x >= 0 && ends[j].includes(x))
      const near = (pt: Pt) =>
        shared.some((s) => distToBox(pt, boxes[s]) < 14)
      for (let a = 0; a + 1 < lines[i].length; a++) {
        for (let b = 0; b + 1 < lines[j].length; b++) {
          const x = segSeg(lines[i][a], lines[i][a + 1], lines[j][b], lines[j][b + 1])
          if (x && !near(x)) crossings++
        }
      }
    }
  }

  let throughCard = 0
  lines.forEach((pl, i) => {
    boxes.forEach((b, k) => {
      if (ends[i].includes(k)) return
      const r = {
        x0: b.cx - b.w / 2 + 1,
        x1: b.cx + b.w / 2 - 1,
        y0: b.cy - b.h / 2 + 1,
        y1: b.cy + b.h / 2 - 1,
      }
      for (let s = 0; s + 1 < pl.length; s++) {
        if (segHitsRect(pl[s], pl[s + 1], r)) {
          throughCard++
          return
        }
      }
    })
  })

  return { crossings, throughCard, edges: lines.length, nodes: boxes.length }
}
