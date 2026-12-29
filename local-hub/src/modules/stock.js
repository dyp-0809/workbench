const { createId, asIso, parseJson } = require('./shared');
const { getMarketEvents: buildMarketEventsResponse } = require('../stock-events');

const DEFAULT_STOCK_ALERT_RULES = [
  { id: 'attention', level: '注意', uvxyThreshold: 8, marketThreshold: -1, twoDayThreshold: null, message: '波动率明显升温，关注仓位风险', enabled: true },
  { id: 'risk-warning', level: '风险预警', uvxyThreshold: 15, marketThreshold: -2, twoDayThreshold: null, message: '市场风险规避加剧，避免追涨杀跌', enabled: true },
  { id: 'high-risk', level: '高风险', uvxyThreshold: 25, marketThreshold: -3, twoDayThreshold: 30, message: '市场出现显著压力，审视杠杆与集中持仓', enabled: true }
];

function createStockService({ db, now, cryptoQuoteFetcher, quoteFetcher, cnQuoteFetcher, valuationFetcher, barkSettings,
  barkPusher, officialCalendarFetcher, finnhubSettings }) {
  function normalizeStockSymbol(value) {
    return String(value || '').trim().toUpperCase();
  }

  function normalizeStockNumber(value, label) {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error(`${label}必须是数字。`);
    return number;
  }

  function normalizeTargetPercent(value) {
    if (value === undefined || value === null || value === '') return null;
    const number = normalizeStockNumber(value, '目标仓位');
    if (number < 0 || number > 100) throw new Error('目标仓位必须在 0 到 100 之间。');
    return number;
  }

  function mapStockPosition(row) {
    return { id: row.id, symbol: row.symbol, name: row.name, market: row.market, assetType: row.asset_type || 'stock', quantity: row.quantity, costPrice: row.cost_price, currentPrice: row.current_price, targetPercent: row.target_percent, notes: row.notes, createdAt: row.created_at, updatedAt: row.updated_at, priceUpdatedAt: row.price_updated_at, trailingPE: row.trailing_pe, forwardPE: row.forward_pe, valuationError: row.market_error, iopv: row.iopv };
  }

  function listStockPositions() {
    return db.prepare('SELECT * FROM stock.stock_positions ORDER BY created_at').all().map(mapStockPosition);
  }

  function mapStockSoldPosition(row) {
    return {
      id: row.id,
      positionId: row.position_id,
      symbol: row.symbol,
      name: row.name,
      market: row.market,
      assetType: row.asset_type || 'stock',
      quantity: row.quantity,
      costPrice: row.cost_price,
      sellPrice: row.sell_price,
      realizedPnl: row.realized_pnl,
      soldAt: row.sold_at,
      notes: row.notes,
      createdAt: row.created_at
    };
  }

  function listStockSoldPositions() {
    return db.prepare('SELECT * FROM stock.stock_sold_positions ORDER BY sold_at DESC, created_at DESC').all().map(mapStockSoldPosition);
  }

  function mapStockDeposit(row) {
    return { id: row.id, market: row.market, amount: row.amount, notes: row.notes, createdAt: row.created_at };
  }

  function listStockDeposits() {
    return db.prepare('SELECT * FROM stock.stock_deposits ORDER BY created_at DESC').all().map(mapStockDeposit);
  }

  function createStockDeposit(input) {
    const market = ['US', 'CN', 'CRYPTO'].includes(input.market) ? input.market : null;
    const amount = normalizeStockNumber(input.amount, '入金金额');
    if (!market) throw new Error('入金市场必须是 US、CN 或 CRYPTO。');
    if (amount <= 0) throw new Error('入金金额必须大于 0。');
    const deposit = { id: createId(), market, amount, notes: String(input.notes || '').trim(), createdAt: asIso(undefined, now()) };
    db.prepare('INSERT INTO stock.stock_deposits(id, market, amount, notes, created_at) VALUES (?, ?, ?, ?, ?)').run(deposit.id, deposit.market, deposit.amount, deposit.notes, deposit.createdAt);
    return mapStockDeposit(db.prepare('SELECT * FROM stock.stock_deposits WHERE id = ?').get(deposit.id));
  }

  function sellStockPosition(id, input) {
    const existing = db.prepare('SELECT * FROM stock.stock_positions WHERE id = ?').get(id);
    if (!existing) return null;
    const quantity = input.quantity === undefined ? existing.quantity : normalizeStockNumber(input.quantity, '卖出数量');
    const sellPrice = normalizeStockNumber(input.sellPrice, '卖出价格');
    if (quantity <= 0 || quantity > existing.quantity) throw new Error('卖出数量必须大于 0 且不能超过当前持仓。');
    if (sellPrice < 0) throw new Error('卖出价格不能为负数。');
    const timestamp = asIso(undefined, now());
    const remainingQuantity = existing.quantity - quantity;
    const sale = {
      id: createId(),
      positionId: existing.id,
      symbol: existing.symbol,
      name: existing.name,
      market: existing.market,
      assetType: existing.asset_type || 'stock',
      quantity,
      costPrice: existing.cost_price,
      sellPrice,
      realizedPnl: (sellPrice - existing.cost_price) * quantity,
      soldAt: timestamp,
      notes: String(input.notes || '').trim(),
      createdAt: timestamp
    };
    const transact = db.transaction(() => {
      db.prepare(`INSERT INTO stock.stock_sold_positions
      (id, position_id, symbol, name, market, quantity, cost_price, sell_price, realized_pnl, sold_at, notes, created_at, asset_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(sale.id, sale.positionId, sale.symbol, sale.name, sale.market, sale.quantity, sale.costPrice, sale.sellPrice, sale.realizedPnl, sale.soldAt, sale.notes, sale.createdAt, sale.assetType);
      if (remainingQuantity <= 0) {
        db.prepare('DELETE FROM stock.stock_positions WHERE id = ?').run(id);
      } else {
        db.prepare('UPDATE stock.stock_positions SET quantity = ?, updated_at = ? WHERE id = ?').run(remainingQuantity, timestamp, id);
      }
    });
    transact();
    return {
      sale: mapStockSoldPosition(db.prepare('SELECT * FROM stock.stock_sold_positions WHERE id = ?').get(sale.id)),
      position: remainingQuantity <= 0 ? null : mapStockPosition(db.prepare('SELECT * FROM stock.stock_positions WHERE id = ?').get(id))
    };
  }

  function mapStockSymbol(row) {
    return { symbol: row.symbol, name: row.name, market: row.market, isDefault: Boolean(row.is_default) };
  }

  function listStockSymbols() {
    return db.prepare('SELECT * FROM stock.stock_symbols ORDER BY is_default DESC, updated_at DESC, symbol COLLATE NOCASE').all().map(mapStockSymbol);
  }

  function upsertStockSymbol(input) {
    const symbol = normalizeStockSymbol(input.symbol);
    const name = String(input.name || '').trim();
    const market = ['US', 'HK', 'CN'].includes(input.market) ? input.market : null;
    if (!symbol || !name || !market) return null;
    const timestamp = asIso(undefined, now());
    db.prepare(`INSERT INTO stock.stock_symbols(symbol, name, market, is_default, created_at, updated_at)
    VALUES (?, ?, ?, 0, ?, ?)
    ON CONFLICT(symbol) DO UPDATE SET name = excluded.name, market = excluded.market, updated_at = excluded.updated_at`)
      .run(symbol, name, market, timestamp, timestamp);
    return { symbol, name, market };
  }

  function mapStockEntryPlan(row) {
    return {
      id: row.id,
      symbol: row.symbol,
      name: row.name,
      market: row.market,
      entryPrice: row.entry_price,
      targetPercent: row.target_percent,
      notes: row.notes,
      currentPrice: row.current_price,
      trailingPE: row.trailing_pe,
      forwardPE: row.forward_pe,
      marketStatus: row.market_status,
      marketUpdatedAt: row.market_updated_at,
      marketError: row.market_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function listStockEntryPlans() {
      return db.prepare('SELECT * FROM stock.stock_entry_plans ORDER BY created_at').all().map(mapStockEntryPlan);
  }

  function createStockEntryPlan(input) {
    const symbol = normalizeStockSymbol(input.symbol);
    const name = String(input.name || '').trim();
    const market = ['US', 'HK', 'CN'].includes(input.market) ? input.market : null;
    if (!symbol) throw new Error('股票代码不能为空。');
    if (!name) throw new Error('股票名称不能为空。');
    if (!market) throw new Error('市场必须是 US、HK 或 CN。');
    const entryPrice = normalizeStockNumber(input.entryPrice, '开仓位置');
    if (entryPrice < 0) throw new Error('开仓位置不能为负数。');
    const targetPercent = normalizeTargetPercent(input.targetPercent);
    const timestamp = asIso(undefined, now());
    const plan = { id: createId(), symbol, name, market, entryPrice, targetPercent, notes: String(input.notes || '').trim(), createdAt: timestamp, updatedAt: timestamp };
      db.prepare('INSERT INTO stock.stock_entry_plans(id, symbol, name, market, entry_price, target_percent, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(plan.id, plan.symbol, plan.name, plan.market, plan.entryPrice, plan.targetPercent, plan.notes, timestamp, timestamp);
    upsertStockSymbol(plan);
    return plan;
  }

  function updateStockEntryPlan(id, input) {
      const existing = db.prepare('SELECT * FROM stock.stock_entry_plans WHERE id = ?').get(id);
    if (!existing) return null;
    const symbol = typeof input.symbol === 'string' && input.symbol.trim() ? normalizeStockSymbol(input.symbol) : existing.symbol;
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : existing.name;
    const market = ['US', 'HK', 'CN'].includes(input.market) ? input.market : existing.market;
    const entryPrice = input.entryPrice === undefined ? existing.entry_price : normalizeStockNumber(input.entryPrice, '开仓位置');
    if (entryPrice < 0) throw new Error('开仓位置不能为负数。');
    const targetPercent = input.targetPercent === undefined ? existing.target_percent : normalizeTargetPercent(input.targetPercent);
      const notes = typeof input.notes === 'string' ? input.notes.trim() : existing.notes;
      const cacheInvalidated = symbol !== existing.symbol || market !== existing.market;
      const currentPrice = cacheInvalidated ? null : existing.current_price;
      const trailingPE = cacheInvalidated ? null : existing.trailing_pe;
      const forwardPE = cacheInvalidated ? null : existing.forward_pe;
      const marketUpdatedAt = cacheInvalidated ? null : existing.market_updated_at;
      const marketError = cacheInvalidated ? null : existing.market_error;
      const marketStatus = cacheInvalidated ? null : (currentPrice !== null && currentPrice !== undefined ? (currentPrice <= entryPrice ? 'openable' : 'waiting') : existing.market_status);
      const timestamp = asIso(undefined, now());
      db.prepare('UPDATE stock.stock_entry_plans SET symbol = ?, name = ?, market = ?, entry_price = ?, target_percent = ?, notes = ?, current_price = ?, trailing_pe = ?, forward_pe = ?, market_status = ?, market_updated_at = ?, market_error = ?, updated_at = ? WHERE id = ?')
        .run(symbol, name, market, entryPrice, targetPercent, notes, currentPrice, trailingPE, forwardPE, marketStatus, marketUpdatedAt, marketError, timestamp, id);
    upsertStockSymbol({ symbol, name, market });
      return mapStockEntryPlan(db.prepare('SELECT * FROM stock.stock_entry_plans WHERE id = ?').get(id));
  }

  function deleteStockEntryPlan(id) {
      return db.prepare('DELETE FROM stock.stock_entry_plans WHERE id = ?').run(id).changes > 0;
  }

  async function moveStockEntryPlanToPosition(id, input) {
      const plan = db.prepare('SELECT * FROM stock.stock_entry_plans WHERE id = ?').get(id);
    if (!plan) return null;
    const quantity = normalizeStockNumber(input.quantity, '持仓数量');
    const costPrice = input.costPrice === undefined ? plan.entry_price : normalizeStockNumber(input.costPrice, '成本价');
    if (quantity <= 0) throw new Error('持仓数量必须大于 0。');
    if (costPrice < 0) throw new Error('成本价不能为负数。');
    const position = await createStockPosition({
      symbol: plan.symbol,
      name: plan.name,
      market: plan.market,
      quantity,
      costPrice,
      targetPercent: input.targetPercent === undefined ? plan.target_percent : input.targetPercent,
      notes: typeof input.notes === 'string' ? input.notes : plan.notes
    });
    deleteStockEntryPlan(id);
    return { position, plan: mapStockEntryPlan(plan) };
  }

  async function createStockPosition(input) {
    const symbol = normalizeStockSymbol(input.symbol);
    const name = String(input.name || '').trim();
    const assetType = input.assetType === 'crypto' ? 'crypto' : 'stock';
    const market = assetType === 'crypto' ? 'US' : (['US', 'HK', 'CN'].includes(input.market) ? input.market : null);
    if (!symbol) throw new Error(`${assetType === 'crypto' ? '加密货币' : '股票'}代码不能为空。`);
    if (!name) throw new Error('名称不能为空。');
    if (!market) throw new Error('市场必须是 US、HK 或 CN。');
    const quantity = normalizeStockNumber(input.quantity, '持仓数量');
    const costPrice = normalizeStockNumber(input.costPrice, '成本价');
    if (quantity <= 0) throw new Error('持仓数量必须大于 0。');
    if (costPrice < 0) throw new Error('成本价不能为负数。');
    const targetPercent = normalizeTargetPercent(input.targetPercent);
    const timestamp = asIso(undefined, now());
    let currentPrice = 0;
    let priceUpdatedAt = null;
    let quote;
    if (assetType === 'crypto' || market === 'US' || market === 'CN') {
      const fetchQuote = assetType === 'crypto' ? cryptoQuoteFetcher : (market === 'US' ? quoteFetcher : cnQuoteFetcher);
      const source = assetType === 'crypto' ? 'Binance' : (market === 'US' ? 'Finnhub' : '东方财富');
      if (typeof fetchQuote !== 'function') throw new Error(`${source} 行情服务不可用。`);
      quote = await fetchQuote(symbol);
      currentPrice = normalizeStockNumber(quote.currentPrice, `${source} 现价`);
      if (currentPrice <= 0) throw new Error(`${source} 未返回有效现价。`);
      priceUpdatedAt = quote.quotedAt || timestamp;
    }
    const iopv = market === 'CN' ? quote?.iopv ?? null : null;
    const position = { id: createId(), symbol, name, market, assetType, quantity, costPrice, currentPrice, targetPercent, notes: String(input.notes || '').trim(), createdAt: timestamp, updatedAt: timestamp, priceUpdatedAt, iopv };
    db.prepare('INSERT INTO stock.stock_positions(id, symbol, name, market, quantity, cost_price, current_price, target_percent, notes, created_at, updated_at, price_updated_at, iopv, asset_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(position.id, position.symbol, position.name, position.market, position.quantity, position.costPrice, position.currentPrice, position.targetPercent, position.notes, timestamp, timestamp, position.priceUpdatedAt, position.iopv, position.assetType);
    if (assetType === 'stock') upsertStockSymbol(position);
    return position;
  }

  function updateStockPosition(id, input) {
    const existing = db.prepare('SELECT * FROM stock.stock_positions WHERE id = ?').get(id);
    if (!existing) return null;
    const symbol = typeof input.symbol === 'string' && input.symbol.trim() ? normalizeStockSymbol(input.symbol) : existing.symbol;
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : existing.name;
    const assetType = existing.asset_type || 'stock';
    const market = assetType === 'crypto' ? 'US' : (['US', 'HK', 'CN'].includes(input.market) ? input.market : existing.market);
    const quantity = input.quantity === undefined ? existing.quantity : normalizeStockNumber(input.quantity, '持仓数量');
    const costPrice = input.costPrice === undefined ? existing.cost_price : normalizeStockNumber(input.costPrice, '成本价');
    const currentPrice = input.currentPrice === undefined ? existing.current_price : normalizeStockNumber(input.currentPrice, '现价');
    if (quantity <= 0) throw new Error('持仓数量必须大于 0。');
    if (costPrice < 0 || currentPrice < 0) throw new Error('价格不能为负数。');
    const notes = typeof input.notes === 'string' ? input.notes.trim() : existing.notes;
    const targetPercent = input.targetPercent === undefined ? existing.target_percent : normalizeTargetPercent(input.targetPercent);
    const timestamp = asIso(undefined, now());
    db.prepare('UPDATE stock.stock_positions SET symbol = ?, name = ?, market = ?, quantity = ?, cost_price = ?, current_price = ?, target_percent = ?, notes = ?, updated_at = ? WHERE id = ?')
      .run(symbol, name, market, quantity, costPrice, currentPrice, targetPercent, notes, timestamp, id);
    if (assetType === 'stock') upsertStockSymbol({ symbol, name, market });
    return mapStockPosition(db.prepare('SELECT * FROM stock.stock_positions WHERE id = ?').get(id));
  }

  function deleteStockPosition(id) {
    return db.prepare('DELETE FROM stock.stock_positions WHERE id = ?').run(id).changes > 0;
  }

  async function refreshStockPrices(input = {}) {
    const hasMarketFilter = input.market !== undefined;
    const market = hasMarketFilter ? input.market : 'US';
    if (!['US', 'CN', 'CRYPTO'].includes(market)) throw new Error('仅支持刷新美股、A 股或加密货币行情。');
    const fetchQuote = market === 'CRYPTO' ? cryptoQuoteFetcher : (market === 'US' ? quoteFetcher : cnQuoteFetcher);
    const source = market === 'CRYPTO' ? 'Binance' : (market === 'US' ? 'Finnhub' : '东方财富');
    if (typeof fetchQuote !== 'function') throw new Error(`${source} 行情服务不可用。`);
    const positions = listStockPositions();
    const isSelectedMarket = (position) => market === 'CRYPTO' ? position.assetType === 'crypto' : position.market === market && position.assetType !== 'crypto';
    const marketLabel = market === 'CRYPTO' ? '加密货币' : (market === 'US' ? '美股' : 'A 股');
    const skipped = positions.filter((position) => !isSelectedMarket(position)).map((position) => ({
      id: position.id,
      symbol: position.symbol,
      reason: hasMarketFilter ? `当前未选择刷新${marketLabel}行情。` : '当前仅支持刷新美股行情。'
    }));
    const marketPositions = positions.filter(isSelectedMarket);
    const quotesBySymbol = new Map();
    const failedBySymbol = new Map();
    for (const position of marketPositions) {
      if (quotesBySymbol.has(position.symbol) || failedBySymbol.has(position.symbol)) continue;
      try {
        const quote = await fetchQuote(position.symbol);
        const currentPrice = normalizeStockNumber(quote?.currentPrice, `${source} 现价`);
        if (currentPrice <= 0) throw new Error(`${source} 未返回有效现价。`);
        quotesBySymbol.set(position.symbol, { ...quote, currentPrice });
      } catch (error) {
        failedBySymbol.set(position.symbol, error.message || `${source} 行情刷新失败。`);
      }
    }
    const timestamp = asIso(undefined, now());
    const update = db.prepare('UPDATE stock.stock_positions SET current_price = ?, trailing_pe = ?, forward_pe = ?, iopv = ?, price_updated_at = ?, market_error = ?, updated_at = ? WHERE id = ?');
    const updated = [];
    for (const position of marketPositions) {
      if (failedBySymbol.has(position.symbol)) continue;
      const quote = quotesBySymbol.get(position.symbol);
      let valuation = { trailingPE: null, forwardPE: null };
      let valuationError = null;
      if (market === 'US' && typeof valuationFetcher === 'function') {
        try { valuation = await valuationFetcher(position.symbol); } catch (error) { valuationError = error.message; }
      }
      const iopv = market === 'CN' ? quote.iopv ?? null : null;
      update.run(quote.currentPrice, valuation.trailingPE ?? null, valuation.forwardPE ?? null, iopv, quote.quotedAt || timestamp, valuationError, timestamp, position.id);
      updated.push({ id: position.id, symbol: position.symbol, currentPrice: quote.currentPrice, change: quote.change, changePercent: quote.changePercent, iopv, priceUpdatedAt: quote.quotedAt || timestamp, trailingPE: valuation.trailingPE ?? null, forwardPE: valuation.forwardPE ?? null, valuationError });
    }
    const failed = marketPositions.filter((position) => failedBySymbol.has(position.symbol))
      .map((position) => ({ id: position.id, symbol: position.symbol, reason: failedBySymbol.get(position.symbol) }));
    return { updated, skipped, failed };
  }

  async function refreshStockEntryPlanMarketData() {
    if (typeof quoteFetcher !== 'function') throw new Error('Finnhub 行情服务不可用。');
    const plans = listStockEntryPlans();
    const skipped = plans.filter((plan) => plan.market !== 'US').map((plan) => ({ id: plan.id, symbol: plan.symbol, reason: '当前仅支持刷新美股行情与估值指标。' }));
    const usPlans = plans.filter((plan) => plan.market === 'US');
    const dataBySymbol = new Map();
    const failedBySymbol = new Map();
    for (const plan of usPlans) {
      if (dataBySymbol.has(plan.symbol) || failedBySymbol.has(plan.symbol)) continue;
      try {
        const quote = await quoteFetcher(plan.symbol);
        let valuation = { trailingPE: null, forwardPE: null };
        let valuationError = null;
        if (typeof valuationFetcher === 'function') {
          try { valuation = await valuationFetcher(plan.symbol); } catch (error) { valuationError = error.message; }
        }
        dataBySymbol.set(plan.symbol, { quote, valuation, valuationError });
      } catch (error) {
        failedBySymbol.set(plan.symbol, error.message);
      }
    }
    const timestamp = asIso(undefined, now());
    const updateSuccess = db.prepare('UPDATE stock.stock_entry_plans SET current_price = ?, trailing_pe = ?, forward_pe = ?, market_status = ?, market_updated_at = ?, market_error = ?, updated_at = ? WHERE id = ?');
    const updateFailure = db.prepare('UPDATE stock.stock_entry_plans SET market_error = ?, updated_at = ? WHERE id = ?');
    const updated = usPlans.filter((plan) => dataBySymbol.has(plan.symbol)).map((plan) => {
      const { quote, valuation, valuationError } = dataBySymbol.get(plan.symbol);
      const marketUpdatedAt = quote.quotedAt || timestamp;
      const status = quote.currentPrice <= plan.entryPrice ? 'openable' : 'waiting';
      const trailingPE = valuation?.trailingPE ?? null;
      const forwardPE = valuation?.forwardPE ?? null;
      updateSuccess.run(quote.currentPrice, trailingPE, forwardPE, status, marketUpdatedAt, valuationError, timestamp, plan.id);
      return { id: plan.id, symbol: plan.symbol, currentPrice: quote.currentPrice, priceUpdatedAt: marketUpdatedAt, trailingPE, forwardPE, valuationError, status };
    });
    const failed = usPlans.filter((plan) => failedBySymbol.has(plan.symbol)).map((plan) => {
      const reason = failedBySymbol.get(plan.symbol);
      updateFailure.run(reason, timestamp, plan.id);
      return { id: plan.id, symbol: plan.symbol, reason };
    });
    return { updated, skipped, failed };
  }

  function getStockAlertRules() {
    const rows = db.prepare('SELECT id, payload FROM stock.stock_alert_rules ORDER BY rowid').all();
    if (!rows.length) {
      const timestamp = asIso(undefined, now());
      const insert = db.prepare('INSERT INTO stock.stock_alert_rules(id, payload, updated_at) VALUES (?, ?, ?)');
      for (const rule of DEFAULT_STOCK_ALERT_RULES) insert.run(rule.id, JSON.stringify(rule), timestamp);
      return DEFAULT_STOCK_ALERT_RULES;
    }
    return rows.map((row) => parseJson(row.payload, null)).filter(Boolean);
  }

  function setStockAlertRules(input) {
    if (!Array.isArray(input?.rules) || input.rules.length !== DEFAULT_STOCK_ALERT_RULES.length) throw new Error('预警规则格式无效。');
    const defaultsById = new Map(DEFAULT_STOCK_ALERT_RULES.map((rule) => [rule.id, rule]));
    const rules = input.rules.map((rule) => {
      const base = defaultsById.get(String(rule.id));
      if (!base) throw new Error('预警规则标识无效。');
      const uvxyThreshold = Number(rule.uvxyThreshold);
      const marketThreshold = Number(rule.marketThreshold);
      const twoDayThreshold = rule.twoDayThreshold === null || rule.twoDayThreshold === '' ? null : Number(rule.twoDayThreshold);
      if (![uvxyThreshold, marketThreshold].every(Number.isFinite) || (twoDayThreshold !== null && !Number.isFinite(twoDayThreshold))) throw new Error('预警阈值必须是数字。');
      return { ...base, level: String(rule.level || base.level).trim() || base.level, uvxyThreshold, marketThreshold, twoDayThreshold, message: String(rule.message || '').trim() || base.message, enabled: rule.enabled !== false };
    });
    const timestamp = asIso(undefined, now());
    const update = db.prepare('INSERT INTO stock.stock_alert_rules(id, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at');
    const transaction = db.transaction(() => rules.forEach((rule) => update.run(rule.id, JSON.stringify(rule), timestamp)));
    transaction();
    return rules;
  }

  async function evaluateStockMarketAlerts(quotes, { deliver = true } = {}) {
    const validQuotes = new Map((quotes || []).filter((quote) => Number.isFinite(Number(quote.changePercent))).map((quote) => [quote.symbol, quote]));
    const uvxy = validQuotes.get('UVXY');
    if (!uvxy) return { triggered: [], deliveryErrors: [] };
    const tradingDate = new Date(uvxy.quotedAt || now()).toISOString().slice(0, 10);
    const snapshot = db.prepare('INSERT INTO stock.stock_alert_snapshots(symbol, trading_date, change_percent, captured_at) VALUES (?, ?, ?, ?) ON CONFLICT(symbol, trading_date) DO UPDATE SET change_percent = excluded.change_percent, captured_at = excluded.captured_at');
    const timestamp = asIso(undefined, now());
    for (const symbol of ['UVXY', 'VOO', 'QQQ']) {
      const quote = validQuotes.get(symbol);
      if (quote) snapshot.run(symbol, tradingDate, Number(quote.changePercent), timestamp);
    }
    const previous = db.prepare("SELECT change_percent FROM stock.stock_alert_snapshots WHERE symbol = 'UVXY' AND trading_date < ? ORDER BY trading_date DESC LIMIT 1").get(tradingDate);
    const twoDayChange = previous && Number.isFinite(Number(previous.change_percent)) ? Number(uvxy.changePercent) + Number(previous.change_percent) : null;
    const rules = getStockAlertRules();
    const triggered = [];
    const deliveryErrors = [];
    for (const rule of rules) {
      const marketCondition = ['VOO', 'QQQ'].some((symbol) => Number(validQuotes.get(symbol)?.changePercent) <= rule.marketThreshold);
      const twoDayCondition = rule.twoDayThreshold !== null && twoDayChange !== null && twoDayChange >= rule.twoDayThreshold;
      if (!rule.enabled || Number(uvxy.changePercent) < rule.uvxyThreshold || (!marketCondition && !twoDayCondition)) continue;
      const alert = { ...rule, tradingDate, uvxyChangePercent: Number(uvxy.changePercent), marketCondition, twoDayChange, pushed: false };
      triggered.push(alert);
      const delivered = db.prepare('SELECT 1 FROM stock.stock_alert_deliveries WHERE rule_id = ? AND trading_date = ?').get(rule.id, tradingDate);
      if (delivered) { alert.pushed = true; continue; }
      if (!deliver) continue;
      try {
        const configured = typeof barkSettings?.get === 'function' && (await barkSettings.get()).configured;
        if (!configured || typeof barkPusher !== 'function') { deliveryErrors.push({ ruleId: rule.id, error: 'Bark 未配置。' }); continue; }
        const marketText = ['VOO', 'QQQ'].map((symbol) => `${symbol} ${validQuotes.get(symbol)?.changePercent === undefined ? '—' : `${Number(validQuotes.get(symbol).changePercent).toFixed(2)}%`}`).join('，');
        await barkPusher(`市场预警 · ${rule.level}`, `${rule.message}\nUVXY ${Number(uvxy.changePercent).toFixed(2)}%，${marketText}${twoDayChange === null ? '' : `\nUVXY 两日累计 ${twoDayChange.toFixed(2)}%`}`);
        db.prepare('INSERT INTO stock.stock_alert_deliveries(rule_id, trading_date, pushed_at) VALUES (?, ?, ?)').run(rule.id, tradingDate, timestamp);
        alert.pushed = true;
      } catch (error) { deliveryErrors.push({ ruleId: rule.id, error: error.message }); }
    }
    return { triggered, deliveryErrors };
  }

  async function getStockMarketQuotes(symbols, { deliver = true } = {}) {
    if (typeof quoteFetcher !== 'function') throw new Error('Finnhub 行情服务不可用。');
    const normalizedSymbols = [...new Set((Array.isArray(symbols) ? symbols : [])
      .map((symbol) => String(symbol || '').trim().toUpperCase().split(':').pop())
      .filter(Boolean))];
    const quotes = await Promise.all(normalizedSymbols.map(async (symbol) => {
      try {
        const quote = await quoteFetcher(symbol);
        return { ...quote, symbol };
      } catch (error) {
        return { symbol, error: error.message };
      }
    }));
    const alerts = await evaluateStockMarketAlerts(quotes, { deliver });
    return { quotes, updatedAt: new Date().toISOString(), alerts };
  }

  async function getStockEvents() {
    return buildMarketEventsResponse({ now: now(), officialCalendarFetcher });
  }

  async function getDashboardStockAlerts() {
    const unavailable = { configured: false, available: false, status: 'unconfigured', triggered: [], deliveryErrors: [], updatedAt: null };
    try {
      const settings = typeof finnhubSettings?.get === 'function' ? await finnhubSettings.get() : { configured: false };
      if (!settings.configured) return unavailable;
      if (typeof quoteFetcher !== 'function') return { ...unavailable, configured: true, status: 'unavailable', error: 'Finnhub 行情服务不可用。' };
      const market = await getStockMarketQuotes(['UVXY', 'VOO', 'QQQ'], { deliver: false });
      const validQuotes = market.quotes.filter((quote) => Number.isFinite(Number(quote.changePercent)));
      if (!validQuotes.length) return { ...unavailable, configured: true, status: 'error', error: '行情未返回有效涨跌幅。', updatedAt: market.updatedAt };
      return {
        configured: true,
        available: true,
        status: 'ok',
        triggered: market.alerts.triggered,
        deliveryErrors: market.alerts.deliveryErrors,
        updatedAt: market.updatedAt
      };
    } catch (error) {
      return { ...unavailable, configured: true, status: 'error', error: error.message };
    }
  }

  function getStockSettings() {
    const row = db.prepare("SELECT * FROM stock.stock_settings WHERE id = 'default'").get();
    return { totalAssets: row ? row.total_assets : 0, cnTotalAssets: row ? row.cn_total_assets : 0, cryptoTotalAssets: row ? row.crypto_total_assets : 0 };
  }

  function setStockSettings(input) {
    const current = getStockSettings();
    const totalAssets = input.totalAssets === undefined ? current.totalAssets : Number(input.totalAssets);
    const cnTotalAssets = input.cnTotalAssets === undefined ? current.cnTotalAssets : Number(input.cnTotalAssets);
    const cryptoTotalAssets = input.cryptoTotalAssets === undefined ? current.cryptoTotalAssets : Number(input.cryptoTotalAssets);
    if (![totalAssets, cnTotalAssets, cryptoTotalAssets].every((value) => Number.isFinite(value) && value >= 0)) throw new Error('总资产必须是非负数字。');
    const timestamp = asIso(undefined, now());
    db.prepare("INSERT INTO stock.stock_settings(id, total_assets, cn_total_assets, crypto_total_assets, updated_at) VALUES ('default', ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET total_assets = excluded.total_assets, cn_total_assets = excluded.cn_total_assets, crypto_total_assets = excluded.crypto_total_assets, updated_at = excluded.updated_at").run(totalAssets, cnTotalAssets, cryptoTotalAssets, timestamp);
    return { totalAssets, cnTotalAssets, cryptoTotalAssets };
  }

  return {
    getDashboardStockAlerts, listStockEntryPlans, refreshStockEntryPlanMarketData,
    createStockEntryPlan, moveStockEntryPlanToPosition, updateStockEntryPlan,
    deleteStockEntryPlan, getStockSettings, setStockSettings, listStockPositions,
    listStockSoldPositions, listStockDeposits, createStockDeposit, refreshStockPrices,
    createStockPosition, sellStockPosition, updateStockPosition, deleteStockPosition,
    listStockSymbols, getStockAlertRules, setStockAlertRules, getStockMarketQuotes,
    getStockEvents
  };
}

module.exports = { createStockService };
