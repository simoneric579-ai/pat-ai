(function(){
'use strict';
const $=id=>document.getElementById(id);
const canvas=$('priceChartCanvas'),host=$('tradingview-chart'),status=$('tradingview-chart-status');
if(!canvas||!host)return;
const ctx=canvas.getContext('2d');
const intervals={M1:'1min',M5:'5min',M15:'15min',M30:'30min',H1:'1h',H4:'4h',D1:'1day'};
const state={bars:[],pair:'XAU/USD',tf:'H1',source:'',asOf:'',feed:'loading',error:'',line:false,volume:true,tool:'cursor',drawings:[],drag:null,offset:0,visible:90,live:true,price:null,analysis:null};
const normalize=s=>String(s||'XAU/USD').toUpperCase().replace('/','');
const intervalMs=tf=>({M1:60000,M5:300000,M15:900000,M30:1800000,H1:3600000,H4:14400000,D1:86400000}[tf]||3600000);
function setStatus(msg,bad){if(status){status.textContent=msg;status.style.color=bad?'#fbbf24':'#cbd5e1';}}
function priceFmt(v){if(!Number.isFinite(v))return '—';return v>=1000?v.toFixed(2):v>=10?v.toFixed(3):v.toFixed(5);}
function activePair(){return $('pair-select')?.value||state.pair;}
function activeTf(){return document.querySelector('#tf-buttons .tf-btn.bg-cyan-500\\/20')?.dataset.tf||state.tf;}
function size(){const r=host.getBoundingClientRect(),dpr=Math.min(2,window.devicePixelRatio||1);const w=Math.max(320,Math.floor(r.width)),h=Math.max(320,Math.floor(r.height));canvas.width=Math.floor(w*dpr);canvas.height=Math.floor(h*dpr);canvas.style.width=w+'px';canvas.style.height=h+'px';ctx.setTransform(dpr,0,0,dpr,0,0);draw();}
function fetchCandles(){
 state.pair=activePair();state.tf=activeTf();state.feed='loading';state.error='';setStatus('Fetching '+state.pair+' '+state.tf+' verified OHLC…');
 const url='/market-candles?symbol='+encodeURIComponent(normalize(state.pair))+'&interval='+encodeURIComponent(intervals[state.tf]||'1h');
 return fetch(url,{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}}).then(async r=>{const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Market data HTTP '+r.status);if(!Array.isArray(d.values)||d.values.length<2)throw Error('Worker returned insufficient OHLC candles.');const rows=d.values.map(c=>({time:Date.parse(String(c.datetime).replace(' ','T')+'Z'),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume||0)})).filter(c=>Number.isFinite(c.time)&&[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close));if(rows.length<2)throw Error('No valid OHLC rows passed price integrity checks.');state.bars=rows;state.source=d.source||'Unspecified Worker provider';state.asOf=d.as_of||'';state.feed=d.feed_status||'unknown';state.error='';state.offset=0;state.price=rows[rows.length-1].close;const latest=rows[rows.length-1],age=Math.max(0,(Date.now()-latest.time)/1000);setStatus(state.pair+' • '+state.tf+' • '+state.source+' • '+rows.length+' candles • latest candle '+Math.round(age)+'s old • '+state.feed.toUpperCase());draw();}).catch(e=>{state.feed='unavailable';state.error=e.message;state.bars=[];setStatus('LIVE OHLC UNAVAILABLE • '+e.message+' • no simulated candles shown',true);draw();});
}
function draw(){
 const r=host.getBoundingClientRect(),w=r.width,h=r.height;if(!w||!h)return;ctx.clearRect(0,0,w,h);ctx.fillStyle='#070b13';ctx.fillRect(0,0,w,h);
 const left=12,right=68,top=18,bottom=30,volH=state.volume?Math.min(74,h*.16):8,plotW=w-left-right,plotH=h-top-bottom-volH;
 ctx.font='11px Inter,system-ui,sans-serif';ctx.strokeStyle='rgba(148,163,184,.14)';ctx.fillStyle='#8491a5';ctx.lineWidth=1;
 if(!state.bars.length){ctx.fillStyle='#9ca3af';ctx.font='13px Inter,system-ui';ctx.fillText(state.error?'Live data unavailable':'Waiting for verified OHLC candles…',left+12,top+28);return;}
 const end=Math.max(0,state.bars.length-state.offset),start=Math.max(0,end-state.visible),bars=state.bars.slice(start,end);if(!bars.length)return;
 let lo=Math.min(...bars.map(c=>c.low)),hi=Math.max(...bars.map(c=>c.high));const pad=(hi-lo)*.07||Math.abs(hi)*.001||1;lo-=pad;hi+=pad;const y=v=>top+(hi-v)/(hi-lo)*plotH,x=i=>left+(i+.5)*plotW/bars.length,cw=Math.max(2,Math.min(12,plotW/bars.length*.64));
 for(let i=0;i<=5;i++){const yy=top+i*plotH/5,val=hi-i*(hi-lo)/5;ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(w-right,yy);ctx.stroke();ctx.fillText(priceFmt(val),w-right+6,yy+4);}
 for(let i=0;i<bars.length;i++){const c=bars[i],xx=x(i),up=c.close>=c.open;ctx.strokeStyle=up?'#22c995':'#f16c78';ctx.fillStyle=up?'#22c995':'#f16c78';ctx.lineWidth=1.2;ctx.beginPath();ctx.moveTo(xx,y(c.high));ctx.lineTo(xx,y(c.low));ctx.stroke();if(state.line){if(i){ctx.beginPath();ctx.moveTo(x(i-1),y(bars[i-1].close));ctx.lineTo(xx,y(c.close));ctx.stroke();}}else{const yy=Math.min(y(c.open),y(c.close)),bh=Math.max(1,Math.abs(y(c.open)-y(c.close)));ctx.fillRect(xx-cw/2,yy,cw,bh);}if(state.volume&&c.volume>0){const maxVol=Math.max(1,...bars.map(b=>b.volume));const vh=c.volume/maxVol*volH;ctx.globalAlpha=.45;ctx.fillRect(xx-cw/2,h-bottom-vh,cw,vh);ctx.globalAlpha=1;}}
 const last=bars[bars.length-1];ctx.setLineDash([4,4]);ctx.strokeStyle='#e5c77b';ctx.beginPath();ctx.moveTo(left,y(last.close));ctx.lineTo(w-right,y(last.close));ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#e5c77b';ctx.fillRect(w-right+2,y(last.close)-9,right-4,18);ctx.fillStyle='#15130e';ctx.fillText(priceFmt(last.close),w-right+5,y(last.close)+4);
 ctx.fillStyle='#7f8ca1';ctx.fillText(new Date(bars[0].time).toLocaleString(),left,h-9);ctx.textAlign='right';ctx.fillText(new Date(last.time).toLocaleString(),w-right,h-9);ctx.textAlign='left';
 const a=state.analysis||{},zones=Array.isArray(a.zones)?a.zones:[];
 zones.forEach(z=>{const p=Number(z.proximal??z.proximal_price??z.high),d=Number(z.distal??z.distal_price??z.low);if(!Number.isFinite(p)||!Number.isFinite(d))return;const topY=Math.max(top,Math.min(y(p),y(d))),bottomY=Math.min(top+plotH,Math.max(y(p),y(d)));ctx.fillStyle=String(z.type||'').toLowerCase().includes('demand')?'rgba(34,197,148,.12)':'rgba(241,108,120,.12)';ctx.fillRect(left,topY,plotW,Math.max(2,bottomY-topY));ctx.strokeStyle=String(z.type||'').toLowerCase().includes('demand')?'rgba(34,197,148,.65)':'rgba(241,108,120,.65)';ctx.strokeRect(left,topY,plotW,Math.max(2,bottomY-topY));});
 const plan=a.research_plan&&typeof a.research_plan==='object'?a.research_plan:a;
 [['ENTRY',plan.entry_price??plan.entry, '#e5c77b'],['STOP',plan.stop_loss??plan.stop_price??plan.stop,'#f16c78'],['TP1',plan.tp1??plan.tp1_price,'#22c995'],['TP2',plan.tp2??plan.tp2_price,'#22c995']].forEach(([label,value,color])=>{const n=Number(value);if(!Number.isFinite(n)||n<=0||n<lo||n>hi)return;const yy=y(n);ctx.strokeStyle=color;ctx.setLineDash([3,4]);ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(w-right,yy);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle=color;ctx.fillText(label+' '+priceFmt(n),left+6,yy-4);});
 state.drawings.forEach(d=>{ctx.strokeStyle=d.color||'#e5c77b';ctx.lineWidth=1.3;ctx.setLineDash(d.type==='horizontal'?[5,4]:[]);if(d.type==='horizontal'){const yy=y(d.price);ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(w-right,yy);ctx.stroke();}else if(d.type==='trendline'||d.type==='rectangle'){const y1=y(d.p1),y2=y(d.p2);if(d.type==='rectangle')ctx.strokeRect(d.x1,y1,d.x2-d.x1,y2-y1);else{ctx.beginPath();ctx.moveTo(d.x1,y1);ctx.lineTo(d.x2,y2);ctx.stroke();}}ctx.setLineDash([]);});
}
function point(ev){const r=canvas.getBoundingClientRect();return {x:ev.clientX-r.left,y:ev.clientY-r.top};}
canvas.addEventListener('pointerdown',e=>{const p=point(e);if(state.tool==='cursor'){state.drag={x:p.x,y:p.y,offset:state.offset};canvas.setPointerCapture(e.pointerId);}else{const priceAt=priceFromY(p.y);state.drag={x:p.x,y:p.y,price:priceAt};canvas.setPointerCapture(e.pointerId);}});
canvas.addEventListener('pointerup',e=>{if(!state.drag)return;const p=point(e),d=state.drag;if(state.tool==='horizontal'){state.drawings.push({type:'horizontal',price:d.price,color:'#e5c77b'});}else if(state.tool==='trendline'||state.tool==='rectangle'){state.drawings.push({type:state.tool,x1:d.x,x2:p.x,p1:d.price,p2:priceFromY(p.y),color:'#e5c77b'});}state.drag=null;draw();});
canvas.addEventListener('pointermove',e=>{if(!state.drag||state.tool!=='cursor')return;const p=point(e),dx=p.x-state.drag.x;const step=Math.max(1,Math.round(Math.abs(dx)/(host.clientWidth/state.visible)));state.offset=Math.max(0,Math.min(state.bars.length-2,state.drag.offset+(dx>0?step:-step)));draw();});
canvas.addEventListener('wheel',e=>{e.preventDefault();state.visible=Math.max(20,Math.min(180,state.visible+(e.deltaY>0?8:-8)));draw();},{passive:false});
function priceFromY(y){if(!state.bars.length)return 0;const r=host.getBoundingClientRect(),bars=state.bars.slice(Math.max(0,state.bars.length-state.offset-state.visible),state.bars.length-state.offset),lo=Math.min(...bars.map(c=>c.low)),hi=Math.max(...bars.map(c=>c.high)),pad=(hi-lo)*.07||1,top=18,plotH=r.height-18-30-(state.volume?Math.min(74,r.height*.16):8);return hi+pad-(y-top)/plotH*((hi-lo)+2*pad);}
function bind(){
 $('pair-select')?.addEventListener('change',()=>{state.offset=0;fetchCandles();});
 document.querySelectorAll('#tf-buttons .tf-btn').forEach(b=>b.addEventListener('click',()=>setTimeout(fetchCandles,0)));
 document.querySelectorAll('[data-tv-tool]').forEach(b=>b.addEventListener('click',()=>{state.tool=b.dataset.tvTool;document.querySelectorAll('[data-tv-tool]').forEach(x=>x.classList.toggle('bg-cyan-500/25',x===b));}));
 document.querySelectorAll('[data-tv-type]').forEach(b=>b.addEventListener('click',()=>{state.line=b.dataset.tvType==='line';draw();}));
 document.querySelectorAll('[data-tv-action]').forEach(b=>b.addEventListener('click',()=>{const a=b.dataset.tvAction;if(a==='refresh')fetchCandles();if(a==='fit'){state.visible=90;state.offset=0;draw();}if(a==='clear'){state.drawings=[];draw();}if(a==='volume'){state.volume=!state.volume;draw();b.classList.toggle('text-emerald-300',state.volume);}if(a==='live'){state.live=!state.live;b.textContent=state.live?'● LIVE ON':'○ LIVE OFF';b.classList.toggle('text-emerald-300',state.live);}}));
 $('btn-scan-market')?.addEventListener('click',()=>setTimeout(fetchCandles,200));
 $('btn-full-market-analysis')?.addEventListener('click',()=>setTimeout(fetchCandles,200));
 window.addEventListener('resize',size);
}
window.PatwinTradingViewChart={setMarket:(pair,tf)=>{if(pair&&$('pair-select'))$('pair-select').value=pair;if(tf){const b=document.querySelector('#tf-buttons [data-tf="'+tf+'"]');if(b)b.click();}fetchCandles();},drawAnalysis:a=>{state.analysis=a||null;draw();},drawNewsEvents:()=>{},getChart:()=>null,getBars:()=>state.bars.slice(),refresh:fetchCandles,setDrawMode:t=>{state.tool=t||'cursor';},clearDrawings:()=>{state.drawings=[];draw();},getSymbol:()=>normalize(state.pair),getTimeframe:()=>state.tf};
bind();size();fetchCandles();setInterval(()=>{if(state.live&&document.visibilityState==='visible')fetchCandles();},30000);
})();