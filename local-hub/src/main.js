const path = require('node:path');
const os = require('node:os');
const { createContentHub } = require('./content-hub.js');
const { generateDailyCandidates } = require('./daily-generator.js');
const { generateDailyTweets } = require('./tweet-generator.js');

const { extractSemanticProfile } = require('./semantic-profile.js');
const { discoverModels, getSafeModelSettings, writeModelSettings } = require('./model-settings.js');
const { getSafeBarkSettings, pushBarkNotification, writeBarkSettings } = require('./bark.js');
const { createOfficialMacroCalendarFetcher } = require('./official-calendar.js');
const { fetchConfiguredFinnhubQuote, fetchConfiguredFinnhubValuation, getSafeFinnhubSettings, testFinnhubConnection, writeFinnhubSettings } = require('./finnhub.js');
const { fetchEastmoneyQuote } = require('./eastmoney.js');
const { fetchBinanceQuote } = require('./binance.js');

const port = Number(process.env.X_ASSISTANT_PORT || 4318);
const host = process.env.X_ASSISTANT_HOST || '127.0.0.1';
const skillSources = [
  { id: 'global', label: '全局', directory: path.join(os.homedir(), '.claude', 'skills'), followSymlinks: true },
  { id: 'pi', label: 'Pi', directory: path.join(os.homedir(), '.pi', 'agent', 'skills'), followSymlinks: true },
  { id: 'omp', label: 'OMP', directory: path.join(os.homedir(), '.agents', 'skills'), followSymlinks: true },
  { id: 'codex', label: 'Codex', directory: path.join(os.homedir(), '.codex', 'skills'), followSymlinks: true },
  { id: 'hermes', label: 'Hermes', directory: path.join(os.homedir(), '.hermes', 'skills'), followSymlinks: true }
];
const runtime = { logs: path.join(os.homedir(), 'Library', 'Logs', 'workbench'), events: [] };
function recordEvent(label) {
  runtime.events.push({ time: Date.now(), label });
  if (runtime.events.length > 12) runtime.events.shift();
}

const hub = createContentHub({
  runtime,
  staticDirectory: path.join(__dirname, '..', '..', 'packages', 'shell', 'dist'),
  skillSources,
  generator: generateDailyCandidates,
  tweetGenerator: generateDailyTweets,
  semanticExtractor: extractSemanticProfile,
  modelSettings: { discover: discoverModels, get: getSafeModelSettings, set: writeModelSettings },
  barkSettings: { get: getSafeBarkSettings, set: writeBarkSettings },
  barkPusher: pushBarkNotification,
  finnhubSettings: { get: getSafeFinnhubSettings, set: writeFinnhubSettings, test: testFinnhubConnection },
  officialCalendarFetcher: createOfficialMacroCalendarFetcher(),
  quoteFetcher: fetchConfiguredFinnhubQuote,
  cnQuoteFetcher: fetchEastmoneyQuote,
  cryptoQuoteFetcher: fetchBinanceQuote,
  valuationFetcher: fetchConfiguredFinnhubValuation
});

async function runScheduledWork() {
  hub.runMaintenance();
  const result = await hub.runDueSchedules(generateDailyCandidates);
  if (result.created.length) process.stderr.write(`已生成 ${result.created.length} 个定时内容包\n`);
  const reminders = await hub.runExpiringReminders();
  recordEvent('定时检查完成');
  if (reminders.pushed) process.stderr.write(`已推送 ${reminders.pushed} 条到期提醒\n`);
}

async function start() {
  const address = await hub.listen(port, host);
  recordEvent('服务启动');
  process.stderr.write(`X Assistant Content Hub 正在 http://${host}:${address.port} 运行\n`);
  try {
    await runScheduledWork();
  } catch (error) {
    recordEvent('定时检查失败');
    process.stderr.write(`定时任务检查失败：${error.message}\n`);
  }
  const timer = setInterval(() => {
    runScheduledWork().catch((error) => {
      recordEvent('定时检查失败');
      process.stderr.write(`定时任务检查失败：${error.message}\n`);
    });
  }, 60_000);
  const stop = async () => { clearInterval(timer); await hub.close(); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

start().catch((error) => { process.stderr.write(`Content Hub 启动失败：${error.stack || error.message}\n`); process.exit(1); });
