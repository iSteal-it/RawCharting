import { attachDraggablePanel } from './draggablePanel';
import { createPager, pageRange } from './journalPager';
import { normalizeBrokerSymbol, type QuoteRateLookup } from './replayBrokerSpecs';
import { attachReplayTradeOverlay, BROKER_TRADES_LAYER_ID, type ChartPosition } from './replayTradeOverlay';
import { changeFor, tradeEditor } from './tradeManagement';
import type { HistorySlice, Row, Snapshot, Ticket } from './tradingDesk';

const el = (key:string) => document.getElementById('broker-'+key)!;
const input = (key:string) => el(key) as HTMLInputElement;
const button = (key:string) => el(key) as HTMLButtonElement;

// Copy the shared markup before simulator state or event handlers are attached.
export function copyBrokerControls() {
  for (const [source,key] of [['live-demo-bar','bar'],['live-quick-trade','quick'],
    ['ld-sltp-popover','sltp-popover'],['ld-trades-popover','trades-popover']]) {
    const original = document.getElementById(source)!;
    const copy = original.cloneNode(true) as HTMLElement;
    copy.id='broker-'+key;
    copy.setAttribute('aria-label', 'Broker '+key.replaceAll('-',' '));
    for(const node of copy.querySelectorAll('[id]')) node.id=node.id.replace(/^ld-/,'broker-');
    original.after(copy);
  }
}

