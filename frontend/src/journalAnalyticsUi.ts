import { appendPagedRows } from './journalPager';
import {
  formatEntryDisplayTitle,
  formatHoldDuration,
  formatJournalClockTime,
  formatJournalDateTime,
  formatJournalPnl,
  toLocalDateKey,
  type JournalAccountCurvePoint,
  type JournalAnalytics,
  type JournalEquityPoint,
} from './journalStore';

import type {JournalStore} from './journalStore';
import {compact,equitySeries,plotIndices} from './journalEquity';
export type CurveMode = 'pnl' | 'balance' | 'twr' | 'floating';

const SVG_NS = 'http://www.w3.org/2000/svg';
const floatingViews = new WeakMap<HTMLElement, {scope:string; signature?:string; estimated?:boolean}>();

function roundTo2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

/** Build a compact KPI stat card shared by the full-screen analytics page and floating panel. */
export function buildAnalyticsStatCard(
  id: string,
  label: string,
  value: string,
  sub = '',
  tone: 'pos' | 'neg' | '' = '',
): HTMLElement {
  const card = document.createElement('div');
  card.className = 'jp-stat-card';
  card.dataset.stat = id;
  const lbl = document.createElement('div');
  lbl.className = 'jp-stat-label';
  lbl.textContent = label;
  const val = document.createElement('div');
  val.className = `jp-stat-value${tone ? ` ${tone}` : ''}`;
  val.textContent = value;
  card.append(lbl, val);
  if (sub) {
    const s = document.createElement('div');
    s.className = 'jp-stat-sub';
    s.textContent = sub;
    card.appendChild(s);
  }
  return card;
}

/** Render the composite Trader Performance Score ring and 4 metric bars. */
export function renderPerformanceScoreCard(opts: {
  container: HTMLElement;
  analytics: JournalAnalytics;
}): void {
  const { container, analytics } = opts;
  container.innerHTML = '';

  const hdr = document.createElement('div');
  hdr.className = 'jp-card-hdr';
  const titleBox = document.createElement('div');
  const h = document.createElement('h2');
  h.className = 'jp-card-title';
  h.textContent = 'Trader Performance Score';
  const sub = document.createElement('p');
  sub.className = 'jp-card-sub';
  sub.textContent = 'Composite of Win Rate, Profit Factor, Payoff & Consistency';
  titleBox.append(h, sub);
  hdr.appendChild(titleBox);
  container.appendChild(hdr);

  const sc = analytics.performanceScore;
  if (!sc) {
    const empty = document.createElement('div');
    empty.className = 'jp-chart-empty small';
    empty.textContent = 'Log closed trades to compute score.';
    container.appendChild(empty);
    return;
  }

  const body = document.createElement('div');
  body.className = 'jp-score-body';

  const ringWrap = document.createElement('div');
  ringWrap.className = 'jp-score-ring-wrap';
  const gradeColor = sc.overall >= 70 ? '#10b981' : sc.overall >= 45 ? '#f59e0b' : '#f43f5e';
  const pct = Math.max(0, Math.min(100, sc.overall));
  ringWrap.innerHTML = `
    <svg class="jp-score-svg" viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="42" class="jp-score-track"></circle>
      <circle cx="50" cy="50" r="42" class="jp-score-arc" style="stroke:${gradeColor};stroke-dasharray:${(pct * 2.639).toFixed(1)} 264"></circle>
    </svg>
    <div class="jp-score-center">
      <strong>${sc.overall}</strong>
      <span>/ 100</span>
    </div>
  `;

  const bars = document.createElement('div');
  bars.className = 'jp-score-bars';
  const comps: Array<[string, number]> = [
    ['Win Rate', sc.winRateScore],
    ['Profit Factor', sc.profitFactorScore],
    ['Payoff Ratio', sc.payoffScore],
    ['Consistency', sc.consistencyScore],
  ];
  for (const [label, val] of comps) {
    const row = document.createElement('div');
    row.className = 'jp-score-bar-row';
    const top = document.createElement('div');
    top.className = 'jp-score-bar-top';
    const lEl = document.createElement('span');
    lEl.textContent = label;
    const vEl = document.createElement('strong');
    vEl.textContent = `${val.toFixed(1)} / 25`;
    top.append(lEl, vEl);
    const track = document.createElement('div');
    track.className = 'jp-score-bar-track';
    const fill = document.createElement('div');
    fill.className = 'jp-score-bar-fill';
    fill.style.width = `${Math.min(100, (val / 25) * 100).toFixed(0)}%`;
    fill.style.background = gradeColor;
    track.appendChild(fill);
    row.append(top, track);
    bars.appendChild(row);
  }

  body.append(ringWrap, bars);
  container.appendChild(body);
}

interface CurvePlotPoint<T> {
  val: number;
  meta: T | null;
}

