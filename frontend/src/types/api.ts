export type WorkspaceMode = 'chat' | 'search'
export type SidePanelTab = 'graph' | 'inspector'

export type SearchScope = 'all' | 'observations' | '483_docs' | 'warning_letters' | 'recalls'
export type SearchMode = 'hybrid' | 'semantic' | 'fulltext'

export interface HealthCounts {
  inspections: number
  observations: number
  establishments: number
  verified_establishments: number
  warning_letters: number
  escalations: number
  recalls?: number
}

export interface HealthResponse {
  status: string
  relate_connected: boolean
  elapsed_ms: number
  counts: HealthCounts
  embedding_model: string
  embedding_dims: number
  mcp_url?: string
  mode?: string
  sample_pdf_count?: number
}

export interface EngineIndex {
  name: string
  type: string
  state: string
}

export interface EngineResponse {
  engine: string
  relate_version: string | null
  mode: string
  access_mode?: string
  store_file: string | null
  store_size_mib: number | null
  read_only: boolean
  node_count: number
  relationship_count: number
  labels: Array<{ label: string; count: number }>
  relationship_types: Array<{ type: string; count: number }>
  indexes: EngineIndex[]
  indexes_online: number
  indexes_total: number
  vector_indexes: string[]
  fulltext_indexes: string[]
  query_ms: number
  http_api_url: string
  mcp_url: string
}

export interface ModelOption {
  id: string
  name: string
  provider: string
  description: string
}

export interface ModelsResponse {
  default_model: string
  embedding_model: string
  models: ModelOption[]
}

export interface PresetQuestion {
  id: string
  title: string
  question: string
}

export interface FeaturedFei {
  fei: string
  firm_name: string
  fda_legal_name?: string
  country?: string
  product_type?: string
  escalated_count?: number
  pdf_available?: boolean
}

export type InspectionClassification = 'OAI' | 'VAI' | 'NAI'

export interface ClassificationFilterOption {
  value: InspectionClassification
  label: string
  count: number
}

export interface FiltersResponse {
  countries: string[]
  product_types: string[]
  classifications?: ClassificationFilterOption[]
  preset_questions: PresetQuestion[]
  featured_feis?: FeaturedFei[]
}

export interface EscalationInfo {
  warning_letter_id?: string
  marcs_id?: string
  issue_date?: string
  days_after_483?: number | null
  subject?: string
  source_url?: string
  company_name?: string
  action_type?: string
}

export interface SearchHit {
  id: string
  kind: 'observation' | '483_doc' | 'warning_letter' | string
  inspection_id?: string | null
  score: number
  fei_number?: string | null
  firm_name?: string | null
  fda_legal_name?: string | null
  fda_verified?: boolean
  city?: string | null
  state?: string | null
  country?: string | null
  product_type?: string | null
  issue_date?: string | null
  snippet?: string | null
  observation_text?: string | null
  observation_text_gemini?: string | null
  reconciliation_status?: string | null
  cfr_citations?: string[]
  pdf_stem?: string | null
  pdf_available?: boolean
  fda_media_url?: string | null
  pdf_page?: number | null
  pdf_page_end?: number | null
  printed_page?: number | null
  observation_number?: string | number | null
  heading?: string | null
  is_repeat?: boolean
  escalation?: EscalationInfo | null
  warning_letter_id?: string | null
  marcs_id?: string | null
  subject?: string | null
  source_url?: string | null
  issuing_office?: string | null
  inspection_classification?: InspectionClassification | string | null
}

export interface SearchRequest {
  query: string
  scope: SearchScope
  mode: SearchMode
  country: string | null
  product_type: string | null
  escalated_only: boolean
  classification?: InspectionClassification | null
  limit?: number
}

export interface SearchResponse {
  results: SearchHit[]
  elapsed_ms: number
  embedding_ms: number
  executed_cypher: string[]
  total: number
  warning?: string | null
}

export interface OfficialCitation {
  cfr: string
  short_description?: string | null
  long_description?: string | null
  cite_id?: string | null
  score?: number | null
  method?: 'dashboard' | 'library_text' | string | null
  fy_latest_year?: number | null
  fy_latest_count?: number | null
}

export interface InspectionObservation {
  id: string
  ordinal?: number | null
  number?: string | number | null
  heading?: string | null
  is_repeat?: boolean
  text?: string | null
  observation_text?: string | null
  observation_text_gemini?: string | null
  reconciliation_status?: string | null
  pdf_page?: number | null
  pdf_page_end?: number | null
  printed_page?: number | null
  cfr_citations?: string[]
  official_citation?: OfficialCitation | null
}

export interface InspectionInspector {
  key?: string
  canonical_name?: string
  title?: string | null
  raw_string?: string | null
}

