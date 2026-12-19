(function(){
  'use strict';
  const EPS=1e-10;
  const num=x=>Number.isFinite(x)?x:0;
  function atr(candles,period=14){
    const tr=candles.map((c,i)=>i?Math.max(c.high-c.low,Math.abs(c.high-candles[i-1].close),Math.abs(c.low-candles[i-1].close)):c.high-c.low);
    return tr.map((_,i)=>{const a=tr.slice(Math.max(0,i-period+1),i+1);return a.reduce((x,y)=>x+y,0)/a.length;});
  }
  function pivots(candles,atrArr){
    const raw=[];
    for(let i=2;i<candles.length-2;i++){
      const c=candles[i],left=candles.slice(i-2,i),right=candles.slice(i+1,i+3);
      const high=left.every(x=>c.high>=x.high)&&right.every(x=>c.high>=x.high);
      const low=left.every(x=>c.low<=x.low)&&right.every(x=>c.low<=x.low);
      if(high===low)continue;
      const p={i,price:high?c.high:c.low,type:high?'H':'L'};
      const last=raw[raw.length-1];
      if(last&&last.type===p.type){
        if((p.type==='H'&&p.price>last.price)||(p.type==='L'&&p.price<last.price))raw[raw.length-1]=p;
      }else raw.push(p);
    }
    const out=[];
    for(const p of raw){
      const prev=out[out.length-1];
      if(!prev){out.push(p);continue;}
      const minMove=Math.max((atrArr[p.i]||0)*0.45,Math.abs(prev.price)*0.000005);
      if(Math.abs(p.price-prev.price)>=minMove)out.push(p);
    }
    return out;
  }
  function validateImpulse(w){
    if(w.length!==6)return {valid:false,reasons:['Six alternating pivots are required.']};
    const up=w[1].price>w[0].price,p=w.map(x=>x.price),d=up?1:-1;
    const len=[Math.abs(p[1]-p[0]),Math.abs(p[2]-p[1]),Math.abs(p[3]-p[2]),Math.abs(p[4]-p[3]),Math.abs(p[5]-p[4])];
    const rule2=d>0?p[2]>p[0]:p[2]<p[0];
    const rule3=d>0?p[3]>p[1]:p[3]<p[1];
    const rule4=d>0?p[4]>p[1]:p[4]<p[1];
    const rule5=d>0?p[5]>p[3]:p[5]<p[3];
    const rule3Length=len[2]>Math.min(len[0],len[4])+EPS;
    const reasons=[];
    if(!rule2)reasons.push('Invalid: Wave 2 moves beyond the origin of Wave 1.');
    if(!rule3)reasons.push('Invalid: Wave 3 does not move beyond the end of Wave 1.');
    if(!rule4)reasons.push('Invalid standard impulse: Wave 4 overlaps Wave 1 price territory.');
    if(!rule5)reasons.push('Invalid: Wave 5 does not move beyond the end of Wave 3 (a truncated fifth requires separate context).');
    if(!rule3Length)reasons.push('Invalid: Wave 3 is the shortest of Waves 1, 3 and 5.');
    if(!reasons.length)reasons.push('All three mandatory standard-impulse rules pass; the five-wave sequence is structurally valid.');
    return {valid:rule2&&rule3&&rule4&&rule5&&rule3Length,up,dir:d,lengths:len,wave1:len[0],wave2:len[1],wave3:len[2],wave4:len[3],wave5:len[4],rules:{wave2:rule2,wave3:rule3,wave4:rule4,wave5:rule5,wave3NotShortest:rule3Length},reasons};
  }
  function classifyABC(origin,abc,up){
    if(abc.length<3)return null;
    const [A,B,C]=abc, a=Math.abs(A.price-origin.price), b=Math.abs(B.price-A.price), c=Math.abs(C.price-B.price);
    if(a<EPS||b<EPS||c<EPS)return null;
    const zig=up
      ? A.price<origin.price&&B.price>A.price&&B.price<origin.price&&C.price<A.price
      : A.price>origin.price&&B.price<A.price&&B.price>origin.price&&C.price>A.price;
    const flat=up
      ? A.price<origin.price&&B.price>=origin.price-0.1*a&&C.price<=B.price
      : A.price>origin.price&&B.price<=origin.price+0.1*a&&C.price>=B.price;
    if(zig&&b/a>=0.1&&b/a<1&&c/a>=0.618&&c/a<=2.618)return {type:'ZIGZAG',valid:true,points:abc,ratios:{B_A:b/a,C_A:c/a},reason:'A-B-C zigzag candidate: B remains inside the start of A and C extends beyond A. Typical Fibonacci proportions support, but do not prove, the count.'};
    if(flat&&b/a>=0.9&&c/a>=0.618)return {type:B.price*(up?1:-1)>origin.price*(up?1:-1)?'EXPANDED_FLAT':'REGULAR_FLAT',valid:true,points:abc,ratios:{B_A:b/a,C_A:c/a},reason:'A-B-C flat candidate: B retraces at least 90% of A; C completes the correction.'};
    return null;
  }
  function classifyTriangle(points){
    if(points.length<5)return null;
    const p=points.slice(0,5), highs=p.filter(x=>x.type==='H').map(x=>x.price), lows=p.filter(x=>x.type==='L').map(x=>x.price);
    if(highs.length<2||lows.length<2)return null;
    const descending=highs[highs.length-1]<highs[0],ascending=lows[lows.length-1]>lows[0];
    if(descending&&ascending)return {type:'CONTRACTING_TRIANGLE_CANDIDATE',valid:true,points:p,reason:'Five alternating A-B-C-D-E pivots form converging boundaries. Triangle subwaves still require lower-degree 3-wave confirmation; no entry is issued until a confirmed breakout.'};
    return null;
  }

  function validateDiagonal(w){
    if(w.length!==6)return {valid:false,reasons:['Six alternating pivots are required.']};
    const p=w.map(x=>x.price),up=p[1]>p[0],d=up?1:-1;
    const lengths=[1,2,3,4,5].map(i=>Math.abs(p[i]-p[i-1]));
    const wave2=d>0?p[2]>p[0]:p[2]<p[0], wave3=d>0?p[3]>p[1]:p[3]<p[1], wave5=d>0?p[5]>p[3]:p[5]<p[3];
    const overlap=d>0?p[4]<=p[1]:p[4]>=p[1], notShortest=lengths[2]>Math.min(lengths[0],lengths[4])+EPS;
    const contracting=lengths[4]<lengths[2]&&lengths[2]<lengths[0]&&lengths[3]<lengths[1];
    const expanding=lengths[4]>lengths[2]&&lengths[2]>lengths[0]&&lengths[3]>lengths[1];
    const valid=wave2&&wave3&&wave5&&overlap&&notShortest&&(contracting||expanding);
    return {valid,up,dir:d,lengths,kind:contracting?'CONTRACTING_DIAGONAL':'EXPANDING_DIAGONAL',reasons:valid?['Diagonal geometry candidate passes Wave 2, Wave 3, Wave 5, Wave 1/Wave 4 overlap, Wave 3 length and wedge checks. Lower-degree subdivisions still require manual/ lower-timeframe confirmation.']:['Diagonal candidate failed one or more structural or wedge checks.']};
  }
  function classifyCorrection(points){
    if(!Array.isArray(points)||points.length<3)return null;
    const [A,B,C]=points, start=Number.isFinite(points.originPrice)?points.originPrice:(A.type==='H'?A.price+Math.abs(A.price-B.price):A.price-Math.abs(A.price-B.price));
    const a=Math.abs(A.price-start),b=Math.abs(B.price-A.price),c=Math.abs(C.price-B.price);
    if(!a||!b||!c)return null;
    const up=start>A.price, zig=up?A.price<start&&B.price>A.price&&B.price<start&&C.price<A.price:A.price>start&&B.price<A.price&&B.price>start&&C.price>A.price;
    if(zig&&b/a<1&&c/a>=0.618&&c/a<=2.618)return {type:'ZIGZAG',valid:true,points:[A,B,C],reason:'Zigzag candidate: B remains inside the start of A and C extends beyond A; Fibonacci proportions are supportive, not proof.'};
    const retr=b/a, cBeyond=up?C.price<A.price:C.price>A.price, bBeyond=up?B.price>start:B.price<start;
    if(retr>=0.9&&retr<=1.618){
      const type=bBeyond&&!cBeyond?'RUNNING_FLAT':bBeyond?'EXPANDED_FLAT':'REGULAR_FLAT';
      return {type,valid:true,points:[A,B,C],reason:type.replaceAll('_',' ')+' candidate: B retracement is '+retr.toFixed(2)+' of A; C '+(cBeyond?'extends beyond':'does not extend beyond')+' A.'};
    }
    return null;
  }
  function triangleCandidate(points){
    if(points.length<5)return null;
    const p=points.slice(0,5),hs=p.filter(x=>x.type==='H'),ls=p.filter(x=>x.type==='L');
    if(hs.length<2||ls.length<2)return null;
    const contracting=hs.at(-1).price<hs[0].price&&ls.at(-1).price>ls[0].price;
    const expanding=hs.at(-1).price>hs[0].price&&ls.at(-1).price<ls[0].price;
    if(!contracting&&!expanding)return null;
    return {type:contracting?'CONTRACTING_TRIANGLE':'EXPANDING_TRIANGLE',valid:true,points:p,reason:'Five A-B-C-D-E pivots form '+(contracting?'converging':'diverging')+' boundaries. Elliott triangle legs must each subdivide into three; pivot geometry alone cannot prove this.'};
  }
  function classifyCombination(points,originPrice){
    // A corrective leg is represented by A-B-C; one X-wave pivot separates legs.
    for(const legCount of [3,2]){
      const required=legCount===3?11:7;if(points.length<required)continue;
      const p=points.slice(0,required),legs=[];let ok=true;
      for(let k=0;k<legCount;k++){
        const i=k*4, leg=p.slice(i,i+3);leg.originPrice=k===0?originPrice:p[i-1].price;
        const candidate=classifyCorrection(leg);if(!candidate){ok=false;break;}legs.push(candidate);
      }
      if(ok)return {type:legCount===3?'W-X-Y-X-Z':'W-X-Y',valid:true,points:p,legs,reason:(legCount===3?'W-X-Y-X-Z':'W-X-Y')+' combination candidate: complete A-B-C corrective legs are separated by X-wave connectors. Degree and internal subdivisions still need lower-timeframe confirmation.'};
    }
    return null;
  }
  function analyze(candles){
    if(!Array.isArray(candles)||candles.length<35)return {status:'INSUFFICIENT_DATA',pivots:[],labels:[],reasons:['At least 35 verified candles are required.'],setup:null};
    const aa=atr(candles),ps=pivots(candles,aa),last=candles.length-1;
    if(ps.length<6)return {status:'COUNT_UNCLEAR',pivots:ps,labels:[],reasons:['Not enough confirmed alternating swing pivots for an Elliott count.'],setup:null};
    let impulse=null, diagonal=null;
    for(let end=ps.length-1;end>=5;end--){
      const w=ps.slice(end-5,end+1),v=validateImpulse(w);
      if(v.valid){impulse={waves:w,validation:v};break;} const dv=validateDiagonal(w);if(dv.valid&&!diagonal)diagonal={waves:w,validation:dv};
    }
    if(!impulse&&diagonal){const labels=diagonal.waves.map((p,i)=>({i:p.i,price:p.price,label:i===0?'0':String(i),type:p.type}));return {status:diagonal.validation.kind+'_CANDIDATE',direction:diagonal.validation.up?'BULLISH':'BEARISH',pivots:ps,labels,impulse:null,diagonal,correction:null,setup:null,reasons:[...diagonal.validation.reasons,'Diagonal subdivisions cannot be verified from swing geometry alone.']};}
    if(!impulse)return {status:'NO_VALID_STANDARD_IMPULSE',pivots:ps,labels:[],reasons:['No six-pivot standard impulse or diagonal candidate passed validation. Ambiguous counts remain unlabelled.'],setup:null};
    const {waves,validation:v}=impulse,labels=waves.map((p,i)=>({i:p.i,price:p.price,label:i===0?'0':String(i),type:p.type}));
    const after=ps.filter(p=>p.i>waves[5].i);
    let correction=null,setup=null,status='IMPULSE_VALID_WAIT_CORRECTION';
    if(after.length>=3){
      const first=after.slice(0,3);first.originPrice=waves[5].price;
      correction=classifyCombination(after,waves[5].price);
      if(!correction)correction=classifyCorrection(first);
      if(!correction)correction=triangleCandidate(after);
      if(correction){
        correction.points.forEach((p,i)=>labels.push({i:p.i,price:p.price,label:correction.type.includes('TRIANGLE')?['A','B','C','D','E'][i]:correction.type==='W-X-Y'?['W-A','W-B','W-C','X','Y-A','Y-B','Y-C'][i]:correction.type==='W-X-Y-X-Z'?['W-A','W-B','W-C','X','Y-A','Y-B','Y-C','X','Z-A','Z-B','Z-C'][i]:['A','B','C'][i],type:p.type}));
        status=correction.type;
        if(correction.type.includes('TRIANGLE')){
          const highs=correction.points.filter(p=>p.type==='H'),lows=correction.points.filter(p=>p.type==='L');
          const line=(arr,x)=>{const a=arr[0],b=arr[arr.length-1];return a&&b&&b.i!==a.i?a.price+(b.price-a.price)*(x-a.i)/(b.i-a.i):null;};
          const boundary=line(v.up?highs:lows,last),E=correction.points[4],height=Math.abs(highs[0].price-lows[0].price);
          if(boundary!==null&&height>0){
            const entry=boundary,sl=v.up?E.price-(aa[last]||0)*0.15:E.price+(aa[last]||0)*0.15,risk=Math.abs(entry-sl);
            const tp1=entry+(v.up?1:-1)*height,tp2=entry+(v.up?1:-1)*height*1.618,tp3=entry+(v.up?1:-1)*height*2.618;
            const triggered=v.up?candles[last].close>entry:candles[last].close<entry,invalidated=v.up?candles[last].close<E.price:candles[last].close>E.price;
            setup={direction:v.up?'BUY':'SELL',entry,sl,tp1,tp2,tp3,rr:risk?Number((Math.abs(tp2-entry)/risk).toFixed(2)):null,triggered,invalidated,state:invalidated?'INVALIDATED':triggered?'ENTRY_TRIGGERED':'PENDING_TRIANGLE_BREAKOUT',invalidation:E.price,exitPlan:'Do not enter inside the triangle. Enter only after a candle closes beyond the projected boundary in the impulse direction. Stop beyond E; scale out at measured-move targets and exit if E is invalidated.',reason:correction.reason+' Entry is the projected triangle boundary at the current candle; targets use the triangle height as a measured move.'};
          }
        }else{
          const tradePoints=correction.type.includes('W-X-Y')?correction.points.slice(-3):correction.points;
          const A=tradePoints[0],B=tradePoints[1],C=tradePoints[2];
          const entry=B.price, sl=v.up?C.price-(aa[last]||0)*0.15:C.price+(aa[last]||0)*0.15;
          const risk=Math.abs(entry-sl), direction=v.up?'BUY':'SELL';
          const tp1=v.up?C.price+v.wave1:C.price-v.wave1;
          const tp2=v.up?C.price+v.wave1*1.618:C.price-v.wave1*1.618;
          const tp3=v.up?C.price+v.wave1*2.618:C.price-v.wave1*2.618;
          const triggered=v.up?candles[last].close>entry:candles[last].close<entry;
          const invalidated=v.up?candles[last].close<C.price:candles[last].close>C.price;
          setup={direction,entry,sl,tp1,tp2,tp3,rr:risk?Number((Math.abs(tp2-entry)/risk).toFixed(2)):null,triggered,invalidated,state:invalidated?'INVALIDATED':triggered?'ENTRY_TRIGGERED':'PENDING_BREAK_OF_B',invalidation:C.price,exitPlan:'Scale partial profits at TP1; reduce risk or move stop only after a confirmed structure shift; take further profit at TP2/TP3. Exit immediately if the C-wave invalidation level is breached before entry.',reason:correction.reason+' Entry is a candle close beyond B in the impulse direction. Stop is beyond C; projected targets use Wave 1 length multiples and are objectives, not guarantees.'};
        }
      }else status='IMPULSE_VALID_WAIT_CORRECTION';
    }
    const fib={wave2:v.wave2/v.wave1,wave3:v.wave3/v.wave1,wave4:v.wave4/v.wave3,wave5:v.wave5/v.wave1};
    return {status,direction:v.up?'BULLISH':'BEARISH',pivots:ps,labels,impulse,correction,setup,fib,reasons:[...v.reasons,correction?correction.reason:'No fully qualified correction identified yet; wait rather than forcing an Elliott setup.','Pivots use a two-candle confirmation on each side, so the newest swing can only be labelled after confirmation.']};
  }
  window.PatwinElliott={analyze,validateImpulse,validateDiagonal,classifyCorrection,triangleCandidate,classifyCombination};
})();