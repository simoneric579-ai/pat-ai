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
