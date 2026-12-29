import { getEntryPriceDistance } from './stockEntryDistance.js';

function selectEntryPlans(plans, marketData, statusFilter = 'all', distanceSort = 'original') {
  const rows = plans.map((plan, index) => ({ plan, index, distance: getEntryPriceDistance(marketData[plan.id]?.currentPrice, plan.entryPrice) })).filter(({ distance }) => {
    if (statusFilter === 'unavailable') return distance === null;
    if (statusFilter === 'openable') return distance !== null && distance.percent <= 0;
    if (statusFilter === 'waiting') return distance !== null && distance.percent > 0;
    return true;
  });
  if (distanceSort === 'nearest' || distanceSort === 'farthest') {
    rows.sort((a, b) => {
      if (!a.distance) return b.distance ? 1 : a.index - b.index;
      if (!b.distance) return -1;
      const difference = Math.abs(a.distance.percent) - Math.abs(b.distance.percent);
      return (distanceSort === 'farthest' ? -difference : difference) || a.index - b.index;
    });
  }
  return rows.map(({ plan }) => plan);
}

export { selectEntryPlans };
