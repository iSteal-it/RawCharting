import {initAIAssistant} from './aiAssistant';
import {extractFirstSnapshotUrl} from './journalStore';
import {api, type JournalEntry} from './api';
import type {JournalStore, JournalAnalytics} from './journalStore';
import {readReview} from './journalReview';
import {readings} from './journalEquity';

export function journalContext(store:JournalStore, scoped:JournalEntry[], analytics:JournalAnalytics, currency:string, zone:string) {
  const journal=store.getActiveJournalId(), settings=store.getSettings();
  const account=settings.mt5_binding?.account_key || settings.last_account_key;
  const config=settings.accounts[account];
  const included=new Set(scoped.map(e=>e.id));
  const columns=['source','symbol','side','timeframe','setup','session','status','lots','traded_at','open_time','close_time',
    'entry_price','exit_price','sl_price','tp_price','pnl','gross_profit','commission','fee','swap','rr','pips',
    'pip_group','pip_size','account_currency','reason','rating','emotion','tags','custom_fields','title','todos_done','todos_total'] as const;
  const rows=store.getEntries().filter(e=>(!e.account_key || e.account_key===account) &&
    (e.source!=='mt5'||!!e.account_key)).map(e=>{
    const template=document.createElement('template');
    template.innerHTML=e.content_html || '';
    template.content.querySelectorAll('script,style').forEach(n=>n.remove());
    template.content.querySelectorAll('br,p,div,li').forEach(n=>n.after(' '));
    return [...columns.map(k=>e[k]),template.content.textContent?.trim(),included.has(e.id)];
  });
  const summary=Object.fromEntries(Object.entries(analytics).filter(([,v])=>typeof v==='number'||typeof v==='string'));
  const events=new Set(analytics.cashflowEvents.map(e=>e.id));
  const cashflows=account ? store.getBalanceOps(account).map(({time_ms,amount,op_type,id})=>({time_ms,amount,op_type,inRange:events.has(id)})) : [];
  return {journal,zone,currency,summary,columns:[...columns,'notes','inRange'],rows,cashflows,
    recordedEquity:readings(journal,account).map(p=>[p.time,p.val]),
    review:readReview(journal),fields:settings.custom_field_defs,pipOverrides:settings.pip_overrides,
    start:config?.start_entry_time_ms??config?.start_date_ms,end:config?.end_mode==='custom'?config.end_date_ms:'present',
    lastSync:config?.last_synced_at,balance:config?.account_balance,equity:config?.account_equity};
}

function chooseImage():Promise<File|null> {
  return new Promise(resolve=>{
    const input=document.createElement('input');
    input.type='file';
    input.accept='image/png,image/jpeg,image/webp';
    input.onchange=()=>resolve(input.files?.[0]??null);
    input.oncancel=()=>resolve(null);
    input.click();
  });
}

async function snapshot(entry:JournalEntry|null){
  const url=entry && extractFirstSnapshotUrl(entry.content_html);
  let image:Blob|null;
  if(url && (url.startsWith('data:image/') || url.startsWith('/api/storage/journal/snapshots/'))){
    const response=await fetch(url);
    if(!response.ok)throw Error('Snapshot unavailable.');
    image=await response.blob();
  }else image=await chooseImage();
  if(!image)return null;
  if(!['image/png','image/jpeg','image/webp'].includes(image.type)||image.size>10*1024*1024)
    throw Error('Use PNG, JPEG or WebP up to 10 MB.');
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(Error('Could not read snapshot.'));
    reader.readAsDataURL(image);
  });
}

export function initJournalAI(store:JournalStore, entry:()=>JournalEntry|null, context:()=>object) {
  const toggle=document.querySelector<HTMLButtonElement>('#jp-ai')!;
  const panel=document.getElementById('ai-panel')!;
  panel.classList.add('journal-ai');
  const header=panel.querySelector<HTMLElement>('.ai-header')!;
  let jid=store.getActiveJournalId();
  const id=()=>store.getActiveJournalId();
  const name=()=>store.getActiveJournal()?.name||'Journal';
  const assistant=initAIAssistant({
    journal:{id,name,context,snapshot:()=>snapshot(entry()),
      symbol:()=>entry()?.symbol||store.getEntries().find(r=>r.symbol)?.symbol||''},
    onRequestClose:()=>open(false),
  });
  function open(show:boolean){
    assistant.setOpen(show,false);
    toggle.setAttribute('aria-expanded',String(show));
    if(show)clamp();
  }
  toggle.onclick=()=>open(panel.classList.contains('hidden'));
  function sync(){
    header.title='Drag to move · '+name();
    if(jid===id())return;
    jid=id();
    assistant.resetChat();
  }
  sync();
  store.subscribe(sync);
  function clamp(x=panel.offsetLeft,y=panel.offsetTop){
    if(panel.classList.contains("hidden"))return;
    panel.style.left=Math.max(0,Math.min(x,innerWidth-panel.offsetWidth))+'px';
    panel.style.top=Math.max(0,Math.min(y,innerHeight-panel.offsetHeight))+'px';
    panel.style.right='auto';
  }
  let dx=0,dy=0;
  header.onpointerdown=e=>{
    if((e.target as HTMLElement).closest('button')||e.button!==0)return;
    dx=e.clientX-panel.offsetLeft; dy=e.clientY-panel.offsetTop;header.setPointerCapture(e.pointerId);
  };
  header.onpointermove=e=>{if(header.hasPointerCapture(e.pointerId))clamp(e.clientX-dx,e.clientY-dy);};
  window.addEventListener('resize',()=>clamp());
  new ResizeObserver(()=>clamp()).observe(panel);
}