function drawSvgAreaCurve<T>(opts: {
  chartEl: HTMLElement;
  series: Array<CurvePlotPoint<T>>;
  fraction?: (idx:number)=>number;
  baselineVal: number;
  minZeroSpan: number;
  strokeColor: string;
  fillColor: string;
  formatLabel: (val: number) => string;
  renderDots: (ctx: {
    svg: SVGSVGElement;
    tooltip: HTMLDivElement;
    toX: (idx: number) => number;
    toY: (val: number) => number;
  }) => void;
}): void {
  const { chartEl, series, baselineVal, minZeroSpan, strokeColor, fillColor, formatLabel, renderDots } = opts;
  const svgW = 680;
  const svgH = 230;
  const padL = 66;
  const padR = 16;
  const padT = 18;
  const padB = 24;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  let minY = baselineVal;
  let maxY = baselineVal;
  for (const s of series) {
    if (s.val < minY) minY = s.val;
    if (s.val > maxY) maxY = s.val;
  }
  if (Math.abs(maxY - minY) < 1e-6) {
    maxY += minZeroSpan;
    minY -= minZeroSpan;
  } else {
    const margin = (maxY - minY) * 0.14;
    maxY += margin;
    minY -= margin;
  }

  const toX = (idx: number) =>
    padL + (series.length <= 1 ? plotW / 2 : (opts.fraction?.(idx) ?? idx / (series.length - 1)) * plotW);
  const toY = (val: number) => padT + ((maxY - val) / (maxY - minY)) * plotH;
  const baseRefY = Math.min(padT + plotH, Math.max(padT, toY(baselineVal)));

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${svgW} ${svgH}`);
  svg.setAttribute('class', 'jp-equity-svg');

  for (const val of [maxY, baselineVal, minY]) {
    const y = toY(val);
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', String(padL));
    line.setAttribute('x2', String(svgW - padR));
    line.setAttribute('y1', y.toFixed(1));
    line.setAttribute('y2', y.toFixed(1));
    line.setAttribute('class', val === baselineVal ? 'jp-svg-zero' : 'jp-svg-grid');
    svg.appendChild(line);

    const lbl = document.createElementNS(SVG_NS, 'text');
    lbl.setAttribute('x', String(padL - 8));
    lbl.setAttribute('y', (y + 3.5).toFixed(1));
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('class', 'jp-svg-label');
    lbl.textContent = formatLabel(val);
    svg.appendChild(lbl);
  }

  const lineCoords = plotIndices(series.length, plotW, i => series[i].val).map(i => `${toX(i).toFixed(1)},${toY(series[i].val).toFixed(1)}`);
  const areaPath = document.createElementNS(SVG_NS, 'path');
  areaPath.setAttribute(
    'd',
    `M ${toX(0).toFixed(1)},${baseRefY.toFixed(1)} L ${lineCoords.join(' L ')} L ${toX(series.length - 1).toFixed(1)},${baseRefY.toFixed(1)} Z`,
  );
  areaPath.setAttribute('fill', fillColor);
  svg.appendChild(areaPath);

  const linePath = document.createElementNS(SVG_NS, 'path');
  linePath.setAttribute('d', `M ${lineCoords.join(' L ')}`);
  linePath.setAttribute('fill', 'none');
  linePath.setAttribute('stroke', strokeColor);
  linePath.setAttribute('stroke-width', '2.4');
  linePath.setAttribute('stroke-linejoin', 'round');
  linePath.setAttribute('stroke-linecap', 'round');
  svg.appendChild(linePath);

  const tooltip = document.createElement('div');
  tooltip.className = 'jp-equity-tooltip hidden';
  chartEl.appendChild(svg);
  chartEl.appendChild(tooltip);

  renderDots({ svg, tooltip, toX, toY });
}

function curveMarkers(svg:SVGSVGElement, tooltip:HTMLElement, count:number,
    toX:(i:number)=>number, make:(i:number)=>SVGCircleElement|undefined) {
  if(count<=400){
    for(let i=1;i<count;i++){
      const dot=make(i);
      if(dot)svg.appendChild(dot);
    }
    return;
  }
  const first=toX(0),span=toX(count-1)-first;
  let current=-1, marker:SVGCircleElement|undefined;
  const clear=()=>{
    current=-1;
    marker?.remove();
    marker=undefined;
    tooltip.classList.add('hidden');
  };
  function locate(event:MouseEvent){
    const matrix=svg.getScreenCTM();
    if(!matrix)return;
    const x=(event.clientX-matrix.e)/matrix.a;
    const i=Math.round((x-first)*(count-1)/span);
    if(i===current)return;
    clear();
    if(i<1||i>=count)return;
    marker=make(i);
    if(!marker)return;
    current=i;
    marker.style.pointerEvents='none';
    svg.appendChild(marker);
    marker.dispatchEvent(new MouseEvent('mouseenter'));
  }
  svg.onpointermove=locate;
  svg.onpointerleave=clear;
  svg.onclick=event=>{
    locate(event);
    marker?.dispatchEvent(new MouseEvent('click'));
  };
}

/** Render interactive Equity ($), Account Balance ($), or Time-Weighted Return (%) chart. */
export function renderEquityCurveChart(opts: {
  store: JournalStore;
  chartEl: HTMLElement;
  titleEl?: HTMLElement | null;
  subEl?: HTMLElement | null;
  totalEl?: HTMLElement | null;
  modesEl?: HTMLElement | null;
  analytics: JournalAnalytics;
  currency: string;
  curveMode: CurveMode;
  tradeFilterActive?: boolean;
  timeZone?: string;
  onSelectEntry?: (entryId: string) => void;
}): void {
  const {
    chartEl,
    titleEl,
    subEl,
    totalEl,
    modesEl,
    analytics,
    currency,
    curveMode: selectedMode,
    timeZone,
    onSelectEntry,
  } = opts;
  const curveMode = opts.tradeFilterActive ? 'pnl' : selectedMode;
  if (modesEl) {
    for (const btn of modesEl.querySelectorAll<HTMLButtonElement>('[data-curve-mode]')) {
      btn.disabled = !!opts.tradeFilterActive && btn.dataset.curveMode !== 'pnl';
      btn.classList.toggle('active', btn.dataset.curveMode === curveMode);
    }
  }

  if (curveMode === 'floating') {
    const id=opts.store.getActiveJournalId();
    const settings=opts.store.getSettings(), lock=settings.mt5_binding;
    const cfg=settings.accounts[lock?.account_key||''];
    const scope=JSON.stringify([id,lock,cfg?.start_date_ms,cfg?.start_entry_id,cfg?.start_entry_time_ms,
      cfg?.end_mode,cfg?.end_date_ms,currency,timeZone]);
    const old=floatingViews.get(chartEl);
    const view={scope,signature:old?.scope===scope?old.signature:undefined,estimated:old?.scope===scope && old.estimated};
    floatingViews.set(chartEl,view);
    const current=()=>floatingViews.get(chartEl)===view && opts.store.getActiveJournalId()===id;
    const empty=(message:string)=>{
      const label=document.createElement('div');
      label.className='jp-chart-empty';
      label.textContent=message;
      chartEl.replaceChildren(label);
    };
    if(old?.scope!==scope){
      if(titleEl)titleEl.textContent='Floating equity';
      if(totalEl){totalEl.textContent='';totalEl.classList.remove('pos','neg');}
      if(subEl)subEl.textContent='';
      empty('Reading historical prices…');
    }
    const money=(v:number)=>formatJournalPnl(v,false,currency).replace(/^\+/,'');
    void equitySeries(opts.store,analytics).then(({points,info})=>{
      if(!current())return;
      const estimated=points.some(p=>p.kind==='Estimate');
      if(view.estimated && !estimated){
        if(subEl)subEl.textContent='Showing last successful estimate · '+info;
        return;
      }
      if(subEl)subEl.textContent=(points.length?'Green = MT5 · Purple = reconstructed · ':'')+info;
      if(!points.length){
        if(!view.signature)empty('No equity samples in range. Sync MT5 to record equity.');
        return;
      }
      const data=compact(points),first=data[0],last=data[data.length-1];
      const signature=JSON.stringify(data);
      if(view.signature===signature)return;
      const stage=document.createElement('div');
      drawSvgAreaCurve({
        chartEl:stage,series:data.map(meta=>({val:meta.val,meta})),baselineVal:first.val,minZeroSpan:1,
        fraction:i=>(data[i].time-first.time)/(last.time-first.time),
        strokeColor:'#8055e8',fillColor:'rgba(128,85,232,.12)',formatLabel:money,
        renderDots:({svg,tooltip,toX,toY})=>{
          data.forEach((p,i)=>{
            const dot=document.createElementNS(SVG_NS,'circle');
            dot.setAttribute('cx',String(toX(i)));dot.setAttribute('cy',String(toY(p.val)));
            dot.setAttribute('r',p.kind==='MT5'?'4':data.length>80?'1.7':'3');
            dot.setAttribute('fill',p.kind==='MT5'?'#0ca678':'#8055e8');
            dot.onpointerenter=()=>{
              tooltip.textContent=p.kind+' · '+money(p.val)+' · '+formatJournalDateTime(p.time,timeZone);
              tooltip.classList.remove('hidden');
            };
            dot.onpointerleave=()=>tooltip.classList.add('hidden');
            svg.append(dot);
          });
        },
      });
      chartEl.replaceChildren(...Array.from(stage.childNodes));
      view.signature=signature;
      view.estimated=estimated;
      if(totalEl)totalEl.textContent=(last.kind==='MT5'?'':'≈ ')+money(last.val);
      if(titleEl)titleEl.textContent=estimated?'Floating equity · estimated':'Floating equity · recorded';
    }).catch(err=>{
      if(!current())return;
      if(view.signature){if(subEl)subEl.textContent='Showing previous readings · '+String(err);}
      else empty(String(err));
    });
    return;
  }

  floatingViews.delete(chartEl);
  chartEl.replaceChildren();
  if (curveMode === 'balance') {
    const acPts = analytics.accountCurve;
    const hasBal = analytics.startingBalance !== null;
    const startVal = analytics.startingBalance ?? 0;
    const endVal = analytics.endingBalance ?? roundTo2(analytics.netPnl + analytics.netCashflow);
    if (titleEl) {
      titleEl.textContent = hasBal
        ? 'Account Balance Curve (Trades + Cashflows)'
        : 'Net Equity Growth (Trades + Cashflows)';
    }
    if (totalEl) {
      totalEl.textContent = hasBal
        ? formatJournalPnl(endVal, false, currency).replace(/^\+/, '')
        : formatJournalPnl(endVal, false, currency);
      totalEl.classList.toggle('pos', endVal >= startVal);
      totalEl.classList.toggle('neg', endVal < startVal);
    }
    if (subEl) {
      subEl.textContent =
        acPts.length === 0
          ? 'No trades or deposits/withdrawals in range'
          : `${hasBal ? `Start ${formatJournalPnl(startVal, false, currency).replace(/^\+/, '')} → ` : ''}Trades ${formatJournalPnl(analytics.netPnl, true, currency)} · Net Cashflow ${formatJournalPnl(analytics.netCashflow, true, currency)}`;
    }
    if (acPts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'jp-chart-empty';
      empty.textContent = 'No trades or balance events yet.';
      chartEl.appendChild(empty);
      return;
    }

    const series: Array<CurvePlotPoint<JournalAccountCurvePoint>> = [
      { val: startVal, meta: null },
      ...acPts.map((pt) => ({ val: pt.runningBalance, meta: pt })),
    ];
    drawSvgAreaCurve({
      chartEl,
      series,
      baselineVal: startVal,
      minZeroSpan: 50,
      strokeColor: endVal >= startVal ? '#3b82f6' : '#f43f5e',
      fillColor: endVal >= startVal ? 'rgba(59, 130, 246, 0.15)' : 'rgba(244, 63, 94, 0.15)',
      formatLabel: (val) =>
        hasBal
          ? formatJournalPnl(val, true, currency).replace(/^\+/, '')
          : formatJournalPnl(val, true, currency),
      renderDots: ({ svg, tooltip, toX, toY }) => {
        curveMarkers(svg,tooltip,series.length,toX,i=>{
          const pt = series[i].meta;
          if (!pt) return;
          const dot = document.createElementNS(SVG_NS, 'circle');
          dot.setAttribute('cx', toX(i).toFixed(1));
          dot.setAttribute('cy', toY(pt.runningBalance).toFixed(1));
          if (pt.kind === 'balance') {
            dot.setAttribute('r', '5.5');
            dot.setAttribute('fill', pt.amount >= 0 ? '#0ea5e9' : '#f59e0b');
            dot.setAttribute('stroke', '#ffffff');
            dot.setAttribute('stroke-width', '1.5');
          } else {
            dot.setAttribute('r', series.length > 40 ? '2.8' : '4');
            dot.setAttribute('fill', pt.amount >= 0 ? '#10b981' : '#f43f5e');
          }
          dot.setAttribute('class', 'jp-svg-dot');
          dot.addEventListener('mouseenter', () => {
            const balTxt = hasBal
              ? formatJournalPnl(pt.runningBalance, false, currency).replace(/^\+/, '')
              : formatJournalPnl(pt.runningBalance, false, currency);
            const prefix = pt.kind === 'balance' ? `[${pt.label}]` : `#${i} ${pt.label}`;
            tooltip.textContent = `${prefix} · ${formatJournalPnl(pt.amount, false, currency)} · Bal: ${balTxt}${pt.detail && pt.kind === 'balance' ? ` (${pt.detail})` : ''} · ${formatJournalDateTime(pt.timeMs, timeZone)}`;
            tooltip.classList.remove('hidden');
          });
          dot.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
          if (pt.kind === 'trade' && onSelectEntry) {
            dot.addEventListener('click', () => onSelectEntry(pt.id));
          }
          return dot;
        });
      },
    });
    return;
  }

  if (curveMode === 'twr') {
    const tradePts = analytics.accountCurve.filter((p) => p.kind === 'trade');
    const retPct = analytics.returnPct;
    if (titleEl) titleEl.textContent = 'Time-Weighted Return (TWR %) Curve';
    if (totalEl) {
      totalEl.textContent = retPct !== null ? `${retPct > 0 ? '+' : ''}${retPct.toFixed(2)}%` : '—';
      totalEl.classList.toggle('pos', (retPct ?? 0) > 0);
      totalEl.classList.toggle('neg', (retPct ?? 0) < 0);
    }
    if (subEl) {
      subEl.textContent =
        retPct === null
          ? 'Calculated from closed trades and balance history'
          : `${tradePts.length} closed trades · Adjusted for deposits & withdrawals · TWR Max DD ${analytics.maxDrawdownPct !== null ? `-${analytics.maxDrawdownPct.toFixed(2)}%` : '0.00%'}`;
    }
    if (tradePts.length === 0 || retPct === null) {
      const empty = document.createElement('div');
      empty.className = 'jp-chart-empty';
      empty.textContent =
        tradePts.length === 0
          ? 'No closed trades with outcomes yet.'
          : analytics.startingBalance === null
            ? 'Balance history is missing. Sync the linked MT5 account.'
            : analytics.startingBalance < 0
              ? 'The opening balance is negative. Check the start entry and transfer history.'
              : 'A trade has no positive balance before it. Check the start entry and funding transfers.';
      chartEl.appendChild(empty);
      return;
    }

    const series: Array<CurvePlotPoint<JournalAccountCurvePoint>> = [
      { val: 0, meta: null },
      ...tradePts.map((pt) => ({ val: pt.twrPct, meta: pt })),
    ];
    drawSvgAreaCurve({
      chartEl,
      series,
      baselineVal: 0,
      minZeroSpan: 5,
      strokeColor: retPct >= 0 ? '#10b981' : '#f43f5e',
      fillColor: retPct >= 0 ? 'rgba(16, 185, 129, 0.16)' : 'rgba(244, 63, 94, 0.16)',
      formatLabel: (val) => `${val > 0 ? '+' : ''}${val.toFixed(1)}%`,
      renderDots: ({ svg, tooltip, toX, toY }) => {
        curveMarkers(svg,tooltip,series.length,toX,i=>{
          const pt = series[i].meta;
          if (!pt) return;
          const dot = document.createElementNS(SVG_NS, 'circle');
          dot.setAttribute('cx', toX(i).toFixed(1));
          dot.setAttribute('cy', toY(pt.twrPct).toFixed(1));
          dot.setAttribute('r', series.length > 40 ? '3' : '4.5');
          dot.setAttribute('fill', pt.amount >= 0 ? '#10b981' : '#f43f5e');
          dot.setAttribute('class', 'jp-svg-dot');
          dot.addEventListener('mouseenter', () => {
            tooltip.textContent = `#${i} ${pt.label} · ${formatJournalPnl(pt.amount, false, currency)} · TWR: ${pt.twrPct > 0 ? '+' : ''}${pt.twrPct.toFixed(2)}% · ${formatJournalDateTime(pt.timeMs, timeZone)}`;
            tooltip.classList.remove('hidden');
          });
          dot.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
          if (onSelectEntry) {
            dot.addEventListener('click', () => onSelectEntry(pt.id));
          }
          return dot;
        });
      },
    });
    return;
  }

  const pts = analytics.equityCurve;
  if (titleEl) titleEl.textContent = 'Cumulative Net P&L & Drawdown Curve';
  if (totalEl) {
    totalEl.textContent = formatJournalPnl(analytics.netPnl, false, currency);
    totalEl.classList.toggle('pos', analytics.netPnl > 0);
    totalEl.classList.toggle('neg', analytics.netPnl < 0);
  }
  if (subEl) {
    subEl.textContent =
      pts.length === 0
        ? 'Log closed trades to plot your equity curve'
        : `${pts.length} closed trades · Trading Max DD ${formatJournalPnl(-analytics.maxDrawdown, false, currency)}${analytics.maxDrawdownPct !== null ? ` (-${analytics.maxDrawdownPct.toFixed(2)}% TWR)` : ''}`;
  }
  if (pts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'jp-chart-empty';
    empty.textContent = 'No closed trades with outcomes yet.';
    chartEl.appendChild(empty);
    return;
  }

  const series: Array<CurvePlotPoint<JournalEquityPoint>> = [
    { val: 0, meta: null },
    ...pts.map((p) => ({ val: p.cumPnl, meta: p })),
  ];
  drawSvgAreaCurve({
    chartEl,
    series,
    baselineVal: 0,
    minZeroSpan: 50,
    strokeColor: analytics.netPnl >= 0 ? '#10b981' : '#f43f5e',
    fillColor: analytics.netPnl >= 0 ? 'rgba(16, 185, 129, 0.16)' : 'rgba(244, 63, 94, 0.16)',
    formatLabel: (val) => formatJournalPnl(val, true, currency),
    renderDots: ({ svg, tooltip, toX, toY }) => {
      curveMarkers(svg,tooltip,series.length,toX,i=>{
        const pt = series[i].meta;
        if (!pt) return;
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', toX(i).toFixed(1));
        dot.setAttribute('cy', toY(series[i].val).toFixed(1));
        dot.setAttribute('r', series.length > 40 ? '3' : '4.5');
        dot.setAttribute('fill', pt.pnl >= 0 ? '#10b981' : '#f43f5e');
        dot.setAttribute('class', 'jp-svg-dot');
        dot.addEventListener('mouseenter', () => {
          tooltip.textContent = `#${i} ${pt.symbol} · ${formatJournalPnl(pt.pnl, false, currency)} (Cum: ${formatJournalPnl(pt.cumPnl, false, currency)}${pt.drawdown > 0 ? ` · DD -${formatJournalPnl(pt.drawdown, false, currency).replace('-', '')}` : ''}) · ${formatJournalDateTime(pt.tradedAt, timeZone)}`;
          tooltip.classList.remove('hidden');
        });
        dot.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
        if (onSelectEntry) {
          dot.addEventListener('click', () => onSelectEntry(pt.id));
        }
        return dot;
      });
    },
  });
}

