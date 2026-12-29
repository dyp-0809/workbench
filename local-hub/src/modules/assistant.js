const { readModelSettings } = require('../model-settings');
const { requestEndpoint } = require('../daily-generator');

const instructions = {
  summarize: '用简体中文提炼要点、结论和待确认事项，保留原文中的限定条件。',
  plan: '用简体中文将材料拆成可执行的待办，每行一项，不臆造日期、负责人或完成状态。',
  rewrite: '保持原意与事实，润色用户提供的文字，直接输出修改后的正文。',
  ask: '根据用户提供的文字回答。信息不足时指出缺少的信息。'
};

function connection(settings) {
  if (!settings?.apiKey || !settings.model) return null;
  try {
    const url = new URL(requestEndpoint(settings));
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return url;
  } catch { return null; }
}

function createAssistant(store, transport = fetch) {
  let running = false;
  async function status() {
    const settings = await readModelSettings(store);
    const endpoint = connection(settings);
    if (!endpoint) return { configured: false };
    return { configured: true, origin: endpoint.origin, model: settings.model };
  }
  async function generate(input) {
    const text = typeof input?.text === 'string' ? input.text.trim() : '';
    if (!text || text.length > 12000 || typeof input.mode !== 'string' || !Object.hasOwn(instructions, input.mode)) {
      throw Error('请选择有效操作并输入 1 至 12000 个字符。');
    }
    const settings = await readModelSettings(store);
    const endpoint = connection(settings);
    if (!endpoint) throw Error('请先在设置中配置可用的模型。');
    if (input.origin !== endpoint.origin || input.model !== settings.model) throw Error('模型已切换，请刷新后重新确认。');
    if (running) throw Error('已有 AI 请求正在处理，请稍后重试。');
    running = true;
    try {
      const response = await transport(endpoint.href, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.apiKey },
        body: JSON.stringify({ model: settings.model, messages: [
          { role: 'system', content: instructions[input.mode] + '只输出文本，不执行操作，不声称已修改工作台。' },
          { role: 'user', content: text }
        ], max_tokens: 2048 })
      });
      if (!response.ok) throw Error();
      const payload = await response.json();
      const content = payload?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim() || content.length > 32000 || content.includes(settings.apiKey)) throw Error();
      return { text: content.trim() };
    } catch (error) {
      throw Error(error.name === 'TimeoutError' ? '模型响应超时，请稍后再试。' : '模型未返回有效结果，请检查连接和模型配置。');
    } finally { running = false; }
  }
  return { status, generate };
}

module.exports = { createAssistant };
