export interface DiffSegment {
  text: string
  changed: boolean
}

/**
 * Highlight tokens in `reconciled` that differ from `legacy` using a bounded
 * Myers-free token LCS alignment (falls back gracefully on very long texts).
 */
export function highlightReconciledTokens(
  reconciled: string,
  legacy: string,
): DiffSegment[] {
  const recTokens = reconciled.split(/(\s+)/)
  const legTokens = legacy.split(/(\s+)/)

  // Guard against quadratic DP on unusually long multi-page observations
  if (recTokens.length > 900 || legTokens.length > 900) {
    const legSet = new Set(legTokens.map((t) => t.trim()).filter(Boolean))
    return recTokens.map((tok) => ({
      text: tok,
      changed: Boolean(tok.trim()) && !legSet.has(tok.trim()),
    }))
  }

  const m = recTokens.length
  const n = legTokens.length
  const dp = new Uint16Array((m + 1) * (n + 1))
  const stride = n + 1

  for (let i = m - 1; i >= 0; i--) {
    const row = i * stride
    const nextRow = (i + 1) * stride
    for (let j = n - 1; j >= 0; j--) {
      if (recTokens[i] === legTokens[j]) {
        dp[row + j] = dp[nextRow + j + 1] + 1
      } else {
        const down = dp[nextRow + j]
        const right = dp[row + j + 1]
        dp[row + j] = down >= right ? down : right
      }
    }
  }

  const segments: DiffSegment[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (recTokens[i] === legTokens[j]) {
      segments.push({ text: recTokens[i], changed: false })
      i++
      j++
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      segments.push({
        text: recTokens[i],
        changed: Boolean(recTokens[i].trim()),
      })
      i++
    } else {
      j++
    }
  }
  while (i < m) {
    segments.push({
      text: recTokens[i],
      changed: Boolean(recTokens[i].trim()),
    })
    i++
  }

  // Merge adjacent segments with identical `changed` flag
  const merged: DiffSegment[] = []
  for (const seg of segments) {
    const last = merged[merged.length - 1]
    if (last && last.changed === seg.changed) {
      last.text += seg.text
    } else {
      merged.push({ ...seg })
    }
  }
  return merged
}
