// The home and settings layouts belong to the shell. All other components load on demand.
const definitions = [
  { id: 'general', items: [
    { key: 'dashboard-v2', label: '首页', iconName: 'Home', path: '/', resources: ['dashboard', 'stocks'] },
    { key: 'tasks', label: '待办事项', iconName: 'Checklist', path: '/tasks',
      load: () => import('../../module-tasks/src/TaskPage.jsx').then(m => ({ default: m.TaskPage })) },
    { key: 'expiring', label: '到期与提醒', iconName: 'Alarm', path: '/expiring',
      load: () => import('../../module-expiring/src/ExpiringItemsPage.jsx').then(m => ({ default: m.ExpiringItemsPage })) },
    { key: 'kindle', label: 'Kindle', iconName: 'Books', path: '/kindle',
      load: () => import('../../module-kindle/src/KindlePage.jsx').then(m => ({ default: m.KindlePage })) },
    { key: 'overseas', label: '出海', iconName: 'Database', path: '/overseas',
      load: () => import('../../module-overseas/src/OverseasPage.jsx').then(m => ({ default: m.OverseasPage })) }
  ] },
  { id: 'stock', label: '股票', iconName: 'ChartCandle', items: [
    { key: 'stock-entry-plans', label: '待开仓股票', iconName: 'Target', path: '/stock/entry-plans',
      load: () => import('../../module-stock/src/StockEntryPlansPage.jsx').then(m => ({ default: m.StockEntryPlansPage })) },
    { key: 'stock-market', label: '市场', iconName: 'ChartLine', path: '/stock/market',
      load: () => import('../../module-stock/src/StockMarketPage.jsx').then(m => ({ default: m.StockMarketPage })) },
    { key: 'stock-events', label: '重要事件', iconName: 'CalendarEvent', path: '/stock/events',
      load: () => import('../../module-stock/src/StockEventsPage.jsx').then(m => ({ default: m.StockEventsPage })) },
    { key: 'stock-positions', label: '仓位管理', iconName: 'Wallet', path: '/stock/positions',
      load: () => import('../../module-stock/src/StockPositionsPage.jsx').then(m => ({ default: m.StockPositionsPage })) },
    { key: 'stock-research', label: '持仓研判', iconName: 'ChartBar', path: '/stock/research', resources: ['stocks'],
      load: () => import('../../module-stock/src/StockResearchPage.jsx').then(m => ({ default: m.StockResearchPage })) }
  ] },
  { id: 'programming', label: '编程', iconName: 'Books', items: [
    { key: 'programming-records', label: '记录', iconName: 'Book', path: '/programming/records',
      load: () => import('../../module-records/src/ProgrammingRecordsPage.jsx').then(m => ({ default: m.ProgrammingRecordsPage })) }
  ] },
  { id: 'ai', label: 'AI', iconName: 'Bolt', items: [
    { key: 'ai-overview', label: 'AI 总览', iconName: 'LayoutDashboard', path: '/ai', resources: ['model'],
      load: () => import('../../module-ai/src/AIDashboardPage.jsx').then(m => ({ default: m.AIDashboardPage })) },
    { key: 'ai-assistant', label: 'AI 助手', iconName: 'Bolt', path: '/ai/assistant',
      load: () => import('../../module-ai/src/AssistantPage.jsx') },
    { key: 'ai-prompts', label: '提示词', iconName: 'FileText', path: '/ai/prompts',
      load: () => import('../../module-ai/src/PromptPage.jsx').then(m => ({ default: m.PromptPage })) },
    { key: 'ai-skills', label: 'Skills', iconName: 'FileText', path: '/ai/skills',
      load: () => import('../../module-ai/src/SkillsPage.jsx').then(m => ({ default: m.SkillsPage })) }
  ] },
  { id: 'x', label: 'X ASSISTANT', iconName: 'BrandX', items: [
    { key: 'x-overview', label: 'X 概览', iconName: 'LayoutDashboard', path: '/x-overview', resources: ['dashboard'],
      load: () => import('../../module-x/src/XPages.jsx').then(m => ({ default: m.XOverviewPage })) },
    { key: 'daily-tweets', label: '每日推文', iconName: 'BrandX', path: '/daily-tweets', resources: ['model'],
      load: () => import('../../module-x/src/DailyTweetsPage.jsx').then(m => ({ default: m.DailyTweetsPage })) },
    { key: 'library', label: '内容库', iconName: 'Book', path: '/library', resources: ['packs'],
      load: () => import('../../module-x/src/XPages.jsx').then(m => ({ default: m.LibraryPage })) },
    { key: 'archive', label: '内容归档', iconName: 'Archive', path: '/archive', resources: ['archive'],
      load: () => import('../../module-x/src/XPages.jsx').then(m => ({ default: m.ContentArchivePage })) },
    { key: 'materials', label: '素材库', iconName: 'Box', path: '/materials', resources: ['materials'],
      load: () => import('../../module-x/src/XPages.jsx').then(m => ({ default: m.MaterialsPage })) },
    { key: 'replies', label: '回复历史', iconName: 'History', path: '/replies', resources: ['replies'],
      load: () => import('../../module-x/src/XPages.jsx').then(m => ({ default: m.RepliesPage })) },
    { key: 'style', label: '个人风格', iconName: 'Palette', path: '/style', resources: ['style'],
      load: () => import('../../module-x/src/XPages.jsx').then(m => ({ default: m.StylePage })) },
    { key: 'analytics-v2', label: '数据统计', iconName: 'ChartPie', path: '/analytics', resources: ['dashboard', 'packs'],
      load: () => import('../../module-x/src/AnalyticsPage.jsx').then(m => ({ default: m.AnalyticsPage })) }
  ] },

  { id: 'health', label: '健康', iconName: 'ChartLine', items: [
    { key: 'menstrual-cycle', label: '经期', iconName: 'ChartLine', path: '/health/menstrual-cycle',
      load: () => import('../../module-cycle/src/MenstrualCyclePage.jsx').then(m => ({ default: m.MenstrualCyclePage })) }
  ] },
  { id: 'system', items: [
    { key: 'settings', label: '设置', iconName: 'Settings', path: '/settings', resources: ['dashboard', 'model', 'pairing', 'schedules'] }
  ] }
];