export interface InspectionDetailResponse {
  inspection: {
    id: string
    fei?: string | null
    fei_number?: string | null
    firm_name?: string | null
    fda_legal_name?: string | null
    fda_verified?: boolean
    issue_date?: string | null
    date_issued?: string | null
    date_issued_iso?: string | null
    inspection_start_date_iso?: string | null
    inspection_end_date_iso?: string | null
    product_type?: string | null
    establishment_type?: string | null
    document_type?: string | null
    observation_count?: number | null
    total_pages?: number | null
    source_file?: string | null
    classification?: InspectionClassification | string | null
    classification_full?: string | null
    classification_all?: string[]
    fda_inspection_id?: string | null
    project_area?: string[]
    dashboard_product_type?: string[]
    district_office?: {
      id?: string
      city?: string | null
      state?: string | null
      address?: string | null
      [key: string]: unknown
    } | null
    [key: string]: unknown
  }
  establishment?: {
    id?: string
    fei?: string | null
    fei_number?: string | null
    firm_name?: string | null
    fda_legal_name?: string | null
    fda_verified?: boolean
    city?: string | null
    state?: string | null
    country?: string | null
    product_type?: string | null
    [key: string]: unknown
  } | null
  observations: InspectionObservation[]
  inspectors?: InspectionInspector[]
  district_office?: {
    id?: string
    city?: string | null
    state?: string | null
    address?: string | null
    [key: string]: unknown
  } | null
  warning_letters?: EscalationInfo[]
  escalations?: EscalationInfo[]
  pdf_stem?: string | null
  pdf_available: boolean
  fda_media_url?: string | null
  elapsed_ms?: number
  executed_cypher?: string[]
}

export interface WarningLetterDetailResponse {
  id: string
  marcs_id?: string | null
  company_name?: string | null
  fda_legal_name?: string | null
  fei_number?: string | null
  issuing_office?: string | null
  issue_date?: string | null
  subject?: string | null
  action_type?: string | null
  source_url?: string | null
  text_preview?: string | null
  full_text?: string | null
  has_local_text?: boolean
  wl_pdf_available?: boolean
  wl_pdf_url?: string | null
  establishment?: {
    id?: string
    fei?: string | null
    fei_number?: string | null
    firm_name?: string | null
    fda_legal_name?: string | null
    fda_verified?: boolean
    city?: string | null
    state?: string | null
    country?: string | null
    product_type?: string | null
    [key: string]: unknown
  } | null
  inspection?: {
    inspection_id?: string | null
    id?: string | null
    date_issued_iso?: string | null
    days_after_483?: number | null
    pdf_stem?: string | null
    pdf_available?: boolean
    fda_media_url?: string | null
  } | null
  linked_inspection_id?: string | null
  days_after_483?: number | null
  pdf_stem?: string | null
  pdf_available?: boolean
  fda_media_url?: string | null
  elapsed_ms?: number
}

export interface RawGraphNode {
  id: string
  key?: string
  name?: string
  type?: string
  label?: string
  caption?: string
  color?: string
  properties?: Record<string, unknown>
  inspection_id?: string | null
  linked_inspection_id?: string | null
  fei_number?: string | null
  pdf_stem?: string | null
  pdf_page?: number | null
  pdf_page_end?: number | null
  pdf_available?: boolean
  fda_media_url?: string | null
  source_url?: string | null
  days_after_483?: number | null
  text_preview?: string | null
  has_local_text?: boolean
  issuing_office?: string | null
  subject?: string | null
  marcs_id?: string | null
  warning_letter_id?: string | null
}

export interface RawGraphEdge {
  id?: string
  a?: string
  b?: string
  from?: string
  to?: string
  rel?: string
  type?: string
  caption?: string
  properties?: Record<string, unknown>
}

export interface GraphPayload {
  nodes: RawGraphNode[]
  edges?: RawGraphEdge[]
  relationships?: RawGraphEdge[]
  /** Optional: mode "examples" marks a sample subgraph drawn for an aggregate answer. */
  meta?: { mode?: string; reason?: string; template?: string } | null
}

export interface GraphResponse {
  nodes: RawGraphNode[]
  relationships?: RawGraphEdge[]
  edges?: RawGraphEdge[]
  elapsed_ms: number
  executed_cypher: string[] | string
  fei?: string | null
}

export interface NormalizedGraphNode {
  key: string
  name: string
  type: string
  properties: Record<string, unknown>
  inspection_id?: string | null
  linked_inspection_id?: string | null
  fei_number?: string | null
  pdf_stem?: string | null
  pdf_page?: number | null
  pdf_page_end?: number | null
  pdf_available?: boolean
  fda_media_url?: string | null
  source_url?: string | null
  days_after_483?: number | null
  text_preview?: string | null
  has_local_text?: boolean
  issuing_office?: string | null
  subject?: string | null
  marcs_id?: string | null
  warning_letter_id?: string | null
}

export interface NormalizedGraphEdge {
  a: string
  b: string
  rel: string
  properties?: Record<string, unknown>
}

export interface AgentExecutedQuery {
  tool: string
  cypher?: string | null
  parameters?: Record<string, unknown> | null
  elapsed_ms?: number | null
  row_count?: number | null
  summary?: string | null
}

