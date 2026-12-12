/* Official TradingView Advanced Chart embed for PATWIN AI.
 * This deliberately does not render a homemade candlestick chart.
 * The embedded TradingView widget owns its chart UI and native drawing tools.
 */
(function(){
  'use strict';
  const $=id=>document.getElementById(id);
  const TF={M1:'1',M5:'5',M15:'15',M30:'30',H1:'60',H4:'240',D1:'D'};
  const SYMBOLS={
    'XAUUSD':'OANDA:XAUUSD','XAU/USD':'OANDA:XAUUSD',
    'EURUSD':'FX:EURUSD','EUR/USD':'FX:EURUSD',
    'GBPUSD':'FX:GBPUSD','GBP/USD':'FX:GBPUSD',
    'USDJPY':'FX:USDJPY','USD/JPY':'FX:USDJPY',
    'BTCUSD':'BINANCE:BTCUSDT','BTC/USD':'BINANCE:BTCUSDT',
    'ETHUSD':'BINANCE:ETHUSDT','ETH/USD':'BINANCE:ETHUSDT',
    'NAS100':'CAPITALCOM:US100','US100':'CAPITALCOM:US100',
    'SPX500':'CAPITALCOM:US500','US30':'CAPITALCOM:US30',
    'XAGUSD':'OANDA:XAGUSD','XAG/USD':'OANDA:XAGUSD'
  };
  let activePair='XAU/USD',activeTf='H1',generation=0,lastAnalysis=null;
  function cleanPair(pair){return String(pair||'XAU/USD').trim().toUpperCase();}
  function symbolFor(pair){
    const p=cleanPair(pair),compact=p.replace(/[^A-Z0-9]/g,'');
    if(SYMBOLS[p])return SYMBOLS[p];
    if(SYMBOLS[compact])return SYMBOLS[compact];
    if(/^[A-Z]{6}$/.test(compact))return 'FX:'+compact;
    if(/^[A-Z0-9]+$/.test(compact))return compact;
    return 'OANDA:XAUUSD';
  }
  function intervalFor(tf){return TF[String(tf||'H1').toUpperCase()]||'60';}
  function status(message,error){
    const el=$('vela-chart-status');if(!el)return;
    el.textContent=message;
    el.className='absolute left-3 bottom-3 z-20 rounded-lg border px-3 py-1.5 text-[10px] '+(error?'border-amber-500/40 bg-slate-950/95 text-amber-200':'border-slate-700 bg-slate-950/90 text-slate-300');
  }
  function prepareOfficialSurface(){
    const toolbar=$('tradeview-toolbar');if(toolbar)toolbar.style.display='none';
    const host=$('vela-chart');if(!host)return null;
    host.style.width='100%';host.style.height='100%';host.style.minHeight='420px';
    const note=host.parentElement?.parentElement?.querySelector('p');
    if(note&&/lightweight candlestick renderer/i.test(note.textContent||''))note.style.display='none';
    return host;
  }
  function render(){
    const host=prepareOfficialSurface();if(!host)return;
    const seq=++generation;
    const tvSymbol=symbolFor(activePair),interval=intervalFor(activeTf);
    host.replaceChildren();
    const root=document.createElement('div');
    root.className='tradingview-widget-container';
    root.style.cssText='width:100%;height:100%;min-height:420px;';
    const widget=document.createElement('div');
    widget.className='tradingview-widget-container__widget';
    widget.style.cssText='width:100%;height:calc(100% - 32px);';
    root.appendChild(widget);
    const attribution=document.createElement('div');
    attribution.className='tradingview-widget-copyright';
    attribution.style.cssText='height:32px;display:flex;align-items:center;justify-content:center;font-size:11px;color:#94a3b8;';
    const credit=document.createElement('a');
    credit.href='https://www.tradingview.com/';credit.target='_blank';credit.rel='noopener nofollow';
    credit.textContent='Chart by TradingView';credit.style.cssText='color:#94a3b8;text-decoration:underline;';
    attribution.appendChild(credit);root.appendChild(attribution);
    const script=document.createElement('script');
    script.type='text/javascript';script.async=true;
    script.src='https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    const config={
      autosize:true,
      symbol:tvSymbol,
      interval,
      timezone:'Etc/UTC',
      theme:'dark',
      style:'1',
      locale:'en',
      allow_symbol_change:true,
      calendar:false,
      hide_side_toolbar:false,
      hide_top_toolbar:false,
      hide_volume:false,
      save_image:false,
      withdateranges:true,
      details:true,
      hotlist:false,
      support_host:'https://www.tradingview.com',
      studies:[],
      enabled_features:['show_symbol_logo','side_toolbar_in_fullscreen_mode'],
      disabled_features:['header_compare']
    };
    script.textContent=JSON.stringify(config);
    script.onerror=()=>{if(seq===generation)status('TradingView could not load. Check internet access or retry.',true);};
    root.appendChild(script);host.appendChild(root);
    status('Official TradingView Advanced Chart • '+tvSymbol+' • '+activeTf+' • loading…');
    script.onload=()=>{if(seq===generation)status('TradingView widget script loaded • '+tvSymbol+' • '+activeTf);};
  }
  function setMarket(pair,tf){
    const nextPair=cleanPair(pair||activePair),nextTf=String(tf||activeTf).toUpperCase();
    if(nextPair===activePair&&nextTf===activeTf)return;
    activePair=nextPair;activeTf=TF[nextTf]?nextTf:'H1';render();
  }
  function drawAnalysis(analysis){
    lastAnalysis=analysis||null;
    window.PATWIN_PENDING_ANALYSIS=lastAnalysis;
    const zones=Array.isArray(lastAnalysis?.zones)?lastAnalysis.zones.length:0;
    status(zones?'TradingView chart active • '+zones+' AI-validated zones are listed in Eric’s setup panel':'TradingView chart active • Eric analysis appears in the setup panel');
  }
  function drawNewsEvents(events){
    const count=Array.isArray(events)?events.length:0;
    if(count)status('TradingView chart active • '+count+' calendar events available in AI News IQ');
  }
  function boot(){
    const host=prepareOfficialSurface();if(!host)return;
    const pair=$('pair-select')?.value||activePair;
    const selected=document.querySelector('#tf-buttons .tf-btn.bg-cyan-500\\/20')?.dataset.tf||activeTf;
    activePair=cleanPair(pair);activeTf=TF[selected]?selected:'H1';
    render();
  }
  window.PatwinVelaChart={
    setMarket,drawAnalysis,drawNewsEvents,
    getChart:()=>null,
    getBars:()=>[],
    refresh:render,
    setDrawMode:()=>status('Use TradingView’s native left toolbar for drawing tools'),
    clearDrawings:()=>status('Clear drawings with TradingView’s native remove-drawings control'),
    getSymbol:()=>symbolFor(activePair),
    getTimeframe:()=>activeTf
  };
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();