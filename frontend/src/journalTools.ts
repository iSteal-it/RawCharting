import { saveReview, profileKey } from './profileStorage';
import { createPager, pageRange, TRADE_PAGE_SIZE } from './journalPager';
import type { JournalEntry, JournalCustomFieldDef } from './api';
import { computeJournalAnalytics, formatJournalPnl, getJournalEntryEffectiveTime, toLocalDateKey, type JournalStore } from './journalStore';
import { buildSetupUnits } from './journalSetup';
import { tradePips } from './journalPips';
import { matchesTrade, readReview, reviewFields, reviewValue, type Filter } from './journalReview';
import { backupBook, restoreBook, mt4Archive, type Archive } from './journalArchive';
import { replayBars, replayFrames, showTradeReplay, type ReplayFrame } from './journalReplay';
import type { Candle } from './journalReview';
import {simulate} from './journalWhatIf';
import './journalTools.css';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function field(parent: HTMLElement, label: string, value = '', type = 'text') {
  const line = el('label', label);
  const input = el('input');
  input.type = type;
  input.value = value;
  line.append(input);
  parent.append(line);
  return input;
}
function select(parent: HTMLElement, label: string, values: string[], value = '', empty = 'All') {
  const line = el('label', label);
  const input = el('select');
  if (empty) input.add(new Option(empty,''));
  for (const name of values) input.add(new Option(name,name));
  if (value) input.value = value;
  line.append(input);
  parent.append(line);
  return input;
}
function grid(parent: HTMLElement) {
  const node = el('div');
  node.className = 'jt-grid';
  parent.append(node);
  return node;
}

