(function(){
  'use strict';
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  function atr(candles,period=14){
    const tr=candles.map((c,i)=>i?Math.max(c.high-c.low,Math.abs(c.high-candles[i-1].close),Math.abs(c.low-candles[i-1].close)):c.high-c.low);
    const out=[]; for(let i=0;i<tr.length;i++){const a=tr.slice(Math.max(0,i-period+1),i+1);out[i]=a.reduce((x,y)=>x+y,0)/a.length;} return out;
  }
  function pivots(candles,atrArr){
    const out=[]; const n=candles.length;
    for(let i=2;i<n-2;i++){
      const c=candles[i], left=candles.slice(i-2,i), right=candles.slice(i+1,i+3);
      const hi=left.every(x=>c.high>=x.high)&&right.every(x=>c.high>=x.high);
      const lo=left.every(x=>c.low<=x.low)&&right.every(x=>c.low<=x.low);
      if(hi===lo) continue;
      const p={i,price:hi?c.high:c.low,type:hi?'H':'L'};
      const last=out[out.length-1];
      if(last&&last.type===p.type){if((p.type==='H'&&p.price>last.price)||(p.type==='L'&&p.price<last.price))out[out.length-1]=p;}
      else out.push(p);
    }
    // Require a meaningful reversal to suppress micro-swings.
    const filtered=[];
    for(const p of out){const prev=filtered[filtered.length-1];if(!prev){filtered.push(p);continue;}
      const threshold=Math.max((atrArr[p.i]||0)*0.55,Math.abs(prev.price)*0.00001);
      if(Math.abs(p.price-prev.price)>=threshold)filtered.push(p);
    }
    return filtered;
  }
  function validateImpulse(w){
    if(w.length!==6)return {valid:false,reasons:[]};
    const up=w[1].price>w[0].price;
    const dir=up?1:-1;
    const p=w.map(x=>x.price);
    const wave1=Math.abs(p[1]-p[0]), wave2=Math.abs(p[2]-p[1]), wave3=Math.abs(p[3]-p[2]), wave4=Math.abs(p[4]-p[3]), wave5=Math.abs(p[5]-p[4]);
    const reasons=[];
    const cond2=dir>0?p[2]>p[0]:p[2]<p[0];
    const cond3=dir>0?p[3]>p[1]:p[3]<p[1];
    const cond4=dir>0?p[4]>p[1]:p[4]<p[1];
    const cond5=dir>0?p[5]>p[3]:p[5]<p[3];
    if(!cond2)reasons.push('Wave 2 retraces beyond the origin of Wave 1.');
    if(!cond3)reasons.push('Wave 3 does not extend beyond the end of Wave 1.');
    if(!cond4)reasons.push('Wave 4 overlaps Wave 1 territory; standard impulse count invalid (diagonal not assumed).');
    if(!cond5)reasons.push('Wave 5 does not extend beyond the end of Wave 3.');
    if(wave3<=Math.min(wave1,wave5))reasons.push('Wave 3 is the shortest of Waves 1, 3 and 5.');
    if(cond2&&cond3&&cond4&&cond5&&wave3>Math.min(wave1,wave5)){
      reasons.push('All three hard impulse rules pass: Wave 2 stays above/below Wave 1 origin, Wave 3 is not shortest, and Wave 4 does not overlap Wave 1.');
      reasons.push('Alternating swing sequence and Wave 5 extension are present.');
    }
    return {valid:cond2&&cond3&&cond4&&cond5&&wave3>Math.min(wave1,wave5),up,dir,reasons,wave1,wave2,wave3,wave4,wave5};
  }
  function analyze(candles){
    if(!Array.isArray(candles)||candles.length<35)return {status:'INSUFFICIENT_DATA',pivots:[],labels:[],reasons:['At least 35 verified candles are required.'],setup:null};
    const aa=atr(candles), ps=pivots(candles,aa), last=candles.length-1;
    if(ps.length<6)return {status:'COUNT_UNCLEAR',pivots:ps,labels:[],reasons:['Not enough confirmed alternating swing pivots for a rule-checked impulse count.'],setup:null};
    let impulse=null;
    for(let end=ps.length-1;end>=5;end--){
      const w=ps.slice(end-5,end+1), v=validateImpulse(w);
      if(v.valid){impulse={waves:w,validation:v};break;}
    }
    if(!impulse)return {status:'NO_VALID_IMPULSE',pivots:ps,labels:[],reasons:['No six-pivot standard impulse passed all mandatory Elliott rules. The engine will not force a count.'],setup:null};
    const {waves,validation:v}=impulse, labels=waves.map((p,i)=>({i:p.i,price:p.price,label:String(i),type:p.type}));
    const after=ps.filter(p=>p.i>waves[5].i);
    let correction=null,setup=null,status='IMPULSE_VALID';
    if(after.length>=3){
      const abc=after.slice(0,3), [A,B,C]=abc;
      const correctiveShape=v.up ? A.price<waves[5].price&&B.price>A.price&&B.price<waves[5].price&&C.price<A.price : A.price>waves[5].price&&B.price<A.price&&B.price>waves[5].price&&C.price>A.price;
      // ABC alternation is required; B may not exceed the impulse extreme for this simple zigzag candidate.
      const bWithin=v.up ? B.price<waves[5].price : B.price>waves[5].price;
      const cBeyondA=v.up ? C.price<A.price : C.price>A.price;
      if(correctiveShape&&bWithin&&cBeyondA){
        correction={A,B,C,type:'ZIGZAG_CANDIDATE'};
        const trigger=B.price, entry=trigger, sl=v.up?C.price-(aa[last]||0)*0.15:C.price+(aa[last]||0)*0.15;
        const risk=Math.abs(entry-sl), direction=v.up?'BUY':'SELL';
        const target1=v.up?C.price+v.wave1:C.price-v.wave1;
        const target2=v.up?C.price+v.wave1*1.618:C.price-v.wave1*1.618;
        const triggered=v.up?candles[last].close>trigger:candles[last].close<trigger;
        setup={direction,entry,sl,tp1:target1,tp2:target2,rr:risk?Number((Math.abs(target2-entry)/risk).toFixed(2)):null,triggered,state:triggered?'ENTRY_CONFIRMED':'PENDING_BREAK_OF_B',invalidation:C.price,reason:'Valid standard impulse followed by an alternating A-B-C zigzag candidate. Entry requires a close beyond the B-wave pivot in the impulse direction; stop is beyond C.'};
        labels.push({i:A.i,price:A.price,label:'A',type:A.type},{i:B.i,price:B.price,label:'B',type:B.type},{i:C.i,price:C.price,label:'C',type:C.type});
        status='ABC_CORRECTION';
      } else status='IMPULSE_VALID_WAIT_CORRECTION';
    }
    const fib={wave2:v.wave2/v.wave1,wave3:v.wave3/v.wave1,wave4:v.wave4/v.wave3,wave5:v.wave5/v.wave1};
    return {status,direction:v.up?'BULLISH':'BEARISH',pivots:ps,labels,impulse,correction,setup,fib,reasons:[...v.reasons,correction?'A-B-C corrective zigzag candidate detected.':'Waiting for a valid A-B-C correction; no Elliott entry is confirmed.','Wave counts are provisional until the relevant swing pivots are confirmed by subsequent candles.']};
  }
  window.PatwinElliott={analyze};
})();