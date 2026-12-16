import { jsonFetch, type Mt5Status } from './api';
import { placeMenu } from './panels';
import './tradingDesk.css';
import { attachDraggablePanel } from './draggablePanel';
import type { ReplayTradingController } from './replayTradePanel';
import type { ExitPlan } from './replaySimulator';
import { applyDemo, demoSnapshot, expiry, localDate, tradeEditor, tradeLines } from './tradeManagement';
import { brokerControls } from './brokerControls';
import { pendingPrices } from './pendingDefaults';

type Account = { path: string; login: number; server: string; company: string; mode: string };
type Target = { chart: Account; account: Account; symbol: string; paper?:true };
export type Row = (string | number)[];
export type Snapshot = {
  plans?:Record<number,ExitPlan>; notices?:string[]; tickSize?:number; stopDistance?:number;
  digits?:number; maximum?:number; margin?:number; free?:number; floating?:number; tickProfit?:number; tickLoss?:number;
  level?:number; leverage?:number; swap?:number; positionTimes?:Record<number,number>;
  balance: number; equity: number; currency: string; bid: number | null; ask: number | null;
  minimum: number; step: number; positions: Row[]; orders: Row[];
};
export type HistorySlice = { first: string; end: string; older: boolean; rows: Row[] };
export type Ticket = { kind: string; volume?: number; ticket?: number; opposite?: number;
  expires?:number; expected?:number; trail?:number; targets?:[number,number][];
  price?: number; limit?: number; sl?: number; tp?: number };
type Tab = 'ticket' | 'positions' | 'orders';
const get = (id: string) => document.getElementById(id)!;
const ui = (id: string) => get('desk-' + id);
const input = (id: string) => ui(id) as HTMLInputElement;
const btn = (id: string) => ui(id) as HTMLButtonElement;
const send = <T>(action: string, data: object) => jsonFetch<T>('/api/trading/' + action, {
  method: 'POST', headers: { 'X-Chart-Trading': '1' }, body: JSON.stringify(data),
});
const message = (err: unknown) => err instanceof Error ? err.message : String(err);
const name = (a: Account) => a.mode.toUpperCase() + ' · ' + a.login;
const pageSize = 40;