/** Render green/red daily realized net P&L bar chart. */
export function renderDailyPnlChart(opts: {
  chartEl: HTMLElement;
  subEl?: HTMLElement | null;
  analytics: JournalAnalytics;
  currency: string;
  maxBars?: number;
}): void {
  const { chartEl, subEl, analytics, currency, maxBars = 45 } = opts;
  const days = analytics.dailyBars.filter((d) => d.count > 0).slice(-maxBars);
  if (subEl) {
    subEl.textContent =
      analytics.tradingDays > 0
        ? `${analytics.greenDays} green / ${analytics.redDays} red days · Best ${analytics.bestDay ? formatJournalPnl(analytics.bestDay.pnl, false, currency) : '—'}`
        : 'Daily realized net P&L bars (excludes deposits/withdrawals)';
  }

  chartEl.innerHTML = '';
  if (days.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'jp-chart-empty';
    empty.textContent = 'No trading days logged yet.';
    chartEl.appendChild(empty);
    return;
  }

  const svgW = 560;
  const svgH = 230;
  const padL = 56;
  const padR = 12;
  const padT = 18;
  const padB = 24;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  let minY = 0;
  let maxY = 0;
  for (const d of days) {
    if (d.pnl < minY) minY = d.pnl;
    if (d.pnl > maxY) maxY = d.pnl;
  }
  if (Math.abs(maxY - minY) < 1e-6) {
    maxY += 50;
    minY -= 50;
  } else {
    const margin = (maxY - minY) * 0.12;
    maxY += margin;
    minY -= margin;
  }

  const toY = (val: number) => padT + ((maxY - val) / (maxY - minY)) * plotH;
  const zeroY = toY(0);

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${svgW} ${svgH}`);
  svg.setAttribute('class', 'jp-equity-svg');

  for (const val of [maxY, 0, minY]) {
    const y = toY(val);
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', String(padL));
    line.setAttribute('x2', String(svgW - padR));
    line.setAttribute('y1', y.toFixed(1));
    line.setAttribute('y2', y.toFixed(1));
    line.setAttribute('class', val === 0 ? 'jp-svg-zero' : 'jp-svg-grid');
    svg.appendChild(line);

    const lbl = document.createElementNS(SVG_NS, 'text');
    lbl.setAttribute('x', String(padL - 8));
    lbl.setAttribute('y', (y + 3.5).toFixed(1));
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('class', 'jp-svg-label');
    lbl.textContent = formatJournalPnl(val, true, currency);
    svg.appendChild(lbl);
  }

  const tooltip = document.createElement('div');
  tooltip.className = 'jp-equity-tooltip hidden';
  chartEl.appendChild(svg);
  chartEl.appendChild(tooltip);

  const slotW = plotW / days.length;
  const barW = Math.max(4, Math.min(26, slotW * 0.68));
  days.forEach((d, idx) => {
    const x = padL + idx * slotW + (slotW - barW) / 2;
    const yVal = toY(d.pnl);
    const y = Math.min(yVal, zeroY);
    const h = Math.max(2, Math.abs(yVal - zeroY));
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', x.toFixed(1));
    rect.setAttribute('y', y.toFixed(1));
    rect.setAttribute('width', barW.toFixed(1));
    rect.setAttribute('height', h.toFixed(1));
    rect.setAttribute('rx', '2');
    rect.setAttribute('fill', d.pnl >= 0 ? '#10b981' : '#f43f5e');
    rect.style.cursor = 'pointer';
    rect.addEventListener('mouseenter', () => {
      const cashNote =
        d.balanceOpsCount > 0 ? ` · Cashflow ${formatJournalPnl(d.netCashflow, true, currency)}` : '';
      tooltip.textContent = `${d.dateKey} · ${formatJournalPnl(d.pnl, false, currency)} · ${d.count} trade${d.count === 1 ? '' : 's'} (${d.wins}W/${d.losses}L)${cashNote}`;
      tooltip.classList.remove('hidden');
    });
    rect.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
    svg.appendChild(rect);
  });
}

/** Render interactive 8-column trading calendar (Sun..Sat + Weekly totals) and selected-day breakdown. */
export function renderTradingCalendar(opts: {
  gridEl: HTMLElement;
  monthLabelEl: HTMLElement;
  summaryEl?: HTMLElement | null;
  detailEl: HTMLElement;
  analytics: JournalAnalytics;
  currency: string;
  year: number;
  month: number;
  selectedDateKey: string | null;
  timeZone?: string;
  onSelectDate: (nextDateKey: string | null) => void;
  onSelectEntry?: (entryId: string) => void;
}): void {
  const {
    gridEl,
    monthLabelEl,
    summaryEl,
    detailEl,
    analytics,
    currency,
    year,
    month,
    selectedDateKey,
    timeZone,
    onSelectDate,
    onSelectEntry,
  } = opts;

  const firstOfMonth = new Date(year, month, 1);
  monthLabelEl.textContent = firstOfMonth.toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });

  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
  let monthPnl = 0;
  let monthTrades = 0;
  let monthCashflow = 0;
  let monthCashOps = 0;
  for (const [key, bucket] of analytics.dailyMap.entries()) {
    if (key.startsWith(monthPrefix)) {
      monthPnl += bucket.pnl;
      monthTrades += bucket.count;
      monthCashflow += bucket.netCashflow;
      monthCashOps += bucket.balanceOpsCount;
    }
  }
  if (summaryEl) {
    summaryEl.textContent =
      monthTrades > 0
        ? `${monthTrades} trade${monthTrades === 1 ? '' : 's'} · Month P&L ${formatJournalPnl(monthPnl, false, currency)}${monthCashOps > 0 ? ` · Cashflow ${formatJournalPnl(monthCashflow, true, currency)}` : ''}`
        : monthCashOps > 0
          ? `0 trades · Month Cashflow ${formatJournalPnl(monthCashflow, true, currency)}`
          : 'No closed trades logged this month';
  }

  gridEl.innerHTML = '';
  const daysHeader = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Week'];
  for (const dh of daysHeader) {
    const h = document.createElement('div');
    h.className = `jp-cal-dow${dh === 'Week' ? ' is-week-hdr' : ''}`;
    h.textContent = dh;
    gridEl.appendChild(h);
  }

  const startDow = firstOfMonth.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayKey = toLocalDateKey(Date.now(), timeZone);
  const totalCells = Math.ceil((startDow + daysInMonth) / 7) * 7;

  let weekPnl = 0;
  let weekTrades = 0;
  let weekIndex = 0;

  for (let idx = 0; idx < totalCells; idx += 1) {
    const dayNum = idx - startDow + 1;
    if (dayNum < 1 || dayNum > daysInMonth) {
      const pad = document.createElement('div');
      pad.className = 'jp-cal-cell empty';
      gridEl.appendChild(pad);
    } else {
      const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
      const bucket = analytics.dailyMap.get(key);
      if (bucket) {
        weekPnl += bucket.pnl;
        weekTrades += bucket.count;
      }
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'jp-cal-cell';
      if (key === todayKey) cell.classList.add('is-today');
      if (key === selectedDateKey) cell.classList.add('is-selected');
      if (bucket && bucket.count > 0) {
        cell.classList.add(bucket.pnl > 0 ? 'is-pos' : bucket.pnl < 0 ? 'is-neg' : 'is-flat');
      } else if (bucket && bucket.balanceOpsCount > 0) {
        cell.classList.add('is-cashflow-day');
      }

      const numEl = document.createElement('span');
      numEl.className = 'jp-cal-day-num';
      numEl.textContent = String(dayNum);
      cell.appendChild(numEl);

      if (bucket && bucket.count > 0) {
        const pnlEl = document.createElement('span');
        pnlEl.className = 'jp-cal-day-pnl';
        pnlEl.textContent = formatJournalPnl(bucket.pnl, true, currency);
        const cntEl = document.createElement('span');
        cntEl.className = 'jp-cal-day-cnt';
        cntEl.textContent = `${bucket.count}t · ${bucket.wins}W`;
        cell.append(pnlEl, cntEl);
      }
      if (bucket && bucket.balanceOpsCount > 0) {
        const cfEl = document.createElement('span');
        cfEl.className = `jp-cal-day-cashflow ${bucket.netCashflow >= 0 ? 'pos' : 'neg'}`;
        cfEl.textContent = `${bucket.netCashflow >= 0 ? '↗' : '↙'} ${formatJournalPnl(bucket.netCashflow, true, currency)}`;
        cfEl.title = `${bucket.balanceOpsCount} deposit/transfer/withdrawal(s)`;
        cell.appendChild(cfEl);
      }

      cell.addEventListener('click', () => {
        onSelectDate(selectedDateKey === key ? null : key);
      });
      gridEl.appendChild(cell);
    }

    if ((idx + 1) % 7 === 0) {
      weekIndex += 1;
      const wkCell = document.createElement('div');
      wkCell.className = `jp-cal-cell jp-cal-week-cell${weekTrades > 0 ? (weekPnl > 0 ? ' is-pos' : weekPnl < 0 ? ' is-neg' : '') : ' empty-wk'}`;
      const wkLbl = document.createElement('span');
      wkLbl.className = 'jp-cal-day-num';
      wkLbl.textContent = `W${weekIndex}`;
      wkCell.appendChild(wkLbl);
      if (weekTrades > 0) {
        const wkPnlEl = document.createElement('span');
        wkPnlEl.className = 'jp-cal-day-pnl';
        wkPnlEl.textContent = formatJournalPnl(weekPnl, true, currency);
        const wkCnt = document.createElement('span');
        wkCnt.className = 'jp-cal-day-cnt';
        wkCnt.textContent = `${weekTrades}t`;
        wkCell.append(wkPnlEl, wkCnt);
      }
      gridEl.appendChild(wkCell);
      weekPnl = 0;
      weekTrades = 0;
    }
  }

  detailEl.innerHTML = '';
  if (!selectedDateKey) {
    detailEl.classList.add('hidden');
    return;
  }
  const dayBucket = analytics.dailyMap.get(selectedDateKey);
  const dayOps = analytics.cashflowEvents.filter(
    (op) => toLocalDateKey(op.time_ms, timeZone) === selectedDateKey,
  );
  detailEl.classList.remove('hidden');

  const hdr = document.createElement('div');
  hdr.className = 'jp-cal-detail-hdr';
  const tradeSummary =
    dayBucket && dayBucket.count > 0
      ? `${dayBucket.count} trade${dayBucket.count === 1 ? '' : 's'} · ${formatJournalPnl(dayBucket.pnl, false, currency)}`
      : 'No closed trades';
  const cfSummary =
    dayOps.length > 0
      ? ` · Cashflow ${formatJournalPnl(dayOps.reduce((s, o) => s + o.amount, 0), false, currency)}`
      : '';
  hdr.textContent = `${selectedDateKey} · ${tradeSummary}${cfSummary}`;
  detailEl.appendChild(hdr);
  if (analytics.activeFields.pips && dayBucket?.pipsByGroup.size) {
    const summary = document.createElement('div');
    summary.className = 'pip-day';
    for (const [group, pips] of dayBucket.pipsByGroup) {
      const item = document.createElement('span');
      item.textContent = group + ' ' + (pips > 0 ? '+' : '') + pips + 'p';
      summary.append(item);
    }
    detailEl.append(summary);
  }

  appendPagedRows(detailEl, 'Daily cash flows', dayOps.length, index => {
    const op = dayOps[index];
    const cfRow = document.createElement('div');
    cfRow.className = 'jp-cal-detail-row jp-cal-detail-cashflow';
    const left = document.createElement('span');
    left.textContent = `${op.label}${op.comment && op.comment.toLowerCase() !== op.label.toLowerCase() ? ` · ${op.comment}` : ''} (${formatJournalClockTime(op.time_ms, false, timeZone)})`;
    const right = document.createElement('strong');
    right.className = op.amount >= 0 ? 'pos' : 'neg';
    right.textContent = formatJournalPnl(op.amount, false, currency);
    cfRow.append(left, right);
    return cfRow;
  });

  if (dayBucket) {
    appendPagedRows(detailEl, 'Daily trades', dayBucket.entries.length, index => {
      const e = dayBucket.entries[index];
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'jp-cal-detail-row';
      const left = document.createElement('span');
      left.textContent = `${e.symbol || '—'} ${e.side || ''} · ${formatEntryDisplayTitle(e)}`;
      const right = document.createElement('strong');
      right.className = (e.pnl ?? 0) > 0 ? 'pos' : (e.pnl ?? 0) < 0 ? 'neg' : '';
      right.textContent = formatJournalPnl(e.pnl, false, e.account_currency || currency);
      row.append(left, right);
      if (onSelectEntry) {
        row.addEventListener('click', () => onSelectEntry(e.id));
      }
      return row;
    });
  }
}

/** Render Long vs Short (BUY vs SELL) comparison card. */
export function renderLongShortSummary(opts: {
  container: HTMLElement;
  analytics: JournalAnalytics;
  currency: string;
}): void {
  const { container, analytics, currency } = opts;
  const showPips = analytics.activeFields?.pips !== false;
  container.innerHTML = '';

  const hdr = document.createElement('div');
  hdr.className = 'jp-card-hdr';
  const h = document.createElement('h2');
  h.className = 'jp-card-title';
  h.textContent = 'Long vs Short Performance';
  hdr.appendChild(h);
  container.appendChild(hdr);

  const buyStat = analytics.bySide.find((s) => s.name === 'BUY');
  const sellStat = analytics.bySide.find((s) => s.name === 'SELL');
  if (!buyStat && !sellStat) {
    const empty = document.createElement('div');
    empty.className = 'jp-chart-empty small';
    empty.textContent = 'No BUY / SELL closed trades yet.';
    container.appendChild(empty);
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'jp-ls-grid';
  for (const [label, stat, cls] of [
    ['LONG (BUY)', buyStat, 'buy'],
    ['SHORT (SELL)', sellStat, 'sell'],
  ] as const) {
    const box = document.createElement('div');
    box.className = `jp-ls-box ${cls}`;
    const top = document.createElement('div');
    top.className = 'jp-ls-top';
    const lEl = document.createElement('span');
    lEl.textContent = label;
    const pnlEl = document.createElement('strong');
    pnlEl.className = (stat?.netPnl ?? 0) > 0 ? 'pos' : (stat?.netPnl ?? 0) < 0 ? 'neg' : '';
    pnlEl.textContent = stat ? formatJournalPnl(stat.netPnl, false, currency) : '—';
    top.append(lEl, pnlEl);

    const meta = document.createElement('div');
    meta.className = 'jp-ls-meta';
    meta.textContent = stat
      ? `${stat.count}t · Win ${stat.winRatePct !== null ? `${stat.winRatePct.toFixed(0)}%` : '—'}${showPips ? ` · ${stat.totalPips !== null ? `${stat.totalPips > 0 ? '+' : ''}${stat.totalPips}p` : '—'}` : ''} · Avg Hold ${formatHoldDuration(stat.avgHoldMs)}`
      : 'No closed trades';
    box.append(top, meta);
    grid.appendChild(box);
  }
  container.appendChild(grid);
}

/** Render Performance by Hour of Day horizontal bar chart. */
export function renderHourlyBreakdown(opts: {
  container: HTMLElement;
  analytics: JournalAnalytics;
  currency: string;
}): void {
  const { container, analytics, currency } = opts;
  container.innerHTML = '';
  if (analytics.byHour.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'jp-chart-empty small';
    empty.textContent = 'No hourly trade data yet.';
    container.appendChild(empty);
    return;
  }

  const maxAbs = Math.max(1, ...analytics.byHour.map((h) => Math.abs(h.netPnl)));
  const list = document.createElement('div');
  list.className = 'jp-hour-bars';
  for (const h of analytics.byHour) {
    const row = document.createElement('div');
    row.className = 'jp-hour-row';
    row.title = `${h.name} · ${h.count}t · Win ${h.winRatePct ?? 0}% · ${formatJournalPnl(h.netPnl, false, currency)}`;
    const lbl = document.createElement('span');
    lbl.className = 'jp-hour-lbl';
    lbl.textContent = h.name.slice(0, 2);
    const track = document.createElement('div');
    track.className = 'jp-hour-track';
    const bar = document.createElement('div');
    bar.className = `jp-hour-bar ${h.netPnl >= 0 ? 'pos' : 'neg'}`;
    bar.style.width = `${Math.max(4, Math.round((Math.abs(h.netPnl) / maxAbs) * 100))}%`;
    track.appendChild(bar);
    const val = document.createElement('span');
    val.className = `jp-hour-val ${h.netPnl > 0 ? 'pos' : h.netPnl < 0 ? 'neg' : ''}`;
    val.textContent = `${formatJournalPnl(h.netPnl, true, currency)} (${h.count})`;
    row.append(lbl, track, val);
    list.appendChild(row);
  }
  container.appendChild(list);
}
