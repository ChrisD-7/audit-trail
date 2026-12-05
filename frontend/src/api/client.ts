import type {
  AgentQueryRequest,
  AgentQueryResponse,
  AgentStreamErrorEvent,
  AgentStreamStatusEvent,
  AgentStreamToolResultEvent,
  EngineResponse,
  FiltersResponse,
  GraphResponse,
  HealthResponse,
  InspectionDetailResponse,
  ModelsResponse,
  RecallDetailResponse,
  SearchRequest,
  SearchResponse,
  WarningLetterDetailResponse,
} from '../types/api'

export class ApiError extends Error {
  status: number
  detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.status = status
    this.detail = detail
  }
}

async function extractErrorDetail(response: Response): Promise<string> {
  let detail = `Request failed with HTTP ${response.status}`
  try {
    const data = (await response.json()) as { detail?: unknown; error?: unknown }
    if (typeof data.detail === 'string' && data.detail.trim()) {
      detail = data.detail
    } else if (typeof data.error === 'string' && data.error.trim()) {
      detail = data.error
    }
  } catch {
    const text = await response.text().catch(() => '')
    if (text.trim()) detail = text.slice(0, 240)
  }
  return detail
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })

  if (!response.ok) {
    throw new ApiError(response.status, await extractErrorDetail(response))
  }

  return (await response.json()) as T
}

export function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return fetchJson<HealthResponse>('/api/health', { signal })
}

export function getEngine(signal?: AbortSignal): Promise<EngineResponse> {
  return fetchJson<EngineResponse>('/api/engine', { signal })
}

export function getModels(signal?: AbortSignal): Promise<ModelsResponse> {
  return fetchJson<ModelsResponse>('/api/models', { signal })
}

export function getFilters(signal?: AbortSignal): Promise<FiltersResponse> {
  return fetchJson<FiltersResponse>('/api/filters', { signal })
}

export function searchEvidence(
  payload: SearchRequest,
  signal?: AbortSignal,
): Promise<SearchResponse> {
  return fetchJson<SearchResponse>('/api/search', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  })
}

export function getInspectionDetail(
  inspectionId: string,
  signal?: AbortSignal,
): Promise<InspectionDetailResponse> {
  return fetchJson<InspectionDetailResponse>(
    `/api/inspection/${encodeURIComponent(inspectionId)}`,
    { signal },
  )
}

export function getWarningLetterDetail(
  wlId: string,
  signal?: AbortSignal,
): Promise<WarningLetterDetailResponse> {
  const clean = wlId.trim().replace(/^WarningLetter:/, '')
  const encodedPath = clean
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return fetchJson<WarningLetterDetailResponse>(
    `/api/warning-letter/${encodedPath}`,
    { signal },
  )
}

export function getRecallDetail(
  recallId: string,
  signal?: AbortSignal,
): Promise<RecallDetailResponse> {
  const clean = recallId.trim().replace(/^Recall:/, '')
  return fetchJson<RecallDetailResponse>(
    `/api/recall/${encodeURIComponent(clean)}`,
    { signal },
  )
}

export function getGraphOverview(
  limit = 24,
  signal?: AbortSignal,
): Promise<GraphResponse> {
  return fetchJson<GraphResponse>(`/api/graph/overview?limit=${limit}`, {
    signal,
  })
}

export function getEstablishmentGraph(
  fei: string,
  signal?: AbortSignal,
): Promise<GraphResponse> {
  return fetchJson<GraphResponse>(
    `/api/graph/establishment/${encodeURIComponent(fei.trim())}`,
    { signal },
  )
}

export function queryAgent(
  payload: AgentQueryRequest,
  signal?: AbortSignal,
): Promise<AgentQueryResponse> {
  return fetchJson<AgentQueryResponse>('/api/agent/query', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  })
}

export interface AgentStreamCallbacks {
  onStatus?: (event: AgentStreamStatusEvent) => void
  onToolResult?: (event: AgentStreamToolResultEvent) => void
  onDone?: (event: AgentQueryResponse) => void
  onError?: (event: AgentStreamErrorEvent) => void
}

function parseSseFrame(rawFrame: string): { event: string; data: unknown } | null {
  const lines = rawFrame.split('\n')
  let eventName = 'message'
  const dataLines: string[] = []

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      eventName = line.slice(6).replace(/^ /, '').trim() || 'message'
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''))
    }
  }

  if (dataLines.length === 0) return null
  const rawData = dataLines.join('\n').trim()
  if (!rawData) return null

  try {
    return { event: eventName, data: JSON.parse(rawData) as unknown }
  } catch {
    return null
  }
}

/**
 * Stream live multi-hop GraphRAG status steps, Cypher tool results, and the
 * final grounded payload over POST /api/agent/stream using SSE framing.
 */
export async function streamAgentQuery(
  payload: AgentQueryRequest,
  callbacks: AgentStreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch('/api/agent/stream', {
    method: 'POST',
    headers: {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  })

  if (!response.ok) {
    const detail = await extractErrorDetail(response)
    if (callbacks.onError) {
      callbacks.onError({ status_code: response.status, detail })
      return
    }
    throw new ApiError(response.status, detail)
  }

  const body = response.body
  if (!body) {
    const detail = 'Streaming response body unavailable.'
    if (callbacks.onError) {
      callbacks.onError({ status_code: 502, detail })
      return
    }
    throw new ApiError(502, detail)
  }

  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let sawTerminal = false

  const dispatchFrame = (rawFrame: string) => {
    const parsed = parseSseFrame(rawFrame)
    if (!parsed) return
    switch (parsed.event) {
      case 'status':
        callbacks.onStatus?.(parsed.data as AgentStreamStatusEvent)
        break
      case 'tool_result':
        callbacks.onToolResult?.(parsed.data as AgentStreamToolResultEvent)
        break
      case 'done':
        sawTerminal = true
        callbacks.onDone?.(parsed.data as AgentQueryResponse)
        break
      case 'error':
        sawTerminal = true
        callbacks.onError?.(parsed.data as AgentStreamErrorEvent)
        break
      default:
        break
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        dispatchFrame(frame)
        boundary = buffer.indexOf('\n\n')
      }
    }

    buffer += decoder.decode().replace(/\r\n/g, '\n')
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      dispatchFrame(frame)
      boundary = buffer.indexOf('\n\n')
    }
    if (buffer.trim()) {
      dispatchFrame(buffer)
    }

    if (!sawTerminal && !signal?.aborted) {
      callbacks.onError?.({
        status_code: 502,
        detail: 'Agent stream ended before returning a final response.',
      })
    }
  } finally {
    reader.releaseLock()
  }
}

export function buildPdfUrl(stem: string, page = 1): string {
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1
  return `/api/pdf/${encodeURIComponent(stem)}#page=${safePage}&view=FitH`
}

export function buildPdfDownloadUrl(stem: string): string {
  return `/api/pdf/${encodeURIComponent(stem)}?download=1`
}

export function buildWlPdfUrl(wlId: string): string {
  const clean = wlId.trim().replace(/^WarningLetter:/, '')
  return `/api/warning-letter/${encodeURIComponent(clean)}/pdf`
}

export function buildWlPdfDownloadUrl(wlId: string): string {
  return `${buildWlPdfUrl(wlId)}?download=1`
}

export function buildRecallPdfUrl(recallId: string): string {
  const clean = recallId.trim().replace(/^Recall:/, '')
  return `/api/recall/${encodeURIComponent(clean)}/pdf`
}

export function buildRecallPdfDownloadUrl(recallId: string): string {
  return `${buildRecallPdfUrl(recallId)}?download=1`
}
