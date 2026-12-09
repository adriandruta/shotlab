export function GuidePage() {
  return (
    <article className="page page-narrow guide">
      <h1>How the test works</h1>
      <p>
        ShotLab downloads every public trade of the chosen markets and replays it in order, to the
        millisecond. Your order waits at its distance, follows the price with your buffer and
        delays, fills when a trade passes it, and is closed by your take profit and stop loss.
        Nothing is ever sent to an exchange, and no API key is needed.
      </p>

      <h2>What to keep in mind</h2>
      <ul>
        <li>
          <b>A good test is no promise.</b> It shows what would have happened in one period. Repeat
          it on calm and on wild days before you go live, then start small.
        </li>
        <li>
          <b>Your own order changes nothing in the replay.</b> In reality a large order takes
          liquidity and moves the price. Results of thin markets and large sizes look better than
          they are.
        </li>
        <li>
          <b>The queue in the order book is unknown.</b> By default a limit order fills only when
          the price passes it, which is the careful assumption. You can change this under Account.
        </li>
        <li>
          <b>Latency is constant.</b> During violent moves exchanges answer more slowly. Enter a
          higher latency to see how sensitive your settings are.
        </li>
        <li>
          <b>Past trades do not repeat.</b> Settings tuned until one day looks perfect usually fail
          on the next. Compare them on a period you did not tune on.
        </li>
      </ul>

      <h2>Where the data comes from</h2>
      <ul>
        <li>
          <b>Binance</b> offers trades up to the last minute. Its request limit allows roughly
          100,000 trades a minute, so many markets at once take a while the first time. Days that
          ended two or more days ago come as files and load much faster.
        </li>
        <li>
          <b>Bybit</b> publishes its trades once a day, a little after 01:00 UTC. For newer periods
          ShotLab can use Binance trades of the same markets and says so in the result.
        </li>
      </ul>

      <h2>How filters are calculated</h2>
      <ul>
        <li>
          Windows of up to five minutes are calculated from trades, per second. Longer ones use
          1-minute candles, as MoonTrader does.
        </li>
        <li>The ranking of the active markets filter uses 1-minute candles for all timeframes.</li>
        <li>
          The delta of other symbols, such as BTC, includes the running minute with prices of every
          second. They come from Binance Spot, scaled to the price of the future.
        </li>
        <li>
          Trading rules such as price step and maximum leverage are those of today. Exchanges do not
          publish older ones.
        </li>
        <li>
          The funding rate filter uses the rate that was charged in the end, not the forecast that
          was visible before.
        </li>
        <li>
          Performance filters only see the trades of this test, not your manual trades or other
          algorithms.
        </li>
      </ul>

      <h2>What is counted</h2>
      <ul>
        <li>A trade is successful when money is left after fees, slippage and funding.</li>
        <li>
          Positions that are still open when the period ends are listed with their current value but
          do not count as successful or not.
        </li>
        <li>
          Order size stays constant unless it is set in percent. Then it follows the balance, which
          grows and shrinks with the results.
        </li>
        <li>
          If the balance does not cover the margin of another order, the order is not placed. This
          shows under “Why it waited”.
        </li>
      </ul>

      <h2>How the search for better settings works</h2>
      <p>
        The page Optimize takes the settings, period and markets of the Test page and tries up to
        four of your settings over the ranges you choose. Every combination is one complete test.
      </p>
      <ul>
        <li>
          <b>Small searches try everything.</b> If there are more combinations than the chosen
          number of variants, ShotLab first tries a random selection, then the neighbours of the
          best ones, until the number is used up. The same search gives the same result every time.
        </li>
        <li>
          <b>The end of the period is kept back.</b> Variants are compared on the first part only.
          The check part then shows whether the winner also made money on trades it was not chosen
          for. If it did not, the good result was most likely luck.
        </li>
        <li>
          <b>Stable beats lucky.</b> Variants are ranked by their own result together with their
          direct neighbours, one step up or down in each setting. A single good value surrounded by
          bad ones ranks low, because live prices never repeat exactly.
        </li>
        <li>
          <b>Too few trades prove nothing.</b> Variants with fewer trades in the search part than
          you require cannot win, however good they look.
        </li>
        <li>
          A search covers at most 10 markets and 14 days. The trades are downloaded once and then
          shared by all processor cores, so the calculation itself usually takes seconds.
        </li>
      </ul>

      <h2>How a check against real trades works</h2>
      <p>
        The page Check takes an algorithm’s settings and the trade report MoonTrader exported for
        it. ShotLab tests the same settings on the markets the bot traded, from a quarter of an hour
        before its first trade to a quarter of an hour after its last, and compares trade by trade.
      </p>
      <ul>
        <li>
          <b>Times are matched by price.</b> MoonTrader writes the clock of its computer. ShotLab
          tries every time zone and keeps the one under which the report’s prices were really
          traded.
        </li>
        <li>
          <b>Two trades are the same</b> if they are on the same market and side and started at most
          a minute apart. The closest pairs are taken first.
        </li>
        <li>
          <b>Missed trades are explained</b> from what ShotLab recorded just before the real entry:
          a filter that said no, a pause after the last trade, or an order that was too far from the
          price the bot got.
        </li>
        <li>
          <b>Extra trades</b> are often outside the time the bot ran, or came while the real bot was
          still in a trade. A fill that the price barely passed is a sign that ShotLab is too
          hopeful there.
        </li>
        <li>
          The verdict compares the profit of the common trades only, with the range in which the
          true difference very likely lies (95 %). ShotLab is called close only when that whole
          range stays within 0.25 % per trade, and too hopeful or gloomy only when the range lies on
          one side. Few or very mixed trades give a wide range, and the verdict says it cannot tell
          yet. Settings that were changed during the period cannot be followed: the check uses the
          file you load.
        </li>
      </ul>

      <h2>What is not simulated</h2>
      <ul>
        <li>Algorithms other than Shots and Shots Group.</li>
        <li>Coin-margined futures and margin trading.</li>
        <li>
          Triggers, auto join, iceberg orders and average-price filters based on the order book.
        </li>
      </ul>
    </article>
  );
}
