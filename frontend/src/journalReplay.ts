import type { JournalEntry } from './api';
import { tradeExcursions, type Candle } from './journalReview';

export const replayFrames = ['1m','5m','15m','30m','1h','4h','1D'] as const;
export type ReplayFrame = typeof replayFrames[number];

export async function replayBars(jid:string, trade:JournalEntry, timeframe:ReplayFrame) {
  const params = new URLSearchParams({ journal_id:jid, entry_id:trade.id, timeframe });
  const res = await fetch('/api/storage/journal/replay?' + params, {cache:'no-store'});
  if (res.status === 404) throw Error('Restart the RawCharting backend to enable trade replay.');
  const data = await res.json();
  if (!res.ok) throw Error(data.detail?.message || 'Could not load replay. Check the locked terminal, login and symbol.');
  if ((data.timeframe ?? '1m') !== timeframe) throw Error('Restart the RawCharting backend to load other timeframes.');
  if (!data.bars?.length) throw Error('No matching '+timeframe.toUpperCase()+' candles available.');
  return data.bars as Candle[];
}

export function showTradeReplay(target: HTMLElement, trade: JournalEntry, timeframe:ReplayFrame,
    bars:Candle[], minutes:Candle[], cursor:{time:number}) {
  const metrics = tradeExcursions(trade,minutes);
  const units = trade.pip_size || 1;
  const fmt = (n:number) => Number((n/units).toFixed(trade.pip_size ? 2 : 8)) + (trade.pip_size ? ' pips' : ' price units');
  const stats = document.createElement('p');
  stats.textContent = metrics
    ? 'MAE ' + fmt(metrics.adverse) + ' · MFE ' + fmt(metrics.favorable) + ' · Exit efficiency ' +
      (metrics.efficiency === null ? '—' : metrics.efficiency.toFixed(1)+'%') +
      ' · ' + metrics.minutes + ' of ' + metrics.expected + ' complete minutes'
    : 'No complete 1M history inside this trade. Excursions are unavailable.';
  const canvas = document.createElement('canvas');
  canvas.width = 1120;
  canvas.height = 420;
  canvas.style.width = '100%';
  const ctx = canvas.getContext('2d')!;
  const control = document.createElement('input');
  control.type = 'range';
  control.setAttribute('aria-label','Replay candle');
  control.min = '1';
  control.max = String(bars.length);
  const next=bars.findIndex(b=>b.time>cursor.time);
  control.value = String(next<0 ? bars.length : Math.max(1,next));
  control.disabled = bars.length===1;
  const output = document.createElement('output');
  const play = document.createElement('button');
  play.textContent = bars.length===1 ? 'Single candle' : 'Play';
  play.disabled = bars.length===1;
  const draw = () => {
    const index = control.valueAsNumber;
    const visible = bars.slice(Math.max(0,index-90),index);
    const last = visible[visible.length-1];
    output.textContent = timeframe.toUpperCase() + ' · ' + index + ' / ' + bars.length + ' · ' + new Date(last.time).toISOString().slice(0,16).replace('T',' ') +
      ' UTC · O ' + last.open + ' H ' + last.high + ' L ' + last.low + ' C ' + last.close;
    const levels = [trade.entry_price, index === bars.length ? trade.exit_price : null];
    const prices = [...levels.filter((p):p is number=>p!==null), ...visible.flatMap(b=>[b.low,b.high])];
    const low = Math.min(...prices), high = Math.max(...prices);
    const y = (n:number)=>380-(n-low)*340/(high-low||1);
    const width = 900/Math.max(20,visible.length);
    ctx.clearRect(0,0,1120,420);
    visible.forEach((b,i)=>{
      const x = (i+.5)*width;
      ctx.strokeStyle = ctx.fillStyle = b.close>=b.open ? '#0baf87' : '#e45068';
      ctx.beginPath(); ctx.moveTo(x,y(b.high)); ctx.lineTo(x,y(b.low)); ctx.stroke();
      ctx.fillRect(x-width*.32,y(Math.max(b.open,b.close)),width*.64,Math.max(2,Math.abs(y(b.open)-y(b.close))));
    });
    ctx.font = '18px sans-serif';
    levels.forEach((price,i)=>{
      if (price == null) return;
      ctx.fillStyle = i ? '#d88627' : '#8970ed';
      ctx.fillRect(0,y(price),910,2);
      ctx.fillText((i?'Exit ':'Entry ')+price,918,y(price)+(i?19:-6));
    });
  };
  let timer = 0;
  const stop = () => { window.clearInterval(timer); timer = 0; play.textContent = 'Play'; };
  play.onclick = () => {
    if (timer) return stop();
    if (control.valueAsNumber === bars.length) {
      control.value = '1';
      cursor.time = trade.open_time!;
      draw();
    }
    play.textContent = 'Pause';
    timer = window.setInterval(()=>{
      if (!canvas.isConnected || !canvas.closest('dialog[open]')) return stop();
      control.stepUp();
      cursor.time = bars[control.valueAsNumber-1].time;
      draw();
      if (control.valueAsNumber === bars.length) stop();
    },250);
  };
  control.oninput = () => { cursor.time=bars[control.valueAsNumber-1].time; draw(); };
  const note = document.createElement('p');
  note.textContent = 'Replay includes full entry and exit candles, which can extend beyond the trade. Excursions use fills and complete 1M candles only. Missing minutes, spread and partial exits can affect estimates.';
  target.replaceChildren(stats,canvas,output,control,play,note);
  draw();
}
