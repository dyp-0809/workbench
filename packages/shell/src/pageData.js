// Pages with their own data hooks need no shell requests.
const endpoints = {
  dashboard: '/dashboard', stocks: '/stock-positions', packs: '/content-packs',
  materials: '/materials', replies: '/reply-sessions', style: '/style',
  schedules: '/schedules', model: '/model-settings', pairing: '/pairing-code',
  archive: '/content-feedback-archive'
};

const resources = new Map([
  ['dashboard-v2', ['dashboard', 'stocks']],
  ['x-overview', ['dashboard']],
  ['daily-tweets', ['model']],
  ['library', ['packs']],
  ['archive', ['archive']],
  ['materials', ['materials']],
  ['replies', ['replies']],
  ['style', ['style']],
  ['analytics-v2', ['dashboard', 'packs']],
  ['stock-research', ['stocks']],
  ['ai-overview', ['model']],
  ['settings', ['dashboard', 'model', 'pairing', 'schedules']]
]);

export async function loadPageData(page, request) {
  const keys = resources.get(page) || [];
  const results = await Promise.allSettled(keys.map(key => request(endpoints[key])));
  const data = {};
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') data[keys[index]] = result.value;
    else data.error ??= result.reason?.message || '请求失败';
  });
  return data;
}
