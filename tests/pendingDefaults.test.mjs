import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingPrices } from '../frontend/src/pendingDefaults.ts';

const quote = {bid:3660.99, ask:3661.08, tickSize:.01};
for (const side of ['BUY','SELL']) for (const type of ['LIMIT','STOP','STOP_LIMIT']) {
  test(side+' '+type+' defaults respect quote, tick size and broker distance', () => {
    const buy = side === 'BUY';
    const sign = buy ? 1 : -1;
    const q = {...quote,tickSize:.25,stopDistance:3};
    const p = pendingPrices(side+'_'+type,q);
    const entry = p.limit ?? p.price;
    assert.ok((p.price - (buy ? q.ask : q.bid)) * sign * (type==='LIMIT' ? -1 : 1) > 3);
    if (type==='STOP_LIMIT') assert.ok((p.price-p.limit)*sign > 3);
    assert.ok((entry-p.sl)*sign > 3);
    assert.equal(p.tp-entry,2*(entry-p.sl));
    for (const v of Object.values(p)) if (v !== undefined) assert.equal(v % .25,0);
  });
}
test('use edited entry or stop-limit fill and wait for quotes', () => {
  assert.equal(pendingPrices('BUY_LIMIT',{...quote,bid:null}),undefined);
  assert.equal(pendingPrices('BUY',quote),undefined);
  assert.equal(pendingPrices('BUY_LIMIT',quote,3600).sl,3598.16);
  assert.equal(pendingPrices('BUY_STOP_LIMIT',quote,3700,3690).sl,3688.16);
});
