import { pageRange } from './journalPager';
import type {JournalAccountConfig,JournalEntry,Mt5BalanceOperation} from './api';
import {computeAccountStartingBalance,computeJournalAnalytics,filterBalanceOpsForAccountAndRange,
  filterEntriesForAccountAndRange,type JournalStore,type JournalAnalytics} from './journalStore';
import type {initReviewTools} from './journalTools';

type Report={analytics:JournalAnalytics;currency:string;scoped:JournalEntry[]};
type Inputs={rows:JournalEntry[];ops:Mt5BalanceOperation[];key:string;report:Report};

// Page only the final sorted search results. Counts, reports and exports keep the full history.
export function journalPageSlice<T extends {id:string}>(rows:T[],requested:number,size:number,focus:string|null){
  const position=focus ? rows.findIndex(row=>row.id===focus) : -1;
  const {page,pages}=pageRange(rows.length,position>=0 ? Math.floor(position/size) : requested,size);
  return {pages,page,items:rows.slice(page*size,(page+1)*size)};
}

// Keep only the latest report per view. Sync timestamps and floating equity do not affect closed results.
export function createJournalReport(store:JournalStore,tools:ReturnType<typeof initReviewTools>,
    account:()=>{accountKey:string;config:JournalAccountConfig|null;currency:string;balance:number|null},
    zone:()=>string,pip:()=>string|undefined){
  let cached:Inputs|undefined;
  return (useFilters=true):Report=>{
    const {accountKey,config,currency,balance:live}=account();
    const balance=config?.last_synced_at?config.account_balance:live;
    const filtered=useFilters && tools.active();
    const settings=store.getSettings(),rows=store.getEntries(),ops=store.getBalanceOps(accountKey);
    const timeZone=zone(),pipGroup=pip();
    const key=JSON.stringify([store.getActiveJournalId(),accountKey,currency,balance,timeZone,pipGroup,
      config?.start_date_ms,config?.start_entry_id,config?.start_entry_time_ms,config?.end_mode,config?.end_date_ms,
      settings.hidden_builtin_fields,settings.custom_field_defs,filtered && tools.filter()]);
    if(cached?.rows===rows && cached.ops===ops && cached.key===key)return cached.report;
    const entries=filterEntriesForAccountAndRange(rows,accountKey,config);
    const scoped=filtered?tools.scope(entries):entries;
    const summary=filtered ? undefined : store.getDashboardSummary?.();
    let start=config?.start_date_ms ?? null;
    if(start!==null && config?.start_entry_id && config.start_entry_time_ms!=null)
      start=Math.max(start,config.start_entry_time_ms);
    const end=start!==null && config?.end_mode==='custom' ? config.end_date_ms ?? null : null;
    // A start ticket can exclude some trades sharing its millisecond. SQL
    // includes every tie, so only use its totals when all ties survived.
    const setupEnabled = !(settings.hidden_builtin_fields ?? []).includes('setup');
    const matches=!setupEnabled && summary && summary.account===accountKey && summary.start===start &&
      summary.end===end && summary.totalEntries===scoped.length;
    const analytics=computeJournalAnalytics(scoped,{
      summary:matches ? summary : undefined,
      pipGroup,timeZone,currentBalance:filtered?null:balance,
      startingBalance:filtered?null:computeAccountStartingBalance({
        currentBalance:balance,allEntries:rows,allBalanceOps:ops,accountKey,accountConfig:config,
      }),
      balanceOps:filtered?[]:filterBalanceOpsForAccountAndRange(ops,config),
      hiddenFields:settings.hidden_builtin_fields,customFieldDefs:settings.custom_field_defs,
    });
    const report={analytics,currency,scoped};
    cached={key,rows,ops,report};
    return report;
  };
}
