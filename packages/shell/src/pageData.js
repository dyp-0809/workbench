import { registry } from './moduleRegistry.js';

// Pages with their own data hooks need no shell requests.
const endpoints = {
  dashboard: '/dashboard', stocks: '/stock-positions', packs: '/content-packs',
  materials: '/materials', replies: '/reply-sessions', style: '/style',
  schedules: '/schedules', model: '/model-settings', pairing: '/pairing-code',
  archive: '/content-feedback-archive'
};

export async function loadPageData(page, request) {
  const keys = registry.pages.get(page)?.resources || [];
  const results = await Promise.allSettled(keys.map(key => request(endpoints[key])));
  const data = {};
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') data[keys[index]] = result.value;
    else data.error ??= result.reason?.message || '请求失败';
  });
  return data;
}
