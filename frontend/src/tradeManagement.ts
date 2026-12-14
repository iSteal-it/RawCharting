import type { ReplayTradingController } from './replayTradePanel';
import type { ExitPlan } from './replaySimulator';
import type { Row, Snapshot, Ticket } from './tradingDesk';
import { subscribeChartCoordinates } from './chartNoteOverlay';

export const localDate = (seconds:number) => {
  const date=new Date(seconds*1000);
  return seconds ? new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16) : '';
};
export const expiry = (field:HTMLInputElement) => field.value ? Math.floor(new Date(field.value).getTime()/1000) : undefined;
export function demoSnapshot(demo:ReplayTradingController):Snapshot {
  const sim=demo.simulator, s=sim.getSnapshot(), q=demo.quote();
  const plans:Record<number,ExitPlan>={};
  for (const p of s.openPositions) if(p.plan) plans[p.id]=p.plan;
  return {balance:s.balance,equity:s.equity,currency:'USD',minimum:.01,step:.01,
    bid:q?.bid??null,ask:q?.ask??null,tickSize:10**-(q?.spec.digits??5),plans,
    positions:s.openPositions.map(p=>[p.id,p.symbol,p.side,p.lots,p.openPrice,p.sl??0,p.tp??0,p.netPnlUsd]),
    orders:sim.pendingOrders().map(o=>[o.id,o.symbol,o.kind,o.lots,o.price,o.sl??0,o.tp??0,o.limit??0,o.expires??0])};
}

export function applyDemo(demo:ReplayTradingController, symbol:string, t:Ticket) {
  const sim=demo.simulator, q=demo.quote(), id=t.ticket!;
  if(t.kind==='CANCEL') return sim.cancelPending(id);
  if(!q) throw Error('Waiting for simulated quotes.');
  const quotes={currentBid:q.bid,askOverride:q.ask, lookupRate:demo.lookupRate};
  const size=t.volume!;
  if(t.kind==='PLAN') return sim.setPlan(id,{trail:t.trail,targets:t.targets??[]});
  if(t.kind==='PROTECT'){
    const r=sim.modifyPosition({id,...quotes,sl:t.sl??null,tp:t.tp??null});
    if(!r.ok) throw Error(r.error);
    return;
  }
  if(!(size>0 && size<=100 && Math.round(size*100)/100===size)) throw Error('Use 0.01–100 lots in steps of 0.01.');
  if(t.kind==='CLOSE'){
    if(!sim.closePosition(id,{...quotes,lots:size,closeTime:q.time})) throw Error('Check available lots.');
    return;
  }
  if(t.kind==='BUY'||t.kind==='SELL'){
    const r=sim.placeMarketOrder({...quotes,symbol,side:t.kind,lots:size,bid:q.bid,marketTime:q.time,
      digits:q.spec.digits,sl:t.sl,tp:t.tp});
    if(!r.ok) throw Error(r.error);
    return;
  }
  const kind=t.kind==='MODIFY'?sim.pendingOrders().find(o=>o.id===id)?.kind:t.kind;
  if(!kind) throw Error('Order no longer pending.');
  sim.savePending({id:id||0,symbol,kind,price:t.price!,lots:size,limit:t.limit,sl:t.sl,tp:t.tp,expires:t.expires},q.bid,q.ask);
}

export function changeFor(row:Row, pending:boolean):Ticket {
  return {kind:pending?'MODIFY':'PROTECT',ticket:Number(row[0]),volume:Number(row[3]),sl:Number(row[5])||undefined,
    tp:Number(row[6])||undefined,...(pending?{price:Number(row[4]),expected:Number(row[4]),limit:Number(row[7])||undefined,
    expires:Number(row[8])||undefined}:{})};
}

