/** A MoonTrader export with several algorithms, reduced to what the interface tests need. */
export function exportOf(algorithms: { name: string; distance: number }[]): string {
  return JSON.stringify(
    algorithms.map(({ name, distance }) => {
      const values = { info: name, whiteList: 'SOLUSDT,DOGEUSDT', side: -1, distance, buffer: 0.5 };
      const args = Object.entries(values).map(([key, value]) => [key, { name: key, value }]);
      return {
        signature: 'SG',
        argsJson: JSON.stringify({ Arguments: Object.fromEntries(args) as object }),
      };
    }),
  );
}
