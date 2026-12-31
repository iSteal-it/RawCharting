# RawCharting v1.4.6 — Free Minimalist TradingView Alternative with AI Copilot, Bar Replay, Trade Journal & MT5 Bridge

> **100% free, open-source, lightweight TradingView alternative for Windows — built for MetaTrader 5 (MT5) traders.** Includes live MT5 streaming & direct order execution, free candle & bar replay, backtesting & Live Demo simulator, AI chart analysis copilot, Pine Script v5/v6 indicators, multi-chart synced layouts, SQLite FTS5 Trade Journal & analytics, price alerts, rich chart notes, and live market news — with zero subscriptions or paywalls.

**RawCharting** runs locally on your Windows PC as a fast desktop web app powered by `@luxalgo/vela` and MetaQuotes' official local Python `MetaTrader5` IPC bridge. All charting tools, timeframes (including Seconds charts), Pine Script indicators, replay sessions, trading journal analytics, and AI workflows stay completely under your control with no monthly fees, no broker password storage, and no MetaTrader Expert Advisors required.

---

## Table of Contents

- [Why Choose RawCharting?](#why-choose-rawcharting)
- [What's New in v1.4.6](#whats-new-in-v146)
- [What's New in v1.4.5](#whats-new-in-v145)
- [What's New in v1.4.4](#whats-new-in-v144)
- [What's New in v1.4.3](#whats-new-in-v143)
- [What's New in v1.4.2](#whats-new-in-v142)
- [What's New in v1.4.1](#whats-new-in-v141)
- [What's New in v1.4.0](#whats-new-in-v140)
- [Complete Feature List](#complete-feature-list)
  - [Pro Charting, Timeframes & Pine Script (v5 / v6)](#1-pro-charting-timeframes--pine-script-v5--v6)
  - [Multi-Chart Layouts & Workspace Customization](#2-multi-chart-layouts--workspace-customization)
  - [Free Candle & Bar Replay + Backtesting & Live Demo Simulator](#3-free-candle--bar-replay--backtesting--live-demo-simulator)
  - [Direct MetaTrader 5 (MT5) Multi-Terminal Trading & Managed Exits](#4-direct-metatrader-5-mt5-multi-terminal-trading--managed-exits)
  - [14-Column Real-Time Watchlist & Price Alerts](#5-14-column-real-time-watchlist--price-alerts)
  - [Market News & 7-Day Economic Calendar](#6-market-news--7-day-economic-calendar)
  - [Built-in AI Chart Copilot & Reusable Skills (`SKILL.md`)](#7-built-in-ai-chart-copilot--reusable-skills-skillmd)
  - [Rich Chart Notes & Floating Canvas Note Cards](#8-rich-chart-notes--floating-canvas-note-cards)
  - [Trade Journal, Analytics, What-If Simulator & MT5 Trade Replay](#9-trade-journal-analytics-what-if-simulator--mt5-trade-replay)
- [Installation Guide (Windows 10 / 11 64-bit)](#installation-guide-windows-10--11-64-bit)
  - [Option A: Download Prebuilt Release ZIP (Zero Manual Prerequisites)](#option-a-download-prebuilt-release-zip-zero-manual-prerequisites)
  - [Option B: Run from Source (For Developers)](#option-b-run-from-source-for-developers)
- [Connecting MetaTrader 5 (No Passwords or EAs Needed)](#connecting-metatrader-5-no-passwords-or-eas-needed)
- [Connecting an AI Provider & Importing `SKILL.md` Playbooks](#connecting-an-ai-provider--importing-skillmd-playbooks)
- [Configuration, Profile Isolation & `rawcharting.db`](#configuration-profile-isolation--rawchartingdb)
- [Automatic Updates & Publishing Releases](#automatic-updates--publishing-releases)
- [Troubleshooting](#troubleshooting)
- [Frequently Asked Questions (FAQ)](#frequently-asked-questions-faq)

---

## Why Choose RawCharting?

Most modern charting platforms gate essential workflows behind costly recurring tiers: limited indicators per chart, locked seconds or custom timeframes, restricted bar replay speed, capped saved layouts, or separate paid trading journals. **RawCharting** removes every paywall by running the charting engine, Python MT5 bridge, Pine Script runtime, and SQLite analytics database right on your own machine:

- **Zero Subscriptions or Paywalls** — Unlimited indicators, unlimited chart layouts, unlimited alerts, free bar/candle replay, and full journaling included out of the box.
- **Direct Broker Quotes & Execution** — Connects directly to any running MT5 terminal (Pepperstone, IC Markets, FTMO, XM, HFM, MetaQuotes Demo, and more) with real broker spreads, digits, contract sizes, tick values, swaps, and server clocks.
- **Local-First Privacy** — User data lives cleanly in `%LOCALAPPDATA%\RawCharting\profile\database\rawcharting.db` (SQLite WAL + FTS5 trigram search) with daily rolling backups and multi-profile browser storage isolation.

---

## What's New in v1.4.6

- **Non-Interrupting Trade Journal Editing During Auto-Sync**: Split MT5 sync spinner updates into a lightweight `sync_status` event, stopped the Custom Fields widget and journal book dropdown from rebuilding when unchanged, deferred Custom Fields re-renders while focused inside, protected focused editor fields from background reloads, and patched live MT5 broker updates in place (preserving title, notes, cursor, undo history, tags, and custom fields).
- **Incremental MT5 Journal Auto-Sync & Cashflow Merging**: Background autosync now fetches only `max(start_date_ms, min(now - 24h, last_synced_at) - 24h)` instead of re-reading the entire history every ~20 seconds — covering today + yesterday across all timezones, automatically widening across any offline gap, and keeping boundary swing trades via full-position lookups. Cashflows merge by `deal_ticket` (`merge_cashflows: true`) without dropping older deposits/withdrawals, incremental audit merges keep reconciliation accurate, and changing `start_date_ms` clears `last_synced_at` so the next sync scans the full new range. Full scans remain on first sync and manual **Sync MT5**.

## What's New in v1.4.5

- **Trade Journal Export Menu (CSV & Excel `.xlsx` with Images)**: Both the floating Journal panel and full Trade Journal page now offer an **Export ▾** menu to export as **CSV (`.csv`)** or **Excel (`.xlsx`)** with every PNG/JPEG/WebP screenshot embedded in dedicated `Screenshot N` columns (WebP converted to PNG automatically for broad compatibility), frozen styled header, auto-filter, numeric cells, and formula-safe text.
- **Big-Data Streaming & Performance Optimization**: Zero-dependency streaming `.xlsx` builder (`backend/journal_xlsx.py`) writes images directly with `ZIP_STORED` (up to `512 MB`), deduplicates repeated screenshots by SHA-256 and filename cache, skips gzip re-compression, enforces Excel limits (32,767-char cells, 16,384 cols, 1,048,576 rows, reserved sheet names, decompression-bomb guard), and streams back via `StreamingResponse`. On the frontend, single-pass HTML parsing (`extractNoteContent`), O(1) custom-field lookups, yielded chunked table building, bounded WebP concurrency (4), live button progress text, and a 60 KB `keepalive` guard keep large exports smooth.

## What's New in v1.4.4

- **Persistent Drawing Tool Defaults & Saved Styles**: Any custom values, colors, widths, text styling (excluding typed text), tool props, and saved style templates you apply to a drawing tool are now saved in your profile preferences (with `localStorage` fallback) and restored across reloads, deletions, indicator removals, and multi-chart linked panes until you click **Style → Reset to default** (or **⋮ → Reset settings**) for that tool.
- **Trade Journal Snapshot Capture & Resizable Cards**: Capture the current chart directly into Trade Journal notes across tabs (`BroadcastChannel`) and resize embedded snapshot cards with east/corner drag handles (double-click to reset size).

## What's New in v1.4.3

- **Trade Journal `Setup` Grouping**: Opt-in prebuilt system field (`+ Setup #`) that auto-numbers entries chronologically (`0, 1, 2, ...`), restricts shared setup numbers to the same pair and direction, cascades edits through later entries, and rolls grouped legs up into one single unit across analytics (lot-weighted pips, risk-weighted R-multiple, combined Net P&L/outcome/hold time, open-leg protection, and Breakdowns/Reviews/Compare/Playbooks/What-If).
- **Manual Breakeven Outcome Lock**: Manual `Win` / `Loss` / `BE` overrides on closed trades now persist via a `status_edited` lock so background MT5 auto-sync won't revert them, and all-`BE` Setups stay marked `breakeven`.
- **Replay Simulator Risk % & R:R Auto Lot Sizing**: Inline `Risk %` sizing bar in the Replay trade panel calculates exact lot sizes from balance, SL price, optional `1:RR` target, and optional commission toggle (`parseRrRatio` / `calculateRiskOrderPlan`).
- **Replay Accuracy & Tick Safety**: Uses full intrabar quote sequences whenever trades are active so fast playback never skips SL/TP hits, freezes paused candles before looking ahead across quiet hours, removes static fallback assumptions from dynamic USD conversion checks, and optimizes date-preload bar counting.

## What's New in v1.4.2

- **Lag-Free Replay Simulator Trading**: Batched intrabar quote processing (`processReplayQuotes`), suppressed intermediate UI rebuilds across multi-tick steps, in-place overlay pill and Open Positions card updates, and eliminated per-tick forced layout thrashing keep `100x` replay fast and responsive with active trades, SL/TP lines, and open ledger popovers.

## What's New in v1.4.1

- **Date & Time "Go To" Preload**: Enter any date and time directly in the Replay panel and click **Go To** to preload up to 3,000 prior candles across all starred toolbar timeframes and jump straight to that timestamp.
- **Real-Market Multi-Timeframe Replay Clock**: Keeps a dedicated replay clock so exact timestamp, live quote price, and half-formed higher-timeframe candles stay synchronized tick-by-tick when switching across timeframes (`5m` → `15m` → `30m` → `1h` → `4h` → `1D` → `5m`), backed by MT5 historical ticks with an explicit `Estimated ticks` badge when tick history is unavailable.
- **Frame-Paced Fast Replay (`50x` / `100x`)**: Frame-paced playback and compact higher-timeframe sub-bar summaries at `50x`–`100x` keep fast-forwarding smooth and responsive.

## What's New in v1.4.0

- **Unified `rawcharting.db` Storage & Multi-Profile Namespace Isolation** — Standardized the local SQLite database to `rawcharting.db` (`database/rawcharting.db`) and added automatic per-profile namespace scoping (`RAWCHARTING_DATA_DIR` / `window.rawChartingNamespace`) across browser storage keys so multiple RawCharting profiles never collide in localStorage, journal views, alerts, or simulator sessions.
- **MT5 Account-Switch & Server Clock Hardening** — Switching accounts within the same MT5 terminal now clears all symbol, rate, secondary-timeframe, SL/TP log, and poll caches cleanly; position timestamps and pending-order expirations automatically synchronize with broker `server_offset_ms`; cleared (`NULL`) broker stops now overwrite stale cached levels accurately.
- **Trading Validation & Managed Exit Precision** — Enforces broker `trade_stops_level` distance limits and Decimal-quantized trailing stops rounded cleanly to instrument tick sizes without floating-point drift.
- **Backtesting & Replay Simulator Accuracy** — Fixed DST rollover offset alignment across NY 17:00 boundaries, calc-mode classification for custom forex/stock broker specs, rewind boundaries before trade entry bars, spread/gap pending fills triggering SL cleanly, trailing baseline resets after position modification, and symbol-scoped chart bar/preset caching.
- **Trade Journal, Live Hub & Updater Reliability** — Hardened journal validation and HTTP conflict/missing-resource status reporting, cache atomic write ordering, WebSocket `LiveHub` wake retention, AI session skill persistence when skills are explicitly disabled, and safe updater extraction/redirect/shutdown lifecycle.

---

## Complete Feature List

### 1. Pro Charting, Timeframes & Pine Script (v5 / v6)

- **10 Chart Styles**: Candles, Hollow Candles, Bars, Line, Line with Markers, Step Line, Area, Baseline, Columns, and Heikin Ashi.
- **21 Native MT5 Timeframes**: `1m`, `2m`, `3m`, `4m`, `5m`, `6m`, `10m`, `12m`, `15m`, `20m`, `30m`, `1h`, `2h`, `3h`, `4h`, `6h`, `8h`, `12h`, `1D`, `1W`, and `1M`.
- **Seconds & Custom Timeframes**: Resample live/historical MT5 tick data into sub-minute Seconds charts (`1s`, `5s`, `10s`, `15s`, `30s`, etc.) or arbitrary custom intervals (`s`, `m`, `h`, `D`, `W`, `M`) with deep progressive history pagination.
- **Technical Indicators & Parallel Pine Script v5 / v6 Engine**:
  - Built-in catalog of Moving Averages, Bollinger / Keltner / Donchian Channels, Supertrend, RSI, Stochastic, MACD, Ichimoku Cloud, Volume Profile (VPVR), VWAP, ATR, Pivot Points, and symbol correlation.
  - Built-in **Pine Script v5 / v6** editor backed by `@luxalgo/vela-pinets` and `pinets` executing on parallel worker threads for smooth chart interaction.
- **Complete Drawing Toolkit**: Horizontal Lines, Vertical Lines, Horizontal Rays, Trendlines, Rays, Extended Lines, Cross Lines, Info Lines, Trend Angles, Supply/Demand Boxes, Fibonacci Retracements, Parallel Channels, Text, Callouts, Notes, Price Notes, Comments, Price Labels, Arrows, and Date & Price Ranges — with Quick Drawings toolbar, per-symbol persistence, and undo/redo (`Ctrl+Z` / `Ctrl+Y`).
- **Custom Timezones & Clock Sync**: Display charts in UTC, local timezone, custom UTC offsets, or broker server time.

### 2. Multi-Chart Layouts & Workspace Customization

- **Multi-Chart Grid**: Switch between single, two, three, and four-chart synchronized layouts from the grid menu beside Chart Settings.
- **Independent Pane Linking**: Link or unlink **Symbol**, **Timeframe**, **Crosshair**, and **Visible Date Range** across panes. Matching symbols can automatically mirror drawings from the primary chart while keeping all panes streaming live.
- **Drag-and-Drop Workspace Editor**: Click **Customize workspace** (top-right sliders or right-click any toolbar) or hold **Alt** to drag controls between top, bottom, left, and right bars, swap bar positions, hide/add tools, resize side rails, resize the expandable right panel, and reset to default layout without losing themes, drawings, custom timeframes, notes, or indicators.
- **Light & Dark Themes**: Crisp, high-contrast Light and Dark color modes.

### 3. Free Candle & Bar Replay + Backtesting & Live Demo Simulator

- **Interactive Bar & Candle Replay**: Pick any historical candle on the chart or use the **Date & Time Go To** selector (preloading up to 3,000 prior candles across starred timeframes), switch seamlessly across timeframes while viewing half-formed candles tick-by-tick, step forward/backward, or auto-play from `0.5x` to `100x` speed with frame-paced MT5 historical ticks (or estimated `1m` fallback).
- **Paper Trading & Strategy Backtesting**:
  - Place Market, Limit, Stop, and Stop-Limit simulated BUY/SELL orders inside **Replay** mode or **Live Demo** real-time paper-trading mode.
  - Simulates actual MT5 broker specifications: contract size, pip size, tick value, dynamic currency conversion to USD, spreads, swap rates (including triple-swap rollover days and DST schedules), margin requirements, and stop-out protection.
  - **Drag-and-Drop Entry, SL & TP on Canvas**: Grab horizontal Entry, Stop Loss, and Take Profit lines directly on the chart with live distance in **pips** and **USD**.
  - Built-in simulated **Trailing Stops** and multi-target **Partial Scale-Outs**.

### 4. Direct MetaTrader 5 (MT5) Multi-Terminal Trading & Managed Exits

- **Multi-Terminal Switcher**: Detects every running MT5 terminal automatically (`Pepperstone`, `IC Markets`, `FTMO`, `XM`, `HFM`, `MetaQuotes Demo`, etc.), displays active broker/login/account balance in the header, and lets you switch terminals or set a default terminal without storing broker passwords.
- **Pre-Trade Order Confirmation & Direct Execution**: Send real MT5 orders (Market, Limit, Stop, Stop-Limit) with optional local-time pending expiry (`GTC` when blank) after reviewing broker, login, symbol, volume, price, SL, and TP.
- **Live MT5 Trading Bar & Canvas Controls**: Drag active SL, TP, and pending order lines directly on the chart; click **SL/TP** for breakeven protection or **Partial** for instant `25%`, `50%`, `75%`, or custom lot closes rounded safely to broker volume steps.
- **Managed Exits**: Attach an in-memory trailing distance plus up to three scale-out target levels (`Lots @ Price`) validated against broker stop-level and tick-size rules (note: active plans run in the local MT5 bridge while open on the exact chart symbol/login; always maintain broker SL protection in MT5).
- **Deal History Browser**: View executed account deals (`Today`, `Yesterday`, `Last 3 days`, `Last 7 days`, or custom date ranges) in broker server time, paginated cleanly at 40 deals per screen.

### 5. 14-Column Real-Time Watchlist & Price Alerts

- **Watchlist Panel**: Drag-and-drop reordering, collapsible custom sections, multi-color symbol flags and custom labels, plus **14 live MT5 columns** (`Last`, `Bid`, `Ask`, `Spread`, `High`, `Low`, `Open`, `Prev Close`, `Change`, `Change %`, `Volume`, `Time`, `Swap Long`, `Swap Short`).
- **Live Price Alerts**: Set symbol alerts (`Crossing`, `Crossing Up`, `Crossing Down`, `Greater Than`, `Less Than`) with `Once` or `Repeat` frequency. Triggers work both on-chart and across non-active symbols evaluated against live broker quotes, with interactive chart markers and toast/sound alerts.

### 6. Market News & 7-Day Economic Calendar

- **Multi-Source Market News & Technical Analysis**: Streams articles and chart analysis from **Economies.com**, **FXStreet**, **ActionForex**, **FXEmpire**, and **MarketPulse**, plus any custom RSS/Atom feed or news URL you add — complete with full reader view and one-click **Ask AI About This**.
- **Economic Calendar**: 7-day release calendar powered by the [ShowMyTrades public calendar](https://showmytrades.com/docs/api/economic-calendar), cached for 15 minutes and displayed in local time with currency and impact filters.

### 7. Built-in AI Chart Copilot & Reusable Skills (`SKILL.md`)

- **Multi-Provider Architecture**: Connect **Google Gemini**, **OpenAI**, **Anthropic**, or any local/hosted **OpenAI-compatible** Chat Completions server (Ollama, LM Studio, vLLM, etc.). Per-provider API keys, models, tool toggles, and endpoints are remembered independently.
- **Autonomous Chart Control**: Grant **Allow chart tools** so the AI can switch symbols/timeframes, capture visual chart snapshots, add/update drawings at exact timestamps and prices, write and apply Pine Script v5/v6 indicators, drive bar replay, and manage watchlist sections.
- **Custom AI Skills (`SKILL.md`)**: Import or author Markdown playbooks with optional YAML front matter, toggle active skills in the panel, or mention `@skill-name` inline in any prompt.

### 8. Rich Chart Notes & Floating Canvas Note Cards

- **Rich Workspace Notes Panel**: Create, organize, format, and attach live chart snapshots to structured per-symbol or general trading notes indexed instantly via SQLite FTS5 trigram search.
- **Floating Chart Note Cards**: Pin interactive rich-text note cards directly onto candle coordinates `(timestamp, price)` on the canvas with drag repositioning and automatic persistence.

### 9. Trade Journal, Analytics, What-If Simulator & MT5 Trade Replay

Open the dedicated full-page **Trade Journal** (`journal.html`) directly from the right rail:

- **Journal Books & Terminal Locking**: Maintain separate journals synced permanently to a specific MT5 terminal and login (preventing accidental cross-account contamination), plus manual, demo, replay practice entries, and **English 14-column MT4 HTML statement imports**.
- **SQLite WAL + FTS5 Analytics & TWR**:
  - Instant dashboard totals persisted in `rawcharting.db` for Equity, Win Rate, Profit Factor, Expectancy, Streaks, Best/Worst trades, **Time-Weighted Return (TWR)** handling deposits/withdrawals cleanly, and Cash Flow tracking.
  - **Floating Equity Curve**: Records MT5 floating equity readings minute-by-minute (up to 10,000 readings per account) alongside unrealized estimates between syncs.
  - **Pip Normalization & Overrides**: Consistent pip units across forex, metals, indices, and crypto independent of broker decimals or lot sizes, with editable per-trade pip overrides and bulk recalculation.
- **Review, Playbooks, Goals & What-If Simulator**:
  - **Filters & Saved Views**: Filter by date range, symbol, direction, tags, or custom playbook fields and save named filter presets.
  - **Period Compare**: Compare two custom date windows side-by-side under the same non-date filters.
  - **Playbooks, Reviews & Goals**: Define strategy rules, Planned R vs. Realized R, mistake categorization, daily/weekly timezone reviews, profit targets, and daily loss breach monitoring.
  - **What-If Simulator**: Test "what if I stopped after X trades, capped daily losses, avoided specific weekdays/sessions, or filtered mistakes?" without modifying any saved trade.
- **Native MT5 Trade Replay & MAE/MFE Excursions**: Replay closed journal trades over native MT5 candles (`1m` to `1D`) with execution markers, accurate 1-minute MFE/MAE excursion stats, and exit efficiency scores.
- **Backups & Journal AI**: Export/restore self-contained per-journal JSON backups (entries, settings, equity readings, reviews, goals, playbooks, filters, cashflows) and chat with a **Journal AI** scoped strictly to the active journal book (isolated from chart tools and credentials).

---

## Installation Guide (Windows 10 / 11 64-bit)

### Requirements

- **Windows 10 or Windows 11 (64-bit)** with internet access during initial setup.
- **MetaTrader 5** installed and logged into any broker or demo account.
- **64-bit Python 3.10+** — *automatically downloaded and installed (`Python 3.13.3`) by `setup.bat` if missing.*
- **Node.js LTS** — *not needed for Release ZIPs; only required when running from raw Git source.*

---

### Option A: Download Prebuilt Release ZIP (Zero Manual Prerequisites)

1. Download **`RawCharting-v*-win64.zip`** from [GitHub Releases](https://github.com/iSteal-it/RawCharting/releases/latest) and extract the folder anywhere on your PC.
2. Double-click **`setup.bat`** once:
   - Automatically verifies 64-bit Windows and detects or installs 64-bit Python 3.13.3.
   - Creates `backend\.venv` and installs Python dependencies (`fastapi`, `uvicorn[standard]`, `MetaTrader5`, `psutil`, `numpy`, `google-genai`, `requests`).
   - Uses the prebuilt `frontend\dist` bundle (Node.js is not required).
   - Runs `backend\setup_storage.py` to initialize and verify your profile SQLite database (`rawcharting.db`) and dependency hashes.
3. Open **MetaTrader 5** and log into your broker or demo account.
4. Double-click **`Launch_Chart.bat`** to start the RawCharting backend/frontend and open the app in your default browser.
5. Double-click **`stopchart.bat`** (or press `ENTER` in the launcher terminal) whenever you want to stop RawCharting cleanly.

---

### Option B: Run from Source (For Developers)

1. Install **Node.js LTS** ([nodejs.org](https://nodejs.org/)).
2. Clone or download the repository.
3. Double-click **`setup.bat`** (or run `setup.bat --no-pause` from terminal):
   - Sets up `backend\.venv` and installs `backend\requirements.txt`.
   - Detects missing `frontend\dist`, runs `npm.cmd install` and `npm.cmd run build` inside `frontend/`.
   - Runs `backend\setup_storage.py` to initialize and verify `rawcharting.db`.
4. Double-click **`Launch_Chart.bat`** to run both the FastAPI backend (`127.0.0.1:8765`) and local frontend server (`127.0.0.1:5173`).

---

## Connecting MetaTrader 5 (No Passwords or EAs Needed)

RawCharting uses MetaQuotes' official local Python `MetaTrader5` IPC bridge:

- **No broker passwords** are ever entered or stored in RawCharting.
- **No MQL5 Expert Advisors (EAs)**, custom DLLs, or WebRequest whitelists needed.
- Keep **MetaTrader 5** running and logged in under the same Windows privilege level (do not run MT5 "As Administrator" unless RawCharting is launched identically).
- Running multiple MT5 terminals simultaneously? Click the top-right connection status pill to switch between active terminals or set a default startup terminal.

---

## Connecting an AI Provider & Importing `SKILL.md` Playbooks

1. Open **AI → Settings** in the right panel and select a provider (**Google**, **OpenAI**, **Anthropic**, or **OpenAI-compatible**).
   - For **OpenAI-compatible**, enter an HTTP `localhost` URL or HTTPS remote API base / Chat Completions endpoint.
2. Enter your model ID and API key (a local unauthenticated server can leave the key blank). Disable **Allow chart tools** if the selected model does not support function calling, and attach snapshots only on vision-capable models.
3. Click **Save connection** (changing provider, model, key, or tool access starts a clean session; each provider keeps its own settings).
4. To import custom strategies or workflows, open **AI → Skills → Import SKILL.md**, inspect the front matter & Markdown instructions, and click **Save & Enable Skill**. Invoke any skill via the toggle list or type `@skill-name` in chat.

> Messages include current chart context, enabled or mentioned skills, and any attached snapshots. Use trusted AI providers and `SKILL.md` playbooks only.

---

## Configuration, Profile Isolation & `rawcharting.db`

All personal data stays cleanly separated from application code inside your Windows profile folder:

- **Default Profile Location**: `%LOCALAPPDATA%\RawCharting\profile` (paste directly into File Explorer).
- **Custom Profile Path**: Set `RAWCHARTING_DATA_DIR` to any absolute directory outside the installation folder before running `setup.bat`, `Launch_Chart.bat`, and `stopchart.bat`. Each profile maintains its own files and unique browser storage namespace (`window.rawChartingNamespace`).
- **Database Engine**: Trade journal books, entries, settings, cash flows, equity readings, reviews, goals, saved price levels, notes, and floating canvas note cards are stored in **`database/rawcharting.db`** using SQLite WAL mode with FTS5 trigram search.
- **Daily Automatic Backups**: On startup with an existing database, RawCharting writes one daily SQLite backup to `database/backups/` and retains the latest **3** copies automatically. Back up your entire profile folder if you also want screenshots, `SKILL.md` files, and Pine indicators preserved.
- **Runtime Configuration (`config.json`)**: Copy `config.example.json` to `config.json` inside your profile (or root for legacy installs) to customize:

```json
{
  "mt5_terminal_path": "",
  "backend_host": "127.0.0.1",
  "backend_port": 8765,
  "frontend_port": 5173,
  "github_repo": "",
  "check_updates_on_launch": true
}
```

> **Security Note**: AI provider API keys are saved in plain text inside `ai_settings.json` in your Windows profile directory. Keep profile backups private and never commit `config.json` or `data/` files. Disposable PID files and staged updates remain in the installation's `data/` folder.

---

## Automatic Updates & Publishing Releases

- On launch, when `check_updates_on_launch` is `true`, RawCharting checks GitHub Releases once in the background against `github_repo` configured in `version.json`.
- If a newer release ZIP is available, it downloads and stages in `data/updates/` while turning the header update button green so you can inspect release notes and click **Restart & Update Now** (or apply automatically on next launch) without touching `%LOCALAPPDATA%\RawCharting\profile`.
- **Creating a Local/Maintainer Release Package**:
  1. Update `"version"` in `version.json`, `frontend/package.json`, and `frontend/package-lock.json`.
  2. Run **`build_release.bat`** (or `build_release.bat --no-pause`) to compile `frontend/dist/` and package `release/RawCharting-v<version>-win64.zip` cleanly excluding `data/`, `config.json`, `backend/.venv/`, and `frontend/node_modules/`.
  3. Attach the generated archive to a matching GitHub Release tag (e.g. `v1.4.6`).

---

## Troubleshooting

- **"No MetaTrader 5 terminal is running"**: Ensure MetaTrader 5 is open, logged into a trading/demo account, and not elevated "As Administrator" separately from RawCharting.
- **Ports `8765` or `5173` already in use**: Edit `backend_port` and `frontend_port` in `%LOCALAPPDATA%\RawCharting\profile\config.json` or stop the conflicting process / run `stopchart.bat`.
- **Managed Exits or Pending Orders didn't trigger**: Confirm algorithmic/automated trading is enabled inside MT5 (`Algo Trading` green), the chart is attached to the matching terminal/login, and stops/targets satisfy the broker's minimum `trade_stops_level`.
- **SQLite setup or FTS5 check error**: Re-run `setup.bat` or `backend\.venv\Scripts\python.exe backend\setup_storage.py` to inspect database schema version and integrity.

---

## Frequently Asked Questions (FAQ)

### Is RawCharting completely free?
Yes. RawCharting runs locally on Windows 10/11 with no subscriptions, tiers, or paywalls — unlocking multi-chart layouts, unlimited indicators, Pine Script v5/v6 scripts, Seconds timeframes, candle replay, price alerts, and the full SQLite trade journal completely free.

### Does RawCharting support candle replay and strategy backtesting?
Yes. Click any candle to jump back in history, replay ticks/bars from `0.5x` to `100x`, step bar-by-bar, place simulated orders with draggable chart SL/TP lines, and measure P&L in USD and pips using real MT5 broker specs.

### Can I trade directly on MetaTrader 5 from RawCharting?
Yes. Once linked to a running MT5 terminal, you can review and submit Market, Limit, Stop, and Stop-Limit orders directly from the trading bar, drag Entry/SL/TP lines visually on the canvas, close partial lots (`25%` / `50%` / `75%` / custom), set breakeven stops, and configure trailing/scale-out Managed Exits.

### Does RawCharting support Pine Script indicators?
Yes. You can write, save, and run custom **Pine Script v5 and v6** indicators on background Web Workers directly in RawCharting — or ask the built-in AI Copilot to generate and apply indicators for you.

### How does RawCharting store my drawings, notes, and journal safely across updates?
All user data lives outside the code directory in `%LOCALAPPDATA%\RawCharting\profile` (with trade records and notes stored in `database/rawcharting.db` plus automatic daily backups), so updates, source upgrades, and clean reinstalls leave your charts, custom indicators, `SKILL.md` playbooks, and trade history intact.