export function tradeEditor(row:Row, mode:'position'|'pending'|'partial'|'plan', data:Snapshot,
  paper:boolean, submit:(t:Ticket)=>void, oneClick=false) {
  const dialog=document.getElementById('desk-manage') as HTMLDialogElement;
  const form=dialog.querySelector('form')!;
  const fields=document.getElementById('dm-fields')!;
  const note=document.getElementById('dm-note')!;
  const volume=Number(row[3]), id=Number(row[0]);
  const title={position:'SL / TP',pending:'Edit pending order',partial:'Partial close',plan:'Managed exits'}[mode];
  document.getElementById('dm-title')!.textContent=title+' · '+row[1]+' #'+id+' · '+volume+' lots';
  document.getElementById('dm-dismiss')!.onclick=()=>dialog.close();
  document.getElementById('dm-apply')!.textContent=paper?'Apply to simulator':oneClick?'Apply to MT5':'Review changes';
  fields.replaceChildren();
  note.textContent='';
  function field(label:string, value?:number|null, type='number') {
    const box=document.createElement('label');
    box.textContent=label;
    const el=document.createElement('input');
    el.type=type;
    if(type==='number') { el.step='any'; el.min='0.000000000001'; }
    el.value=type==='datetime-local'?localDate(value||0):value?String(value):'';
    box.append(el); fields.append(box);
    return el;
  }
  function button(label:string, run:()=>void) {
    const b=document.createElement('button');
    b.type='button'; b.textContent=label; b.onclick=run; fields.append(b);
    return b;
  }
  let collect:()=>Ticket;
  if(mode==='partial') {
    const lots=field('Lots to close');
    lots.required=true; lots.min=String(data.minimum); lots.step=String(data.step); lots.max=String(volume);
    for(const pct of [25,50,75]) {
      const amount=Number((Math.floor(volume*pct/100/data.step+1e-8)*data.step).toFixed(8));
      const b=button(pct+'%',()=>lots.value=String(amount));
      b.disabled=amount<data.minimum || amount>=volume || volume-amount<data.minimum-1e-9;
      b.title=amount+' lots';
    }
    note.textContent='Presets round down to the lot step. Minimum '+data.minimum+', step '+data.step+'. A manual close stops managed exits.';
    collect=()=>({kind:'CLOSE',ticket:id,volume:lots.valueAsNumber,expected:volume});
  } else if(mode==='plan') {
    const plan=data.plans?.[id];
    const trail=field('Trail distance (price units)',plan?.trail);
    const targets=Array.from({length:3},(_,i)=>[field('TP '+(i+1)+' price',plan?.targets[i]?.[0]),field('Lots to close',plan?.targets[i]?.[1])]);
    button('Clear all',()=>fields.querySelectorAll('input').forEach(e=>e.value=''));
    note.textContent='Trail starts after a favorable move of this distance. Targets close at market on the first observed qualifying quote. Clear all and apply to stop. '+
      (paper?'Requires demo mode and incoming quotes.':'Requires this running bridge and chart terminal. Broker SL and TP remain in force.');
    collect=()=>{
      const pairs:[number,number][]=[];
      for(const [price,lots] of targets) {
        if(!price.value && !lots.value) continue;
        if(!price.value || !lots.value) throw Error('Each target needs a price and lots.');
        pairs.push([price.valueAsNumber,lots.valueAsNumber]);
      }
      return {kind:'PLAN',ticket:id,volume,trail:trail.valueAsNumber||undefined,targets:pairs};
    };
  } else {
    const t=changeFor(row,mode==='pending');
    const entry=mode==='pending'?field('Entry',t.price):null;
    if(entry) entry.required=true;
    const limit=t.limit?field('Limit',t.limit):null;
    if(limit) limit.required=true;
    const sl=field('Stop loss',t.sl),tp=field('Take profit',t.tp);
    const expires=entry?field('Expiry · local time',t.expires,'datetime-local'):null;
    if(!entry) button('SL to breakeven',()=>sl.value=String(row[4]));
    note.textContent='Blank SL or TP removes that protection.'+(entry?' Blank expiry means good till cancelled.':' Breakeven uses entry before costs.');
    collect=()=>({...t,sl:sl.valueAsNumber||undefined,tp:tp.valueAsNumber||undefined,
      ...(entry?{price:entry.valueAsNumber,limit:limit?.valueAsNumber||undefined,expires:expiry(expires!)}:{})});
  }
  form.onsubmit=e=>{
    e.preventDefault();
    try {const order=collect();dialog.close();submit(order);}
    catch(error){note.textContent=String(error);}
  };
  dialog.showModal();
}

