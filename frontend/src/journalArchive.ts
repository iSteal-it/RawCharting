import { profileKey } from './profileStorage';
import type { JournalEntry, JournalSettingsResponse, Mt5BalanceOperation } from './api';
import type { JournalStore } from './journalStore';
import { normalizeJournalEntry } from './journalStore';

const prefixes = ['rawcharting.journal.review.v1.', 'rawcharting.journal.audit.',
  'rawcharting.journal.equity.v1.',
  'rawcharting.journal.dashboard.v1.page.', 'rawcharting.journal.dashboard.v1.panel.',
  'rawcharting.breakdowns.v1.page.', 'rawcharting.breakdowns.v1.panel.', 'rawcharting.journal.pipGraph.v1.'];

export type Archive = {
  format: 'rawcharting-book-1'; name: string; settings: JournalSettingsResponse;
  entries: JournalEntry[]; images: Record<string,string>; cashflows: Mt5BalanceOperation[];
  preferences: Record<string,string>;
};

export async function backupBook(store: JournalStore) {
  const id = store.getActiveJournalId();
  const ready = () => store.hasCompleteHistory() &&
    (store.getActiveJournal()?.entry_count ?? 0) <= store.getEntries().length;
  if (!ready()) await store.syncFromServer(id);
  if (id !== store.getActiveJournalId()) throw Error('Journal changed. Start the backup again.');
  if (!ready()) throw Error('Backup stopped. Reconnect to the local app and wait for the full journal to load.');
  const settings = store.getSettings();
  const archive: Archive = { format:'rawcharting-book-1', name: store.getActiveJournal()?.name || 'Journal',
    settings, entries:store.getEntries(), cashflows:store.getBalanceOps(settings.last_account_key),
    images:{}, preferences:{} };
  for (const prefix of prefixes) {
    const value = localStorage.getItem(profileKey(prefix + id));
    if (value !== null) archive.preferences[prefix] = value;
  }
  for (const entry of archive.entries) {
    for (const match of entry.content_html.matchAll(/\/api\/storage\/journal\/snapshots\/([\w-]+\.(?:png|jpe?g|webp))/g)) {
      if (archive.images[match[1]]) continue;
      const response = await fetch(match[0]);
      if (!response.ok) throw Error('A screenshot is missing. Backup stopped.');
      const blob = await response.blob();
      archive.images[match[1]] = await new Promise<string>((resolve,reject)=>{
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(Error('Could not read screenshot.'));
        reader.readAsDataURL(blob);
      });
    }
  }
  const a = document.createElement('a');
  a.download = archive.name + '-' + new Date().toISOString().slice(0,10) + '.journal.json';
  a.href = URL.createObjectURL(new Blob([JSON.stringify(archive)], { type:'application/json' }));
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 30000);
}

export async function restoreBook(store: JournalStore, archive: Archive) {
  if (archive.format !== 'rawcharting-book-1' || !Array.isArray(archive.entries) ||
      !Array.isArray(archive.cashflows) || archive.cashflows.some(o=>!Number.isFinite(o.time_ms)||!Number.isFinite(o.amount))) {
    throw Error('Select a complete journal backup.');
  }
  for (const prefix of prefixes.slice(0,-1)) {
    const value = archive.preferences?.[prefix];
    if (value != null && !JSON.parse(value)) throw Error('Invalid preferences.');
  }
  const res = await fetch('/api/storage/journal/restore', { method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({ ...archive, preferences:undefined,
      points:JSON.parse(archive.preferences?.[prefixes[2]] || '{}').points,
      review:JSON.parse(archive.preferences?.[prefixes[0]] || 'null') }) });
  if (res.status === 404) throw Error('Restart the RawCharting backend to enable importing journal copies.');
  if (!res.ok) throw Error('Could not create a copy. Check the file and the journal account.');
  const book = await res.json();
  store.restoreCashflows(book.id, archive.settings.last_account_key, archive.cashflows);
  await store.loadJournalsFromServer();
  for (const prefix of prefixes) {
    const value = archive.preferences?.[prefix];
    if (typeof value === 'string') localStorage.setItem(profileKey(prefix + book.id), value);
  }
  return book.name;
}

// Standard English MT4 closed-transactions table. Read text only, never mount statement HTML.
export function mt4Archive(text: string, currency: string, offsetMinutes: number): Archive {
  if (!/^[A-Z]{3}$/.test(currency) || !Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes)>840)
    throw Error('Enter the account currency and broker UTC offset in minutes.');
  const entries: JournalEntry[] = [];
  const seen = new Set<string>();
  const amount = (s: string) => {
    const cleaned = s.replace(/\s/g,'');
    if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(cleaned))
      throw Error('Expected an MT4 statement with a decimal point.');
    const n = Number(cleaned.replace(/,/g,''));
    if (!Number.isFinite(n)) throw Error('Unrecognized MT4 numeric format.');
    return n;
  };
  const stamp = (s: string) => {
    const time = Date.parse(s.replace(/\./g,'-').replace(' ','T')+'Z') - offsetMinutes*60000;
    if (!Number.isFinite(time)) throw Error('Unrecognized MT4 date.');
    return time;
  };
  for (const tr of text.split(/<tr\b/i).slice(1)) {
    const cells = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map(m=>m[1].replace(/<[^>]*>/g,'').replace(/&nbsp;/gi,' ').trim());
    if (/open trades|working orders/i.test(cells[0])) break;
    if (!/^(buy|sell)$/i.test(cells[2])) continue;
    if (cells.length !== 14 || !/^\d+$/.test(cells[0]) || seen.has(cells[0])) throw Error('Expected unique tickets in a standard 14-column MT4 statement.');
    seen.add(cells[0]);
    const [ticket,open,side,lots,symbol,entry,sl,tp,close,exit,comm,tax,swap,profit] = cells;
    const pnl = Math.round((amount(profit)+amount(comm)+amount(tax)+amount(swap))*100)/100;
    const start = stamp(open), end = stamp(close);
    if (end < start) throw Error('Invalid MT4 trade times.');
    entries.push(normalizeJournalEntry({ id:'mt4-'+ticket, source:'manual', source_trade_id:'mt4:'+ticket,
      title:symbol+' · MT4 #'+ticket, account_currency:currency, tags:['MT4'], symbol, side:side.toUpperCase() as 'BUY'|'SELL',
      lots:amount(lots), entry_price:amount(entry), exit_price:amount(exit), sl_price:amount(sl)||null, tp_price:amount(tp)||null,
      open_time:start, close_time:end, traded_at:end, gross_profit:amount(profit), commission:amount(comm), fee:amount(tax),
      swap:amount(swap), pnl, status:pnl>0?'win':pnl<0?'loss':'breakeven' }));
  }
  if (!entries.length) throw Error('No closed trades found in this MT4 HTML statement.');
  return { format:'rawcharting-book-1', name:'MT4 '+currency, entries, settings:{accounts:{},last_account_key:''},
    images:{}, cashflows:[], preferences:{} };
}
