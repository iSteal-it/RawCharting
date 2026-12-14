// Synthetic CPU benchmark. Run with node tests/journal.bench.mjs
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const vite=await createServer({
  root:fileURLToPath(new URL('../frontend/',import.meta.url)),configFile:false,
  server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true},
});
try {
  const {computeJournalAnalytics,normalizeJournalEntry}=await vite.ssrLoadModule('/src/journalStore.ts');
  const {pipValues}=await vite.ssrLoadModule('/src/journalPips.ts');
  const {simulate}=await vite.ssrLoadModule('/src/journalWhatIf.ts');
  const zone='America/New_York';
  const rows=Array.from({length:10000},(_,i)=>{
    const at=Date.UTC(2026,6,1)-i*3600000;
    const e=normalizeJournalEntry({id:String(i),traded_at:at,open_time:at-1000000,close_time:at,
      symbol:i%2?'EURUSD.b':'BTCUSD',status:i%2?'win':'loss',side:'BUY',lots:.01,pnl:i%2?2:-1,
      entry_price:i%2?1.1:47000,exit_price:i%2?1.102:46900,tags:['test'],custom_fields:{Strategy:'A'}});
    return {...e,...pipValues(e)};
  });
  const run=items=>computeJournalAnalytics(items,{timeZone:zone,startingBalance:5000,
    customFieldDefs:[{key:'Strategy',type:'text'}]});
  run(rows.slice(0,100));
  for(const count of [1000,5000,10000]){
    const items=rows.slice(0,count), times=[];
    for(let n=0;n<3;n++){
      const start=performance.now(), result=run(items);
      times.push(Math.round(performance.now()-start));
      assert.equal(result.closedCount,count);
      assert.equal(result.endingBalance,5000+count/2);
    }
    const start=performance.now();
    simulate(items,zone,{cap:5,losses:3});
    console.log(count,'trades, analytics ms',times,'What If ms',Math.round(performance.now()-start));
  }
} finally {await vite.close();}
