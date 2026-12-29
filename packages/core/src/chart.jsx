import { createContext, useContext, lazy, Suspense } from 'react';
import { LoadBoundary } from './LoadBoundary.jsx';

export const ChartColors = createContext({});
export const useChartColors = () => useContext(ChartColors);

const ChartCanvas = lazy(() => import('./ChartCanvas.jsx'));

function Chart({ option, height = 240 }) {
  return <LoadBoundary>
    <Suspense fallback={<div style={{ height }} role="status">正在加载图表…</div>}>
      <ChartCanvas option={option} height={height} />
    </Suspense>
  </LoadBoundary>;
}

function donutOption(data, palette, options = {}) {
  const total = data.reduce((sum, item) => sum + item.value, 0);
  const formatLegend = options.legendFormatter || ((item) => `${item.name} ${item.value}`);
  return { color: palette, tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' }, legend: { bottom: 0, textStyle: { color: options.labelColor, fontSize: 13 }, formatter: (name) => { const item = data.find((entry) => entry.name === name); return item ? formatLegend(item, total) : name; } }, graphic: [{ type: 'text', left: 'center', top: '34%', style: { text: String(total), fill: options.labelColor, fontSize: 22, fontWeight: 700 } }], series: [{ type: 'pie', radius: ['52%', '72%'], center: ['50%', '42%'], label: { show: false }, data }] };
}

export { Chart, donutOption };
