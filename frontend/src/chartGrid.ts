import { profileKey } from './profileStorage';
import { Vela, DARK_THEME, LIGHT_THEME } from '@luxalgo/vela';
import { ensureUIHost } from '@luxalgo/vela/ui';
import { ChartContextMenu } from '@luxalgo/vela/widget';
import { createRawChartingDataProvider, RawChartingLiveBridge, stripProviderPrefix } from './rawChartingProvider';
import { createOhlcStatusline, type OhlcStatuslineHandle } from './ohlcStatusline';
import { ParallelPineEngine } from './parallelPineEngine';
import { api, type Mt5Status } from './api';
import { LEGACY_CHART_NOTE_DRAWING_TYPE } from './chartNoteOverlay';
import { placeMenu } from './panels';

type State = {symbol:string; tf:string; theme:string; zone:string; terminal?:string|null; status:Mt5Status|null};
type DrawingDoc = ReturnType<Vela['drawings']['toJSON']>;
type DrawingStorage = {ready:(symbol:string)=>boolean; save:()=>void; error:()=>void};
type Cell = { root:HTMLElement; chart?:Vela; bridge?:RawChartingLiveBridge; symbol: string; tf:string;
  slot?:number; drawingKey?:string; applying?:boolean;
  frame?:HTMLIFrameElement; input?:HTMLInputElement; interval?:HTMLSelectElement; state?:State; ready?:boolean };

export function applyPriceStyle(chart:Vela, choice:string) {
  if (choice==='hollow' || choice==='candles') {
    chart.renderer.applyConfig({candles:choice==='hollow'?{bodyVisible:false,borderVisible:true}:{bodyVisible:true}});
    chart.renderer.set('priceStyle','candles');
  } else chart.renderer.set('priceStyle',choice);
}

function copyAppearance(primary:Vela, pane:Vela) {
  const config = structuredClone(primary.renderer.getConfig()) as Record<string,unknown>;
  // Series IDs belong to each renderer. Keep the pane's own stacking order.
  delete config.stacking;
  delete config.attribution;
  pane.renderer.applyConfig(config);
  pane.renderer.set('attribution',false);
}

function copyIndicators(primary:Vela, pane:Vela) {
  for (const h of primary.indicators()) {
    try {
      const inputs=structuredClone(h.inputValues());
      const copy=h.nativeType ? pane.addNativeIndicator(h.nativeType,{inputs}) :
        h.source ? pane.addIndicator(h.source,{id:h.id,inputs,props:structuredClone(h.propValues())}) : null;
      if (copy && !h.visible) copy.setVisible(false);
    } catch (error) {
      console.warn('Unable to copy indicator',h.title,error);
    }
  }
}

