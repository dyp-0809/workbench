// Refresh responses are patches, not complete snapshots. Failed/skipped rows
// must never replace the last successful quote or its timestamp.
export function mergeEntryMarketData(current, response) {
  const next = { ...current };
  for (const item of response.updated || []) {
    const previous = current[item.id] || {};
    next[item.id] = {
      ...previous, ...item, error: null, skipped: null, cacheError: null,
      valuationError: item.valuationError || null,
      ...(item.valuationError ? {
        trailingPE: previous.trailingPE,
        forwardPE: previous.forwardPE,
        valuationUpdatedAt: previous.valuationUpdatedAt || (Number.isFinite(previous.trailingPE) || Number.isFinite(previous.forwardPE) ? previous.priceUpdatedAt : undefined)
      } : { valuationUpdatedAt: item.priceUpdatedAt })
    };
  }
  for (const item of response.failed || []) {
    next[item.id] = { ...current[item.id], error: item.reason };
  }
  for (const item of response.skipped || []) {
    next[item.id] = { ...current[item.id], skipped: item.reason };
  }
  return next;
}
