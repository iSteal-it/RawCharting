import type {JournalEntry} from './api';
import {getJournalEntryEffectiveTime,toLocalDateKey} from './journalStore';
import {cleanSetupNumber,normalizeSetupSymbol} from './journalSetup';

type Rules = {cap?:number; losses?:number; limit?:number; session?:string; skip?:string; exclude?:string};
export function simulate(rows:JournalEntry[], zone:string, rules:Rules, setupGrouping = false) {
  const positions=new Map<string,JournalEntry[]>(), kept=new Set<JournalEntry>();
  const reasons=new Map<string,number>();
  const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const start=(e:JournalEntry)=>e.open_time || getJournalEntryEffectiveTime(e);
  const end=(e:JournalEntry)=>e.close_time || getJournalEntryEffectiveTime(e);
  for(const e of rows){
    const setupNum=setupGrouping ? cleanSetupNumber(e.setup) : null;
    const normSym=normalizeSetupSymbol(e.symbol);
    const key=setupNum!==null && normSym && (e.side==='BUY'||e.side==='SELL')
      ? ['setup',setupNum,normSym,e.side].join('|')
      : e.source==='mt5' && e.position_id && e.open_time
        ? [e.account_key,e.position_id,e.open_time,e.side].join('|') : 'single:'+e.id;
    if(!positions.has(key))positions.set(key,[]);
    positions.get(key)!.push(e);
  }
  // Decisions precede same-millisecond closes. Only admitted positions/setups can trigger stops.
  const events=[...positions.values()].flatMap(group=>{
    const entryAt=Math.min(...group.map(start));
    if(setupGrouping){
      const exitAt=Math.max(entryAt,...group.map(end));
      return [{at:entryAt,group,exit:false},{at:exitAt,group,exit:true}];
    }
    return [
      {at:entryAt,group,exit:false},
      ...group.map(e=>({at:Math.max(end(e),start(e)),group:[e],exit:true}))
    ];
  }).sort((a,b)=>a.at-b.at||Number(a.exit)-Number(b.exit)||a.group[0].id.localeCompare(b.group[0].id));
  let date='',count=0,losses=0,net=0,stop='';
  for(const {at,group,exit} of events){
    const e=group[0], key=toLocalDateKey(at,zone);
    if(date!==key){date=key; count=losses=net=0;stop='';}
    if(exit){
      if(!kept.has(e))continue;
      const pnl=group.reduce((sum,r)=>sum+(r.pnl??0),0);
      losses=pnl<-0.01?losses+1:0; net+=pnl;
      if(rules.limit && net<=-rules.limit+1e-9) stop='Daily loss limit';
      if(rules.losses && losses>=rules.losses) stop='Loss streak';
      continue;
    }
    const term=rules.exclude?.trim().toLowerCase();
    const reason=rules.session && e.session!==rules.session?'Other session':
      rules.skip===days[new Date(key+'T00:00:00Z').getUTCDay()]?'Skipped weekday':
      term && group.some(r=>[...r.tags,r.emotion,...Object.values(r.custom_fields||{})].some(v=>v?.toLowerCase().includes(term)))?'Excluded label':
      stop || (rules.cap && count>=rules.cap?'Entry cap':'');
    if(reason)reasons.set(reason,(reasons.get(reason)||0)+group.length);
    else { count++;group.forEach(r=>kept.add(r)); }
  }
  return {kept:rows.filter(r=>kept.has(r)),reasons};
}