// Separate renderer registries prevent secondary panes from capturing primary trade/notes layers.
export async function startLinkedPane() {
  const frame = window.frameElement!;
  const params = new URLSearchParams(location.search);
  const symbol = params.get('symbol')!, tf = params.get('tf')!;
  const host = document.createElement('div');
  const nav=document.getElementById('chart-nav-bar')!;
  host.id='chart-container';
  document.body.replaceChildren(host);
  function theme(dark:boolean) {
    document.documentElement.classList.toggle('dark',dark);
    document.documentElement.classList.toggle('light',!dark);
    ensureUIHost(host,dark?DARK_THEME:LIGHT_THEME);
  }
  theme(params.get('theme')==='dark');
  const bridge = new RawChartingLiveBridge(symbol,tf);
  bridge.setWatchlistActive(false);
  const chart = new Vela(host, { symbol:'rawcharting:'+symbol, timeframe:tf, live:true, bars:1200, volume:false,
    theme:params.get('theme') === 'dark' ? 'dark' : 'light', drawings:{toolbar:false,clearOnSymbolChange:true} });
  chart.renderer.set('attribution',false);
  const pine = new ParallelPineEngine();
  chart.registerEngine('pine',pine);
  chart.data.registerProvider('rawcharting', createRawChartingDataProvider(bridge));
  let status:Mt5Status|null=null;
  const market=()=>stripProviderPrefix(chart.market.symbol || symbol);
  const line=createOhlcStatusline({
    container:host,chart,getStatus:()=>status,
    getMarket:()=>({symbol:market(),timeframe:chart.market.timeframe || tf,
      digits:bridge.hasDigits(market())?bridge.getDigits(market()):null,description:bridge.getDescription(market())}),
    getLatestRawBar:()=>bridge.getLatestBar(market(),chart.market.timeframe || tf),
  });
  bridge.onStatus(value=>{status=value;line.refreshStatus();});
  frame.addEventListener('pane-status',e=>{
    status=(e as CustomEvent<Mt5Status|null>).detail;
    line.refreshStatus();
  });
  bridge.onSymbolMeta(()=>line.refreshMarket());
  host.append(nav);
  function chartKey(key:string) {
    chart.renderer.focus();
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  }
  function resetView() {
    chart.renderer.set('autoScale',true);
    chartKey('0');
  }
  document.getElementById('nav-reset-view-btn')!.onclick=resetView;
  document.getElementById('nav-zoom-in-btn')!.onclick=()=>chartKey('+');
  document.getElementById('nav-zoom-out-btn')!.onclick=()=>chartKey('-');
  document.getElementById('nav-pan-left-btn')!.onclick=()=>chart.panBy(-0.2);
  document.getElementById('nav-pan-right-btn')!.onclick=()=>chart.panBy(0.2);
  const menu=new ChartContextMenu(host,{
    resetView,
    timezone:()=> (chart.renderer.getConfig() as any).timeScale.timezone,
    setTimezone:zone=>chart.renderer.applyConfig({timeScale:{timezone:zone}}),
    getContext:()=>({chart} as any),
  });
  menu.onChart(chart);
  frame.addEventListener('pane-theme',e=>theme((e as CustomEvent).detail==='dark'));
  const event = (type:string) => frame.dispatchEvent(new CustomEvent(type,{detail:{chart,bridge,line}}));
  chart.on('data:unavailable',()=>event('pane-error'));
  chart.on('load:end',()=>event('pane-loaded'));
  bridge.connect();
  window.addEventListener('pagehide',()=>{
    menu.destroy();line.destroy();bridge.destroy();chart.destroy();pine.terminateAll();
  },{once:true});
  document.addEventListener('visibilitychange',()=>bridge.setTabVisible(!document.hidden));
  await chart.ready();
  event('pane-ready');
}

