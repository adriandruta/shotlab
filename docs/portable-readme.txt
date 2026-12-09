ShotLab - test your MoonTrader Shots settings on past trades

START
1. Unpack the whole folder, for example to your desktop.
2. Double-click "Start ShotLab.cmd". Your browser opens http://127.0.0.1:4780.
3. Keep the black window open while you use ShotLab. Close it to stop.

Windows may ask whether you trust the file, because it comes from the internet.
ShotLab needs no API key, sends no orders and runs only on your computer. It
downloads public market data from Binance and Bybit.

FIRST TEST
Choose the exchange and the period, enter your MoonTrader settings or import
them, and press "Run test". The page "Guide" in the app explains what is
simulated and what is not.

FINDING BETTER SETTINGS
The page "Optimize" tries ranges of up to four settings on the period and
markets of the Test page, and shows which combinations worked best. Press
"Use this variant" to load one back into the Test page.

CHECKING AGAINST YOUR BOT
The page "Check" takes an algorithm's settings (copy it in MoonTrader and save
the text as a file) and its trade report (Reports, export as CSV). ShotLab
tests the same settings on the same markets and period, shows which real
trades it made too, and explains the ones that differ.

YOUR FILES
Tests, presets and downloaded market data are in the folder "data". To update
ShotLab, unpack the new version and copy your "data" folder into it.
