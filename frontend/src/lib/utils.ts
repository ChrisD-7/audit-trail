import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Return the URL only if it is https on fda.gov (or a subdomain, e.g. accessdata.fda.gov); else ''. */
export function safeFdaUrl(raw: string | null | undefined): string {
  if (!raw) return ''
  try {
    const u = new URL(String(raw).trim())
    const host = u.hostname.toLowerCase()
    if (u.protocol === 'https:' && (host === 'fda.gov' || host.endsWith('.fda.gov'))) return u.toString()
  } catch {
    /* not a URL */
  }
  return ''
}