export function initGrid(primary:Vela, primaryLine:OhlcStatuslineHandle, current:()=>State, storage:DrawingStorage) {
  const box = document.getElementById('chart-grid-options')!;
  const button = document.getElementById('chart-grid-btn')!;
  const count = box.querySelector('select')!;
  const checks = [...box.querySelectorAll<HTMLInputElement>(':scope > label > input')];
  const [symbols,intervals,cursors,ranges,drawings] = checks;
  const ownSection=box.querySelector<HTMLElement>('.grid-own-tools')!;
  const ownList=ownSection.querySelector('div')!;
  const independent = new Set<number>();
  const viewport = document.querySelector<HTMLElement>('.chart-viewport')!;
  const stage = viewport.parentElement!;
  const main:Cell = {root:viewport,chart:primary,...current(),ready:true};
  let cells = [main];
  let driver = main;
  let scheduled = 0;
  const key = 'rawcharting.grid.v1';
  let saved: {symbol:string;tf:string}[] = [];
  try {
    const prior = JSON.parse(localStorage.getItem(key) || '{}');
    if (Array.isArray(prior.cells)) saved = prior.cells.slice(0,3);
    if (Array.isArray(prior.independent)) for(const index of prior.independent) independent.add(index);
    checks.forEach((c,i)=> c.checked = prior.sync?.[i] ?? c.checked);
    count.value = String(saved.length+1);
  } catch { count.value='1'; }

  function save() {
    saved = cells.slice(1).map(c=>({symbol:c.symbol,tf:c.tf}));
    try { localStorage.setItem(key, JSON.stringify({cells:saved,sync:checks.map(c=>c.checked),independent:[...independent]})); } catch {}
  }
  const privateKey=(c:Cell)=>profileKey('rawcharting.grid.drawings.v1.'+c.slot+'.'+c.symbol);
  const sharedKey=(symbol:string)=>'shared:'+symbol;
  const docs=new Map<string,DrawingDoc>();
  const pending=new Set<string>();
  const legacyNotes=new Map<string,unknown[]>();
  const empty=():DrawingDoc=>({version:1,drawings:[]});
  function loadOtherSymbol(symbol:string) {
    if(pending.has(symbol)) return;
    pending.add(symbol);
    void api.getDrawings(symbol).then(data=>{
      if(symbol===main.symbol || !cells.some(c=>c.symbol===symbol)) return;
      const isNote=(item:unknown)=>(item as {type?:string})?.type===LEGACY_CHART_NOTE_DRAWING_TYPE;
      legacyNotes.set(symbol,data.drawings.filter(isNote));
      docs.set(sharedKey(symbol),{version:1,drawings:data.drawings.filter(d=>!isNote(d)),groups:data.groups} as DrawingDoc);
      mirror();
    }).catch(()=>{
      for(const c of cells.slice(1)) if(c.symbol===symbol) c.root.dataset.status='Could not load drawings';
    }).finally(()=>pending.delete(symbol));
  }
  function saveOtherSymbol(symbol:string,doc:DrawingDoc) {
    docs.set(sharedKey(symbol),doc);
    void api.saveDrawings(symbol,[...doc.drawings,...legacyNotes.get(symbol)??[]],doc.groups).catch(storage.error);
  }
  function readLocal(key:string) {
    try {
      const saved=JSON.parse(localStorage.getItem(key) || 'null');
      if(Array.isArray(saved?.doc?.drawings)) return saved as {doc:DrawingDoc;private?:boolean};
    } catch { /* Ignore unreadable pane data. */ }
  }
  function publish(symbol:string,doc:DrawingDoc) {
    if(symbol===main.symbol) {
      if(!storage.ready(symbol)) return;
      primary.drawings.fromJSON(doc);
      storage.save();
    } else saveOtherSymbol(symbol,doc);
  }
  function saveEdits(c:Cell) {
    if(!c.ready || !c.chart || !c.drawingKey || c.applying) return;
    const doc=c.chart.drawings.toJSON();
    if(c.drawingKey===sharedKey(c.symbol)) {
      publish(c.symbol,doc);
      mirror();
    } else {
      docs.set(c.drawingKey,doc);
      try { localStorage.setItem(c.drawingKey,JSON.stringify({doc,private:true})); }
      catch { storage.error(); }
    }
  }
  function mirror():void {
    for(const c of cells.slice(1)) {
      if(!c.ready || !c.chart) continue;
      const local=privateKey(c);
      const key=drawings.checked?sharedKey(c.symbol):local;
      let doc:DrawingDoc;
      if(!drawings.checked) {
        doc=docs.get(local)??readLocal(local)?.doc??empty();
      } else {
        if(c.symbol===main.symbol) {
          if(!storage.ready(c.symbol)) continue;
          doc=primary.drawings.toJSON();
        } else {
          const other=docs.get(key);
          if(!other) { loadOtherSymbol(c.symbol); continue; }
          doc=other;
        }
        // Import drawings saved by the old one-way mirror once, without colliding with dw-* IDs.
        const old=c.drawingKey!==key && readLocal(local);
        if(old && !old.private && old.doc.drawings.length) {
          const byId=new Map(doc.drawings.map(d=>[d.id,d]));
          for(const d of old.doc.drawings) {
            const id=d.id.startsWith('primary:')?d.id.slice(8):'pane-'+c.slot+'-'+d.id;
            byId.set(id,{...d,id});
          }
          doc={...doc,drawings:[...byId.values()]};
          c.drawingKey=key;
          publish(c.symbol,doc);
          try { localStorage.removeItem(local); } catch { storage.error(); }
          return mirror();
        }
      }
      c.drawingKey=key;
      if(JSON.stringify(c.chart.drawings.toJSON())===JSON.stringify(doc)) continue;
      c.applying=true;
      try { c.chart.drawings.fromJSON(doc); }
      finally { c.applying=false; }
    }
  }
  function clearPanes() {
    let changed=false;
    const cleared=new Set<string>();
    for(const c of cells.slice(1)) {
      const local=privateKey(c);
      if(c.chart?.drawings.all().length || readLocal(local)?.doc.drawings.length) changed=true;
      docs.delete(local);
      try { localStorage.removeItem(local); } catch { storage.error(); }
      if(c.symbol!==main.symbol && !cleared.has(c.symbol) && docs.get(sharedKey(c.symbol))?.drawings.length) {
        saveOtherSymbol(c.symbol,empty());
        cleared.add(c.symbol);
        changed=true;
      }
      c.applying=true;
      try { c.chart?.drawings.clear(); }
      finally { c.applying=false; }
    }
    return changed;
  }
  function align(source:Cell) {
    if (!ranges.checked || !source.chart || cells.length < 2) return;
    const r = source.chart.getVisibleRange();
    if (!r || r.to <= r.from) return;
    for (const c of cells) if (c !== source && c.ready) c.chart?.setVisibleRange(r);
  }
  // Share the armed tool, never the in-progress drawing or its anchors.
  let syncingTools=false;
  function syncTools(source:Cell) {
    if(syncingTools || !source.chart || !cells.includes(source) || independent.has(cells.indexOf(source))) return;
    const tool=source.chart.drawings.getTool(), mode=source.chart.drawings.getMode();
    syncingTools=true;
    try {
      for(const [index,{chart}] of cells.entries()) {
        if(!chart || chart===source.chart || independent.has(index)) continue;
        const target=chart.drawings;
        if(target.getTool()!==tool) target.setTool(tool);
        if(target.getMode()!==mode) target.setMode(mode);
      }
    } finally { syncingTools=false; }
  }
  function inheritTool(cell:Cell) {
    const source=cells.find((other,i)=>other!==cell && other.chart && !independent.has(i));
    if(source) syncTools(source);
  }
  let syncingToolSettings=false;
  function syncToolSettings(source:Cell,kind:'defaults'|'templates') {
    if(syncingToolSettings || !source.chart || !cells.includes(source)) return;
    syncingToolSettings=true;
    try {
      const next=kind==='defaults' ? source.chart.drawings.toolDefaults() : source.chart.drawings.toolTemplates();
      for(const other of cells) {
        if(other===source || !other.chart) continue;
        if(kind==='defaults') other.chart.drawings.setToolDefaults(next);
        else other.chart.drawings.setToolTemplates(next);
      }
    } finally { syncingToolSettings=false; }
  }
  function renderToolOptions() {
    ownSection.hidden=cells.length===1;
    ownList.replaceChildren();
    cells.forEach((cell,i)=>{
      const label=document.createElement('label');
      const input=document.createElement('input');
      input.type='checkbox';
      input.checked=independent.has(i);
      input.onchange=e=>{
        e.stopPropagation();
        if(input.checked) {
          independent.add(i);
          cell.chart?.drawings.setTool(null);
          cell.chart?.drawings.setMode(null);
        } else {
          independent.delete(i);
          inheritTool(cell);
        }
        save();
      };
      label.append(input,' ',i===0?'Main chart':'Chart '+(i+1),' · '+cell.symbol+' '+cell.tf);
      ownList.append(label);
    });
  }
  function bind(c:Cell) {
    const chart = c.chart!;
    chart.on('drawing:tool',()=>syncTools(c));
    chart.on('drawing:mode',()=>syncTools(c));
    chart.on('drawing:defaults',()=>syncToolSettings(c,'defaults'));
    chart.on('drawing:templates',()=>syncToolSettings(c,'templates'));
    const drive = () => {driver=c;};
    const area = c.frame?.contentDocument?.body ?? c.root;
    if(c!==main) {
      for(const event of ['drawing:created','drawing:edited','drawing:removed','drawing:history','drawing:groups'] as const)
        chart.on(event,()=>saveEdits(c));
    }
    area.addEventListener('pointermove',drive,true);
    area.addEventListener('pointerdown',drive,true);
    area.addEventListener('wheel',drive,{capture:true,passive:true});
    chart.renderer.onCrosshairMove(e=>{
      if (!cursors.checked || cells.length < 2) return;
      for (const other of cells) if (other!==c) {
        other.chart?.renderer.setExternalCrosshair(e.time, c.symbol===other.symbol ? e.price : null);
      }
    });
    chart.on('viewport:changed',()=>{
      if (driver !== c || !ranges.checked || scheduled || cells.length===1) return;
      scheduled = requestAnimationFrame(()=>{scheduled=0; if (driver===c) align(c);});
    });
  }
  function sync() {
    const s=current();
    if(main.symbol!==s.symbol) docs.delete(sharedKey(s.symbol));
    main.symbol=s.symbol;
    main.tf=s.tf;
    for (const c of cells.slice(1)) {
      if (symbols.checked) c.symbol=s.symbol;
      if (intervals.checked) c.tf=s.tf;
      if (document.activeElement!==c.input && c.input!.value!==c.symbol) c.input!.value=c.symbol;
      if (![...c.interval!.options].some(o=>o.value===c.tf)) c.interval!.add(new Option(c.tf,c.tf));
      if(c.interval!.value!==c.tf) c.interval!.value=c.tf;
      if (!c.chart || !c.bridge) continue;
      const previous=c.state;
      if(previous?.status!==s.status)
        c.frame!.dispatchEvent(new CustomEvent('pane-status',{detail:s.status}));
      if (previous?.theme!==s.theme) {
        c.frame!.dispatchEvent(new CustomEvent('pane-theme',{detail:s.theme}));
        c.chart.setTheme(s.theme==='dark'?'dark':'light');
        copyAppearance(primary,c.chart);
      }
      if (previous?.zone!==s.zone) c.chart.renderer.applyConfig({timeScale:{timezone:s.zone}} as any);
      c.state={...s,symbol:c.symbol,tf:c.tf};
      if (previous?.terminal!==s.terminal || previous?.symbol!==c.symbol || previous.tf!==c.tf) {
        if (previous?.terminal!==s.terminal) c.bridge.clearAllCaches();
        c.bridge.setActiveMarket(c.symbol,c.tf);
        c.ready=false;
        c.drawingKey=undefined;
        c.root.dataset.status='Loading…';
        const state=c.state;
        void c.chart.setMarket({symbol:'rawcharting:'+c.symbol,timeframe:c.tf,bars:1200}).then(()=>{
          if (c.state?.symbol!==state.symbol || c.state.tf!==state.tf || !cells.includes(c)) return;
          c.ready=true;
          if (c.root.dataset.status==='Loading…') c.root.dataset.status='';
          mirror(); align(main);
        }).catch(()=>{
          if (c.state === state && cells.includes(c)) c.root.dataset.status='Unavailable';
        });
      }
    }
  }
  function add(index:number) {
    const s=current();
    const symbol = symbols.checked ? s.symbol : saved[index]?.symbol || s.symbol;
    const tf = intervals.checked ? s.tf : saved[index]?.tf || ['15m','1h','4h'].filter(t=>t!==s.tf).concat('1D')[index];
    const root=document.createElement('div');
    root.className='grid-pane';
    root.dataset.status='Loading…';
    root.innerHTML=`<header>
      <input aria-label="Pane symbol" title="Change this symbol and unlink symbol sync">
      <select aria-label="Pane timeframe" title="Change this timeframe and unlink timeframe sync"></select>
      <select aria-label="Pane chart style"></select>
      <button type="button" data-draw aria-pressed="false" title="Toggle drawing tools for this chart">Draw</button>
      <button type="button" data-copy title="Copy the main chart’s current appearance">Copy style</button>
      <button type="button" data-clear aria-label="Clear drawings on all charts" title="Clear drawings on all charts and keep notes"></button>
      <button type="button" data-settings aria-label="Pane chart settings" title="Chart settings"></button>
    </header><iframe title="Linked chart"></iframe>`;
    const frame=root.querySelector('iframe')!,input=root.querySelector('input')!,interval=root.querySelector('select')!;
    const cell:Cell={root,frame,input,interval,symbol,tf,slot:index,state:{...s,symbol,tf}};
    const settings=root.querySelector<HTMLButtonElement>('[data-settings]')!;
    const clear=root.querySelector<HTMLButtonElement>('[data-clear]')!;
    const bin=document.getElementById('clear-drawings-only-btn')!;
    clear.append(bin.querySelector('svg')!.cloneNode(true));
    clear.onclick=()=>bin.click();
    const draw=root.querySelector<HTMLButtonElement>('[data-draw]')!;
    const copy=root.querySelector<HTMLButtonElement>('[data-copy]')!;
    const style=root.querySelector<HTMLSelectElement>('[aria-label="Pane chart style"]')!;
    settings.append(document.querySelector('#chart-settings-btn svg')!.cloneNode(true));
    for(const b of document.querySelectorAll<HTMLButtonElement>('.chart-style-item[data-style]'))
      style.add(new Option(b.firstElementChild!.textContent!,b.dataset.style));
    const refreshStyle=()=>{
      const cfg=cell.chart!.renderer.getConfig() as {series:{style:string};candles:{bodyVisible:boolean}};
      style.value=cfg.series.style==='candles' && !cfg.candles.bodyVisible?'hollow':cfg.series.style;
    };
    for(const b of [settings,draw,copy,style]) b.disabled=true;
    settings.onclick=()=>cell.chart?.renderer.openSettings();
    style.onchange=()=>applyPriceStyle(cell.chart!,style.value);
    draw.onclick=()=>{
      const show=draw.getAttribute('aria-pressed')!=='true';
      draw.setAttribute('aria-pressed',String(show));
      cell.chart!.drawings.showToolbar(show);
      if(!show && independent.has(cells.indexOf(cell))) {
        cell.chart!.drawings.setTool(null);
        cell.chart!.drawings.setMode(null);
      }
      cell.chart!.renderer.focus();
    };
    cells.push(cell);
    for (const t of ['1m','5m','15m','30m','1h','4h','1D','1W']) interval.add(new Option(t,t));
    input.onchange=()=>{
      const next=input.value.trim() || cell.symbol;
      if(next!==cell.symbol) symbols.checked=false;
      cell.symbol=next;sync();save();
    };
    input.onkeydown=e=>{if (e.key==='Enter') input.blur();};
    interval.onchange=()=>{intervals.checked=false;cell.tf=interval.value;sync();save();};
    frame.addEventListener('pane-error',()=>{root.dataset.status='Unavailable';});
    frame.addEventListener('pane-loaded',()=>{root.dataset.status='';});
    frame.addEventListener('pane-ready',e=>{
      if(!cells.includes(cell)) return;
      const {chart,bridge,line}=(e as CustomEvent<{chart:Vela;bridge:RawChartingLiveBridge;line:OhlcStatuslineHandle}>).detail;
      Object.assign(cell,{chart,bridge,ready:true});
      const copyStyle=()=>{
        copyAppearance(primary,chart);
        line.setVisible(primaryLine.isVisible());
      };
      copy.onclick=copyStyle;
      copyStyle();
      copyIndicators(primary,chart);
      chart.renderer.onConfigChanged(refreshStyle);
      chart.on('priceStyle:change',()=>queueMicrotask(refreshStyle));
      refreshStyle();
      for(const b of [settings,draw,copy,style]) b.disabled=false;
      root.dataset.ready='true';
      if (root.dataset.status==='Loading…') root.dataset.status='';
      cell.state!.zone='';
      cell.state!.status=null;
      const savedDefaults=primary.drawings.toolDefaults();
      const savedTemplates=primary.drawings.toolTemplates();
      if(Object.keys(savedDefaults).length>0) chart.drawings.setToolDefaults(savedDefaults);
      if(Object.keys(savedTemplates).length>0) chart.drawings.setToolTemplates(savedTemplates);
      bind(cell);sync();mirror();align(main);inheritTool(cell);
    });
    frame.src='/?'+new URLSearchParams({linkedChart:'1',symbol,tf,theme:s.theme});
    stage.append(root);
  }
  function layout() {
    const n=Number(count.value);
    while (cells.length>n) cells.pop()!.root.remove();
    while (cells.length<n) add(cells.length-1);
    stage.dataset.panes=String(n);
    driver=main;
    button.classList.toggle('active',n>1);
    for (const c of cells) c.chart?.renderer.setExternalCrosshair(null);
    sync();save();mirror();
    renderToolOptions();
    requestAnimationFrame(()=>{for (const c of cells) c.chart?.resize();align(main);});
  }
  box.ontoggle=()=>{
    renderToolOptions();
    const r=button.getBoundingClientRect();
    box.style.left=Math.max(8,Math.min(innerWidth-250,r.left))+'px';
    placeMenu(box,r);
  };
  box.onchange=layout;
  bind(main);
  primary.on('market:changed',sync);
  primary.on('theme:changed',sync);
  primary.on('load:end',()=>{sync();align(main);});
  for (const event of ['drawing:created','drawing:edited','drawing:removed','drawing:history','drawing:groups'] as const)
    primary.on(event,()=>{if(cells.length>1) mirror();});
  layout();
  return {sync, mirror, clearPanes, destroy(){cancelAnimationFrame(scheduled);for(const c of cells.slice(1)) c.root.remove();}};
}