export interface AgentCitation {
  inspection_id?: string | null
  firm_name?: string | null
  fda_legal_name?: string | null
  fei_number?: string | null
  observation_number?: string | number | null
  pdf_stem?: string | null
  pdf_available?: boolean
  pdf_page?: number | null
  pdf_page_end?: number | null
  fda_media_url?: string | null
  warning_letter_id?: string | null
  marcs_id?: string | null
  source_url?: string | null
  label?: string | null
}

export interface ChatHistoryMessage {
  role: 'user' | 'assistant'
  content: string
}

export type AgentStreamPhase =
  | 'thinking'
  | 'tool'
  | 'hydrating'
  | 'synthesizing'

export interface AgentStreamStatusEvent {
  phase: AgentStreamPhase
  step: number
  message: string
}

export interface AgentStreamToolResultEvent {
  step: number
  tool: string
  cypher: string
  elapsed_ms: number
  row_count: number
}

export interface AgentStreamErrorEvent {
  status_code: number
  detail: string
}

export interface AgentQueryRequest {
  question: string
  model: string
  history?: ChatHistoryMessage[]
}

export interface AgentQueryResponse {
  answer: string
  model: string
  cached: boolean
  elapsed_ms: number
  relate_ms: number
  executed_queries: AgentExecutedQuery[]
  citations: AgentCitation[]
  graph?: GraphPayload | null
  remaining_quota: number
  daily_limit?: number
  error?: string | null
}

export type ThemeMode = 'dark' | 'light'
export type PaneId = 'chat' | 'graph' | 'inspector'

export interface ChatTurn {
  id: string
  question: string
  model: string
  status: 'pending' | 'done' | 'error'
  streamStatus?: AgentStreamStatusEvent | null
  streamSteps?: AgentStreamToolResultEvent[]
  response?: AgentQueryResponse
  error?: string
  errorStatus?: number
  graphNodes: NormalizedGraphNode[]
  graphEdges: NormalizedGraphEdge[]
}

export interface RecallProductRow {
  recall_number?: string | null
  product_id?: string | null
  product_description?: string | null
  quantity?: string | null
  code_info?: string | null
  classification?: string | null
  status?: string | null
}

export interface RecallPressRelease {
  pressreleasetype?: string | null
  pressreleaseissuedt?: string | null
  pressreleaseurl?: string | null
}

export interface RecallAuditEntry {
  eventid?: string | null
  productid?: string | null
  fieldname?: string | null
  eventlmd?: string | null
  oldvalue?: string | null
  newvalue?: string | null
}

export interface RecallRelatedInspection {
  inspection_id: string
  firm_name?: string | null
  date_issued_iso?: string | null
  observation_count?: number | null
  days_from_483?: number | null
  timing?: string | null
  pdf_stem?: string | null
  pdf_available?: boolean
}

export interface RecallDetailResponse {
  id: string
  event_id: string
  fei_number?: string | null
  fei_match_type?: string | null
  recalling_firm?: string | null
  surviving_firm?: string | null
  surviving_fei?: string | null
  fda_legal_name?: string | null
  fda_verified?: boolean
  city?: string | null
  state?: string | null
  country?: string | null
  center?: string | null
  product_type?: string | null
  classification?: string | null
  status?: string | null
  voluntary_mandated?: string | null
  initial_firm_notification?: string | null
  distribution_pattern?: string | null
  reason_for_recall?: string | null
  product_summary?: string | null
  recall_numbers?: string[]
  product_count: number
  initiation_date?: string | null
  classification_date?: string | null
  enforcement_report_date?: string | null
  termination_date?: string | null
  event_last_modified?: string | null
  official_ires_url?: string | null
  press_release_urls?: string[]
  press_releases?: RecallPressRelease[]
  audit_history?: RecallAuditEntry[]
  audit_history_count?: number
  products?: RecallProductRow[]
  product_ndcs?: string[]
  application_numbers?: string[]
  record_sha256?: string | null
  source_bulk_sha256?: string | null
  retrieved_at_utc?: string | null
  alcoa_snapshot_available?: boolean
  recall_pdf_available: boolean
  recall_pdf_url?: string | null
  related_inspections?: RecallRelatedInspection[]
}

export interface InspectorTarget {
  source: 'node' | 'citation' | 'search'
  activeKey?: string | null
  title: string
  subtitle?: string
  nodeType?: string
  inspectionId?: string | null
  warningLetterId?: string | null
  recallId?: string | null
  observationId?: string | null
  observationNumber?: string | number | null
  feiNumber?: string | null
  pdfStem?: string | null
  pdfAvailable?: boolean
  fdaMediaUrl?: string | null
  sourceUrl?: string | null
  pdfPage?: number
  pdfPageEnd?: number | null
  observationText?: string | null
  observationTextGemini?: string | null
  cfrCitations?: string[]
  escalation?: EscalationInfo | null
  daysAfter483?: number | null
  properties?: Record<string, unknown>
}
