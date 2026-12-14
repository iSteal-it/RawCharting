import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';
import { fileURLToPath } from 'node:url';

const vite = await createServer({
  root:fileURLToPath(new URL('../frontend/', import.meta.url)),configFile:false,
  server:{middlewareMode:true,hmr:false,watch:null}, optimizeDeps:{noDiscovery:true},
});
test.after(()=>vite.close());
const store = new Map();
Object.defineProperty(globalThis,'localStorage',{value:{
  getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)
}});
const {ReplayAccountSimulator} = await vite.ssrLoadModule('/src/replaySimulator.ts');
const symbol='EURUSD', lookupRate=()=>1;
let time=Date.now();
function tick(sim,price) {
  sim.processMarketBar({time:++time,open:price,high:price,low:price,close:price},{
    symbol,digits:5,isBarStep:false,isLiveStream:true,skipGapCheck:true,askOverride:price+.0001,lookupRate
  });
}
test('demo order survives reopen, fills once, scales out and trails without retroactive stop',()=>{
  let sim=new ReplayAccountSimulator('a');
  sim.savePending({id:0,symbol,kind:'BUY_LIMIT',price:1.099,lots:.04},1.1,1.1001);
  sim=new ReplayAccountSimulator('a');
  tick(sim,1.1);
  assert.equal(sim.pendingOrders().length,1);
  tick(sim,1.0988);
  assert.equal(sim.pendingOrders().length,0);
  const pos=sim.getSnapshot().openPositions[0];
  sim.setPlan(pos.id,{trail:.001,targets:[[1.101,.01],[1.102,.01]]});
  tick(sim,1.1011);
  let state=sim.getSnapshot();
  assert.equal(state.openPositions[0].lots,.03);
  assert.equal(state.openPositions[0].sl,1.1001);
  tick(sim,1.1023);
  state=sim.getSnapshot();
  assert.equal(state.openPositions[0].lots,.02);
  assert.equal(state.openPositions[0].sl,1.1013);
  tick(sim,1.1011);
  state=sim.getSnapshot();
  assert.equal(state.openPositions.length,0);
  assert.deepEqual(state.closedTrades.map(t=>t.reason),['SL','TP','TP']);
  assert.equal(state.closedTrades.reduce((s,t)=>s+t.lots,0),.04);
  assert.equal(state.closedTrades.reduce((s,t)=>s+t.commissionUsd,0),pos.commissionUsd);
});
test('demo stop limit waits for retracement, partial close preserves remainder',()=>{
  const sim=new ReplayAccountSimulator('b');
  sim.savePending({id:0,symbol,kind:'SELL_STOP_LIMIT',price:1.09,limit:1.095,lots:.04},1.1,1.1001);
  tick(sim,1.089);
  assert.equal(sim.pendingOrders()[0].kind,'SELL_LIMIT');
  tick(sim,1.096);
  const p=sim.getSnapshot().openPositions[0];
  assert.equal(p.side,'SELL');
  sim.closePosition(p.id,{lots:.03,lookupRate});
  assert.equal(sim.getSnapshot().openPositions[0].lots,.01);
  assert.throws(()=>sim.savePending({id:0,symbol,kind:'BUY_LIMIT',price:1,expires:1,lots:.01},1.1,1.1001));
});
