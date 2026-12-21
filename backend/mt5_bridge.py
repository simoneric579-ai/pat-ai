import os
from decimal import Decimal
from metaapi_cloud_sdk import MetaApi


async def place_mt5_market_order(
    symbol: str,
    side: str,
    lot_size: Decimal,
    stop_loss: Decimal | None = None,
    take_profit: Decimal | None = None,
    comment: str = "PatwinAI",
    account_id: str | None = None,
) -> dict:
    token = os.environ.get("METAAPI_TOKEN")
    resolved_account_id = account_id or os.environ.get("METAAPI_ACCOUNT_ID")
    if not token or not resolved_account_id:
        raise RuntimeError("METAAPI_TOKEN or METAAPI_ACCOUNT_ID is not configured.")

    api = MetaApi(token=token)
    account = await api.metatrader_account_api.get_account(account_id=resolved_account_id)

    if account.state != "DEPLOYED":
        await account.deploy()
    await account.wait_synchronized()

    connection = account.get_rpc_connection()
    await connection.connect()
    await connection.wait_synchronized()

    volume = float(lot_size)
    sl = float(stop_loss) if stop_loss is not None else None
    tp = float(take_profit) if take_profit is not None else None
    options = {"comment": comment}

    try:
        if side == "BUY":
            result = await connection.create_market_buy_order(
                symbol=symbol.upper(),
                volume=volume,
                stop_loss=sl,
                take_profit=tp,
                options=options,
            )
        elif side == "SELL":
            result = await connection.create_market_sell_order(
                symbol=symbol.upper(),
                volume=volume,
                stop_loss=sl,
                take_profit=tp,
                options=options,
            )
        else:
            raise ValueError(f"Unsupported side for market execution: {side}")
        return result
    finally:
        await connection.close()


async def get_broker_snapshot(symbol: str, account_id: str | None = None) -> dict:
    """Read current account, symbol contract, quote and positions from MetaApi."""
    import asyncio
    from datetime import datetime, timezone
    token = os.environ.get("METAAPI_TOKEN")
    resolved = account_id or os.environ.get("METAAPI_ACCOUNT_ID")
    if not token or not resolved:
        raise RuntimeError("MetaApi credentials are not configured.")
    api = MetaApi(token=token)
    account = await api.metatrader_account_api.get_account(account_id=resolved)
    if account.state != "DEPLOYED":
        await account.deploy()
    await account.wait_synchronized()
    connection = account.get_rpc_connection()
    await connection.connect()
    await connection.wait_synchronized()
    try:
        info, spec, price, positions = await asyncio.gather(
            connection.get_account_information(),
            connection.get_symbol_specification(symbol.upper()),
            connection.get_symbol_price(symbol.upper()),
            connection.get_positions(),
        )
        raw_time = price.get("time")
        quote_time = raw_time if isinstance(raw_time, datetime) else datetime.fromisoformat(str(raw_time).replace("Z", "+00:00"))
        if quote_time.tzinfo is None:
            quote_time = quote_time.replace(tzinfo=timezone.utc)
        age = (datetime.now(timezone.utc) - quote_time.astimezone(timezone.utc)).total_seconds()
        return {
            "account_id": resolved,
            "account": {k: info.get(k) for k in ("balance", "credit", "equity", "margin", "freeMargin", "currency", "tradeAllowed")},
            "tradeAllowed": info.get("tradeAllowed", False),
            "specification": {k: spec.get(k) for k in ("tickSize", "minVolume", "maxVolume", "volumeStep")},
            "quote": {"bid": price.get("bid"), "ask": price.get("ask"), "lossTickValue": price.get("lossTickValue"), "time": quote_time.isoformat(), "fresh": -2 <= age <= 10},
            "positions": positions,
        }
    finally:
        await connection.close()