export function initReviewTools(store: JournalStore, rowsForAccount: () => JournalEntry[],
    zone: () => string, currency: () => string, redraw: () => void, appendTemplate?: (text:string)=>void) {
  const applied = new Map<string, Filter>();
  const id = () => store.getActiveJournalId();
  const filter = () => applied.get(id()) || {};
  const active = () => Object.values(filter()).some(Boolean);
  const clear = () => { applied.delete(id()); redraw(); };
  let modal: HTMLDialogElement | undefined;

  function open(initial='Filters') {
    const jid = id();
    const prefs = readReview(jid);
    const settings = store.getSettings();
    const rows = rowsForAccount();
    const tz = zone(), ccy = currency();
    const closed = rows.filter(e=>['win','loss','breakeven'].includes(e.status));
    const money = (n:number|null) => formatJournalPnl(n,false,ccy);
    const dialog = modal = el('dialog');
    dialog.className = 'bd-settings jt-dialog';
    dialog.setAttribute('aria-label','Journal tools');
    const header = el('header');
    const close = el('button','×');
    close.setAttribute('aria-label','Close');
    close.onclick = () => dialog.close();
    header.append(el('h2','Journal tools · '+store.getActiveJournal()?.name),close);
    const tabs = el('nav');
    const body = el('div');
    body.className = 'bd-body';
    const status = el('output');
    status.setAttribute('role','status');
    dialog.append(header,tabs,body,status);
    document.body.append(dialog);
    dialog.onclose = () => {
      if (modal === dialog) modal = undefined;
      dialog.remove();
    };
    dialog.onclick = ev => { if(ev.target === dialog) dialog.close(); };
    const guard = () => {
      if (jid !== id()) throw Error('Journal changed. Reopen Journal tools.');
    };
    function save() {
      guard();
      saveReview(jid, prefs);
      status.textContent = 'Saved for this journal on this browser.';
      redraw();
    }
    function button(parent: HTMLElement, text: string, handler: ()=>unknown) {
      const b = el('button',text);
      b.type = 'button';
      b.onclick = async () => {
        b.disabled = true;
        status.textContent = '';
        try { guard(); await handler(); }
        catch(e) { status.textContent = e instanceof Error ? e.message : 'Could not complete action.'; }
        finally { b.disabled = false; }
      };
      parent.append(b);
      return b;
    }
    function table(head: string[], lines: string[][]) {
      pagedTable(head, lines.length, i => lines[i]);
    }
    function pagedTable(head: string[], count: number, getRow: (i: number) => string[]) {
      const t = el('table');
      const header = t.createTHead().insertRow();
      header.append(...head.map(cell => el('th', cell)));
      const data = t.createTBody();
      const pager = createPager(head[0], drawPage);
      function drawPage(requested: number) {
        const { page, pages, start, end } = pageRange(count, requested);
        data.replaceChildren();
        for (let i = start; i < end; i++) {
          data.insertRow().append(...getRow(i).map(cell => el('td', cell)));
        }
        pager.update(page, pages);
      }
      drawPage(0);
      if (!pager.node.hidden) body.append(pager.node);
      body.append(t);
    }
    const named = (input: HTMLInputElement) => {
      const key = input.value.trim();
      if (!key || key in Object.prototype || key.length>64) throw Error('Choose a name of 1–64 characters.');
      return key;
    };
    const saveDefs = async (defs:JournalCustomFieldDef[])=>{
      const current = store.getSettings().custom_field_defs || [];
      const merged = [...current];
      for(const def of defs) {
        const i = merged.findIndex(d=>d.key.toLowerCase()===def.key.toLowerCase());
        if (i<0) merged.push(def);
        else if (def.key==='Playbook' && merged[i].type==='select')
          merged[i]={...merged[i],options:[...new Set([...(merged[i].options || []), ...def.options || []])]};
      }
      if (merged.length > 60 || merged.some(d => (d.options?.length ?? 0) > 50))
        throw Error('The journal supports up to 60 custom fields and 50 options per field.');
      await store.saveFieldSettings({custom_field_defs:merged});
      guard();
      status.textContent='Fields ready in the trade editor. Enable additional cards in Customize.';
      redraw();
    };

    function filters(values:Filter=filter()) {
      body.replaceChildren(el('p','Filter dashboard charts, cards and breakdowns within the selected journal range. Account balance, TWR and cash flows are omitted from filtered results.'));
      const controls = grid(body);
      const fields:Record<string,HTMLInputElement|HTMLSelectElement> = {};
      for (const k of ['from','to']) fields[k] = field(controls,k==='from'?'From':'Through',values[k],'date');
      const add = (k:string,label:string,options:string[])=>{
        const choices = [...new Set([...options,values[k]].filter(Boolean))].sort();
        if (!choices.length) return;
        if (choices.length <= TRADE_PAGE_SIZE) {
          fields[k] = select(controls, label, choices, values[k]);
          return;
        }
        // Free-text fields such as trade reasons can have one distinct value per trade.
        const box = el('div');
        const search = field(box, 'Find ' + label, '', 'search');
        const choice = fields[k] = select(box, label, []);
        const pager = createPager(label, page => draw(page));
        box.append(pager.node);
        controls.append(box);
        let matches = choices;
        function draw(requested: number, initial = '') {
          const { start, end, pages, page } = pageRange(matches.length, requested);
          choice.replaceChildren(new Option('All', ''), ...matches.slice(start, end).map(v => new Option(v, v)));
          choice.value = initial;
          pager.update(page, pages);
        }
        search.oninput = () => {
          const text = search.value.trim().toLowerCase();
          matches = choices.filter(v => v.toLowerCase().includes(text));
          draw(0);
        };
        const val = values[k];
        const idx = val ? choices.indexOf(val) : -1;
        draw(idx >= 0 ? Math.floor(idx / TRADE_PAGE_SIZE) : 0, idx >= 0 ? val : '');
      };
      for (const key of ['symbol','side','status','session','emotion','timeframe','reason','source'] as const)
        add(key,key[0].toUpperCase()+key.slice(1),rows.map(e=>e[key] || ''));
      add('tag','Tag',rows.flatMap(e=>e.tags));
      for (const key of new Set([...rows.flatMap(e=>Object.keys(e.custom_fields||{})), ...Object.keys(values).filter(k=>k.startsWith('field.')).map(k=>k.slice(6))]))
        add('field.'+key,key,rows.map(e=>e.custom_fields?.[key]||''));
      const current = () => {
        const f = Object.fromEntries(Object.entries(fields).filter(([,i])=>i.value).map(([k,i])=>[k,i.value]));
        if(f.from && f.to && f.from>f.to) throw Error('Start date must precede the end date.');
        return f;
      };
      button(body,'Apply filters',()=>{ applied.set(jid,current()); dialog.close(); redraw(); });
      button(body,'Clear filters',()=>{ clear(); filters({}); });
      body.append(el('h3','Saved views'));
      const name = field(body,'View name');
      button(body,'Save view',()=>{ prefs.saved[named(name)] = current(); save(); filters(current()); });
      for(const [key,value] of Object.entries(prefs.saved)) {
        const row = el('div');
        button(row,key,()=>filters(value));
        button(row,'Remove',()=>{ delete prefs.saved[key]; save(); filters(current()); });
        body.append(row);
      }
    }
    function whatIf(){
      const setupOn = !(settings.hidden_builtin_fields ?? []).includes('setup');
      const base=closed.filter(e=>matchesTrade(e,filter(),tz) && Number.isFinite(e.pnl));
      body.append(el('p','Simulate skipping entries in the '+(active()?'filtered ':'')+'journal range. Leave any rule blank to ignore it. Your trades stay unchanged.'));
      const controls=grid(body);
      const cap=field(controls,setupOn?'Max setups per day':'Max entries per day','','number');
      const streak=field(controls,'Stop after consecutive losses','','number');
      const limit=field(controls,'Daily net loss limit ('+ccy+')','','number');
      cap.min=streak.min='1';limit.step='0.01';limit.min='0.01';
      const session=select(controls,'Keep session',[...new Set(base.map(e=>e.session).filter(Boolean))]);
      const skip=select(controls,'Skip weekday',['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'],'','None');
      const exclude=field(controls,'Exclude tag, emotion or field containing');
      exclude.placeholder='e.g. FOMO';
      const info=el('p');
      function draw(){
        if(![cap,streak,limit].every(i=>i.reportValidity()))return;
        const {kept,reasons}=simulate(base,tz,{cap:+cap.value,losses:+streak.value,limit:+limit.value,
          session:session.value,skip:skip.value,exclude:exclude.value},setupOn);
        const [a,b]=[base,kept].map(rows=>computeJournalAnalytics(rows,{timeZone:tz,hiddenFields:settings.hidden_builtin_fields}));
        const metrics=(r:typeof a)=>[String(r.closedCount),money(r.netPnl),r.winRatePct==null?'—':r.winRatePct+'%',
          money(r.avgPnl),money(-r.maxDrawdown),r.profitFactor===Infinity?'∞':r.profitFactor?.toFixed(2)??'—'];
        const left=metrics(a),right=metrics(b);
        body.querySelector('table')?.remove();
        table(['Metric','Actual','What if'],[setupOn?'Closed setups':'Closed trades','Net P&L','Win rate',setupOn?'Avg setup':'Avg trade','Max drawdown','Profit factor'].map((m,i)=>[m,left[i],right[i]]));
        info.textContent=base.length?'Net change '+money(b.netPnl-a.netPnl)+' · '+(base.length-kept.length)+' skipped  '+[...reasons].map(([k,v])=>k+' × '+v).join(' · '):'No closed trades with P&L in this selection.';
      }
      button(body,'Run scenario',draw);
      body.append(el('p','Only closed trades with P&L count. Stops block new entries until midnight in '+tz+'. Each partial exit counts toward stops. Linked MT5 exits share one entry. Existing trades keep their actual results. Labels may reflect hindsight.'),
        el('p',base.filter(e=>!e.open_time).length+' trades use journal time for entry. Simultaneous entries precede exits.'),info);
      controls.oninput=()=>{body.querySelector('table')?.remove(); info.textContent='Run to update results.';};
      draw();
    }
    function compare() {
      const setupOn = !(settings.hidden_builtin_fields ?? []).includes('setup');
      const pool = setupOn ? buildSetupUnits(closed, tradePips).closed : closed;
      body.append(el('p','Compare two periods within the journal range. Active dashboard filters other than dates apply to both.'));
      const controls = grid(body);
      const dates = [...new Set(pool.map(e=>toLocalDateKey(getJournalEntryEffectiveTime(e),tz)))].sort();
      const midpoint = Math.floor(dates.length/2);
      const ranges = ['A','B'].map((label,i)=>[
        field(controls,label+' · From',dates[i?midpoint:0],'date'),
        field(controls,label+' · Through',dates[i?dates.length-1:Math.max(0,midpoint-1)],'date')]);
      const draw = ()=>{
        const reports = ranges.map(([lo,hi])=>{
          if (!lo.value || !hi.value || lo.value>hi.value) throw Error('Choose two valid date ranges.');
          const f = {...filter(),from:lo.value,to:hi.value};
          const a = computeJournalAnalytics(pool.filter(e=>matchesTrade(e,f,tz)),{timeZone:tz,hiddenFields:settings.hidden_builtin_fields});
          return [String(a.closedCount),money(a.netPnl),a.winRatePct==null?'—':a.winRatePct+'%',
            money(a.avgPnl),money(a.avgDailyPnl),money(-a.maxDrawdown),a.profitFactor===Infinity?'∞':a.profitFactor?.toFixed(2)??'—'];
        });
        body.querySelector('table')?.remove();
        table(['Metric','A','B'],[setupOn?'Closed setups':'Closed trades','Net P&L','Win rate',setupOn?'Avg setup':'Avg trade','Avg day','Max drawdown','Profit factor']
          .map((name,i)=>[name,reports[0][i],reports[1][i]]));
      };
      button(body,'Compare periods',draw);
      if (dates.length) draw();
    }
    function plans() {
      body.append(el('p','Enable only the fields you want. Log initial risk in account currency and planned R as a multiple. Playbooks and mistakes are grouped in Breakdowns.'));
      const choices = grid(body);
      const defs = store.getSettings().custom_field_defs || [];
      const inputs = reviewFields.map(d=>{
        const input = field(choices,d.key,'','checkbox');
        input.disabled = input.checked = defs.some(old=>old.key.toLowerCase()===d.key.toLowerCase());
        return input;
      });
      button(body,'Add selected fields',async()=>{ await saveDefs(reviewFields.filter((_,i)=>inputs[i].checked && !inputs[i].disabled)); });
      body.append(el('h3','Playbook library'));
      const available = Object.keys(prefs.plans);
      const pick = select(body,'Strategy',available,'','New playbook');
      const name = field(body,'Name');
      const rules = el('textarea');
      rules.placeholder = 'Setup, entry conditions, invalidation and exit rules';
      rules.setAttribute('aria-label','Playbook rules');
      pick.onchange = ()=>{name.value = pick.value; rules.value = prefs.plans[pick.value]||'';};
      body.append(rules);
      button(body,'Save playbook',async()=>{
        const key = named(name);
        if (!rules.value.trim()) throw Error('Write the strategy rules first.');
        await saveDefs([{key:'Playbook',type:'select',options:[key]}]);
        prefs.plans[key] = rules.value; save();
        if (!available.includes(key)) pick.add(new Option(key,key));
        pick.value=key;
      });
      const setupOn = !(settings.hidden_builtin_fields ?? []).includes('setup');
      const unitClosed = setupOn ? buildSetupUnits(closed, tradePips).closed : closed;
      const matching = unitClosed.filter(e => matchesTrade(e, filter(), tz));
      for(const key of ['Playbook','Primary mistake','Plan adherence','Broken rule']) {
        const groups = new Map<string,JournalEntry[]>();
        for (const e of matching) {
          const val = reviewValue(e,key);
          if (val) {
            if (!groups.has(val)) groups.set(val,[]);
            groups.get(val)!.push(e);
          }
        }
        if (!groups.size) continue;
        const grouped = [...groups];
        pagedTable([key,setupOn?'Setups':'Trades','Win %','Net P&L'], grouped.length, i => {
          const [val, list] = grouped[i];
          const a = computeJournalAnalytics(list, {timeZone: tz, hiddenFields: settings.hidden_builtin_fields});
          return [val,String(a.closedCount),a.winRatePct==null?'—':a.winRatePct+'%',money(a.netPnl)];
        });
      }
    }

    function reviews() {
      body.append(el('p','Keep dated notes here, or append a reusable template to the selected journal entry on the full page.'));
      const controls = grid(body);
      const kind = select(controls,'Review',['Daily','Weekly'],'Daily','');
      const date = field(controls,'Date',toLocalDateKey(Date.now(),tz),'date');
      const summary = el('p');
      const notes = el('textarea');
      notes.rows = 7;
      notes.setAttribute('aria-label','Review notes');
      const templates:Record<string,string> = {
        'Trade review':'Setup and entry trigger\nInitial risk and exit plan\nRules followed\nMistake and lesson',
        'Weekly recap':'What worked?\nWhat cost me most?\nOne change next week',
        ...prefs.templates };
      const chosen = select(body,'Template',Object.keys(templates),'','Choose a template');
      const load = ()=>{
        notes.disabled = !date.value;
        if (!date.value) {
          notes.value = '';
          notes.oninput = null;
          summary.textContent = 'Choose a date for this review.';
          return;
        }
        const start = new Date(date.value+'T00:00:00Z');
        const week = kind.value === 'Weekly';
        if(week) start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7);
        const from = start.toISOString().slice(0,10);
        start.setUTCDate(start.getUTCDate()+(week?6:0));
        const to = start.toISOString().slice(0,10);
        const setupOn = !(settings.hidden_builtin_fields ?? []).includes('setup');
        const reviewPool = setupOn ? buildSetupUnits(closed, tradePips).closed : closed;
        const a=computeJournalAnalytics(reviewPool.filter(e=>matchesTrade(e,{from,to},tz)),{timeZone:tz,hiddenFields:settings.hidden_builtin_fields});
        summary.textContent=from+(week?' – '+to:'')+' · '+a.closedCount+' closed · '+money(a.netPnl);
        notes.value = prefs.notes[kind.value+from] || '';
        const noteKey = kind.value + from;
        notes.oninput = ()=>{
          try {
            guard();
            const latest = readReview(jid);
            latest.notes[noteKey] = notes.value;
            saveReview(jid, latest);
            Object.assign(prefs, latest);
            status.textContent = 'Review saved on this browser.';
          } catch { status.textContent = 'Review could not be saved. Copy your text before closing.'; }
        };
      };
      kind.onchange=date.onchange=load;
      load();
      button(body,'Insert in review',()=>{ if(chosen.value){ notes.value += (notes.value?'\n':'')+templates[chosen.value]; notes.dispatchEvent(new Event('input')); } });
      if (appendTemplate) button(body,'Append to selected entry',()=>{
        if (!chosen.value) throw Error('Choose a template.');
        appendTemplate(templates[chosen.value]); dialog.close();
      });
      body.append(summary, notes,el('h3','Custom template'));
      const name = field(body,'Template name');
      const draft = el('textarea');
      draft.placeholder = 'Write the prompts for this template';
      body.append(draft);
      button(body,'Save template',()=>{
        const k=named(name);
        if (!draft.value.trim()) throw Error('Enter template text.');
        if (!Object.hasOwn(templates,k)) chosen.add(new Option(k,k));
        prefs.templates[k]=templates[k]=draft.value;
        chosen.value=k; save();
      });
    }
    function goals() {
      body.append(el('p','Enable the matching cards in Customize. Limits report closed trade results in '+ccy+' and do not control MT5. A filtered report covers only the matching trades.'));
      const fields=grid(body);
      const controls=Object.entries({loss:'Daily loss limit',risk:'Initial risk per trade',profit:'Profit goal for range',coverage:'Journal completion %'})
        .map(([key,label])=>{
          const input=field(fields,label,String(prefs.goals[key]||''),'number');
          input.min='0.01'; input.step='0.01';
          if(key==='coverage') input.max='100';
          return {key,input};
        });
      button(body,'Save goals',()=>{
        const next:Record<string,number>={};
        for(const {key,input} of controls) {
          if(!input.reportValidity()) return;
          if(input.value) next[key]=input.valueAsNumber;
        }
        prefs.goals=next; save();
      });
    }
    function replay() {
      const trades=closed.filter(e=>e.source==='mt5' && e.open_time && e.close_time && matchesTrade(e,filter(),tz));
      if(!trades.length) return body.append(el('p','Select a range containing closed MT5 trades with entry and exit times.'));
      const search = field(body, 'Find a closed trade', '', 'search');
      search.placeholder = 'Symbol, ticket, direction or YYYY-MM-DD';
      const controls = grid(body);
      controls.classList.add('jt-replay-controls');
      const pick = select(controls, 'Closed trade', [], '', '');
      const frame = select(controls, 'Timeframe', [], '', '');
      frame.replaceChildren(...replayFrames.map(tf => new Option(tf.toUpperCase(), tf)));
      const count = el('span');
      count.setAttribute('role', 'status');
      const pager = createPager('Replay trades', page => drawPage(page));
      body.append(count, pager.node);
      const initialId = store.getUiPrefs().activeEntryId;
      const initialIndex = trades.findIndex(e => e.id === initialId);
      const dates = new Map<number, string>();
      const date = (ms: number) => {
        if (!dates.has(ms)) dates.set(ms, toLocalDateKey(ms, tz));
        return dates.get(ms)!;
      };
      let matches = trades;
      let selected: JournalEntry | undefined;
      let visible: JournalEntry[] = [];
      const output=el('div');
      let active=false, generation=0;
      let cursor={time:0};
      const cache=new Map<ReplayFrame,Promise<Candle[]>>();
      function selectTrade() {
        selected = visible[pick.selectedIndex];
        generation++;
        active=false;
        cursor={time:0};
        cache.clear();
        output.replaceChildren();
      }
      pick.onchange = selectTrade;
      function drawPage(requested: number, focus?: string | null) {
        const { page, pages, start, end } = pageRange(matches.length, requested);
        visible = matches.slice(start, end);
        pick.replaceChildren(...visible.map(e => new Option(
          date(e.close_time!) + ' · ' + e.symbol + ' ' + e.side + ' · ' + money(e.pnl) + ' · ' + e.source_trade_id, e.id)));
        if (focus && visible.some(e => e.id === focus)) pick.value = focus;
        pick.disabled = loadButton.disabled = !visible.length;
        count.textContent = visible.length ? (start + 1) + '–' + end + ' of ' + matches.length : 'No matching trades';
        pager.update(page, pages);
        selectTrade();
      }
      let timer: number | undefined;
      search.oninput = () => {
        clearTimeout(timer);
        const query = search.value.trim().toLowerCase();
        generation++;
        active = false;
        output.replaceChildren();
        pick.disabled = loadButton.disabled = true;
        pager.node.hidden = true;
        count.textContent = 'Searching…';
        timer = window.setTimeout(() => {
          if (!search.isConnected) return;
          const searchDates = /^\d{4}(?:-\d{0,2})?(?:-\d{0,2})?$/.test(query);
          matches = query ? trades.filter(e =>
            (e.symbol + ' ' + e.side + ' ' + e.source_trade_id).toLowerCase().includes(query)
            || (searchDates && date(e.close_time!).startsWith(query))
          ) : trades;
          drawPage(0);
        }, 120);
      };
      async function load(){
        const trade = selected;
        if (!trade || pick.disabled) return;
        const token=++generation;
        active=true;
        loadButton.disabled = true;
        const tf=frame.value as ReplayFrame;
        if(!cursor.time)cursor.time=trade.open_time!;
        const current=()=>token===generation && id()===jid && output.isConnected && dialog.open;
        const read=(key:ReplayFrame)=>{
          const cached=cache.get(key);
          if(cached)return cached;
          const request=replayBars(jid,trade,key);
          cache.set(key,request);
          request.catch(()=>{if(cache.get(key)===request)cache.delete(key);});
          return request;
        };
        output.replaceChildren(el('p','Loading '+tf.toUpperCase()+' candles…'));
        try {
          const bars=await read(tf);
          if(!current())return;
          const minutes=tf==='1m'?bars:await read('1m').catch(()=>[]);
          if(current())showTradeReplay(output,trade,tf,bars,minutes,cursor);
        } catch (error) {
          if (current()) output.replaceChildren(el('p', String(error)));
        } finally {
          if (current()) loadButton.disabled = false;
        }
      }
      frame.onchange=()=>{if(active)void load();};
      const loadButton = el('button', 'Load replay & excursions');
      loadButton.type = 'button';
      loadButton.onclick = () => {
        if (id() !== jid) { status.textContent = 'Journal changed. Reopen Journal tools.'; return; }
        cache.clear();
        void load();
      };
      body.append(loadButton);
      drawPage(Math.floor(initialIndex / TRADE_PAGE_SIZE), initialId);
      body.append(output);
    }
    function records() {
      const key=settings.mt5_binding?.account_key;
      if(key) {
        const excluded=store.getEntries().filter(e=>e.source!=='mt5').length;
        body.append(el('h3','MT5 reconciliation'),el('p',excluded+' manual or practice entries excluded from broker analytics.'));
        let check: { accountKey?: string; at?: number; fromMs?: number; toMs?: number; deals?: [string, number][] } | null = null;
        try {
          check = JSON.parse(localStorage.getItem(profileKey('rawcharting.journal.audit.' + jid)) || 'null');
        } catch {
          check = null;
        }
        if (check?.accountKey === key && Array.isArray(check.deals) && typeof check.fromMs === 'number' && typeof check.toMs === 'number' && typeof check.at === 'number') {
          const { fromMs, toMs, at, deals } = check;
          const expected = new Map<string, number>(deals);
          const actual = store.getEntries().filter(e => e.source === 'mt5' && e.account_key === key && e.status !== 'open'
            && getJournalEntryEffectiveTime(e) >= fromMs && getJournalEntryEffectiveTime(e) <= toMs);
          const issues: string[][] = [];
          for (const e of actual) {
            if (!expected.has(e.source_trade_id)) issues.push([e.source_trade_id, 'Extra or duplicate']);
            else if (expected.get(e.source_trade_id) !== e.pnl) issues.push([e.source_trade_id, 'P&L differs']);
            expected.delete(e.source_trade_id);
          }
          expected.forEach((_, k) => issues.push([k, 'Missing in journal']));
          body.append(el('p', new Date(at).toLocaleString() + ' · ' + actual.length + ' closed journal trades · ' + issues.length + ' differences versus last MT5 sync.'));
          if(issues.length) table(['Trade','Check'],issues);
        } else body.append(el('p','Sync MT5 to capture a comparison for this journal.'));
      }
      body.append(el('h3','Backup & restore'),el('p','Includes all saved entries, screenshots, settings, cash flows, reviews and layouts from this browser. Keep the file private. Restore always creates a new journal.'));
      button(body,'Download backup',async()=>{await backupBook(store); status.textContent='Backup downloaded.';});
      const file=field(body,'Journal backup or MT4 HTML statement','','file');
      file.accept='.json,.htm,.html';
      const inputs=grid(body);
      const code=field(inputs,'MT4 currency','USD');
      const offset=field(inputs,'MT4 UTC offset (minutes)','','number');
      const confirm=button(body,'Create separate journal',async()=>{
        if(!pending) return;
        const title=await restoreBook(store,pending);
        pending=undefined; confirm.hidden=true;
        status.textContent='Created '+title+'. Select it in the journal list.';
      });
      let pending:Archive|undefined;
      confirm.hidden=true;
      let revision = 0;
      file.onchange=async()=>{
        const request = ++revision;
        confirm.hidden=true;pending=undefined;
        try {
          const selected=file.files?.[0];
          if (!selected) return;
          const data=await selected.arrayBuffer();
          if (request !== revision) return;
          const utf16=new Uint8Array(data)[0]===255;
          const text=new TextDecoder(utf16?'utf-16le':'utf-8').decode(data);
          if (/\.html?$/i.test(selected.name)) pending=mt4Archive(text,code.value.trim().toUpperCase(),offset.valueAsNumber);
          else {
            const archive=JSON.parse(text);
            if(archive?.format!=='rawcharting-book-1'||!Array.isArray(archive.entries)) throw Error('Select a complete journal backup.');
            pending={...archive,name:'Copy of '+archive.name};
          }
          if (!pending) return;
          status.textContent=pending.name+' · '+pending.entries.length+' entries · '+Object.keys(pending.images).length+' screenshots';
          confirm.hidden=false;
        } catch(e){ status.textContent=String(e); }
      };
      code.onchange=offset.onchange=()=>file.dispatchEvent(new Event('change'));
      body.append(el('p','MT4 imports closed buy/sell rows from standard English 14-column statements. Specify the broker offset for the statement period. Use separate files across clock changes.'));
    }
    for(const [label,show] of Object.entries({Filters:filters,Compare:compare,'What if':whatIf,Playbooks:plans,Reviews:reviews,Goals:goals,Replay:replay,Data:records})) {
      const tab=button(tabs,label,()=>{
        for(const b of tabs.querySelectorAll('button')) b.classList.toggle('active',b===tab);
        body.replaceChildren(); body.scrollTop=0; show();
      });
    }
    dialog.showModal();
    Array.from(tabs.querySelectorAll('button')).find(b=>b.textContent===initial)?.click();
  }
  return { open, clear, active, filter, summary:()=>Object.entries(filter()).map(([k,v])=>k.replace(/^field\./,'')+' = '+v).join(' · '),
    scope:(entries:JournalEntry[])=>{
      if(!active())return entries;
      const rules=filter(),tz=zone();
      return entries.filter(e=>matchesTrade(e,rules,tz));
    },
    close:()=>modal?.close() };
}
