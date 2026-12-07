export interface StarterPreset {
  id: string
  title: string
  shortLabel: string
  question: string
}

export const FALLBACK_PRESETS: ReadonlyArray<StarterPreset> = [
  {
    id: 'fastest_escalations',
    title: 'Fastest 483 → Warning Letter Escalations',
    shortLabel: 'Fastest Form 483 to Warning Letter escalations with PDF pages',
    question:
      'Which FDA-verified establishments escalated fastest from Form 483 to a Warning Letter, and what were their Observation #1 findings and exact PDF pages?',
  },
  {
    id: 'data_integrity',
    title: 'Data Integrity & Audit Trail Failures',
    shortLabel: 'Data integrity & deleted audit trail failures across establishments',
    question:
      'Find Form 483 observations and Warning Letters involving data integrity, audit trail gaps, or deleted laboratory records, and show which escalated to Warning Letters.',
  },
  {
    id: 'top_cfr_escalated',
    title: 'Most Cited 21 CFR Sections in Escalated 483s',
    shortLabel: 'Most cited 21 CFR sections in escalated Form 483s',
    question:
      'Which 21 CFR citations appear most frequently in Form 483s that escalated to Warning Letters, with example observations and PDF page numbers?',
  },
  {
    id: 'sterile_aseptic',
    title: 'Aseptic Processing & Sterility Assurance',
    shortLabel: 'Aseptic processing & sterility assurance failures',
    question:
      'Analyze sterile drug manufacturing and aseptic processing failures (smoke studies, environmental monitoring, endotoxin) across Form 483s and Warning Letters.',
  },
  {
    id: 'repeat_offenders',
    title: 'Repeat Offender Establishments & Global Trends',
    shortLabel: 'Repeat offender establishments & global escalation trends',
    question:
      'Which establishments have multiple Form 483 inspections or multiple Warning Letters, and which countries have the most escalations?',
  },
  {
    id: 'oai_escalated_recall',
    title: 'OAI Inspections Escalated to Warning Letter and Recall',
    shortLabel: 'OAI inspections that escalated to a Warning Letter and a Recall, with official CFR citations',
    question:
      'Which OAI inspections escalated to a Warning Letter and a Recall, and which CFRs did FDA cite?',
  },
  {
    id: 'action_after_483',
    title: 'Injunctions, Seizures & Import Refusals After a 483',
    shortLabel: 'Sites with a 483 that later got an injunction, seizure or import refusal',
    question:
      'Which sites with a 483 later got an injunction, seizure or import refusal?',
  },
]
