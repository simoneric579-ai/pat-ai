"""Fail-closed broker-derived risk checks for Patwin Flip Mode.

This module never places orders. It evaluates a candidate against broker facts
and returns a sizing preview; execution is a separate, deliberately locked step.
"""
from dataclasses import dataclass, asdict
from datetime import datetime, timezone
from decimal import Decimal, ROUND_FLOOR, InvalidOperation
from typing import Any


def dec(value: Any, field: str) -> Decimal:
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError(f"Invalid broker value: {field}")
    if not result.is_finite():
        raise ValueError(f"Non-finite broker value: {field}")
    return result


@dataclass
class Preflight:
    allowed: bool
    status: str
    symbol: str
    side: str
    entry: str | None
    stop_loss: str | None
    take_profit: str | None
    lots: str
    risk_cash: str
    estimated_loss: str
    estimated_risk_pct: str
    reasons: list[str]
    execution_enabled: bool = False

    def to_dict(self):
        return asdict(self)


def evaluate_candidate(candidate: dict, broker: dict, *,
                       daily_drawdown_pct: Any, total_drawdown_pct: Any,
                       consecutive_losses: int, growth_allocation_cash: Any = "2.69", min_reward_risk: Decimal = Decimal("2.0"), max_quote_age_seconds: int = 10,
                       max_spread_ticks: Decimal = Decimal("5")) -> Preflight:
    reasons: list[str] = []
    symbol = str(candidate.get("symbol", "")).strip().upper()
    side = str(candidate.get("side", "")).strip().upper()
    if not symbol or len(symbol) > 24 or side not in {"BUY", "SELL"}:
        raise ValueError("Candidate must contain a valid symbol and BUY/SELL side.")

    account = broker.get("account") or {}
    spec = broker.get("specification") or {}
    quote = broker.get("quote") or {}
    balance = dec(account.get("balance"), "balance")
    credit = dec(account.get("credit", 0), "credit")
    free_margin = dec(account.get("freeMargin"), "freeMargin")
    bid, ask = dec(quote.get("bid"), "bid"), dec(quote.get("ask"), "ask")
    tick_size = dec(spec.get("tickSize"), "tickSize")
    loss_tick_value = dec(quote.get("lossTickValue"), "lossTickValue")
    min_volume = dec(spec.get("minVolume"), "minVolume")
    max_volume = dec(spec.get("maxVolume"), "maxVolume")
    volume_step = dec(spec.get("volumeStep"), "volumeStep")

    if balance <= 0 or credit < 0 or free_margin <= 0:
        reasons.append("Broker cash balance, credit or free margin is invalid.")
    if tick_size <= 0 or loss_tick_value <= 0 or min_volume <= 0 or volume_step <= 0 or max_volume < min_volume:
        reasons.append("Broker symbol contract specification is invalid.")
    if not broker.get("tradeAllowed", account.get("tradeAllowed", False)):
        reasons.append("Broker account does not currently allow trading.")
    if not quote.get("fresh", False):
        reasons.append("Broker quote is stale or was not verified.")
    try:
        quote_time = datetime.fromisoformat(str(quote.get("time", "")).replace("Z", "+00:00"))
        age = (datetime.now(timezone.utc) - quote_time.astimezone(timezone.utc)).total_seconds()
        if age < -2 or age > max_quote_age_seconds:
            reasons.append("Broker quote timestamp is outside the permitted freshness window.")
    except (ValueError, TypeError):
        reasons.append("Broker quote timestamp is missing or invalid.")

    spread_ticks = (ask - bid) / tick_size if tick_size > 0 else Decimal("Infinity")
    if ask < bid or spread_ticks > max_spread_ticks:
        reasons.append("Broker spread is invalid or exceeds the configured limit.")

    daily = dec(daily_drawdown_pct, "daily_drawdown_pct")
    total = dec(total_drawdown_pct, "total_drawdown_pct")
    if daily < 0 or total < 0:
        reasons.append("Drawdown metrics are invalid.")
    if daily >= Decimal("5"):
        reasons.append("Daily drawdown guardrail reached (5%).")
    if total >= Decimal("10"):
        reasons.append("Total drawdown guardrail reached (10%).")
    if consecutive_losses >= 3:
        reasons.append("Three consecutive losses: automatic pause required.")

    entry = ask if side == "BUY" else bid
    try:
        stop = dec(candidate.get("stop_loss"), "stop_loss")
        target = dec(candidate.get("take_profit"), "take_profit")
    except ValueError as exc:
        reasons.append(str(exc))
        stop, target = Decimal("0"), Decimal("0")
    valid_stop = stop < entry if side == "BUY" else stop > entry
    valid_target = target > entry if side == "BUY" else target < entry
    if not valid_stop:
        reasons.append("Stop-loss is missing or on the wrong side of the broker entry.")
    if not valid_target:
        reasons.append("Take-profit is missing or on the wrong side of the broker entry.")
    if valid_stop and valid_target:
        stop_distance = abs(entry - stop)
        reward_distance = abs(target - entry)
        reward_risk = reward_distance / stop_distance if stop_distance > 0 else Decimal("0")
        if reward_risk < min_reward_risk:
            reasons.append(f"Minimum reward-to-risk is below the required {min_reward_risk}:1 minimum.")

    lots = Decimal("0")
    growth_cash = dec(growth_allocation_cash, "growth_allocation_cash")
    risk_base_cash = min(balance, growth_cash)
    risk_cash = risk_base_cash * Decimal("0.01")
    if growth_cash <= 0:
        reasons.append("The separate Flip Growth allocation is empty; pause new entries.")
    estimated_loss = Decimal("0")
    if valid_stop and tick_size > 0 and loss_tick_value > 0 and volume_step > 0:
        loss_per_lot = abs(entry - stop) / tick_size * loss_tick_value
        raw_lots = risk_cash / loss_per_lot if loss_per_lot > 0 else Decimal("0")
        lots = (min(raw_lots, max_volume) / volume_step).to_integral_value(rounding=ROUND_FLOOR) * volume_step
        if lots < min_volume:
            reasons.append("Minimum broker volume would exceed the 1% cash-balance risk budget. Skip this setup.")
        else:
            estimated_loss = loss_per_lot * lots
            if estimated_loss > risk_cash:
                reasons.append("Rounded broker volume exceeds the 1% risk budget.")

    allowed = not reasons
    return Preflight(
        allowed=allowed,
        status="PREFLIGHT_PASSED_NO_ORDER_SENT" if allowed else "BLOCKED",
        symbol=symbol, side=side, entry=str(entry), stop_loss=str(stop), take_profit=str(target),
        lots=str(lots if allowed else Decimal("0")), risk_cash=str(risk_cash),
        estimated_loss=str(estimated_loss if allowed else Decimal("0")),
        estimated_risk_pct=str((estimated_loss / balance * 100) if allowed and balance > 0 else Decimal("0")),
        reasons=reasons,
    )
