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

const ew = global.PatwinElliott;

test('recognizes a contracting diagonal geometry candidate with overlap',()=>{
  const p=[100,112,105,116,110,118].map((price,i)=>({price,type:i%2===0?'L':'H',i}));
  const r=ew.validateDiagonal(p);
  assert.equal(r.valid,true);
  assert.equal(r.kind,'CONTRACTING_DIAGONAL');
});

test('classifies an expanded flat candidate',()=>{
  const p=[{price:90,type:'L'},{price:102,type:'H'},{price:85,type:'L'}];
  p.originPrice=100;
  assert.equal(ew.classifyCorrection(p).type,'EXPANDED_FLAT');
});

test('classifies a running flat candidate',()=>{
  const p=[{price:90,type:'L'},{price:102,type:'H'},{price:93,type:'L'}];
  p.originPrice=100;
  assert.equal(ew.classifyCorrection(p).type,'RUNNING_FLAT');
});

test('recognizes a contracting five-swing triangle candidate',()=>{
  const p=[100,110,103,108,105].map((price,i)=>({price,type:i%2===0?'L':'H',i}));
  assert.equal(ew.triangleCandidate(p).type,'CONTRACTING_TRIANGLE');
});

test('recognizes a W-X-Y correction candidate from two complete corrective legs',()=>{
  const p=[90,96,84,92,86,91,82].map((price,i)=>({price,type:i%2===0?'L':'H',i}));
  assert.equal(ew.classifyCombination(p,100).type,'W-X-Y');
});
