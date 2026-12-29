// Commit the financial inputs together: mixing fresh holdings with stale cash
// would produce an apparently precise but inconsistent account summary.
export async function loadStockPositionSnapshot(request) {
  const [positions, sold, deposits, settings, symbols] = await Promise.all([
    request('/stock-positions'),
    request('/stock-sold-positions'),
    request('/stock-deposits'),
    request('/stock-settings'),
    request('/stock-symbols').then(
      (data) => ({ symbols: data.symbols, error: '' }),
      (error) => ({ symbols: null, error: error.message || '代码建议加载失败。' })
    )
  ]);
  return { positions: positions.positions, soldPositions: sold.soldPositions, deposits: deposits.deposits, settings: settings.settings, symbols: symbols.symbols, symbolsError: symbols.error };
}
