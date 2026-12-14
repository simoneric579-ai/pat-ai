#property strict
#property version   "1.00"
#property description "Patwin AI read-only MT5 market-data bridge"

input string BridgeUrl = "https://pat-ai.simoneric579.workers.dev/api/mt5/bridge/ingest";
input string BridgeSecret = "";
input string Symbols = "XAUUSD,EURUSD";
input string Timeframes = "M5,M15,H1,H4";
input int TimerSeconds = 15;
input int CandleCount = 80;
input int RequestTimeoutMs = 10000;

ENUM_TIMEFRAMES ParseTimeframe(string value)
{
   if(value=="M1") return PERIOD_M1;
   if(value=="M5") return PERIOD_M5;
   if(value=="M15") return PERIOD_M15;
   if(value=="M30") return PERIOD_M30;
   if(value=="H1") return PERIOD_H1;
   if(value=="H2") return PERIOD_H2;
   if(value=="H4") return PERIOD_H4;
   if(value=="D1") return PERIOD_D1;
   return PERIOD_CURRENT;
}
string JsonEscape(string value)
{
   StringReplace(value,"\\","\\\\");
   StringReplace(value,"\"","\\\"");
   return value;
}
string IsoUtc(datetime value)
{
   string out=TimeToString(value,TIME_DATE|TIME_SECONDS);
   StringReplace(out,".","-");
   StringReplace(out," ","T");
   return out+"Z";
}
bool SendSnapshot(string symbol,string tfName)
{
   ENUM_TIMEFRAMES tf=ParseTimeframe(tfName);
   if(tf==PERIOD_CURRENT) { Print("Unsupported timeframe: ",tfName); return false; }
   if(!SymbolSelect(symbol,true)) { Print("Cannot select broker symbol: ",symbol); return false; }
   MqlTick tick;
   if(!SymbolInfoTick(symbol,tick) || tick.bid<=0 || tick.ask<tick.bid) {
      Print("No valid bid/ask for ",symbol); return false;
   }
   MqlRates rates[];
   ArraySetAsSeries(rates,false);
   int copied=CopyRates(symbol,tf,0,MathMax(20,MathMin(500,CandleCount)),rates);
   if(copied<20) { Print("Insufficient chart history for ",symbol," ",tfName,": ",copied); return false; }

   long serverUtcOffset=(long)(TimeTradeServer()-TimeGMT());
   string payload="{\"symbol\":\""+JsonEscape(symbol)+"\",\"interval\":\""+tfName+"\",";
   payload+="\"quote\":{\"bid\":"+DoubleToString(tick.bid,(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS));
   payload+=",\"ask\":"+DoubleToString(tick.ask,(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS));
   payload+=",\"time\":\""+IsoUtc(TimeGMT())+"\"},\"candles\":[";
   for(int i=0;i<copied;i++) {
      if(i>0) payload+=",";
      payload+="{\"time\":"+IntegerToString((long)rates[i].time-serverUtcOffset);
      payload+=",\"open\":"+DoubleToString(rates[i].open,(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS));
      payload+=",\"high\":"+DoubleToString(rates[i].high,(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS));
      payload+=",\"low\":"+DoubleToString(rates[i].low,(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS));
      payload+=",\"close\":"+DoubleToString(rates[i].close,(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS));
      payload+=",\"volume\":"+IntegerToString((long)rates[i].tick_volume)+"}";
   }
   payload+="]}";

   char data[],result[];
   string resultHeaders;
   int bytes=StringToCharArray(payload,data,0,WHOLE_ARRAY,CP_UTF8);
   if(bytes>0) ArrayResize(data,bytes-1);
   string headers="Content-Type: application/json\r\nX-MT5-Bridge-Secret: "+BridgeSecret+"\r\n";
   ResetLastError();
   int status=WebRequest("POST",BridgeUrl,headers,RequestTimeoutMs,data,result,resultHeaders);
   if(status<200 || status>=300) {
      Print("Patwin bridge rejected ",symbol," ",tfName,". HTTP=",status,
            " terminal_error=",GetLastError()," response=",CharArrayToString(result));
      return false;
   }
   Print("Patwin bridge updated ",symbol," ",tfName,": ",CharArrayToString(result));
   return true;
}
int OnInit()
{
   if(StringLen(BridgeSecret)<24) {
      Print("Set a strong BridgeSecret (at least 24 characters) in EA inputs.");
      return INIT_PARAMETERS_INCORRECT;
   }
   int timerPeriod=(int)MathMax(5,TimerSeconds);
   EventSetTimer(timerPeriod);
   Print("Patwin AI MT5 bridge started in READ-ONLY mode. No order functions are present.");
   OnTimer();
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason) { EventKillTimer(); }
void OnTimer()
{
   string symbols[],tfs[];
   int sc=StringSplit(Symbols,',',symbols),tc=StringSplit(Timeframes,',',tfs);
   for(int i=0;i<sc;i++) {
      StringTrimLeft(symbols[i]); StringTrimRight(symbols[i]);
      if(symbols[i]=="") continue;
      for(int j=0;j<tc;j++) {
         StringTrimLeft(tfs[j]); StringTrimRight(tfs[j]);
         if(tfs[j]!="") SendSnapshot(symbols[i],tfs[j]);
      }
   }
}
