# Architecture

```
src/shared   strategy schema, request and result types, MoonTrader import (no Node, no DOM)
src/engine   the simulation; pure calculation, gets its data through a callback
src/server   Fastify API, exchange adapters, disk cache, one worker thread per test or search
src/web      React interface
tests/unit   engine, data, API and interface logic
tests/fake   an offline exchange that answers like Binance and Bybit
tests/e2e    the built app in Chrome, running against the offline exchange
```

## One test, step by step

1. `server/runs/execute.ts` selects the markets, loads 1-minute candles and the details that the
   enabled filters need.
2. `Simulator.plan()` predicts from the candles which 5-minute blocks need trades. They are
   downloaded in parallel and stored on disk.
3. `Simulator.run()` replays all markets on one clock, because they share balance, free margin,
   active-market slots and performance filters. Blocks that the plan did not foresee are loaded on
   demand.
4. `engine/stats.ts` turns the closed trades into the result.

## One search, step by step

1. `server/optimize/worker.ts` runs in its own thread, like a test. `optimize/execute.ts` prepares
   the data once and downloads what the widest variant needs (smallest distance, largest buffer,
   longest delays), so later variants rarely miss a block.
2. It starts calculation threads (`optimize/evaluator.ts`, one per core up to 12). Each gets a copy
   of the prepared data and reads trades from the disk cache. A missing block is requested from the
   search thread, which downloads it through its single rate limiter.
3. `engine/search.ts` chooses the variants: the whole grid if it fits the budget, otherwise 60 %
   seeded random samples, then the neighbours of the best, then random again. It is deterministic:
   ties are broken by the values, not by which thread answered first.
4. Each variant's trades are split by entry time into the search part and the check part.
   Variants are ranked by their score averaged with their evaluated neighbours; a neighbour with too
   few trades counts with at most the variant's own score.
5. A shared `Gate` lets only one test or search run at a time, because both use the same exchange
   limits.

## One check, step by step

1. `shared/report.ts` reads the MoonTrader trade report in the browser; `web/lib/check.ts` turns it
   and the settings into an ordinary test request with the real trades attached (in UTC). The time
   zone comes from `POST /api/checks/time-offset`, which matches the report's prices with 1-minute
   candles at every offset from UTC−12 to UTC+14.
2. The simulator watches a window around every real entry: it records the state of the market a few
   seconds before (filters, pause, open positions, the order) and every move of the order. Watched
   blocks are always replayed, even in fast mode.
3. `engine/check.ts` pairs real and simulated trades (same market and side, entries at most a
   minute apart, closest first) and explains each unpaired trade from that record and the exchange's
   trades around it.

## Rules of the simulation

- **No look-ahead.** A filter at time _t_ uses data up to _t_ only. Windows of up to five minutes and
  the running minute come from trades per second, the rest from finished candles.
- **Latency.** The algorithm sees a trade after the data latency. Placing, moving and cancelling
  takes effect after the order latency; until then the old order can still fill.
- **Fills.** A limit order fills when a trade passes its price (or touches it, if so configured). An
  order that arrives when the price is already beyond it fills at the market price with taker fee.
- **Exits.** Take profit is a limit order, stops are market orders with slippage. Futures positions
  use isolated margin: a liquidation costs exactly that margin. A first take profit that finds the
  price already beyond it fills at its own price with maker fee, because the real one is resting
  before the rebound reaches it; a lowered one that crosses the price sells at the market.
- **Fast mode** skips blocks in which no price move was large enough to get from the edge of the
  buffer to the order.

## Checked against reality

Measured on 3 December 2026 (UTC) and the hours after, Binance USDT-M:

- Fast and full replay of 20 volatile markets over 24 hours found the same 1,181 trades at 0.6 %
  distance and the same 379 trades at 1 %. Net profit differed by 0.1 % and 0.7 %.
- 33 of 33 sampled trades were confirmed with raw trades requested separately from the exchange:
  entry, exit and profit.
- Splitting a test by the BTC 1-hour delta gave two halves whose trades add up to the whole.

The first and second point depend on the market and are no guarantee for other days.
What cannot be checked this way is how your real orders would have competed with others.

The page Check compares with a real bot instead. Its report of 7 December 2026 (Shots Group, 8 trades
on two markets): all 8 were found within about a second of the real entry, 6 of them closed the same
way. ShotLab first made 0.13 % more per trade, mostly because its take profit filled above the limit
on fast spikes, while every real take profit filled at exactly its limit price as maker. With that
corrected, the difference is 0.05 % per trade.

## Adding an exchange

Implement `ExchangeAdapter` (`server/exchanges/types.ts`), add its data to `EXCHANGES` in
`shared/types.ts`, and teach `tests/fake/exchange.ts` to answer its requests.
