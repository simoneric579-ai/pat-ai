//+------------------------------------------------------------------+
//| Patwin AI / Pipnex v5 Auto Executor                              |
//| Limit-order execution, broker-aware risk sizing, TP1 partial/BE  |
//| Attach to one chart per symbol. Add Worker URL to MT5 WebRequest. |
//+------------------------------------------------------------------+
#property strict
#property version   "5.0"
#property description "Patwin AI signal polling and risk-controlled MT5 execution"

#include <Trade/Trade.mqh>
CTrade trade;

input string WorkerBaseUrl = "https://pat-ai.simoneric579.workers.dev";
input string SharedSecret = "";             // Must match MT5_WEBHOOK_SECRET
input bool   EnableTrading = false;         // Keep disabled until verified live signals and demo testing
input long   MagicNumber = 505018;
input double RiskPercent = 0.50;            // Risk per trade as % of equity
input double MaxSpreadPoints = 80;
input int    PollSeconds = 10;
input int    SlippagePoints = 20;
input bool   UseTP2AsFinalTarget = true;
input double TP1ClosePercent = 50.0;

string GVPrefix = "PATWIN_V5_";
datetime lastPoll = 0;
string lastSignalKey = "";

string JsonValue(const string json,const string key)
{
   string token = "\"" + key + "\"";
   int p = StringFind(json, token);
   if(p < 0) return "";
   p = StringFind(json, ":", p + StringLen(token));
   if(p < 0) return "";
   p++;
   while(p < StringLen(json) && (StringGetCharacter(json,p)==' ' || StringGetCharacter(json,p)=='\t')) p++;
   if(p >= StringLen(json)) return "";
   if(StringGetCharacter(json,p)=='\"')
   {
      int q = p+1;
      while(q < StringLen(json))
      {
         if(StringGetCharacter(json,q)=='\"' && StringGetCharacter(json,q-1)!='\\') break;
         q++;
      }
      return (q < StringLen(json) ? StringSubstr(json,p+1,q-p-1) : "");
   }
   int q=p;
   while(q<StringLen(json) && StringGetCharacter(json,q)!=',' && StringGetCharacter(json,q)!='}' && StringGetCharacter(json,q)!=']') q++;
   string v=StringSubstr(json,p,q-p);
   StringTrimLeft(v); StringTrimRight(v);
   return v;
}

double JsonNumber(const string json,const string key,const double fallback=0.0)
{
   string s=JsonValue(json,key);
   if(s=="" || s=="null") return fallback;
   return StringToDouble(s);
}

bool JsonBool(const string json,const string key)
{
   string s=JsonValue(json,key);
   return (s=="true" || s=="1");
}

double NormalizeVolume(double lots)
{
   double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);
   double minv=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);
   double maxv=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MAX);
   if(step<=0 || minv<=0) return 0;
   lots=MathFloor(lots/step)*step;
   lots=MathMax(0.0,MathMin(maxv,lots));
   if(lots<minv) return 0;
   int digits=2;
   if(step<0.01) digits=3;
   if(step<0.001) digits=4;
   return NormalizeDouble(lots,digits);
}

double LotsForRisk(const ENUM_ORDER_TYPE type,const double entry,const double sl)
{
   double riskCash=AccountInfoDouble(ACCOUNT_EQUITY)*RiskPercent/100.0;
   double oneLotProfit=0;
   if(riskCash<=0 || !OrderCalcProfit(type,_Symbol,1.0,entry,sl,oneLotProfit)) return 0;
   double lossPerLot=MathAbs(oneLotProfit);
   if(lossPerLot<=0) return 0;
   return NormalizeVolume(riskCash/lossPerLot);
}

bool HasOurPosition()
{
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket>0 && PositionGetString(POSITION_SYMBOL)==_Symbol &&
         (long)PositionGetInteger(POSITION_MAGIC)==MagicNumber) return true;
   }
   return false;
}

bool HasOurPending()
{
   for(int i=OrdersTotal()-1;i>=0;i--)
   {
      ulong ticket=OrderGetTicket(i);
      if(ticket>0 && OrderGetString(ORDER_SYMBOL)==_Symbol &&
         (long)OrderGetInteger(ORDER_MAGIC)==MagicNumber) return true;
   }
   return false;
}

bool PollSignal(string &body)
{
   string url=WorkerBaseUrl+"/api/signal-latest";
   char data[],result[];
   string headers="Accept: application/json\r\n";
   if(SharedSecret!="") headers+="X-Execution-Secret: "+SharedSecret+"\r\n";
   string responseHeaders;
   ResetLastError();
   int code=WebRequest("GET",url,headers,8000,data,result,responseHeaders);
   if(code!=200)
   {
      Print("Patwin signal poll failed. HTTP=",code," error=",GetLastError());
      return false;
   }
   body=CharArrayToString(result,0,-1,CP_UTF8);
   return (StringLen(body)>2);
}