export function tradeLines(submit:(ticket:Ticket,symbol:string,paper:boolean)=>void, editDraft:(field:string,value:number)=>void) {
  const host=document.getElementById('chart-container')!;
  const layer=document.createElement('div');
  layer.className='managed-lines';
  host.append(layer);
  let dragging=false;
  let currentSymbol='', currentPaper=false;
  let position=()=>{};
  const frames=subscribeChartCoordinates((canvas,{coords,scale,bounds})=>{
    position=()=>{
      if(!layer.childElementCount || dragging) return;
      const r=canvas.getBoundingClientRect(), parent=host.getBoundingClientRect();
      layer.style.left=(r.left-parent.left)+'px';
      layer.style.top=(r.top-parent.top+bounds.top)+'px';
      layer.style.width=coords.width+'px';
      layer.style.height=bounds.height+'px';
      const occupied: number[][] = [[],[],[]];
      for(const el of layer.querySelectorAll<HTMLElement>('.managed-line')) {
        const y=coords.priceToY(Number(el.dataset.price),scale,bounds)-bounds.top;
        el.hidden=!Number.isFinite(y)||y<0||y>bounds.height;
        if(el.hidden) continue;
        el.style.top=y+'px';
        // Stagger nearby levels so the entry handle remains reachable between SL and TP.
        let lane=Number(el.dataset.lane);
        for(let i=0;i<occupied.length;i++) {
          if(!occupied[lane].some(other=>Math.abs(other-y)<22)) break;
          lane=(lane+1)%occupied.length;
        }
        occupied[lane].push(y);
        el.style.paddingLeft=(8+lane*27)+'%';
      }
    };
    position();
    layer.onpointerdown=e=>{
      const b=(e.target as Element).closest('button');
      if(!b||e.button!==0||!b.dataset.field) return;
      e.preventDefault();e.stopPropagation();
      const line=b.parentElement!;
      const quote=Number(line.dataset.price), step=Number(layer.dataset.step);
      const start=e.clientY, anchor=coords.priceToY(quote,scale,bounds);
      const initial=b.textContent;
      let value=quote;
      dragging=true;
      b.setPointerCapture(e.pointerId);
      b.onpointermove=ev=>{
        const y=Math.max(bounds.top,Math.min(bounds.top+bounds.height,anchor+ev.clientY-start));
        value=Number((Math.round(coords.yToPrice(y,scale,bounds)/step)*step).toFixed(10));
        line.style.top=(y-bounds.top)+'px';b.textContent=b.dataset.field!.toUpperCase()+' '+value;
      };
      const end=(ev:PointerEvent)=>{
        if(!dragging) return;
        dragging=false;
        b.onpointermove=null;b.onpointerup=null;b.onlostpointercapture=null;
        b.textContent=initial;
        position();
        if(ev.type==='pointerup' && Math.abs(ev.clientY-start)>2 && value>0 && value!==quote && line.isConnected) {
          if (line.dataset.ticket) submit({...JSON.parse(line.dataset.ticket),[b.dataset.field!]:value},currentSymbol,currentPaper);
          else if (line.hasAttribute('data-draft')) editDraft(b.dataset.field!,value);
        }
      };
      b.onpointerup=end;b.onlostpointercapture=end;
    };
  });
  return (s?:Snapshot,symbol='',paper=false,draft?:Ticket)=>{
    if(dragging && s && symbol===currentSymbol && paper===currentPaper) return;
    dragging=false;
    currentSymbol=symbol;
    currentPaper=paper;
    layer.replaceChildren();
    if(!s) {dragging=false;return;}
    layer.dataset.step=String(s.tickSize||.00001);
    let lane=0;
    function draw(change:Ticket,entry:number,title:string,color:string,isDraft=false) {
      const preferredLane=lane++%3;
      function line(value:number|undefined, label:string, field:string, color:string) {
        if(!value || value<=0 || !Number.isFinite(value)) return;
        const group=document.createElement('div');
        group.className='managed-line';
        group.dataset.price=String(value);
        if(isDraft) group.dataset.draft=field;
        else group.dataset.ticket=JSON.stringify(change);
        if(change.kind==='MODIFY') group.dataset.pending=String(change.ticket);
        group.style.color='var(--'+color+')';
        group.dataset.lane=String(preferredLane);
        function handle(text:string,key:string){
          const b=document.createElement('button'); b.textContent=text;
          b.dataset.field=key; b.title=(isDraft?'Draft':'#'+change.ticket)+' · '+value+(key?' · Drag to change '+key:'');
          group.append(b);
        }
        handle((isDraft?'Draft · ':change.kind==='MODIFY'?'#'+change.ticket+' · ':'')+label,field);
        if(field==='price'||!field) {
          if(!change.sl) handle('+ SL','sl');
          if(!change.tp) handle('+ TP','tp');
        }
        layer.append(group);
      }
      line(entry,title,change.kind==='PROTECT'?'':'price',color);
      line(change.sl,'SL '+change.sl,'sl','red');
      line(change.tp,'TP '+change.tp,'tp','green');
      line(change.limit,'Limit '+change.limit,'limit','accent');
    }
    if(draft?.price && draft.price>0) {
      const label=draft.kind.replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase());
      draw(draft,draft.price,label+(draft.volume?' '+draft.volume:'')+' · '+draft.price,'accent',true);
    }
    for(const pending of [true,false]) for(const row of pending?s.orders:s.positions) {
      if(row[1]!==symbol || (!pending && paper)) continue;
      draw(changeFor(row,pending),Number(row[4]),String(row[2]).replaceAll('_',' ')+' '+row[3]+' · '+row[4]+
        (pending?'':' · '+Number(row[7]).toFixed(2)+' '+s.currency),
        pending?'accent':Number(row[7])>=0?'green':'red');
    }
    frames.refresh();
  };
}