export function initTradingDesk(deps: {
  watchlistOpen:()=>boolean;
  onBrokerActivity:(data?:Pick<Snapshot,'positions'|'orders'>)=>void;
  refreshLayout:()=>void; digits:()=>number|undefined;
  demo: ReplayTradingController; demoActive:()=>boolean;
  status: () => Mt5Status | null; symbol: () => string; blocked: () => boolean;
  warn: (text: string) => void; resetDemo: () => void;
}) {
  const main = get('live-demo-toggle-btn');
  const split = get('trade-split');
  const menu = get('trade-accounts');
  const panel = get('trade-desk');
  get('live-demo-bar').before(panel);
  const drag = attachDraggablePanel({
    element: panel, handle: ui('grip'), storageKey: 'rawcharting.panelPos.tradingDesk.v1',
  });
  const form = ui('ticket') as HTMLFormElement;
  const confirm = ui('confirm') as HTMLDialogElement;
  const manage = ui('manage') as HTMLDialogElement;
  const lines = tradeLines((ticket,symbol,paper) => {
    if (deps.blocked() || symbol !== deps.symbol() || pending) return;
    if (!paper) {
      if (target && !target.paper && target.symbol === symbol) void review(ticket);
      return;
    }
    if (!deps.demoActive() || (target && !target.paper)) return;
    try {
      applyDemo(deps.demo,symbol,ticket);
      if (target?.paper) void load(true);
    } catch (error) { deps.warn(message(error)); }
  }, (key,value) => {
    const field = input(key);
    field.value = String(value);
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  const kind = ui('kind') as HTMLSelectElement;
  let target: Target | undefined;
  let tab: Tab = 'ticket';
  let snapshot: Snapshot | undefined;
  let page = 0, sequence = 0;
  let brokerVisible = false;
  let pending = false, reading = false, snapshotFailed = false;
  let timer: number | undefined;
  const clearTimer = () => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  };

  const controls=brokerControls({
    digits:deps.digits, refreshLayout:deps.refreshLayout, lookupRate:deps.demo.lookupRate, warn:deps.warn,
    manage:()=>{if (!pending && brokerVisible) panel.hidden ? openPanel(false) : hide();},
    canReview:()=>!pending && !deps.blocked() && Boolean(target && !target.paper && brokerVisible && snapshot),
    review:async (ticket,symbol)=>{
      if (!target || target.paper || !brokerVisible || !snapshot) return;
      return review(ticket,symbol);
    },
    history:async query=>{
      if (!target || target.paper || !brokerVisible || deps.blocked()) throw Error('Select a broker account.');
      return send<HistorySlice>('history',{...target,...query});
    },
  });
  function setBrokerVisible(on:boolean) {
    brokerVisible=on;
    main.classList.toggle('active',on);
    main.setAttribute('aria-pressed',String(on));
    if (on && target) {
      controls.activate(name(target.account),target.symbol,target.account.mode==='Real');
      void load(true);
    } else controls.reset();
  }
  function chartAccount(): Account | undefined {
    const s = deps.status();
    if (!s?.connected || !s.active_terminal_path || !s.account_login || !s.company || !s.server || !s.account_mode) return;
    return {path:s.active_terminal_path, login:s.account_login, company:s.company, server:s.server, mode:s.account_mode};
  }
  let ticketVersion = 0;
  let reviewMessage = false;
  function result(text: string, error = false, forDraft = false) {
    reviewMessage = forDraft;
    ui('result').textContent = text;
    ui('result').dataset.error = String(error);
  }
  function hide(keepOrders = true) {
    sequence++;
    reading = false;
    window.clearTimeout(timer);
    timer = undefined;
    panel.hidden = true;
    if (!keepOrders) snapshot = undefined;
    manage.close();
    lines();
    confirm.close();
    if (target?.paper) target=undefined;

    if (keepOrders) {
      renderLines();
      if (target && brokerVisible && !deps.blocked() && !pending) void load(true);
    }
  }
  const edited = new Set<string>();
  let draftQuote: Snapshot | undefined;
  let demoKey = '';
  function syncDemoLines() {
    if (target) return;
    const orders = deps.demoActive() && !deps.blocked() ? deps.demo.simulator.pendingOrders() : [];
    const key = orders.length ? JSON.stringify([deps.symbol(), orders]) : '';
    if (key === demoKey) return;
    demoKey = key;
    if (!key) return lines();
    lines(demoSnapshot(deps.demo),deps.symbol(),true);
  }
  function renderLines() {
    demoKey = '';
    if (!target) return syncDemoLines();
    if (!snapshot || deps.blocked() || target.symbol !== deps.symbol()) return lines();
    const compact = panel.hidden;
    const preview = !compact && tab === 'ticket' && kind.value.includes('_') ? readTicket() : undefined;
    lines({...snapshot,positions:[]},target.symbol,!!target.paper,preview);
  }
  function fillPending() {
    if (!kind.value.includes('_') || !snapshot) return;
    if (!edited.has('volume') && snapshot.minimum > 0) input('volume').value = String(snapshot.minimum);
    const manualPrice = (key: string) => {
      if (!edited.has(key)) return undefined;
      const field = input(key);
      if (!field.value.trim()) return undefined;
      const val = field.valueAsNumber;
      return Number.isFinite(val) && val > 0 ? val : undefined;
    };
    const prices = pendingPrices(kind.value, draftQuote ?? snapshot, manualPrice('price'), manualPrice('limit'));
    if (!prices) return;
    draftQuote ??= snapshot;
    for (const [key, value] of Object.entries(prices)) {
      if (!edited.has(key)) input(key).value = value === undefined ? '' : String(value);
    }
  }
  form.addEventListener('reset', () => edited.clear());
  function fields() {
    draftQuote = undefined;
    for (const key of ['price','limit','sl','tp']) {
      edited.delete(key);
      input(key).value = '';
    }
    if (!edited.has('volume')) input('volume').value = '';
    if (!kind.value.includes('_')) edited.delete('expiry');
    else if (!edited.has('expiry')) input('expiry').value = localDate(Date.now()/1000 + 86400);
    for (const [key, visible] of [['price',kind.value.includes('_')],['expiry',kind.value.includes('_')],['limit',kind.value.endsWith('STOP_LIMIT')]] as const) {
      input(key).disabled = !visible;
      input(key).parentElement!.hidden = !visible;
      if (!visible) input(key).value = '';
    }
    fillPending();
    renderLines();
  }
  function select(next?: Target) {
    hide(false);
    deps.onBrokerActivity();
    setBrokerVisible(false);
    menu.hidePopover();
    target = next;
    snapshot = undefined;
    form.reset();
    fields();
    ui('money').textContent = '';
    ui('notices').textContent = '';
    ui('quote').textContent = '';
    result('');
    split.toggleAttribute('data-account', !!next);
    split.dataset.real = String(next?.account.mode === 'Real');
    get('live-demo-toggle-label').textContent = next ? name(next.account) : 'Demo Trading';
    deps.resetDemo();
    if (next) {
      main.title = next.account.company + ' · ' + name(next.account) + ' · ' + next.account.server;
      ui('name').textContent = name(next.account) + ' · ' + next.symbol;
      ui('name').title = main.title;
      panel.dataset.real = String(next.account.mode === 'Real');
    }
  }
  function sync() {
    if (menu.matches(':popover-open') && menu.dataset.chart !== JSON.stringify(chartAccount() ?? null)) renderMenu();
    if (!target) return syncDemoLines();
    if(target.paper) {
      if(!deps.demoActive() || deps.symbol()!==target.symbol || deps.blocked()) hide();
      return;
    }
    if (JSON.stringify(target.chart) !== JSON.stringify(chartAccount())) {
      select();
      deps.warn('Chart account changed. Trading selection cleared.');
    } else if (target.symbol !== deps.symbol()) {
      const reopen=brokerVisible;
      select({...target, symbol:deps.symbol()});
      if(reopen && !deps.blocked()) setBrokerVisible(true);
    } else if (deps.blocked()) {hide(false); setBrokerVisible(false); deps.onBrokerActivity();}
    else if ((brokerVisible || deps.watchlistOpen()) && panel.hidden && !reading && !pending && timer === undefined) void load(true);
  }
  function positionMenu() {
    const rect = split.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) + 'px';
    placeMenu(menu, rect);
  }
  function renderMenu() {
    const chart = chartAccount();
    menu.dataset.chart = JSON.stringify(chart ?? null);
    ui('demo').setAttribute('aria-pressed', String(!target || !!target.paper));
    ui('broker').textContent = chart ? 'Chart terminal · ' + chart.company : 'Connect a chart terminal to trade.';
    const option = btn('current');
    option.hidden = !chart;
    option.setAttribute('aria-pressed', String(!!target && !target.paper));
    if (chart) {
      option.textContent = name(chart);
      const detail = document.createElement('small');
      detail.textContent = chart.server;
      option.append(detail);
      option.onclick = () => {
        if (JSON.stringify(chart) !== JSON.stringify(chartAccount())) return renderMenu();
        select({chart, account:chart, symbol:deps.symbol()});
        sync();
      };
    }
    positionMenu();
  }
  menu.addEventListener('toggle', () => {
    if (menu.matches(':popover-open')) renderMenu();
  });
  ui('demo').onclick = () => select();

  function rows() {
    return tab === 'positions' ? snapshot?.positions ?? [] : snapshot?.orders ?? [];
  }
  function table() {
    const list = rows();
    const head = panel.querySelector('thead')!;
    const body = panel.querySelector('tbody')!;
    const columns = ['Ticket','Symbol','Type','Lots','Price','SL','TP',...(tab === 'orders' ? ['Limit','Expiry · local'] : ['P/L'])];
    head.replaceChildren();
    body.replaceChildren();
    const rowHead = head.insertRow();
    for (const label of columns) {
      const th = document.createElement('th');
      th.textContent = label;
      rowHead.append(th);
    }
    rowHead.prepend(document.createElement('th'));
    page = Math.min(page, Math.max(0, Math.ceil(list.length / pageSize) - 1));
    const start = page * pageSize;
    for (const row of list.slice(start,start + pageSize)) {
      const tr = body.insertRow();
      {
        const cell = tr.insertCell();
        const ticket = Number(row[0]);
        const volume = Number(row[3]);
        const action = (label: string, order: Ticket | (()=>void)) => {
          const b = document.createElement('button');
          b.textContent = label;
          b.disabled = pending;
          b.onclick = typeof order==='function'? order : () => void review(order);
          cell.append(b);
        };
        if (row[1] !== target?.symbol) cell.textContent = 'Open symbol first';
        else if (tab === 'orders') {
          action('Edit',()=>tradeEditor(row,'pending',snapshot!,!!target?.paper,t=>void review(t),controls.oneClick()));
          action('Cancel', {kind:'CANCEL', ticket});
        }
        else {
          for(const [mode,label] of [['position','SL/TP'],['partial','Partial'],['plan',snapshot?.plans?.[ticket]?'Exits •':'Exits']] as const)
            action(label,()=>tradeEditor(row,mode,snapshot!,!!target?.paper,t=>void review(t),controls.oneClick()));
          action('Close', {kind:'CLOSE', ticket, volume});
          const opposite = list.filter(p => p[1] === row[1] && p[2] !== row[2]);
          if (opposite.length && !target?.paper) {
            const pair = document.createElement('select');
            pair.ariaLabel = 'Close by opposite position';
            pair.add(new Option('Close by…',''));
            for (const p of opposite) pair.add(new Option('#' + p[0] + ' · ' + p[3] + ' lots',String(p[0])));
            pair.onchange = () => {
              if (pair.value) void review({kind:'CLOSE_BY', ticket, volume, opposite:Number(pair.value)});
              pair.value = '';
            };
            cell.append(pair);
          }
        }
      }
      row.forEach((value,i)=>tr.insertCell().textContent = i===8 && tab==='orders' ?
        (Number(value)?new Date(Number(value)*1000).toLocaleString():'GTC'):String(value));
    }
    ui('page').textContent = list.length ? (start+1) + '–' + Math.min(list.length,start+pageSize) + ' of ' + list.length : 'No records';
    btn('prev').disabled = !page;
    btn('next').disabled = start + pageSize >= list.length;
  }

  async function load(background = false) {
    if (!target || (!target.paper && !brokerVisible && !deps.watchlistOpen()) || (panel.hidden && (!background || deps.blocked()))) return;
    const id = ++sequence;
    clearTimer();
    reading = true;
    if (!background) {
      result('Loading…');
      btn('review').disabled = true;
      ui('list').hidden = true;
    }
    try {
      {
        const data = target.paper ? demoSnapshot(deps.demo) : await send<Snapshot>('snapshot', target);
        if (id !== sequence) return;
        if (!target.paper) {
          deps.onBrokerActivity(data);
          // A selected terminal can drive the watchlist with its trading bar hidden.
          if (!brokerVisible) return;
        }
        const previous=snapshot;
        snapshot = data;
        snapshotFailed = false;
        if(!target.paper) controls.update(data);
        if (panel.hidden) {
          if (!previous || previous.tickSize !== data.tickSize ||
              JSON.stringify(previous.orders) !== JSON.stringify(data.orders)) renderLines();
          return;
        }
        if (!draftQuote) fillPending();
        renderLines();
        ui('notices').textContent=data.notices?.join(' · ')??'';
        ui('money').textContent = 'Bal ' + data.balance + ' · Eq ' + data.equity + ' ' + data.currency;
        ui('quote').textContent = data.bid && data.ask ? 'Bid ' + data.bid + '   Ask ' + data.ask :
          'No exact quote for ' + target.symbol;
        input('volume').title = 'Min ' + data.minimum + ' · Step ' + data.step;
        btn('review').disabled = pending || !data.bid || !data.ask;
        if (background && tab!=='ticket' && previous && !ui('list').hidden) {
          const oldRows=tab==='positions'?previous.positions:previous.orders;
          const current=rows();
          if(oldRows.length===current.length && oldRows.every((row,i)=>row[0]===current[i][0] && row[3]===current[i][3])
            && JSON.stringify(previous.plans)===JSON.stringify(data.plans)) {
            panel.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((tr,i)=>{
              const row=current[page*pageSize+i];
              row?.forEach((v,j)=>{
                const text=j===8?(Number(v)?new Date(Number(v)*1000).toLocaleString():'GTC'):String(v);
                if(tr.cells[j+1]?.textContent!==text) tr.cells[j+1].textContent=text;
              });
            });
            oldRows.forEach((row,i)=>Object.assign(row,current[i]));
            if(tab==='positions') data.positions=oldRows;else data.orders=oldRows;
            return;
          }
        }
      }
      if (!background) result('');
      ui('list').hidden = tab === 'ticket';
      if (tab !== 'ticket') table();
    } catch (e) {
      if (id !== sequence) return;
      snapshot = undefined;
      if(!target?.paper) {
        deps.onBrokerActivity();
        controls.update();
      }
      if(panel.hidden && !snapshotFailed) deps.warn(message(e));
      snapshotFailed = true;
      btn('review').disabled = true;
      lines();
      ui('list').hidden = true;
      result(message(e), true);
    } finally {
      if (id === sequence) {
        reading = false;
        timer = window.setTimeout(() => {
          timer = undefined;
          if (!pending && !confirm.open && !document.hidden) void load(true);
        }, target && !target.paper && !brokerVisible ? 3000 : 1200);
      }
    }
  }
  function view(next: Tab) {
    tab = next;
    page = 0;
    for (const b of panel.querySelectorAll<HTMLElement>('[data-tab]')) b.setAttribute('aria-pressed',String(b.dataset.tab === tab));
    form.hidden = tab !== 'ticket';
    renderLines();
    void load();
  }
  for (const b of panel.querySelectorAll<HTMLElement>('[data-tab]')) b.onclick = () => view(b.dataset.tab as Tab);
  for (const delta of [-1,1]) btn(delta < 0 ? 'prev':'next').onclick = () => {
    if (reading) return;
    if (page + delta >= 0 && (page + delta) * pageSize < rows().length) {
      page += delta;
      table();
    }
    panel.querySelector('.desk-scroll')!.scrollTop = 0;
  };
  async function review(ticket: Ticket, orderSymbol?:string) {
    const version = ticketVersion;
    const context = target;
    if (!context || pending || deps.blocked()) return;
    if(context.paper) {
      if(!deps.demoActive() || context.symbol!==deps.symbol()) return;
      try {
        applyDemo(deps.demo,context.symbol,ticket);
        if(!ticket.ticket) {form.reset();fields();}
        result('Simulator updated');
        void load(true);
      } catch(err) {result(message(err),true,true);}
      return;
    }
    const request=orderSymbol ? {...context,symbol:orderSymbol} : context;
    const oneClick=controls.oneClick();
    const id = ++sequence;
    clearTimer();
    pending = true;
    btn('review').disabled = true;
    result('Checking with MT5…', false, !ticket.ticket);
    let submitted = false;
    try {
      const checked = await send<{token:string; margin_free:number; details:Record<string,string>;
        bid:number | null; ask:number | null}>('review', {...request,ticket});
      if (version !== ticketVersion || context !== target || id !== sequence || deps.blocked()) return;
      const account = context.account;
      const real = account.mode === 'Real';
      // Only skip the dialog if one-click was on before and after the MT5 check.
      if (!oneClick || !controls.oneClick()) {
        confirm.dataset.real = String(real);
        ui('heading').textContent = real ? 'Confirm real account trade' : 'Confirm MT5 ' + account.mode + ' trade';
        ui('summary').textContent = [
          account.company, name(account) + ' · ' + account.server, request.symbol + ' · ' + ticket.kind.replaceAll('_',' '),
          checked.bid && checked.ask && 'Bid ' + checked.bid + ' · Ask ' + checked.ask,
          checked.details.pending, checked.details.side && 'Position · ' + checked.details.side,
          ticket.ticket && 'Ticket #' + ticket.ticket, ticket.opposite && 'Against #' + ticket.opposite,
          checked.details.paired, ticket.volume && ticket.volume + ' lots', ticket.price && 'Entry ' + ticket.price +
            (ticket.expires?' · Expires '+ new Date(ticket.expires*1000).toLocaleString():' · Good till cancelled'),
          ticket.limit && 'Limit ' + ticket.limit,
          (!ticket.ticket || ['MODIFY','PROTECT'].includes(ticket.kind)) && 'SL ' + (ticket.sl ?? 'none') + ' · TP ' + (ticket.tp ?? 'none'),
          ticket.kind==='CLOSE' && 'Close ' + ticket.volume + ' of ' + (ticket.expected??ticket.volume) + ' lots · Stops managed exits',
          ticket.kind==='PLAN' && (ticket.trail || ticket.targets?.length ?
            'Replace local plan · Automatic execution without further prompts while bridge is running on this terminal.\nTrail distance '+(ticket.trail??'off')+'\n'+
            ticket.targets?.map(([price,lots])=>'Close '+lots+' lots at market when price reaches '+price).join('\n') : 'Stop all managed exits for this position'),
          ['BUY','SELL','CLOSE'].includes(ticket.kind) && 'Market execution · Fill price may change',
          'Review expires in 30 seconds.',
        ].filter(Boolean).join('\n');
        btn('send').textContent = real ? 'Confirm on real account' : ticket.kind==='PLAN'?'Confirm management':'Send to MT5';
        result('');
        confirm.returnValue = '';
        const approved = await new Promise<boolean>(resolve => {
          confirm.onclose = () => resolve(confirm.returnValue === 'send');
          confirm.showModal();
        });
        if (!approved || version !== ticketVersion || context !== target || id !== sequence || deps.blocked()) return;
      }
      submitted = true;
      result('Submitting once…');
      const response = await send<{order:number; deal:number; comment:string; partial:boolean; volume:number; price:number}>(
        'send', {...request, token:checked.token});
      const text = name(account) + ' · ' + (response.partial ? 'Partial fill · ' : '') +
        response.comment + ' · #' + (response.order || response.deal || ticket.ticket) +
        (response.price ? ' · ' + response.volume + ' lots @ ' + response.price : '');
      if (id !== sequence || context !== target) { deps.warn(text); return; }
      result(text);
      if (panel.hidden) deps.warn(text);
      if (!orderSymbol && !ticket.ticket && version === ticketVersion) { form.reset(); fields(); }
      return !response.partial;
    } catch (err) {
      if (!submitted && version !== ticketVersion) return;
      const text = message(err) + (submitted ? ' Verify the result in MT5 before retrying.' : '');
      if (id === sequence) {
        result(text, true, !submitted && !ticket.ticket);
        if (panel.hidden) deps.warn(text);
      }
      else if (submitted) deps.warn(text);
    } finally {
      pending = false;
      if (target) void load(true);
    }
  }
  kind.onchange = fields;
  form.addEventListener('input', event => {
    if (event.target instanceof HTMLInputElement) {
      const key = event.target.id.slice('desk-'.length);
      edited.add(key);
      if (key === 'price' || key === 'limit') fillPending();
      if (kind.value.includes('_')) renderLines();
    }
    ticketVersion++;
    if (reviewMessage) result('');
  });
  function readTicket() {
    const ticket: Ticket = {kind:kind.value, volume:input('volume').valueAsNumber};
    if(!input('expiry').disabled && input('expiry').value) ticket.expires=expiry(input('expiry'));
    for (const key of ['price','limit','sl','tp'] as const) {
      const field = input(key);
      if (!field.disabled && field.value) ticket[key] = field.valueAsNumber;
    }
    return ticket;
  }
  form.onsubmit = e => {
    e.preventDefault();
    void review(readTicket());
  };
  ui('back').onclick = () => confirm.close();
  ui('send').onclick = e => { if (e.isTrusted) confirm.close('send'); };
  ui('hide').onclick = () => hide();
  ui('refresh').onclick = () => view(tab);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !pending) void load(true);
  });
  function openPanel(paper:boolean) {
    panel.hidden=false;
    panel.dataset.paper=String(paper);
    view('ticket');
    drag.syncPosition();
  }
  get('ld-manage').onclick=()=>{
    if(target?.paper) {hide();return;}
    if(target || !deps.demoActive()) return;
    const local={path:'',login:0,server:'',company:'',mode:'Simulator'};
    target={paper:true,account:local,chart:local,symbol:deps.symbol()};
    form.reset();fields();
    snapshot=undefined;
    ui('name').textContent='SIM · '+target.symbol;
    ui('name').title='Local simulator';
    panel.dataset.real='false';
    openPanel(true);
  };
  return {
    tick:controls.tick,
    selected: () => !!target && !target.paper, sync, syncDemoLines,
    toggle() {
      if(target?.paper) {hide();return false;}
      if (!target) return false;
      sync();
      if (!target) return true;
      if (deps.blocked()) { deps.warn('Exit replay and wait for the live chart before trading.'); return true; }
      if (brokerVisible) hide(false);
      setBrokerVisible(!brokerVisible);
      if (!brokerVisible) sync();
      return true;
    },
  };
}
