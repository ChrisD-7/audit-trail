import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Orb } from '@/components/aicss/Orb'
import {
  getEstablishmentGraph,
  getFilters,
  getGraphOverview,
  getHealth,
  getInspectionDetail,
  getModels,
  getRecallDetail,
  getWarningLetterDetail,
  streamAgentQuery,
} from './api/client'
import { ChatWorkspace } from './components/ChatWorkspace'
import { FullscreenToggleButton } from './components/FullscreenToggleButton'
import { InspectorPdfPane } from './components/InspectorPdfPane'
import { LandingHero } from './components/LandingHero'
import { PaneSplitter } from './components/PaneSplitter'
import { RelateGraphCanvas } from './components/RelateGraphCanvas'
import { ScanBars } from './components/ScanBars'
import { SearchPanel } from './components/SearchPanel'
import { TopBar } from './components/TopBar'
import { useEscapeKey } from './hooks/useEscapeKey'
import { normalizeGraphPayload } from './lib/relateGraph'
import type {
  AgentCitation,
  ChatHistoryMessage,
  ChatTurn,
  FiltersResponse,
  HealthResponse,
  InspectionDetailResponse,
  InspectionObservation,
  InspectorTarget,
  ModelsResponse,
  NormalizedGraphEdge,
  NormalizedGraphNode,
  PaneId,
  RecallDetailResponse,
  SearchHit,
  ThemeMode,
  WarningLetterDetailResponse,
  WorkspaceMode,
} from './types/api'

const LOCKED_AGENT_MODEL = 'deepseek/deepseek-v4.1-flash-1017:floor'
const LAYOUT_STORAGE_KEY = 'fda483-layout-v1'
const DEFAULT_TWO_PANE: [number, number] = [42, 58]
const DEFAULT_THREE_PANE: [number, number, number] = [32, 34, 34]
const DEFAULT_PDF_PCT = 50

interface LayoutPrefs {
  twoPane: [number, number]
  threePane: [number, number, number]
  pdfPct: number
}

function readStoredLayout(): LayoutPrefs {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY)
    if (!raw) {
      return {
        twoPane: [...DEFAULT_TWO_PANE],
        threePane: [...DEFAULT_THREE_PANE],
        pdfPct: DEFAULT_PDF_PCT,
      }
    }
    const parsed = JSON.parse(raw) as Partial<LayoutPrefs>
    const twoValid =
      Array.isArray(parsed.twoPane) &&
      parsed.twoPane.length === 2 &&
      parsed.twoPane.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 22) &&
      Math.abs(parsed.twoPane[0] + parsed.twoPane[1] - 100) < 1
    const threeValid =
      Array.isArray(parsed.threePane) &&
      parsed.threePane.length === 3 &&
      parsed.threePane.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 20) &&
      Math.abs(parsed.threePane[0] + parsed.threePane[1] + parsed.threePane[2] - 100) < 1
    const pdfValid =
      typeof parsed.pdfPct === 'number' &&
      Number.isFinite(parsed.pdfPct) &&
      parsed.pdfPct >= 20 &&
      parsed.pdfPct <= 75

    return {
      twoPane: twoValid ? [parsed.twoPane![0], parsed.twoPane![1]] : [...DEFAULT_TWO_PANE],
      threePane: threeValid
        ? [parsed.threePane![0], parsed.threePane![1], parsed.threePane![2]]
        : [...DEFAULT_THREE_PANE],
      pdfPct: pdfValid ? parsed.pdfPct! : DEFAULT_PDF_PCT,
    }
  } catch {
    return {
      twoPane: [...DEFAULT_TWO_PANE],
      threePane: [...DEFAULT_THREE_PANE],
      pdfPct: DEFAULT_PDF_PCT,
    }
  }
}

function getInitialTheme(): ThemeMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme')
    if (attr === 'light' || attr === 'dark') return attr
  }
  return 'dark'
}

function buildChatHistory(turns: ChatTurn[]): ChatHistoryMessage[] {
  const messages: ChatHistoryMessage[] = []
  for (const turn of turns) {
    if (turn.status !== 'done' || !turn.response?.answer) continue
    const q = turn.question.trim().slice(0, 1500)
    const a = turn.response.answer.trim().slice(0, 1500)
    if (q) messages.push({ role: 'user', content: q })
    if (a) messages.push({ role: 'assistant', content: a })
  }
  return messages.slice(-6)
}

