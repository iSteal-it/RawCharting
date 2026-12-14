import {api, type JournalEntry} from './api';
import type {JournalStore,JournalAnalytics} from './journalStore';

type Prices=Awaited<ReturnType<typeof api.journalEquity>>;
type Sample={time:number; val:number; kind:'MT5'|'Estimate'|'Flat'};
const key=(id:string)=>'rawcharting.journal.equity.v1.'+id;
export function readings(id:string, account:string):Sample[]{
  try{
    const data=JSON.parse(localStorage.getItem(key(id))||'null');
    if(!account||data?.account!==account)return [];
    return data.points.filter((s:Sample)=>Number.isFinite(s.time)&&Number.isFinite(s.val)&&s.kind==='MT5');
  }catch{return [];}
}
export function captureEquity(id:string,account:string,val:number|null|undefined,time:number){
  if(!id||!account||typeof val!=='number'||!Number.isFinite(val))return;
  try{
    const points=readings(id,account).filter(p=>Math.floor(p.time/60000)<Math.floor(time/60000));
    points.push({time,val,kind:'MT5'});
    localStorage.setItem(key(id),JSON.stringify({account,points:points.slice(-10000)}));
  }catch{ /* Storage quota must never interrupt a broker sync. */ }
}

// Sweep entries, exits and cashflows in order. A bar is available only at its close.
export function estimate(rows:JournalEntry[], analytics:JournalAnalytics, prices:Prices, start:number,end:number){
  const points:Sample[]=[];
  const covered=new Set<JournalEntry>();
  if(analytics.startingBalance===null)return {points,missing:rows.length};
  const byTime=new Map<number,Map<string,{bid:number;ask:number}>>();
  for(const [sym,q] of Object.entries(prices.quotes)){
    for(const [t,price,spread=0] of q.prices){
      if(t<start||t>end)continue;
      if(!byTime.has(t))byTime.set(t,new Map());
      byTime.get(t)!.set(sym,{bid:price,ask:price+spread});
    }
  }
  const events=analytics.accountCurve;
  const opens=[...rows].sort((a,b)=>a.open_time!-b.open_time!);
  const active=new Set<JournalEntry>();
  let balance=analytics.startingBalance,i=0,j=0;
  const times=new Set([...byTime.keys(),...events.map(e=>e.timeMs)]);
  for(const time of [...times].sort((a,b)=>a-b)){
    let changed=false;
    while(i<events.length && events[i].timeMs<=time){balance=events[i++].runningBalance;changed=true;}
    while(j<opens.length && opens[j].open_time!<=time)active.add(opens[j++]);
    for(const r of active)if(r.close_time && r.close_time<=time)active.delete(r);
    if(!active.size){
      if(changed)points.push({time,val:balance,kind:'Flat'});
      continue;
    }
    const quotes=byTime.get(time);
    if(!quotes)continue;
    let val=balance,valid=true;
    for(const r of active){
      const quote=quotes.get(r.symbol),sign=r.side==='BUY'?1:-1;
      const mark=sign===1?quote?.bid:quote?.ask;
      const factor=prices.quotes[r.symbol]?.factor;
      if(mark==null||!factor||!r.lots||r.entry_price==null||!['BUY','SELL'].includes(r.side)){
        valid=false;break;
      }
      val+=(mark-r.entry_price)*sign*factor*r.lots;
    }
    if(valid && Number.isFinite(val)){
      active.forEach(r=>covered.add(r));
      points.push({time,val,kind:'Estimate'});
    }
  }
  return {points:covered.size?points:[],missing:rows.length-covered.size};
}

let cache:{key:string; request:Promise<Prices>; until:number}|undefined;
export async function equitySeries(store:JournalStore,a:JournalAnalytics){
  const id=store.getActiveJournalId(),settings=store.getSettings(),lock=settings.mt5_binding;
  const acct=lock?.account_key||'',cfg=settings.accounts[acct];
  if(!acct||!cfg)throw Error('Sync a locked MT5 journal to see floating equity.');
  const start=cfg.start_entry_time_ms??cfg.start_date_ms??0;
  const end=cfg.end_mode==='custom' && cfg.end_date_ms ? cfg.end_date_ms:Date.now();
  const actual=readings(id,acct).filter(p=>p.time>=start&&p.time<=end);
  const rows=store.getEntries().filter(e=>e.source==='mt5' && e.account_key===acct && e.open_time &&
    e.open_time<end && (e.status==='open'||(e.close_time||0)>start));
  let samples:Sample[]=[], info='';
  if(a.startingBalance!==null && rows.length && cfg.last_synced_at){
    const live=rows.some(row=>row.status==='open');
    const token=JSON.stringify([id,lock,start,cfg.end_mode,cfg.end_date_ms,
      live ? cfg.last_synced_at : rows.map(row=>[row.symbol,row.open_time,row.close_time])]);
    try{
      if(!cache || cache.key!==token || Date.now()>cache.until){
        cache={key:token,request:api.journalEquity(id,acct),until:Date.now()+(live?60000:300000)};
      }
      const prices=await cache.request;
      const {points,missing}=estimate(rows,a,prices,start,Math.min(end,cfg.last_synced_at));
      samples=points;
      info=prices.step+' min closes · '+missing+' of '+rows.length+' trades without a mark. Lines connect samples. Current tick values, approximate spreads, fee timing and scale-ins.';
    }catch(e){
      if(cache?.key===token)cache=undefined;
      info=String(e);
    }
  }else info='Historical estimates need synced MT5 positions and a known opening balance.';
  const combined=new Map(samples.map(p=>[p.time,p]));
  actual.forEach(p=>combined.set(p.time,p));
  const points=[...combined.values()].sort((a,b)=>a.time-b.time);
  return {points,info:actual.length+' recorded MT5 readings · '+info};
}

// Sample only the path geometry. Original indices keep the horizontal scale and hover targets intact.
export function plotIndices(count: number, width: number, value: (index: number) => number) {
  if (count <= 2 * width) return Array.from({ length: count }, (_, i) => i);
  const indices = [0];
  const step = Math.ceil((count - 2) / width);
  for (let start = 1; start < count - 1; start += step) {
    let high = start, low = start;
    const end = Math.min(start + step, count - 1);
    for (let i = start + 1; i < end; i++) {
      if (value(i) > value(high)) high = i;
      if (value(i) < value(low)) low = i;
    }
    indices.push(Math.min(high, low));
    if (high !== low) indices.push(Math.max(high, low));
  }
  indices.push(count - 1);
  return indices;
}

// Keep local highs and lows even for years of history.
export function compact(points:Sample[]){
  if(points.length<=800)return points;
  return plotIndices(points.length, 350, i => points[i].val).map(i => points[i]);
}
