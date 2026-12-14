# RawCharting

> **Lightweight, minimalist TradingView alternative—100% free. Includes AI chart analysis, bar/candle replay, backtesting, and all pro charting tools.**

**RawCharting** is a free, minimalist, lightweight TradingView alternative featuring built-in AI, candle & bar replay, and all pro charting tools unlocked. Built as a fast local Windows desktop web app powered by `@luxalgo/vela`, RawCharting connects directly to your running **MetaTrader 5 (MT5)** terminal for real-time market data, multi-timeframe technical analysis, strategy backtesting, market news, and AI chart analysis—with zero subscription paywalls.

---

## Why Choose RawCharting?

Most trading platforms lock candle replay, multiple indicators, multi-timeframe layouts, or custom scripts behind expensive monthly plans. **RawCharting** gives traders a clean, distraction-free charting workspace where everything runs locally on your PC:

- **100% Free & Open Source** — All pro charting tools unlocked with no subscription tiers or feature limits.
- **Minimalist & Lightweight** — Fast desktop charting UI with Light and Dark themes, custom timezones, and responsive layout controls.
- **Free Candle & Bar Replay + Backtesting** — Replay historical price action on any symbol and timeframe (`1m` to `1W`) from `0.5x` to `100x` speed with sub-timeframe intrabar ticks and simulated trade execution.
- **Built-in AI Chart Analysis** — Ask the integrated AI copilot to inspect chart snapshots, mark support/resistance zones, draw trendlines or Fibonacci retracements, write Pine Script indicators, and review market news.
- **Direct MetaTrader 5 (MT5) Live Feed** — Stream live broker quotes and deep candle history directly from any MT5 broker terminal without storing passwords or installing Expert Advisors.

---

## Key Features of RawCharting

### Pro Charting & Technical Analysis
- **10 Chart Styles**: Candles, Hollow Candles, Bars, Line, Line with Markers, Step Line, Area, Baseline, Columns, and Heikin Ashi.
- **8 Timeframes**: `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1D`, and `1W` with progressive candle loading and deep history pagination.
- **Built-in Technical Indicators & Pine Script (v5 / v6)**: Full catalog of Moving Averages, Bollinger/Keltner/Donchian Channels, Supertrend, RSI, Stochastic, MACD, Ichimoku Cloud, Volume Profile (VPVR), VWAP, ATR, Pivot Points, and symbol correlation—plus a built-in **Pine Script v5 / v6** editor running on parallel worker threads.
- **Complete Drawing Toolkit**: Horizontal Lines, Vertical Lines, Horizontal Rays, Trendlines, Rays, Extended Lines, Supply/Demand Boxes, Fibonacci Retracements, Parallel Channels, Text, Callouts, Arrows, and Date & Price Ranges—with persistent per-symbol storage and undo/redo (`Ctrl+Z` / `Ctrl+Y`).
- **Custom Timezones & Broker Exchange Clock**: Switch seamlessly between broker server time, UTC, local timezones, or custom UTC offsets.

### Candle & Bar Replay + Backtesting Simulator
- **Historical Bar Replay**: Click any candle to jump back in time, rewind/step forward bar-by-bar, or play at `0.5x`–`100x` speed with deterministic intrabar tick synthesis.
- **Interactive Backtesting & Paper Trading**: Place BUY/SELL simulated orders directly on the chart in **Replay** or **Live Demo** mode using real broker symbol specifications (contract size, tick value, spread, swaps, leverage, and P&L in USD and pips).
- **Drag-and-Drop SL / TP on Chart**: Grab entry, Stop Loss, or Take Profit lines directly on the chart canvas to adjust risk levels with live pip and dollar impact readouts.

### Built-in AI Chart Copilot
- **Provider selection** lets you connect Google, OpenAI, Anthropic or a local or hosted OpenAI-compatible Chat Completions service. Model features and provider charges vary.
- **Autonomous Chart Control**: Switch markets, capture chart snapshots, place and update chart drawings at exact candle timestamps and prices, create Pine Script indicators, control Candle Replay, and organize your watchlist.
- **Reusable AI Skills**: Save custom trading playbooks (`SKILL.md` prompts) and invoke them anytime (e.g., `@YourSkillName on XAUUSD 4h`).

### Customize the workspace

The default layout uses a single 44 px top toolbar, a 32 px bottom bar and two 44 px sidebars. Drawing tools sit on the left. Watchlist, News, AI, Notes and Journal sit on the right.