type HistoryQuery = {period:string; start?:string; end?:string; page:number};
export function brokerControls(deps:{
  manage:()=>void; warn:(text:string)=>void; refreshLayout:()=>void;
  canReview?:()=>boolean;
  review:(ticket:Ticket,symbol:string)=>Promise<boolean|undefined>;
  history:(query:HistoryQuery)=>Promise<HistorySlice>;
  digits:()=>number|undefined; lookupRate:QuoteRateLookup;
}) {
  const bar=el('bar'), quick=el('quick'), ledger=el('trades-popover'), stops=el('sltp-popover');
  const lots=input('lots-input'), choice=el('sltp-target-select') as HTMLSelectElement;
  const list=el('trades-list');
  const title=ledger.querySelector<HTMLElement>('.rp-pop-title')!;
  const badge=bar.querySelector<HTMLElement>('.live-demo-badge')!;
  const mainLabel=el('account-btn');
  mainLabel.title='Broker account and orders';
  mainLabel.querySelector('svg')?.remove();
  badge.title='Connected MT5 account';
  const trades=el('trades-btn');
  const instant=document.createElement('button');
  instant.id='broker-one-click';
  instant.type='button';
  instant.className='rp-btn';
  instant.setAttribute('aria-label','One-click trading');
  trades.after(instant);
  let oneClick=false;
  function setOneClick(enabled:boolean) {
    oneClick=enabled;
    instant.setAttribute('aria-pressed',String(enabled));
    instant.textContent=enabled?'1-click ON':'1-click OFF';
    instant.title=enabled
      ? 'Broker orders, edits and closes are sent without confirmation. Click to restore confirmations.'
      : 'Skip confirmation for broker orders, edits, cancellations and closes, including Close All.';
    button('close-all-btn').title=enabled?'Close all positions without confirmation':'Review and confirm each open position separately';
  }
  instant.onclick=event=>{
    if(event.isTrusted && visible) setOneClick(!oneClick);
  };
  setOneClick(false);
  let visible=false, symbol='', account='', data:Snapshot|undefined;
  let positions:ChartPosition[]=[];
  let preset:Pick<Ticket,'sl'|'tp'>={};
  let pop:HTMLElement|undefined;
  let tab:'open'|'pending'|'history'='open';
  let page=0, historyVersion=0, history:HistorySlice|undefined;
  let query:HistoryQuery={period:'today',page:0};
  let quote:{bid:number;ask:number}|null=null;
  const digits=()=>data?.digits ?? deps.digits() ?? 5;
  const money=(n?:number)=>n==null?'—':(data?.currency==='USD'?'$':(data?.currency??'').replace(/[^A-Za-z0-9]/g,'')+' ')+n.toFixed(2);
  function impact(entry:number,price:number,buy:boolean,volume:number){
    const delta=(price-entry)*(buy?1:-1);
    const points=Math.round(delta*10**digits())+' pts';
    const tickValue=delta>=0?data?.tickProfit:data?.tickLoss;
    return tickValue && data?.tickSize && volume>0 ?
      '≈ '+money(delta/data.tickSize*tickValue*volume)+' ('+points+')' : points;
  }
  const current=(id:number)=>data?.positions.find(row=>row[0]===id && row[1]===symbol);
  const close=(row:Row)=>deps.review({kind:'CLOSE',ticket:Number(row[0]),volume:Number(row[3])},String(row[1]));
  const overlay=attachReplayTradeOverlay({
    layerId:BROKER_TRADES_LAYER_ID, isVisible:()=>visible && !!data,
    isPickingReplayCandle:()=>false, getActiveSymbol:()=>symbol, getOpenPositions:()=>positions,
    getClosedTrades:()=>[],getCurrentQuotes:()=>quote,
    getSpreadPoints:()=>quote?Math.round((quote.ask-quote.bid)*10**digits()):0,
    lookupRate:deps.lookupRate, onNotifyError:deps.warn,
    formatProfit:money,formatImpact:(p,price)=>impact(p.openPrice,price,p.side==='BUY',p.lots),
    onUpdateStops(id,patch) {
      const row=current(id);
      if(!row || !visible) return {ok:false,error:'Position changed. Refresh first.'};
      if(deps.canReview && !deps.canReview()) return {ok:false,error:'Wait for the active MT5 review to finish first.'};
      const t=changeFor(row,false);
      if('sl' in patch) t.sl=patch.sl??undefined;
      if('tp' in patch) t.tp=patch.tp??undefined;
      void deps.review(t,symbol);
      return {ok:true};
    },
    onClosePosition(id){const row=current(id); if(row && visible) void close(row);},
    onOpenEditModal(id,focus){if(visible && current(id)) openStops(String(id),focus==='tp'?'tp':'sl');},
  });
  const drags=[bar,quick,ledger,stops].map(node=>attachDraggablePanel({
    element:node,handle:node.querySelector<HTMLElement>('.rp-drag-handle,.rp-pop-hdr'),
    allowSurfaceDrag:node===bar || node===quick,
    storageKey:'rawcharting.panelPos.'+node.id+'.v1',
    onMove:node===quick?deps.refreshLayout:undefined,
    onMoveEnd:node===quick?deps.refreshLayout:undefined,
  }));
  function show(next?:HTMLElement) {
    pop=next;
    for(const node of [ledger,stops]) node.classList.toggle('hidden',node!==pop);
    trades.classList.toggle('active',pop===ledger);
    el('sltp-btn').classList.toggle('active',pop===stops);
    if(pop!==ledger) historyVersion++;
    if(pop) drags[pop===ledger?2:3].syncPosition();
  }
  document.addEventListener('pointerdown',e=>{
    const node=e.target as Node;
    if(pop && !pop.contains(node) && !bar.contains(node) && !quick.contains(node) &&
      !(e.target as Element).closest('dialog')) show();
  });
  document.addEventListener('keydown',e=>{if(pop && e.key==='Escape' && !document.querySelector('dialog[open]')) show();});
  el('trades-close').onclick=el('sltp-close').onclick=()=>show();
  el('manage').onclick=()=>{show();deps.manage();};
  const readStops=()=>({sl:input('sl-input').valueAsNumber||undefined,tp:input('tp-input').valueAsNumber||undefined});
  function market(kind:'BUY'|'SELL',levels=preset) {
    if(!visible || !data || !quote) return;
    if(!lots.reportValidity()) return;
    void deps.review({kind,volume:lots.valueAsNumber,...levels},symbol);
  }
  for(const side of ['sell','buy'] as const) {
    const kind=side==='buy'?'BUY':'SELL';
    button(side+'-btn').onclick=()=>market(kind);
    button('preset-'+side+'-btn').onclick=()=>{if(validStops()) market(kind,readStops());};
  }
  for(const [key,sign] of [['inc',1],['dec',-1]] as const) {
    el('lot-'+key+'-btn').onclick=()=>{
      if(!data) return;
      const n=Math.round(((lots.valueAsNumber||data.minimum)-data.minimum)/data.step)+sign;
      lots.value=String(Number(Math.max(data.minimum,Math.min(data.maximum??Infinity,data.minimum+n*data.step)).toFixed(8)));
      estimates();
    };
  }
  function validStops(){
    return ['sl','tp'].every(k=>input(k+'-input').reportValidity());
  }
  function estimates(){
    const pos=current(Number(choice.value));
    for(const key of ['sl','tp']) {
      const price=input(key+'-input').valueAsNumber;
      const buy=pos?pos[2]==='Buy':key==='sl'?price<(quote?.bid??0):price>(quote?.ask??0);
      const base=pos?Number(pos[4]):buy?quote?.ask:quote?.bid;
      el(key+'-est').textContent=price && base ? impact(base,price,buy,pos?Number(pos[3]):lots.valueAsNumber) : '—';
    }
  }
  for(const key of ['sl','tp']) {
    const field=input(key+'-input');
    field.min='0.00000001';
    field.oninput=estimates;
    button(key+'-clear-btn').onclick=()=>{field.value='';estimates();};
  }
  function loadStops(){
    const row=current(Number(choice.value));
    const t=row?changeFor(row,false):preset;
    for(const key of ['sl','tp'] as const) input(key+'-input').value=String(t[key]??'');
    el('sltp-title').textContent=(row?'Position':'Order')+' SL / TP · '+symbol;
    el('sltp-sub').textContent=account+' · '+(row?'Edit levels or drag lines on chart':'Preset for quick orders');
    for(const key of ['pos-be-btn','pos-close-btn']) el(key).classList.toggle('hidden',!row);
    for(const key of ['preset-buy-btn','preset-sell-btn']) el(key).classList.toggle('hidden',!!row);
    estimates();
  }
  function openStops(id='preset',focus='sl'){
    choice.replaceChildren(new Option('Next order · '+symbol,'preset'));
    for(const row of data?.positions??[]) if(row[1]===symbol)
      choice.add(new Option('#'+row[0]+' '+row[2]+' '+row[3]+' @ '+row[4],String(row[0])));
    choice.value=id;
    loadStops();show(stops);input(focus+'-input').focus();
  }
  choice.onchange=loadStops;
  el('sltp-btn').onclick=()=>pop===stops?show():openStops(String(positions[0]?.id??'preset'));
  el('pos-be-btn').onclick=()=>{
    const row=current(Number(choice.value));
    if(row) {input('sl-input').value=String(row[4]);estimates();}
  };
  el('pos-close-btn').onclick=()=>{const row=current(Number(choice.value));if(row) void close(row);};
  el('sltp-apply-btn').onclick=()=>{
    if(!validStops()) return;
    if(choice.value==='preset'){
      preset=readStops();
      el('sltp-dot').classList.toggle('hidden',!preset.sl && !preset.tp);
      show();
    } else {
      const row=current(Number(choice.value));
      if(row) void deps.review({...changeFor(row,false),...readStops()},symbol).then(ok=>{if(ok) show();});
    }
  };
  const range=document.getElementById('desk-history')!;
  const period=document.getElementById('desk-period') as HTMLSelectElement;
  const custom=document.getElementById('desk-custom') as HTMLFormElement;
  const summary=document.getElementById('desk-range')!;
  const older=document.createElement('button'), newer=document.createElement('button');
  older.className=newer.className='rp-btn';
  older.textContent='Older dates';newer.textContent='Newer dates';
  range.append(newer,older);
  const pager=createPager('Broker trades',n=>{page=n;list.scrollTop=0;renderList();});
  list.before(range,pager.node);
  let lastList='';
  function renderList(){
    if(pop!==ledger || !data) return;
    const rows=tab==='open'?data.positions:tab==='pending'?data.orders:history?.rows??[];
    const slice=pageRange(rows.length,page);
    page=slice.page;
    pager.update(page,slice.pages);
    const shown=rows.slice(slice.start,slice.end);
    const key=JSON.stringify([tab,page,shown]);
    if(lastList===key) return;
    lastList=key;
    const cards=shown.map(row=>{
      const card=document.createElement('div');
      card.className='rp-trade-card';
      card.innerHTML='<div class="rp-tc-left"><div class="rp-tc-top"><span class="rp-side-badge"></span><strong></strong><span></span></div><div class="rp-tc-meta"></div></div><div class="rp-tc-right"></div>';
      const past=tab==='history', order=tab==='pending';
      const side=String(row[past?3:2]), pair=String(row[past?2:1]);
      const tag=card.querySelector('.rp-side-badge')!;
      tag.textContent=side.toUpperCase();
      tag.classList.add(side.toLowerCase().startsWith('buy')?'buy':'sell');
      card.querySelector('strong')!.textContent='#'+row[0]+' '+pair;
      card.querySelector('.rp-tc-top span:last-child')!.textContent=row[past?4:3]+' lot @ '+row[past?5:4]+
        (order && row[7]?' · Limit '+row[7]:'');
      card.querySelector('.rp-tc-meta')!.textContent=past?String(row[1])+' · Server time':
        'SL '+(row[5]||'—')+' · TP '+(row[6]||'—')+(order?(row[8]?' · Expires '+new Date(Number(row[8])*1000).toLocaleString():' · GTC'):'');
      const right=card.querySelector('.rp-tc-right')!;
      function action(label:string,click:()=>void,danger=false){
        const b=document.createElement('button');
        b.className='rp-btn'+(danger?' rp-danger-outline':'');
        b.textContent=label;b.onclick=click;right.append(b);
      }
      if(!order){
        const pnl=document.createElement('span'), value=Number(row[past?6:7]);
        pnl.className='rp-tc-pnl '+(value>=0?'pos':'neg');
        pnl.textContent=money(value);right.append(pnl);
      }
      if(order){
        action('Edit',()=>tradeEditor(row,'pending',data!,false,t=>void deps.review(t,pair),oneClick));
        action('Cancel',()=>void deps.review({kind:'CANCEL',ticket:Number(row[0])},pair),true);
      } else if(!past){
        action('SL/TP',()=>pair===symbol?openStops(String(row[0])):
          tradeEditor(row,'position',data!,false,t=>void deps.review(t,pair),oneClick));
        action('Close',()=>void close(row),true);
      }
      return card;
    });
    list.replaceChildren(...cards);
    if(!cards.length){
      const empty=document.createElement('div');empty.className='rp-trades-empty';
      empty.textContent=tab==='open'?'No open positions.':tab==='pending'?'No pending orders.':history?'No deals in this period.':'';
      list.append(empty);
    }
  }
  async function fetchHistory(){
    const version=++historyVersion;
    history=undefined;page=0;renderList();
    older.hidden=newer.hidden=true;
    summary.textContent='Loading deals…';
    try{
      const response=await deps.history(query);
      if(version!==historyVersion) return;
      history=response;
      summary.textContent=response.first+' – '+response.end+' · Server time';
      older.hidden=!response.older;newer.hidden=!query.page;
      renderList();
    }catch(e){if(version===historyVersion) summary.textContent=e instanceof Error?e.message:String(e);}
  }
  older.onclick=()=>{query.page++;void fetchHistory();};
  newer.onclick=()=>{query.page--;void fetchHistory();};
  period.onchange=()=>{
    historyVersion++;history=undefined;page=0;renderList();
    custom.hidden=period.value!=='custom';
    query={period:period.value,page:0};
    older.hidden=newer.hidden=true;
    if(custom.hidden) void fetchHistory();
    else summary.textContent='Select dates in server time.';
  };
  custom.onsubmit=e=>{
    e.preventDefault();
    const start=(document.getElementById('desk-from') as HTMLInputElement).value;
    const end=(document.getElementById('desk-to') as HTMLInputElement).value;
    if(start>end){summary.textContent='End date must be on or after the start.';return;}
    query={period:'custom',start,end,page:0};void fetchHistory();
  };
  function switchTab(next:typeof tab) {
    historyVersion++;tab=next;page=0;list.scrollTop=0;
    for(const key of ['open','pending','history']) el('tab-'+key).classList.toggle('active',tab===key);
    range.hidden=tab!=='history';
    el('close-all-btn').classList.toggle('hidden',tab!=='open'||!data?.positions.length);
    if(tab==='history') {
      period.value='today';custom.hidden=true;query={period:'today',page:0};void fetchHistory();
    }else renderList();
  }
  for(const key of ['open','pending','history'] as const) el('tab-'+key).onclick=()=>switchTab(key);
  trades.onclick=mainLabel.onclick=()=>{if(pop===ledger) show();else {show(ledger);switchTab('open');}};
  el('tab-history').textContent='Trade History';
  el('close-all-btn').onclick=async()=>{
    const original=account;
    for(const row of [...(data?.positions??[])]) {
      if(!visible || original!==account || !await close(row)) break;
    }
  };
  function tick(t:{symbol:string;bid:number;ask:number}){
    if(!visible || !data || t.symbol!==symbol || !(t.bid>0 && t.ask>=t.bid)) return;
    quote=t;
    el('bid-price').textContent=t.bid.toFixed(digits());
    el('ask-price').textContent=t.ask.toFixed(digits());
    el('spread-text').textContent=String(Math.round((t.ask-t.bid)*10**digits()));
  }
  function update(s?:Snapshot) {
    const initial=!data;
    data=s;quote=null;positions=[];
    for(const key of ['buy-btn','sell-btn','preset-buy-btn','preset-sell-btn']) button(key).disabled=!s?.bid||!s.ask;
    for(const key of ['sltp-btn','trades-btn','account-btn']) button(key).disabled=!s;
    if(!s){
      show();el('bid-price').textContent=el('ask-price').textContent=el('spread-text').textContent='—';
      for(const id of ['bal-text','eq-text','pnl-pill','comm-tag','trades-count']) el(id).textContent='—';
      overlay.redraw();return;
    }
    if(s.bid && s.ask) tick({symbol,bid:s.bid,ask:s.ask});
    if(s.minimum>0 && s.step>0) {
      lots.min=String(s.minimum);lots.step=String(s.step);lots.max=String(s.maximum??'');
      if(initial) lots.value=String(s.minimum);
    }
    const floating=s.floating??s.positions.reduce((sum,r)=>sum+Number(r[7]),0);
    el('bal-text').textContent=money(s.balance);el('eq-text').textContent=money(s.equity);
    el('pnl-pill').textContent=money(floating);
    el('pnl-pill').className='rp-pnl-pill '+(floating>0?'pos':floating<0?'neg':'');
    el('comm-tag').textContent=s.currency;
    el('trades-count').textContent=String(s.positions.length+s.orders.length);
    el('tab-open').textContent='Open Positions ('+s.positions.length+')';
    el('tab-pending').textContent='Pending Orders ('+s.orders.length+')';
    el('stmt-summary').textContent='Bal '+money(s.balance)+' · Eq '+money(s.equity)+' · Free '+money(s.free);
    const stats=[['Balance',money(s.balance)],['Floating',money(floating)],['Margin',money(s.margin)],
      ['Margin Lvl',s.level?s.level.toFixed(1)+'%':'—'],['Free margin',money(s.free)],['Swap',money(s.swap)],['Leverage',s.leverage?'1:'+s.leverage:'—']];
    ledger.querySelectorAll('.rp-stat').forEach((node,i)=>{
      node.querySelector('span')!.textContent=stats[i][0];node.querySelector('strong')!.textContent=stats[i][1];
    });
    el('close-all-btn').classList.toggle('hidden',tab!=='open'||!s.positions.length);
    positions=s.positions.filter(r=>r[1]===symbol).map(row=>{
      const buy=row[2]==='Buy', id=Number(row[0]), profit=Number(row[7]);
      return {id,symbol,cleanSymbol:normalizeBrokerSymbol(symbol),side:buy?'BUY':'SELL',digits:digits(),
        lots:Number(row[3]),openPrice:Number(row[4]),sl:Number(row[5])||null,tp:Number(row[6])||null,
        currentPrice:(buy?s.bid:s.ask)??Number(row[4]),openTime:s.positionTimes?.[id]??NaN,
        profit};
    });
    if(pop===stops && choice.value!=='preset' && !current(Number(choice.value))) show();
    overlay.redraw();renderList();
  }
  function activate(label:string,pair:string,real:boolean) {
    visible=true;account=label;symbol=pair;
    title.textContent=label+' · Account & Orders';
    badge.textContent='MT5 · '+label;badge.dataset.real=String(real);
    quick.dataset.real=String(real);
    bar.classList.remove('hidden');quick.classList.remove('hidden');
    drags[0].syncPosition();drags[1].syncPosition();deps.refreshLayout();
    update();
  }
  function reset() {
    setOneClick(false);
    visible=false;preset={};lastList='';history=undefined;
    el('sltp-dot').classList.add('hidden');
    bar.classList.add('hidden');quick.classList.add('hidden');
    update();deps.refreshLayout();
  }
  return {activate,reset,update,tick,oneClick:()=>oneClick};
}
