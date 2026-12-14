import { jsonFetch } from './api';
import './marketTools.css';

interface Release {
  ts:number; currency:string; impact:string; title:string; forecast:string; previous:string; actual:string; status:string;
}
export function economicCalendar(close:()=>void) {
  const panel = document.getElementById('econ')!;
  panel.innerHTML = `<header class="news-header"><strong>Economic calendar</strong>
    <button class="tb-btn" title="Refresh calendar">Refresh</button><button class="ai-hdr-btn" aria-label="Close calendar">✕</button></header>
    <div class="ec-tools"><select aria-label="Currency"><option value="">All currencies</option></select>
    <select aria-label="Impact"><option value="">All impact</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option><option value="holiday">Holidays</option></select>
    <select aria-label="Event times"><option value="future">Upcoming</option><option value="all">All events</option></select></div>
    <small role="status"></small><div class="ec-list"></div>
    <small>Local time · 7 days · <a href="https://showmytrades.com/docs/api/economic-calendar" target="_blank" rel="noopener">ShowMyTrades</a></small>`;
  const [currency, impact, when] = panel.querySelectorAll('select');
  for (const code of 'USD EUR GBP JPY AUD NZD CAD CHF CNY'.split(' ')) currency.add(new Option(code, code));
  const list = panel.querySelector<HTMLElement>('.ec-list')!;
  const status = panel.querySelector('small')!;
  const [refresh, cancel] = panel.querySelectorAll('button');
  cancel.onclick = close;
  let data:Release[] = [];
  let timer:number | undefined;
  let next = 0;
  function render() {
    const now = Date.now();
    const fragment = document.createDocumentFragment();
    let day = '';
    const add = (parent:Node, tag:string, text:string) => {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.appendChild(el);
      return el;
    };
    for (const e of data) {
      const date = new Date(e.ts*1000);
      const minutes = Math.ceil((date.getTime()-now)/60000);
      if ((currency.value && currency.value !== e.currency) || (impact.value && impact.value !== e.impact)
        || (when.value === 'future' && minutes < 0)) continue;
      const label = date.toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'short'});
      if (day !== label) add(fragment,'h4',day=label);
      const row = add(fragment,'article','');
      const time = date.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
      add(row,'b',time + ' · ' + e.currency);
      add(row,'span',e.impact).dataset.impact = e.impact;
      if (minutes >= 0 && minutes <= 180) add(row,'em','in ' + minutes + ' min');
      add(row,'div',e.title + (e.status && e.status !== 'scheduled' ? ' · ' + e.status : ''));
      if (e.previous || e.forecast || e.actual) add(row,'small','Actual ' + (e.actual || '—') + '   Forecast ' + (e.forecast || '—') + '   Prior ' + (e.previous || '—'));
    }
    if (!fragment.childElementCount) add(fragment,'small','No events match these filters.');
    list.replaceChildren(fragment);
  }
  panel.onchange = () => { render(); list.scrollTop=0; };
  async function load() {
    if (refresh.disabled) return;
    refresh.disabled = true;
    status.textContent = 'Updating calendar…';
    try {
      const res = await jsonFetch<{events:Release[];updated:string;stale:boolean}>('/api/economic-calendar');
      data = res.events.filter(e => Number.isFinite(e.ts)).sort((a,b)=>a.ts-b.ts);
      next = Date.now() + (res.stale ? 60000 : 900000);
      status.textContent = (res.stale ? 'Stale · ' : '') + 'Updated ' + new Date(res.updated).toLocaleString();
      render();
    } catch {
      status.textContent = (data.length ? 'Stale data · ' : '') + 'Calendar offline. Retrying in a minute.';
      next = Date.now()+60000;
    } finally { refresh.disabled = false; }
  }
  refresh.onclick = load;
  return (show:boolean) => {
    panel.classList.toggle('hidden',!show);
    clearInterval(timer);
    if (!show) return;
    const tick = () => Date.now() >= next ? void load() : render();
    tick();
    timer = window.setInterval(tick,60000);
  };
}