void ManageTP1()
{
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || PositionGetString(POSITION_SYMBOL)!=_Symbol ||
         (long)PositionGetInteger(POSITION_MAGIC)!=MagicNumber) continue;

      string key=GVPrefix+"TP1_"+_Symbol+"_"+(string)MagicNumber;
      string doneKey=GVPrefix+"TP1DONE_"+_Symbol+"_"+(string)MagicNumber;
      if(!GlobalVariableCheck(key) || GlobalVariableCheck(doneKey)) continue;
      double tp1=GlobalVariableGet(key);
      long type=PositionGetInteger(POSITION_TYPE);
      double bid=SymbolInfoDouble(_Symbol,SYMBOL_BID);
      double ask=SymbolInfoDouble(_Symbol,SYMBOL_ASK);
      bool reached=(type==POSITION_TYPE_BUY ? bid>=tp1 : ask<=tp1);
      if(!reached) continue;

      double volume=PositionGetDouble(POSITION_VOLUME);
      double closeVol=NormalizeVolume(volume*TP1ClosePercent/100.0);
      double minVol=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);
      bool partialOk=false;
      if(closeVol>=minVol && closeVol<volume)
         partialOk=trade.PositionClosePartial(ticket,closeVol);
      else
         partialOk=trade.PositionClose(ticket); // Too small to split safely.

      if(partialOk)
      {
         double entry=PositionGetDouble(POSITION_PRICE_OPEN);
         double oldTP=PositionGetDouble(POSITION_TP);
         if(PositionSelectByTicket(ticket))
            trade.PositionModify(ticket,entry,oldTP);
         GlobalVariableSet(doneKey,(double)TimeCurrent());
         Print("TP1 handled; partial close and break-even requested. Ticket ",ticket);
      }
      else Print("TP1 close failed: ",trade.ResultRetcodeDescription());
   }
}

void PlaceSignal(const string json)
{
   if(!EnableTrading) { Print("Signal received; trading disabled. EnableTrading=false."); return; }
   if(JsonValue(json,"active")!="true") return;
   if(HasOurPosition() || HasOurPending()) return;

   string symbol=JsonValue(json,"symbol");
   if(symbol=="" || symbol!=_Symbol) return;
   string direction=JsonValue(json,"direction");
   StringToUpper(direction);
   if(direction=="") { direction=JsonValue(json,"type"); StringToUpper(direction); }
   double entry=JsonNumber(json,"entry",JsonNumber(json,"entry_price",0));
   double sl=JsonNumber(json,"sl",JsonNumber(json,"stop_loss",0));
   double tp1=JsonNumber(json,"tp1",JsonNumber(json,"take_profit_1",0));
   double tp2=JsonNumber(json,"tp2",JsonNumber(json,"take_profit_2",0));
   string signalKey=JsonValue(json,"signal_key");
   if(signalKey=="") signalKey=JsonValue(json,"id");
   if(entry<=0 || sl<=0 || tp1<=0 || (direction!="BUY" && direction!="SELL")) return;
   if(signalKey!="" && signalKey==lastSignalKey) return;

   double point=SymbolInfoDouble(_Symbol,SYMBOL_POINT);
   double spread=(SymbolInfoDouble(_Symbol,SYMBOL_ASK)-SymbolInfoDouble(_Symbol,SYMBOL_BID))/point;
   if(spread>MaxSpreadPoints) { Print("Spread guard: ",spread," points"); return; }

   double bid=SymbolInfoDouble(_Symbol,SYMBOL_BID);
   double ask=SymbolInfoDouble(_Symbol,SYMBOL_ASK);
   ENUM_ORDER_TYPE calcType=(direction=="BUY" ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
   double finalTP=(UseTP2AsFinalTarget && tp2>0 ? tp2 : tp1);
   double lots=LotsForRisk(calcType,entry,sl);
   if(lots<=0) { Print("Risk sizing returned below broker minimum or invalid contract data."); return; }

   int digits=(int)SymbolInfoInteger(_Symbol,SYMBOL_DIGITS);
   entry=NormalizeDouble(entry,digits); sl=NormalizeDouble(sl,digits); finalTP=NormalizeDouble(finalTP,digits);
   trade.SetExpertMagicNumber(MagicNumber);
   trade.SetDeviationInPoints(SlippagePoints);
   bool ok=false;
   if(direction=="BUY" && entry<ask && sl<entry && finalTP>entry)
      ok=trade.BuyLimit(lots,entry,_Symbol,sl,finalTP,ORDER_TIME_GTC,0,"PATWIN_V5");
   else if(direction=="SELL" && entry>bid && sl>entry && finalTP<entry)
      ok=trade.SellLimit(lots,entry,_Symbol,sl,finalTP,ORDER_TIME_GTC,0,"PATWIN_V5");
   else
   {
      Print("Signal levels are not valid limit-order geometry for current price; no market order fallback.");
      return;
   }

   if(ok)
   {
      GlobalVariableSet(GVPrefix+"TP1_"+_Symbol+"_"+(string)MagicNumber,tp1);
      GlobalVariableDel(GVPrefix+"TP1DONE_"+_Symbol+"_"+(string)MagicNumber);
      lastSignalKey=signalKey;
      Print(direction," limit placed. Lots=",lots," Entry=",entry," SL=",sl," TP1=",tp1," TP2=",finalTP);
   }
   else Print("Order rejected: ",trade.ResultRetcodeDescription());
}

int OnInit()
{
   trade.SetExpertMagicNumber(MagicNumber);
   EventSetTimer(MathMax(2,PollSeconds));
   Print("Patwin AI v5 Executor ready. Trading enabled=",EnableTrading,
         ". Add ",WorkerBaseUrl," to MT5 Tools > Options > Expert Advisors > WebRequest.");
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason) { EventKillTimer(); }

void OnTimer()
{
   ManageTP1();
   if(TimeCurrent()-lastPoll<PollSeconds) return;
   lastPoll=TimeCurrent();
   string body;
   if(PollSignal(body)) PlaceSignal(body);
}

void OnTick() { ManageTP1(); }
