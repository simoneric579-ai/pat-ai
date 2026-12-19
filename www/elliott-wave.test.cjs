const test = require('node:test');
const assert = require('node:assert/strict');
global.window = global;
require('./elliott-wave.js');
const validate = global.PatwinElliott.validateImpulse;
const pivots = prices => prices.map((price,i)=>({price,type:i%2===0?'L':'H',i}));

test('accepts a bullish standard impulse when every hard rule passes',()=>{
  const r=validate(pivots([100,110,104,125,116,130]));
  assert.equal(r.valid,true);
  assert.equal(r.rules.wave2,true);
  assert.equal(r.rules.wave3,true);
  assert.equal(r.rules.wave4,true);
  assert.equal(r.rules.wave3NotShortest,true);
});

test('accepts a bearish standard impulse when every hard rule passes',()=>{
  const p=[130,120,126,105,114,95].map((price,i)=>({price,type:i%2===0?'H':'L',i}));
  assert.equal(validate(p).valid,true);
});

test('rejects Wave 2 beyond the origin of Wave 1',()=>{
  const r=validate(pivots([100,110,99,125,116,130]));
  assert.equal(r.valid,false);
  assert.equal(r.rules.wave2,false);
});

test('rejects Wave 3 as the shortest motive wave',()=>{
  const r=validate(pivots([100,110,106,113,105,121]));
  assert.equal(r.valid,false);
  assert.equal(r.rules.wave3NotShortest,false);
});

test('rejects Wave 4 overlap in a standard impulse',()=>{
  const r=validate(pivots([100,110,104,125,109,130]));
  assert.equal(r.valid,false);
  assert.equal(r.rules.wave4,false);
});

test('rejects a Wave 5 that fails to exceed Wave 3',()=>{
  const r=validate(pivots([100,110,104,125,116,124]));
  assert.equal(r.valid,false);
  assert.equal(r.rules.wave5,false);
});