- Click the sliders at the top right or right-click a toolbar to open **Customize workspace**.
- Choose an edge to change its size, swap it with another edge, or edit its tools. Drag rows to reorder them. Choose **Add tool** to bring back a hidden item or move one from another edge.
- Hold **Alt** and drag a toolbar control directly to another position. The focus and customization buttons stay accessible at the top right.
- Watchlist, News and AI share one expandable panel. Choose its edge and size separately. Drag its inner border to resize, or double-click to return to its regular size.
- **Reset to default view** restores the panels, tool order, pinned timeframes, spacing and accent. **Undo reset** restores the previous workspace while the editor is open. Your chart theme, drawings, custom timeframes, notes and indicators stay intact.

### Watchlist, Multi-Terminal MT5 & Market News

**Trading accounts** — The main **Demo Trading** button opens the local simulator. The arrow offers the simulator and the current chart terminal’s login. To use another account, switch the chart terminal first. Changing the chart account clears the trading selection. Click the account number to open the bar. Drag its grip to move it, or double-click the grip to reset its position.

**Real accounts send real orders.** Verify the broker, login, chart symbol and volume on the confirmation screen. Market, limit, stop and stop-limit entries support buy and sell directions. Pending entries accept an expiry in local time. Blank expiry means good till cancelled. MT5 and the broker must allow the requested operation. Open the exact symbol before managing a trade. If submission is interrupted, check the terminal before trying again.

**Trade management** — Open the MT5 bar or select **Manage** on the simulator. Drag the chart labels for SL, TP and pending entry, or use **Pending → Edit**. The live bar shows floating profit and refreshes positions and orders automatically. In **Positions**, use **SL/TP** for entry-price breakeven and **Partial** for 25%, 50%, 75% or custom lots. Presets round down to the volume step. An unavailable size is disabled.

**Managed exits** — In **Positions → Exits**, set a trailing distance in absolute price units and up to three target prices with lots to close at each. The trail starts after price moves favorably by the chosen distance. Put targets before any final broker TP. **Clear all** and confirm to stop the plan. Manual closes stop that position’s plan.

After confirmation the local MT5 bridge can send automatic changes and market closes without another prompt, even with the panel hidden. It samples quotes roughly once per second and can miss fast moves. Fills can differ from targets. Plans are held in memory and stop on bridge shutdown, terminal/account changes, failed execution or unexpected position changes. Check remaining protection in MT5. Simulator exits require Demo Trading enabled, a running chart and incoming quotes.

**Chart layouts** — The grid button beside Chart Settings opens single, two, three and four-chart layouts. Link the symbol, timeframe, crosshair and visible date range independently. Unlink symbol or timeframe to change it in each secondary header. Matching symbols can mirror drawings from the primary chart. Trading, drawing edits, indicators and replay are controlled on the primary chart. The other panes stay live.