// Validate registrations before building the menu and route lookup.
export function createRegistry(groups) {
  const pages = new Map();
  const routes = new Map();
  const groupKeys = {};
  const groupIds = new Set();
  for (const group of groups) {
    if (!group.id || groupIds.has(group.id)) throw Error('重复或缺少模块标识');
    groupIds.add(group.id);
    if (group.label) groupKeys[group.id] = group.items.map(item => item.key);
    for (const item of group.items) {
      if (!/^[a-z][a-z0-9-]*$/.test(item.key || '') || pages.has(item.key) || !item.label) throw Error('无效或重复的页面标识');
      if (!/^\/(?!\/)[^?#\s]*$/.test(item.path) || routes.has(item.path) || item.path === '/stock/stats') {
        throw Error('无效或重复的页面路径');
      }
      if (!['dashboard-v2', 'settings'].includes(item.key) && typeof item.load !== 'function') throw Error('缺少页面加载器');
      pages.set(item.key, item);
      routes.set(item.path, item.key);
    }
  }
  return { pages, routes, groupKeys };
}

export const registry = createRegistry(definitions);
export const PAGE_PATHS = Object.fromEntries(Array.from(registry.routes, ([path, key]) => [key, path]));
export const pageLabels = new Map(Array.from(registry.pages, ([key, item]) => [key, item.label]));
export const GROUP_KEYS = registry.groupKeys;
export const defaultNavigationGroups = definitions.map(group => ({
  ...group, items: group.items.map(({ key, label, iconName }) => ({ key, label, iconName }))
}));

export function pageFromPath(pathname) {
  if (pathname === '/stock/stats') return 'stock-positions';
  return registry.routes.get(pathname) || 'dashboard-v2';
}
