/** A stretch of time [from, to) in milliseconds. */
export type Span = [from: number, to: number];

/** The parts of `wanted` that `covered` (sorted, not overlapping) does not contain. */
export function missingSpans(covered: readonly Span[], wanted: Span): Span[] {
  const missing: Span[] = [];
  let [from] = wanted;
  const [, to] = wanted;
  for (const [start, end] of covered) {
    if (end <= from) continue;
    if (start >= to) break;
    if (start > from) missing.push([from, start]);
    from = end;
  }
  if (from < to) missing.push([from, to]);
  return missing;
}

/** Adds spans and joins neighbours. */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const merged: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}