**Economic calendar** — Open the calendar above News. Filter by currency and impact, or include recent events. Times use the computer’s local zone. The bridge requests seven days of releases from the [ShowMyTrades public calendar](https://showmytrades.com/docs/api/economic-calendar) and caches them for 15 minutes. Stale or unavailable feeds are labeled.

**History** displays executed deals in the selected account’s server time. Today, Yesterday, Last 3 days, Last 7 days and custom dates are available. Custom ranges load a week at a time and each screen contains up to 40 deals.

- **Advanced Watchlist**: Drag-and-drop symbol reordering, custom sections, color flags, custom labels, and **14 real-time MT5 columns** (Last, Bid, Ask, Spread, High, Low, Open, Prev Close, Change, Change %, Volume, Time, Swap Long, Swap Short).
- **Multi-Terminal MT5 Switcher**: Automatically detects running MT5 terminals (Pepperstone, IC Markets, FTMO, XM, HFM, MetaQuotes Demo, etc.) and lets you switch terminals from the top bar.
- **Integrated Market News & Analysis**: Live news and technical analysis charts from Economies.com, FXStreet, and any custom RSS/Atom feeds or websites you add, with one-click **Ask AI About This**.

---

### Trade Journal tools

Use **AI** on the full journal page to open a draggable, resizable chat. The chart and journal share provider, key, model and skill settings. Sending a question shares the current journal’s saved text, trades across all dates, custom fields, cashflows, balances, recorded equity and reviews with that provider. Keep private information out of notes you share. **Snapshot** previews the selected entry’s first saved image or opens a file chooser. **News & Analysis** requests recent headlines for the selected symbol. Chart actions stay on the chart. Switching journals or pressing **+** clears the chat. Each request includes up to six preceding exchanges. A large journal can exceed the provider’s context limit.

Use **Analytics & Calendar → Floating equity** for recorded MT5 equity and estimates between readings. Clear dashboard filters first. Hover over a point to see its time, value and source. The browser saves up to 10,000 readings per journal, keeping the last successful sync per minute. Journal backups include these readings.

Open **What if** on the dashboard to compare actual results with rules for entry count, realized losses, sessions, weekdays or excluded labels. The simulation uses the active journal range and filters. It never edits trades or places orders.

Open **Analytics & Calendar → Dashboard → Customize**. The **Review & goals** cards start hidden. Open **Journal tools** in the same dialog for the following options.

- **Filters** combines dates, symbol, direction, tags and custom fields. Save a named view to reuse its filters. Applying a filter temporarily hides account cash flows, Balance and TWR because a subset of trades cannot reconstruct account returns. Use **Clear filters** on the dashboard to return to the full journal range.
- **Compare** shows two inclusive periods within the selected journal range. Both use the same non-date filters.
- **Playbooks** saves strategy rules. Add the prebuilt fields you want and fill them in on individual trades. Record initial risk as a positive amount in account currency. Realized R is net P&L divided by that amount. When planned R is available, the comparison uses trades with both values. Mistake totals show the results of trades you flagged, without estimating what a different decision would have earned.
- **Reviews** saves daily and Monday-to-Sunday notes in your journal timezone. Use the full journal page to append a template to the selected entry. Save the entry after editing.
- **Goals** tracks closed results and journal completion. A daily breach counts once when cumulative realized P&L reaches the loss limit, even if the day later recovers. Limits do not block orders.
- **Replay** reads native 1M, 5M, 15M, 30M, 1H, 4H or 1D candles for the exact symbol on the locked MT5 login. Change timeframe during replay to pause at the corresponding candle. Entry and exit candles can include movement outside the trade. Excursions always use fills and complete one-minute candles within the trade. The exit percentage measures signed price movement divided by maximum favorable movement. Partial fills, spread and missing bars can affect the estimate.
- **Data** compares saved closed trades with the last successful MT5 sync. Back up each journal separately. Save edits and finish syncing first. Review notes, goals, playbook rules, saved filters, cash flows and layouts are browser-specific and are included in the journal backup. Restoring a file creates a separate journal and preserves the terminal lock. Keep backup files private.

In a linked journal, manual, demo and replay entries remain editable but do not affect MT5 performance or appear as MT5 start entries. For MT4, choose an English 14-column HTML statement in **Data**, enter the account currency and broker UTC offset in minutes, and create a separate journal. This imports closed buy and sell transactions with fees. Use separate files for periods with different offsets. MT4 live sync is unavailable.

## How to Download & Install RawCharting (Windows 64-bit)

### Requirements
- **Windows 10 / 11 (64-bit)** with internet access during first-time setup.
- **MetaTrader 5** installed and logged into any broker or demo account (Pepperstone, IC Markets, FTMO, XM, MetaQuotes Demo, etc.).
- *(Automatic)* `setup.bat` detects 64-bit Python 3.10+ or automatically downloads and installs official Python 3.13.3 plus all required Python packages.
- *(Only needed if cloning raw source code instead of downloading a Release ZIP)* **Node.js LTS** ([nodejs.org](https://nodejs.org/)).

### Step-by-Step Setup & Launch (Zero Manual Prerequisites)
1. Download the latest **`RawCharting-v*-win64.zip`** from [GitHub Releases](https://github.com/iSteal-it/RawCharting/releases/latest) and extract the folder anywhere on your PC.
2. Double-click **`setup.bat`** once — if 64-bit Python isn't installed yet, RawCharting automatically downloads and installs it along with all required backend dependencies (Node.js is not required for Release ZIPs).
3. Open **MetaTrader 5** and log into your trading account as usual.
4. Double-click **`Launch_Chart.bat`** to start **RawCharting** and open the charting workspace in your browser.
5. Double-click **`stopchart.bat`** (or press `ENTER` in the launcher window) anytime to stop **RawCharting** cleanly.

### Running from Source (For Developers)
If you cloned this repository directly instead of downloading a Release ZIP:
1. Install **Node.js LTS** ([nodejs.org](https://nodejs.org/)).
2. Double-click **`setup.bat`** — it will create `backend/.venv`, install Python packages, run `npm install` + `npm run build` inside `frontend/`, and initialize your Windows profile.
3. Double-click **`Launch_Chart.bat`** to start both the FastAPI backend and Vite dev server.

---

## Connecting MetaTrader 5 (No Broker Passwords Needed)

RawCharting uses MetaQuotes' official local Python `MetaTrader5` IPC bridge:
- **No broker passwords** are stored in RawCharting.
- **No MQL5 Expert Advisor (EA)**, DLLs, or WebRequest configuration required.
- Keep **MetaTrader 5** open and logged in on the same Windows user privilege level (do not run MT5 "As Administrator" unless RawCharting is also elevated).
- If you run multiple MT5 terminals simultaneously, click the connection status pill in the top-right bar to switch terminals or set a startup default.

### Connect an AI model

1. Open **AI → Settings** and choose a provider. For **OpenAI-compatible**, enter a base URL ending in the API version or a full Chat Completions URL. Local servers can use HTTP on localhost. Remote servers require HTTPS.
2. Enter the exact model ID and your API key. A compatible endpoint that needs no authentication can use a blank key. Turn off **Allow chart tools** for models without function calling. Attach snapshots only to models with image support.
3. Click **Save connection**. Changing provider, model, key or tool access starts a new conversation. Each provider and custom endpoint retains its own settings. Saving does not send a test request.
4. Open **AI → Skills → Import SKILL.md**. Review the name, description and Markdown instructions, then choose **Save & Enable Skill**. The editor reads optional YAML front matter. It does not run scripts or load additional files. Toggle skills in the AI panel or mention one with `@skill-name` in a message.

Messages include chart context, enabled or mentioned skills and attached images. With chart tools enabled the provider can request data, including snapshots, and change chart objects. Use providers and skill files you trust.

---

## Automatic GitHub Updates

- On every launch, **RawCharting** checks GitHub **once** in the background (configured via `github_repo` in `version.json`).
- **If no update is available**, the update button in the header stays disabled/unclickable.
- **If a newer release is available**, RawCharting automatically downloads and stages it in `data/updates/`.
  - The right-rail update button turns green and becomes clickable so you can view release notes and click **Restart & Update Now**, or simply close and reopen RawCharting on your next launch to apply it automatically.
- Updates leave your Windows profile and legacy files in place.

---

## Publishing a Release (For Maintainers)

1. Verify `version.json` points to your repository:
   ```json
   {
     "version": "1.0.3",
     "github_repo": "iSteal-it/RawCharting",
     "channel": "releases"
   }
   ```
2. For each new release:
   - Bump `"version"` in `version.json` (e.g. `"1.0.4"`).
   - Run **`build_release.bat`** to build `frontend/dist/` and create `release/RawCharting-v1.0.4-win64.zip` (cleanly excluding `data/`, `config.json`, `.venv/`, and `node_modules/`).
   - Create a GitHub Release tagged **`v1.0.4`** and attach `RawCharting-v1.0.4-win64.zip`.

---

## Repository Structure (Code vs User Data)

RawCharting stores user files in **`%LOCALAPPDATA%\RawCharting\profile`**. Paste that path into File Explorer. Back up the entire folder with the app closed. It includes drawings, notes, snapshots, journal books and settings, Markdown skills, Pine indicators, the watchlist, preferences, terminal settings, news sources and `config.json`. Treat backups as private. Saved AI provider keys are stored in plain text in `ai_settings.json`.

On first setup or launch, RawCharting copies the old app's `data/` files and `config.json` into a new profile. It skips update staging and process IDs. Close the old app first. The original files remain as a backup and may contain your API key. Keep them private and use the release script to share the app. New saves go to the profile. Edit the profile's `config.json` for local overrides.

All installations under one Windows account share the default profile. To choose a different folder, set `RAWCHARTING_DATA_DIR` to an absolute directory outside the installation before setup and use the same setting for launch and shutdown. Existing directories are used as-is, without importing legacy files. To restore a backup, put its contents in the selected folder before launching.

Browser storage also holds journal mirrors, pending changes, cash flows, replay and demo sessions, and panel layout. These stay with the browser profile and site address. A file backup alone does not capture them. Allow edits to sync before closing the browser.

The installation keeps disposable runtime files in `data/` (process IDs and updates). Git ignores this folder, legacy `config.json`, dependencies and compiled frontend assets.

---

## Frequently Asked Questions (FAQ)

### Is RawCharting really a 100% free TradingView alternative?
Yes. RawCharting runs locally on your Windows machine with zero monthly fees, paywalls, or account tiers—giving you multi-indicator charts, custom Pine Script v5/v6 indicators, drawing tools, and bar/candle replay completely free.

### Does RawCharting support candle replay and backtesting?
Yes. RawCharting includes a built-in Candle & Bar Replay engine (`0.5x`–`100x` speed, step forward/rewind, sub-timeframe tick simulation) paired with a backtesting and Live Demo paper-trading simulator featuring draggable chart SL/TP lines.

### How does RawCharting get live market prices?
RawCharting connects locally to your running MetaTrader 5 terminal via MetaQuotes' official Python IPC bridge, supporting forex, indices, gold/commodities, and crypto symbols provided by your MT5 broker.

### Does RawCharting support Pine Script?
Yes. You can write, save, and apply Pine Script v5 and v6 indicators directly inside RawCharting, or ask the built-in AI Copilot to generate and apply Pine Script indicators for you.
