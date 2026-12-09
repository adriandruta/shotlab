# ShotLab

Test MoonTrader **Shots** and **Shots Group** settings on past trades before you run them live.

You choose a period (for example the last hour) and enter the same settings and filters as in
MoonTrader. ShotLab downloads every public trade of the chosen markets, replays them in order and
shows how many trades would have been successful, how many would not, and what would be left after
fees, slippage and funding.

It needs no API key, sends no orders and runs only on your computer.

![A finished test](docs/screenshot.png)

## Start

Double-click **`Start ShotLab.cmd`**. The browser opens <http://127.0.0.1:4780>. Keep the black
window open while you use ShotLab.

For other traders, `npm run package` creates `release/ShotLab-<version>.zip`. It contains
everything, including Node.js: unpack it and double-click the same file.

## Use

1. Choose the exchange: Binance USDT-M, Bybit USDT perps or Binance Spot.
2. Choose the period: one of the last-hours buttons or any span of up to 31 days.
3. Enter your settings, or press **Import** and paste an algorithm copied in MoonTrader or exported
   from its text client.
4. Press **Run test**. Click any trade to see it on the chart.
5. Change something, run again and compare the tests under **History**.
6. Or let ShotLab search: on **Optimize**, choose up to four settings with a range each, for example
   distance from 0.5 to 2.5 % in steps of 0.25. ShotLab tests the combinations on the same period and
   markets, ranks stable results above lucky ones, checks the winner on a part of the period it was
   not chosen on, and loads the variant you pick back into the Test page.
7. Or check ShotLab against your bot: on **Check**, load the algorithm's settings (copied in
   MoonTrader and saved as a text file) and its trade report (Reports, export as CSV). ShotLab finds
   the report's time zone from its prices, tests the same settings on the same markets and period,
   pairs every real trade with a simulated one and explains the trades that only one side made.

The page **Guide** in the app explains the calculation and its limits. Two of them matter most:

- **Binance allows about 100,000 trades a minute for recent periods.** One hour of a few markets
  takes seconds, one hour of all USDT markets took 25 minutes in our test and 16 seconds when
  repeated. Downloaded trades are kept, so the next test on the same period is fast. Days that ended
  two or more days ago come as files and load much faster.
- **Bybit publishes trades once a day**, a little after 01:00 UTC. For newer periods ShotLab can use
  Binance trades of the same markets and says so in the result.

## Your files

Everything is in the folder `data`: tests, presets and downloaded market data. The page **Data**
shows its size and can clear the downloads.

| Variable       | Meaning                  | Default  |
| -------------- | ------------------------ | -------- |
| `SHOTLAB_PORT` | Port of the local server | `4780`   |
| `SHOTLAB_DATA` | Folder for all data      | `./data` |

## Development

Requires Node.js 22.15 or newer. The browser tests use the installed Google Chrome.

```
npm ci
npm run dev        # server and interface with live reload
npm run check      # types, lint, format, unit tests, build, browser tests
npm run package    # portable folder and zip in release/
```

How the code is organised and how the simulation works:
[docs/architecture.md](docs/architecture.md).
