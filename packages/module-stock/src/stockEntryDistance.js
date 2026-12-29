// Signed distance is quote minus target; direction is separate from absolute display/sorting distance.
function getEntryPriceDistance(currentPrice, entryPrice) {
  if (!Number.isFinite(currentPrice) || currentPrice <= 0 || !Number.isFinite(entryPrice) || entryPrice <= 0) return null;
  const difference = currentPrice - entryPrice;
  const percent = difference / entryPrice * 100;
  if (!Number.isFinite(percent)) return null;
  return { difference, percent, direction: difference > 0 ? 'above' : difference < 0 ? 'below' : 'at' };
}

export { getEntryPriceDistance };
