/* PATWIN AI — official TradingView Advanced Chart integration.
 * Cross-origin widget: app does not scrape its candles or draw into its iframe.
 * Eric AI continues to analyse verified Worker OHLC independently.
 */
const $=id=>document.getElementById(id);
let activeSymbol='XAUUSD',activeTf='H1',renderSequence=0,renderTimer=null;
const INTERVALS={M1:'1',M5:'5',M15:'15',M30:'30',H1:'60',H4:'240',D1:'D'};
const KNOWN={XAUUSD:'OANDA:XAUUSD',XAGUSD:'OANDA:XAGUSD',XPTUSD:'OANDA:XPTUSD',XPDUSD:'OANDA:XPDUSD',EURUSD:'FX:EURUSD',GBPUSD:'FX:GBPUSD',GBPJPY:'FX:GBPJPY',USDJPY:'FX:USDJPY',AUDUSD:'FX:AUDUSD',NZDUSD:'FX:NZDUSD',USDCAD:'FX:USDCAD',USDCHF:'FX:USDCHF',EURGBP:'FX:EURGBP',EURJPY:'FX:EURJPY',NAS100:'CAPITALCOM:US100',US30:'CAPITALCOM:US30',SPX500:'CAPITALCOM:US500',GER40:'CAPITALCOM:DE40',UK100:'CAPITALCOM:UK100',BTCUSD:'BITSTAMP:BTCUSD',ETHUSD:'BITSTAMP:ETHUSD',SOLUSD:'COINBASE:SOLUSD',XRPUSD:'BITSTAMP:XRPUSD',WTI:'TVC:USOIL',BRENT:'TVC:UKOIL',NATGAS:'NYMEX:NG1!',COPPER:'COMEX:HG1!'};
function normaliseSymbol(value){return String(value||'XAUUSD').replaceAll('/','').toUpperCase();}
function tvSymbol(value){const s=normaliseSymbol(value);if(KNOWN[s])return KNOWN[s];if(/^[A-Z]{6}$/.test(s))return 'FX:'+s;if(/^[A-Z]{3,8}USD$/.test(s))return 'BITSTAMP:'+s;return s;}
function interval(value){return INTERVALS[String(value||'H1').toUpperCase()]||'60';}
function status(message,error=false){const el=$('vela-chart-status');if(!el)return;el.textContent=message;el.className='absolute left-3 bottom-3 z-20 rounded-lg border px-3 py-1.5 text-[10px] '+(error?'border-amber-500/40 bg-slate-950/95 text-amber-200':'border-slate-700 bg-slate-950/90 text-slate-300');}
function render(){
 const seq=++renderSequence,host=$('vela-chart');if(!host)return;
 if(renderTimer)clearTimeout(renderTimer);host.replaceChildren();
 const symbol=tvSymbol(activeSymbol),iv=interval(activeTf);
 const container=document.createElement('div');container.className='tradingview-widget-container';container.style.cssText='height:100%;width:100%;';
 const widget=document.createElement('div');widget.className='tradingview-widget-container__widget';widget.style.cssText='height:calc(100% - 24px);width:100%;';
 const attribution=document.createElement('div');attribution.className='text-right text-[10px] text-slate-500 pr-2 pb-1';
 const link=document.createElement('a');link.href='https://www.tradingview.com/chart/?symbol='+encodeURIComponent(symbol);link.target='_blank';link.rel='noopener noreferrer';link.textContent='Open '+symbol+' on TradingView';attribution.append(link);
 const script=document.createElement('script');script.type='text/javascript';script.async=true;script.src='https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
 script.textContent=JSON.stringify({autosize:true,symbol,interval:iv,timezone:'Etc/UTC',theme:'dark',style:'1',locale:'en',backgroundColor:'#080d18',gridColor:'rgba(148,163,184,0.08)',allow_symbol_change:true,hide_side_toolbar:false,hide_top_toolbar:false,hide_legend:false,hide_volume:false,withdateranges:true,save_image:false,details:false,hotlist:false,calendar:false,support_host:'https://www.tradingview.com'});
 container.append(widget,attribution,script);host.append(container);
 status('Loading official TradingView chart • '+symbol+' • '+activeTf+'…');
 renderTimer=setTimeout(()=>{if(seq===renderSequence&&host.contains(container))status('TradingView is taking longer than expected. Check internet access or open the chart directly.',true);},18000);
 script.addEventListener('error',()=>{if(seq===renderSequence)status('TradingView widget could not load. Check internet access, then refresh the page.',true);});
 script.addEventListener('load',()=>{if(seq===renderSequence){clearTimeout(renderTimer);status('TradingView Advanced Chart • '+symbol+' • '+activeTf+' • native tools enabled');}});
}
function setMarket(pair,tf){const nextSymbol=normaliseSymbol(pair),nextTf=String(tf||activeTf).toUpperCase();if(nextSymbol===activeSymbol&&nextTf===activeTf)return;activeSymbol=nextSymbol;activeTf=INTERVALS[nextTf]?nextTf:'H1';render();}
function drawAnalysis(analysis){const zones=Array.isArray(analysis?.zones)?analysis.zones:[];status('TradingView • '+activeSymbol+' • Eric AI validated '+zones.length+' supply/demand zones (levels listed in AI signal panel)');}
function drawNewsEvents(events){const count=Array.isArray(events)?events.length:0;status('TradingView • '+activeSymbol+' • '+count+' calendar events loaded in Eric AI news panel');}
function setDrawMode(){status('Use TradingView’s native left-side drawing toolbar inside the chart.');}
function clearDrawings(){status('Clear drawings using TradingView’s native chart controls.');}
function refresh(){render();}
function boot(){const pair=$('pair-select')?.value||'XAU/USD';const tf=document.querySelector('#tf-buttons .tf-btn.bg-cyan-500\\/20')?.dataset.tf||'H1';activeSymbol=normaliseSymbol(pair);activeTf=tf;render();}
window.PatwinVelaChart={setMarket,drawAnalysis,drawNewsEvents,setDrawMode,clearDrawings,refresh,getChart:()=>null,getBars:()=>[]};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