export function App() {
  const [hasEnteredWorkspace, setHasEnteredWorkspace] = useState(false)
  const [landingSearchQuery, setLandingSearchQuery] = useState<string>('')
  const [mode, setMode] = useState<WorkspaceMode>('chat')
  const [hasOpenedSearch, setHasOpenedSearch] = useState(false)
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme)

  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [filters, setFilters] = useState<FiltersResponse | null>(null)
  const [models, setModels] = useState<ModelsResponse | null>(null)
  const lockedModel = models?.default_model || LOCKED_AGENT_MODEL

  // Initial overview graph (displayed before any chat turn or on Reset Overview)
  const [overviewGraph, setOverviewGraph] = useState<{
    nodes: NormalizedGraphNode[]
    edges: NormalizedGraphEdge[]
  }>({ nodes: [], edges: [] })
  const [graphLoading, setGraphLoading] = useState<boolean>(true)
  const [graphOverride, setGraphOverride] = useState<{
    label: string
    nodes: NormalizedGraphNode[]
    edges: NormalizedGraphEdge[]
  } | null>(null)

  // Multi-turn chat state
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null)
  const [isQuerying, setIsQuerying] = useState<boolean>(false)
  const [remainingQuota, setRemainingQuota] = useState<number | null>(null)

  // 3rd-pane Inspector & PDF state (open when inspectorTarget !== null)
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null)
  const [inspectorTarget, setInspectorTarget] =
    useState<InspectorTarget | null>(null)
  const [inspectionDetail, setInspectionDetail] =
    useState<InspectionDetailResponse | null>(null)
  const [warningLetterDetail, setWarningLetterDetail] =
    useState<WarningLetterDetailResponse | null>(null)
  const [recallDetail, setRecallDetail] =
    useState<RecallDetailResponse | null>(null)
  const [inspectionLoading, setInspectionLoading] = useState<boolean>(false)
  const [inspectionError, setInspectionError] = useState<string | null>(null)
  const [activeObservationId, setActiveObservationId] = useState<string | null>(
    null,
  )
  const [activePage, setActivePage] = useState<number>(1)

  const [layout, setLayout] = useState<LayoutPrefs>(readStoredLayout)
  const [isResizingPane, setIsResizingPane] = useState(false)
  const [fullscreenPane, setFullscreenPane] = useState<PaneId | null>(null)

  const toggleFullscreenPane = useCallback((pane: PaneId) => {
    setFullscreenPane((prev) => (prev === pane ? null : pane))
  }, [])

  useEscapeKey(fullscreenPane !== null, () => setFullscreenPane(null))

  const mainRef = useRef<HTMLElement | null>(null)
  const inspectionAbortRef = useRef<AbortController | null>(null)
  const graphAbortRef = useRef<AbortController | null>(null)
  const agentStreamAbortRef = useRef<AbortController | null>(null)
  const turnsRef = useRef<ChatTurn[]>(turns)
  turnsRef.current = turns

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout))
    } catch {
      // ignore storage failures
    }
  }, [layout])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    document.documentElement.classList.toggle('dark', theme === 'dark')
    try {
      localStorage.setItem('fda483-theme', theme)
    } catch {
      // ignore storage failures
    }
  }, [theme])

  useEffect(() => {
    return () => {
      agentStreamAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    document.title = 'Audit Trail'
  }, [])

  useEffect(() => {
    const controller = new AbortController()

    void getHealth(controller.signal)
      .then((data) => {
        setHealth(data)
      })
      .catch(() => {})

    void getFilters(controller.signal)
      .then((data) => setFilters(data))
      .catch(() => {})

    void getModels(controller.signal)
      .then((data) => {
        setModels(data)
      })
      .catch(() => {})

    void getGraphOverview(24, controller.signal)
      .then((raw) => {
        setOverviewGraph(normalizeGraphPayload(raw))
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setGraphLoading(false)
      })

    return () => controller.abort()
  }, [])

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
  }, [])

  const loadEvidence = useCallback(
    async (opts: {
      inspectionId?: string | null
      warningLetterId?: string | null
      recallId?: string | null
    }) => {
      inspectionAbortRef.current?.abort()
      const controller = new AbortController()
      inspectionAbortRef.current = controller

      setInspectionDetail(null)
      setWarningLetterDetail(null)
      setRecallDetail(null)
      setInspectionError(null)

      const wlId = opts.warningLetterId?.trim() || null
      const rcId = opts.recallId?.trim() || null
      // Strict 3-way separation: Warning Letters and Recalls load only their own data & PDF,
      // never auto-substituting a Form 483 Inspection.
      const resolvedInspectionId =
        wlId || rcId ? null : opts.inspectionId?.trim() || null

      if (!wlId && !rcId && !resolvedInspectionId) {
        setInspectionLoading(false)
        return
      }

      setInspectionLoading(true)

      try {
        if (rcId) {
          const detail = await getRecallDetail(rcId, controller.signal)
          if (!controller.signal.aborted) {
            setRecallDetail(detail)
          }
          return
        }

        if (wlId) {
          const wlDetail = await getWarningLetterDetail(wlId, controller.signal)
          if (!controller.signal.aborted) {
            setWarningLetterDetail(wlDetail)
          }
          return
        }

        if (resolvedInspectionId) {
          const detail = await getInspectionDetail(
            resolvedInspectionId,
            controller.signal,
          )
          if (!controller.signal.aborted) {
            setInspectionDetail(detail)
          }
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError') return
        setInspectionDetail(null)
        setWarningLetterDetail(null)
        setRecallDetail(null)
        setInspectionError(
          err instanceof Error ? err.message : 'Failed to load regulatory detail',
        )
      } finally {
        if (!controller.signal.aborted) setInspectionLoading(false)
      }
    },
    [],
  )

  const handleCloseInspector = useCallback(() => {
    inspectionAbortRef.current?.abort()
    setInspectorTarget(null)
    setInspectionDetail(null)
    setWarningLetterDetail(null)
    setRecallDetail(null)
    setInspectionError(null)
    setInspectionLoading(false)
    setSelectedNodeKey(null)
    setActiveObservationId(null)
  }, [])

  const handleSelectMode = useCallback((nextMode: WorkspaceMode) => {
    setMode(nextMode)
    if (nextMode === 'search') {
      setHasOpenedSearch(true)
    }
  }, [])

  const handleExpandFei = useCallback(async (fei: string) => {
    const clean = fei.trim()
    if (!clean) return
    graphAbortRef.current?.abort()
    const controller = new AbortController()
    graphAbortRef.current = controller

    setGraphLoading(true)
    setSelectedNodeKey(null)

    try {
      const raw = await getEstablishmentGraph(clean, controller.signal)
      const normalized = normalizeGraphPayload(raw)
      setGraphOverride({
        label: `FEI ${clean}`,
        nodes: normalized.nodes,
        edges: normalized.edges,
      })
    } catch {
      // Keep current graph visible if establishment lookup fails
    } finally {
      if (!controller.signal.aborted) setGraphLoading(false)
    }
  }, [])

  const handleResetOverview = useCallback(() => {
    setGraphOverride(null)
    setSelectedNodeKey(null)
  }, [])

  const handleSubmitQuestion = useCallback(
    async (question: string) => {
      agentStreamAbortRef.current?.abort()
      const controller = new AbortController()
      agentStreamAbortRef.current = controller

      const history = buildChatHistory(turnsRef.current)
      const turnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      const pendingTurn: ChatTurn = {
        id: turnId,
        question,
        model: lockedModel,
        status: 'pending',
        streamStatus: {
          phase: 'thinking',
          step: 0,
          message: 'Planning regulatory queries…',
        },
        streamSteps: [],
        graphNodes: [],
        graphEdges: [],
      }

      setTurns((prev) => [...prev, pendingTurn])
      setActiveTurnId(turnId)
      setGraphOverride(null)
      setIsQuerying(true)

      const updateTurn = (updater: (t: ChatTurn) => ChatTurn) => {
        setTurns((prev) => prev.map((t) => (t.id === turnId ? updater(t) : t)))
      }

      try {
        await streamAgentQuery(
          { question, model: lockedModel, history },
          {
            onStatus: (ev) => {
              if (controller.signal.aborted) return
              updateTurn((t) => ({ ...t, streamStatus: ev }))
            },
            onToolResult: (ev) => {
              if (controller.signal.aborted) return
              updateTurn((t) => ({
                ...t,
                streamSteps: [...(t.streamSteps ?? []), ev],
              }))
            },
            onDone: (resp) => {
              if (controller.signal.aborted) return
              const normalized = normalizeGraphPayload(resp.graph)
              updateTurn((t) => ({
                ...t,
                status: resp.error ? 'error' : 'done',
                response: resp,
                error: resp.error ?? undefined,
                graphNodes: normalized.nodes,
                graphEdges: normalized.edges,
              }))

              if (typeof resp.remaining_quota === 'number') {
                setRemainingQuota(resp.remaining_quota)
              }

              if (normalized.nodes.length > 0) {
                setGraphOverride(null)
                setSelectedNodeKey(null)
              }
            },
            onError: (errEv) => {
              if (controller.signal.aborted) return
              updateTurn((t) => ({
                ...t,
                status: 'error',
                error: errEv.detail,
                errorStatus: errEv.status_code,
              }))
            },
          },
          controller.signal,
        )
      } catch (err) {
        if ((err as Error).name === 'AbortError' || controller.signal.aborted) {
          return
        }
        const message =
          err instanceof Error ? err.message : 'Agent request failed'
        const status =
          typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : undefined
        updateTurn((t) => ({
          ...t,
          status: 'error',
          error: message,
          errorStatus: status,
        }))
      } finally {
        if (agentStreamAbortRef.current === controller) {
          agentStreamAbortRef.current = null
          setIsQuerying(false)
        }
      }
    },
    [lockedModel],
  )

  const handleSelectTurn = useCallback((turnId: string) => {
    setActiveTurnId(turnId)
    setGraphOverride(null)
    setSelectedNodeKey(null)
  }, [])

  const handleClearChat = useCallback(() => {
    agentStreamAbortRef.current?.abort()
    agentStreamAbortRef.current = null
    setIsQuerying(false)
    setTurns([])
    setActiveTurnId(null)
    setGraphOverride(null)
    handleCloseInspector()
  }, [handleCloseInspector])

  const handleSelectGraphNode = useCallback(
    (node: NormalizedGraphNode | null) => {
      if (!node) {
        setSelectedNodeKey(null)
        return
      }

      setSelectedNodeKey(node.key)
      const props = node.properties ?? {}
      const isWl = node.type === 'WarningLetter'
      const isRecall = node.type === 'Recall'
      const pageNum = isWl || isRecall ? 1 : node.pdf_page ?? 1
      const obsId =
        node.type === 'Observation'
          ? String(props.id ?? node.key.replace(/^Observation:/, ''))
          : null
      const wlId = isWl
        ? String(
            node.warning_letter_id ??
              props.id ??
              node.key.replace(/^WarningLetter:/, ''),
          )
        : null
      const recallId = isRecall
        ? String(props.id ?? node.key.replace(/^Recall:/, ''))
        : null
      const linkedInspId =
        node.linked_inspection_id ??
        node.inspection_id ??
        (typeof props.linked_inspection_id === 'string'
          ? props.linked_inspection_id
          : null) ??
        null
      const daysAfter483 =
        node.days_after_483 ??
        (typeof props.days_after_483 === 'number' ? props.days_after_483 : null)

      setActivePage(pageNum)
      setActiveObservationId(obsId)
      setInspectorTarget({
        source: 'node',
        title: String(
          props.recalling_firm ||
            props.fda_legal_name ||
            props.firm_name ||
            props.company_name ||
            node.name,
        ),
        nodeType: node.type,
        inspectionId: linkedInspId,
        warningLetterId: wlId,
        recallId,
        observationId: obsId,
        observationNumber:
          props.number != null ? (props.number as string | number) : null,
        feiNumber: node.fei_number,
        pdfStem: isWl || isRecall ? null : node.pdf_stem,
        pdfAvailable: isWl || isRecall ? false : node.pdf_available,
        fdaMediaUrl: isWl || isRecall ? null : node.fda_media_url,
        sourceUrl: node.source_url,
        pdfPage: pageNum,
        pdfPageEnd: isWl ? 1 : node.pdf_page_end,
        daysAfter483,
        observationText:
          typeof props.text === 'string'
            ? props.text
            : typeof props.text_preview === 'string'
              ? props.text_preview
              : node.text_preview ?? null,
        observationTextGemini:
          typeof props.observation_text_gemini === 'string'
            ? props.observation_text_gemini
            : null,
        properties: {
          ...props,
          ...(node.subject ? { subject: node.subject } : {}),
          ...(node.issuing_office ? { issuing_office: node.issuing_office } : {}),
          ...(node.marcs_id ? { marcs_id: node.marcs_id } : {}),
          ...(daysAfter483 != null ? { days_after_483: daysAfter483 } : {}),
          ...(node.text_preview ? { text_preview: node.text_preview } : {}),
        },
      })

      void loadEvidence(
        isRecall
          ? { recallId }
          : isWl
            ? { warningLetterId: wlId }
            : { inspectionId: linkedInspId },
      )
    },
    [loadEvidence],
  )

  const handleOpenCitation = useCallback(
    (cite: AgentCitation) => {
      const pageNum = cite.pdf_page ?? 1
      if (!cite.inspection_id && !cite.warning_letter_id && cite.fei_number && !cite.source_url) {
        void handleExpandFei(cite.fei_number)
        return
      }

      const wlId = cite.warning_letter_id ? String(cite.warning_letter_id) : null
      const isWlCitation = Boolean(wlId && !cite.inspection_id)
      setActivePage(isWlCitation ? 1 : pageNum)
      setActiveObservationId(null)
      setInspectorTarget({
        source: 'citation',
        activeKey: cite.inspection_id ?? wlId ?? null,
        title:
          cite.fda_legal_name ||
          cite.firm_name ||
          (cite.fei_number ? `FEI ${cite.fei_number}` : 'Citation Evidence'),
        nodeType: isWlCitation ? 'WarningLetter' : 'Observation',
        inspectionId: cite.inspection_id ?? null,
        warningLetterId: isWlCitation ? wlId : null,
        observationNumber: cite.observation_number ?? null,
        feiNumber: cite.fei_number ?? null,
        pdfStem: isWlCitation ? null : cite.pdf_stem ?? null,
        pdfAvailable: isWlCitation ? false : cite.pdf_available ?? false,
        fdaMediaUrl: isWlCitation ? null : cite.fda_media_url ?? null,
        sourceUrl: cite.source_url ?? null,
        pdfPage: isWlCitation ? 1 : pageNum,
        pdfPageEnd: isWlCitation ? 1 : cite.pdf_page_end ?? pageNum,
        properties: {
          ...(cite.fei_number ? { fei_number: cite.fei_number } : {}),
          ...(wlId ? { warning_letter_id: wlId } : {}),
          ...(cite.marcs_id ? { marcs_id: cite.marcs_id } : {}),
          ...(!isWlCitation && cite.pdf_page != null ? { pdf_page: cite.pdf_page } : {}),
        },
      })

      void loadEvidence(
        isWlCitation
          ? { warningLetterId: wlId }
          : { inspectionId: cite.inspection_id ?? null },
      )
    },
    [handleExpandFei, loadEvidence],
  )

  const handleInspectSearchHit = useCallback(
    (hit: SearchHit) => {
      const hitKind = hit.kind ?? (hit as unknown as { result_type?: string }).result_type
      const isWlHit = hitKind === 'warning_letter'
      const isRecallHit = hitKind === 'recall'
      const pageNum = isWlHit || isRecallHit ? 1 : hit.pdf_page ?? 1
      const obsId = hitKind === 'observation' ? hit.id : null
      const wlId = isWlHit
        ? String(hit.warning_letter_id ?? hit.id)
        : null
      const recallId = isRecallHit ? String(hit.id) : null
      const daysAfter483 = hit.escalation?.days_after_483 ?? null

      setActivePage(pageNum)
      setActiveObservationId(obsId)
      setInspectorTarget({
        source: 'search',
        activeKey: hit.id,
        title: hit.fda_legal_name || hit.firm_name || 'Search Evidence',
        nodeType:
          hitKind === 'observation'
            ? 'Observation'
            : hitKind === '483_doc'
              ? 'Inspection'
              : isRecallHit
                ? 'Recall'
                : 'WarningLetter',
        inspectionId: hit.inspection_id ?? null,
        warningLetterId: wlId,
        recallId,
        observationId: obsId,
        observationNumber: hit.observation_number ?? null,
        feiNumber: hit.fei_number ?? null,
        pdfStem: isWlHit || isRecallHit ? null : hit.pdf_stem ?? null,
        pdfAvailable: isWlHit || isRecallHit ? false : hit.pdf_available ?? false,
        fdaMediaUrl: isWlHit || isRecallHit ? null : hit.fda_media_url ?? null,
        sourceUrl: hit.source_url ?? null,
        pdfPage: pageNum,
        pdfPageEnd: isWlHit || isRecallHit ? 1 : hit.pdf_page_end ?? pageNum,
        observationText: hit.observation_text ?? hit.snippet ?? null,
        observationTextGemini: hit.observation_text_gemini ?? null,
        cfrCitations: hit.cfr_citations ?? [],
        escalation: hit.escalation ?? null,
        daysAfter483,
        properties: {
          ...(hit.subject ? { subject: hit.subject } : {}),
          ...(hit.issuing_office ? { issuing_office: hit.issuing_office } : {}),
          ...(hit.marcs_id ? { marcs_id: hit.marcs_id } : {}),
          ...(hit.issue_date ? { issue_date: hit.issue_date } : {}),
          ...(daysAfter483 != null ? { days_after_483: daysAfter483 } : {}),
          ...(hit.snippet ? { text_preview: hit.snippet } : {}),
        },
      })

      void loadEvidence(
        isRecallHit
          ? { recallId }
          : isWlHit
            ? { warningLetterId: wlId }
            : { inspectionId: hit.inspection_id ?? null },
      )
    },
    [loadEvidence],
  )

  const handleSelectObservation = useCallback((obs: InspectionObservation) => {
    setActiveObservationId(obs.id)
    if (obs.pdf_page != null && obs.pdf_page >= 1) {
      setActivePage(obs.pdf_page)
    }
  }, [])

  // Resolve active graph displayed in the center/right Graph pane
  const activeGraph = useMemo(() => {
    if (graphOverride) {
      return {
        label: graphOverride.label,
        nodes: graphOverride.nodes,
        edges: graphOverride.edges,
        isOverride: true,
        isPendingQuery: false,
        statusMessage: null as string | null,
      }
    }
    const turn = turns.find((t) => t.id === activeTurnId)
    if (turn && turn.status === 'pending') {
      return {
        label: 'Building Graph…',
        nodes: [] as NormalizedGraphNode[],
        edges: [] as NormalizedGraphEdge[],
        isOverride: false,
        isPendingQuery: true,
        statusMessage:
          turn.streamStatus?.message ??
          'Querying RelateDB & resolving FEIs for your question…',
      }
    }
    if (turn && turn.status === 'done') {
      if (turn.graphNodes.length > 0) {
        return {
          label: 'Active Graph',
          nodes: turn.graphNodes,
          edges: turn.graphEdges,
          isOverride: false,
          isPendingQuery: false,
          isExamples: turn.response?.graph?.meta?.mode === 'examples',
          statusMessage: null as string | null,
        }
      }
      return {
        label: 'No Matching Entities',
        nodes: [] as NormalizedGraphNode[],
        edges: [] as NormalizedGraphEdge[],
        isOverride: false,
        isPendingQuery: false,
        statusMessage: null as string | null,
      }
    }
    return {
      label: 'Escalated Overview',
      nodes: overviewGraph.nodes,
      edges: overviewGraph.edges,
      isOverride: false,
      isPendingQuery: false,
      statusMessage: null as string | null,
    }
  }, [graphOverride, turns, activeTurnId, overviewGraph])

  const handleViewTriggeringForm483 = useCallback(
    (
      inspectionId: string,
      context?: {
        title?: string
        feiNumber?: string | null
        pdfStem?: string | null
        pdfAvailable?: boolean
        fdaMediaUrl?: string | null
      },
    ) => {
      const cleanId = inspectionId.trim()
      if (!cleanId) return

      const matchingInspNode = activeGraph.nodes.find(
        (n) =>
          n.type === 'Inspection' &&
          (n.inspection_id === cleanId || n.key === `Inspection:${cleanId}`),
      )
      setSelectedNodeKey(matchingInspNode ? matchingInspNode.key : null)
      setActivePage(1)
      setActiveObservationId(null)
      setInspectorTarget({
        source: 'node',
        activeKey: cleanId,
        title: context?.title || 'Triggering Form 483',
        nodeType: 'Inspection',
        inspectionId: cleanId,
        warningLetterId: null,
        observationId: null,
        observationNumber: null,
        feiNumber: context?.feiNumber ?? null,
        pdfStem: context?.pdfStem ?? null,
        pdfAvailable: context?.pdfAvailable ?? false,
        fdaMediaUrl: context?.fdaMediaUrl ?? null,
        pdfPage: 1,
        pdfPageEnd: 1,
        properties: {
          id: cleanId,
          ...(context?.feiNumber ? { fei_number: context.feiNumber } : {}),
        },
      })
      void loadEvidence({ inspectionId: cleanId })
    },
    [activeGraph.nodes, loadEvidence],
  )

  const isInspectorOpen = inspectorTarget !== null

  const getMainAvailWidth = (splitterCount: number) => {
    const rawW =
      mainRef.current?.clientWidth ||
      (typeof window !== 'undefined' ? window.innerWidth : 1440)
    return Math.max(splitterCount === 1 ? 600 : 820, rawW - splitterCount * 6)
  }

  const getTwoPaneBounds = () => {
    const avail = getMainAvailWidth(1)
    const min = Math.min(48, Math.max(22, (280 / avail) * 100))
    return { min, max: 100 - min }
  }

  const getThreePaneMin = () => {
    const avail = getMainAvailWidth(2)
    return Math.min(32, Math.max(20, (260 / avail) * 100))
  }

  const stepTwoPane = (deltaPct: number) => {
    const { min, max } = getTwoPaneBounds()
    setLayout((prev) => {
      const nextLeft = Math.min(max, Math.max(min, prev.twoPane[0] + deltaPct))
      return { ...prev, twoPane: [nextLeft, 100 - nextLeft] }
    })
  }

  const dragTwoPane = (deltaPx: number) => {
    const avail = getMainAvailWidth(1)
    stepTwoPane((deltaPx / avail) * 100)
  }

  const stepThreePaneLeft = (deltaPct: number) => {
    const minP = getThreePaneMin()
    setLayout((prev) => {
      const [p1, , p3] = prev.threePane
      const budget = 100 - p3
      const maxP1 = Math.max(minP, budget - minP)
      const nextP1 = Math.min(maxP1, Math.max(minP, p1 + deltaPct))
      const nextP2 = budget - nextP1
      return { ...prev, threePane: [nextP1, nextP2, p3] }
    })
  }

  const dragThreePaneLeft = (deltaPx: number) => {
    const avail = getMainAvailWidth(2)
    stepThreePaneLeft((deltaPx / avail) * 100)
  }

  const stepThreePaneRight = (deltaPct: number) => {
    const minP = getThreePaneMin()
    setLayout((prev) => {
      const [p1, p2] = prev.threePane
      const budget = 100 - p1
      const maxP2 = Math.max(minP, budget - minP)
      const nextP2 = Math.min(maxP2, Math.max(minP, p2 + deltaPct))
      const nextP3 = budget - nextP2
      return { ...prev, threePane: [p1, nextP2, nextP3] }
    })
  }

  const dragThreePaneRight = (deltaPx: number) => {
    const avail = getMainAvailWidth(2)
    stepThreePaneRight((deltaPx / avail) * 100)
  }

  const twoBounds = getTwoPaneBounds()
  const threeMin = getThreePaneMin()
  const leftFlex = isInspectorOpen ? layout.threePane[0] : layout.twoPane[0]
  const midFlex = isInspectorOpen ? layout.threePane[1] : layout.twoPane[1]
  const rightFlex = layout.threePane[2]

  const handleLandingSubmit = (prompt: string, selectedMode: WorkspaceMode) => {
    setMode(selectedMode)
    setHasEnteredWorkspace(true)
    if (selectedMode === 'search') {
      setHasOpenedSearch(true)
      setLandingSearchQuery(prompt)
    } else {
      void handleSubmitQuestion(prompt)
    }
  }

  return (
    <div className="min-h-dvh lg:h-dvh flex flex-col bg-[var(--surface-0)] text-[var(--ink)] lg:overflow-hidden">
      <a href="#workspace-main" className="skip-link visually-hidden">
        Skip to workspace
      </a>

      <TopBar
        mode={mode}
        onSelectMode={(next) => {
          handleSelectMode(next)
          setHasEnteredWorkspace(true)
        }}
        showModeTabs={hasEnteredWorkspace}
        transparent={!hasEnteredWorkspace}
        onGoHome={() => setHasEnteredWorkspace(false)}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />

      {!hasEnteredWorkspace ? (
        <LandingHero
          mode={mode}
          onSelectMode={setMode}
          onSubmitPrompt={handleLandingSubmit}
          counts={health?.counts ?? null}
          theme={theme}
        />
      ) : (
      /* Resizable 2-Pane (Chat | Graph) expanding cleanly to 3-Pane (Chat | Graph | Inspector & PDF) */
      <main
        ref={mainRef}
        id="workspace-main"
        tabIndex={-1}
        className="split-workspace flex-1 min-h-0 max-w-[1840px] w-full mx-auto focus:outline-none"
      >
        {/* Left Column: Chat (default) OR Search */}
        <section
          aria-label={mode === 'chat' ? 'Agent Console' : 'Hybrid Search'}
          hidden={fullscreenPane !== null && fullscreenPane !== 'chat'}
          style={
            {
              '--pane-flex': fullscreenPane === 'chat' ? 100 : leftFlex,
            } as CSSProperties
          }
          className={`split-pane ${fullscreenPane === 'chat' ? 'h-full flex-1' : 'h-[500px]'} overflow-hidden ${
            fullscreenPane !== null && fullscreenPane !== 'chat' ? 'hidden' : 'flex flex-col'
          } ${isResizingPane ? 'pointer-events-none select-none' : ''}`}
        >
          <div
            role="tabpanel"
            aria-labelledby="mode-tab-chat"
            hidden={mode !== 'chat'}
            className="h-full min-h-0 flex-1 flex flex-col"
          >
            <ChatWorkspace
              turns={turns}
              activeTurnId={activeTurnId}
              isQuerying={isQuerying}
              counts={health?.counts ?? null}
              filters={filters}
              remainingQuota={remainingQuota}
              theme={theme}
              isFullscreen={fullscreenPane === 'chat'}
              onToggleFullscreen={() => toggleFullscreenPane('chat')}
              onSubmitQuestion={handleSubmitQuestion}
              onSelectTurn={handleSelectTurn}
              onClearChat={handleClearChat}
              onOpenCitation={handleOpenCitation}
            />
          </div>

          <div
            role="tabpanel"
            aria-labelledby="mode-tab-search"
            hidden={mode !== 'search'}
            className="h-full min-h-0 flex-1 flex flex-col"
          >
            {(hasOpenedSearch || mode === 'search') && (
              <SearchPanel
                filters={filters}
                initialQuery={landingSearchQuery}
                theme={theme}
                activeHitId={
                  inspectorTarget?.source === 'search'
                    ? (inspectorTarget.activeKey ?? null)
                    : null
                }
                isFullscreen={fullscreenPane === 'chat'}
                onToggleFullscreen={() => toggleFullscreenPane('chat')}
                onInspectHit={handleInspectSearchHit}
                onExploreFeiGraph={(fei) => void handleExpandFei(fei)}
              />
            )}
          </div>
        </section>

        {/* Horizontal Resizer 1: Left <-> Center/Right Graph */}
        {fullscreenPane === null && (
        <PaneSplitter
          orientation="vertical"
          label={
            isInspectorOpen
              ? 'Resize left console and middle graph pane'
              : 'Resize left console and graph pane'
          }
          valueNow={leftFlex}
          valueMin={isInspectorOpen ? threeMin : twoBounds.min}
          valueMax={
            isInspectorOpen
              ? Math.max(threeMin, 100 - rightFlex - threeMin)
              : twoBounds.max
          }
          onDragStart={() => setIsResizingPane(true)}
          onDragDelta={isInspectorOpen ? dragThreePaneLeft : dragTwoPane}
          onDragEnd={() => setIsResizingPane(false)}
          onStepPercent={isInspectorOpen ? stepThreePaneLeft : stepTwoPane}
          onReset={() =>
            setLayout((prev) =>
              isInspectorOpen
                ? { ...prev, threePane: [...DEFAULT_THREE_PANE] }
                : { ...prev, twoPane: [...DEFAULT_TWO_PANE] },
            )
          }
          className="hidden lg:flex"
        />
        )}

        {/* Center/Right Column: Always-Visible Interactive RelateGraph */}
        <section
          aria-label="RelateGraph Canvas"
          hidden={fullscreenPane !== null && fullscreenPane !== 'graph'}
          style={
            {
              '--pane-flex': fullscreenPane === 'graph' ? 100 : midFlex,
            } as CSSProperties
          }
          className={`split-pane ${fullscreenPane === 'graph' ? 'h-full flex-1' : 'h-[520px]'} ${
            fullscreenPane !== null && fullscreenPane !== 'graph' ? 'hidden' : 'flex flex-col'
          } bg-[var(--surface-0)] overflow-hidden border-t lg:border-t-0 border-[var(--line)] ${
            isResizingPane ? 'pointer-events-none select-none' : ''
          }`}
        >
          <div className="h-[46px] min-h-[46px] px-4 border-b border-[var(--line)] bg-[var(--surface-1)] flex flex-nowrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--ink)] min-w-0">
              <Orb variant="S5" size={16} label="RelateGraph" />
              <span className="shrink-0">RelateGraph</span>
              <span className="text-[11px] font-mono text-[var(--ink-muted)] tabular-nums truncate">
                ({activeGraph.nodes.length} nodes · {activeGraph.edges.length} edges)
              </span>
              {'isExamples' in activeGraph && activeGraph.isExamples && (
                <span
                  data-testid="graph-examples-caption"
                  className="text-[11px] text-[var(--ink-muted)] italic truncate"
                  title="This graph shows example records behind the aggregate numbers in the answer."
                >
                  Example subgraph for an aggregate answer
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 text-[11px] font-mono text-[var(--ink-muted)] shrink-0">
              <span className="truncate max-w-[160px]">{activeGraph.label}</span>
              <ScanBars active={graphLoading || activeGraph.isPendingQuery} theme={theme} />
              <FullscreenToggleButton
                paneName="RelateGraph"
                isFullscreen={fullscreenPane === 'graph'}
                onToggle={() => toggleFullscreenPane('graph')}
              />
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
            <RelateGraphCanvas
              nodes={activeGraph.nodes}
              edges={activeGraph.edges}
              selectedKey={selectedNodeKey}
              loading={graphLoading || activeGraph.isPendingQuery}
              loadingMessage={activeGraph.statusMessage}
              canResetOverview={activeGraph.isOverride}
              onResetOverview={handleResetOverview}
              onSelectNode={handleSelectGraphNode}
            />
          </div>
        </section>

        {/* Horizontal Resizer 2 + 3rd Pane (Far Right): Inspector & PDF */}
        {isInspectorOpen && (
          <>
            {fullscreenPane === null && (
            <PaneSplitter
              orientation="vertical"
              label="Resize middle graph and Inspector PDF pane"
              valueNow={midFlex}
              valueMin={threeMin}
              valueMax={Math.max(threeMin, 100 - leftFlex - threeMin)}
              onDragStart={() => setIsResizingPane(true)}
              onDragDelta={dragThreePaneRight}
              onDragEnd={() => setIsResizingPane(false)}
              onStepPercent={stepThreePaneRight}
              onReset={() =>
                setLayout((prev) => ({
                  ...prev,
                  threePane: [...DEFAULT_THREE_PANE],
                }))
              }
              className="hidden lg:flex"
            />
            )}
            <section
              aria-label="Inspector and PDF Evidence"
              hidden={fullscreenPane !== null && fullscreenPane !== 'inspector'}
              style={
                {
                  '--pane-flex': fullscreenPane === 'inspector' ? 100 : rightFlex,
                } as CSSProperties
              }
              className={`split-pane ${fullscreenPane === 'inspector' ? 'h-full flex-1' : 'h-[620px]'} overflow-hidden ${
                fullscreenPane !== null && fullscreenPane !== 'inspector' ? 'hidden' : 'flex flex-col'
              } border-t lg:border-t-0 border-[var(--line)] ${
                isResizingPane ? 'pointer-events-none select-none' : ''
              }`}
            >
              <InspectorPdfPane
                target={inspectorTarget}
                inspectionDetail={inspectionDetail}
                warningLetterDetail={warningLetterDetail}
                recallDetail={recallDetail}
                inspectionLoading={inspectionLoading}
                inspectionError={inspectionError}
                activeObservationId={activeObservationId}
                activePage={activePage}
                pdfHeightPct={layout.pdfPct}
                isParentDragging={isResizingPane}
                onChangePdfHeightPct={(nextPct) =>
                  setLayout((prev) => ({ ...prev, pdfPct: nextPct }))
                }
                onResetPdfHeightPct={() =>
                  setLayout((prev) => ({ ...prev, pdfPct: DEFAULT_PDF_PCT }))
                }
                onSelectPage={setActivePage}
                onSelectObservation={handleSelectObservation}
                onExpandFei={(fei) => void handleExpandFei(fei)}
                onViewTriggeringForm483={handleViewTriggeringForm483}
                isFullscreen={fullscreenPane === 'inspector'}
                onToggleFullscreen={() => toggleFullscreenPane('inspector')}
                onClose={() => {
                  setFullscreenPane((prev) => (prev === 'inspector' ? null : prev))
                  handleCloseInspector()
                }}
              />
            </section>
          </>
        )}
      </main>
      )}
    </div>
  )
}

export default App
