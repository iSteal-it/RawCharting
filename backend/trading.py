"""MT5 execution in a dedicated single-process worker, separate from chart and journal IPC."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
import secrets
import time
from typing import Literal

import MetaTrader5 as mt5
from pydantic import BaseModel, ConfigDict, Field
from mt5_bridge import read_journal_terminal


class Account(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str
    login: int
    server: str
    company: str
    mode: str


class Ticket(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    kind: Literal["BUY", "SELL", "BUY_LIMIT", "SELL_LIMIT", "BUY_STOP", "SELL_STOP",
                  "BUY_STOP_LIMIT", "SELL_STOP_LIMIT", "CANCEL", "CLOSE", "CLOSE_BY",
                  "PROTECT", "MODIFY", "PLAN"]
    expected: float | None = Field(None, gt=0)
    expires: int | None = Field(None, gt=0)
    trail: float | None = Field(None, gt=0)
    targets: list[tuple[float, float]] = Field(default_factory=list, max_length=3)
    volume: float | None = Field(None, gt=0)
    price: float | None = Field(None, gt=0)
    limit: float | None = Field(None, gt=0)
    sl: float | None = Field(None, gt=0)
    tp: float | None = Field(None, gt=0)
    ticket: int | None = Field(None, gt=0)
    opposite: int | None = Field(None, gt=0)


class TradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chart: Account
    account: Account | None = None
    symbol: str = Field(min_length=1, max_length=128)
    ticket: Ticket | None = None
    token: str | None = None
    period: Literal["today", "yesterday", "3", "7", "custom"] = "today"
    start: date | None = None
    end: date | None = None
    page: int = Field(0, ge=0, le=50000)


def identity(status):
    if not status or not status.get("connected") or not all(status.get(k) for k in (
        "active_terminal_path", "account_login", "server", "company", "account_mode"
    )):
        raise ValueError("Connect a logged-in MT5 terminal.")
    return Account(path=status["active_terminal_path"], login=status["account_login"],
                   server=status["server"], company=status["company"], mode=status["account_mode"])


def connect(path):
    status, error = read_journal_terminal(path, None)
    if error or not status or not status.get("connected"):
        raise ValueError("Trading terminal unavailable. Select an account again.")
    check_identity(identity(status))
    return status


def check_identity(account):
    info = mt5.account_info()
    terminal = mt5.terminal_info()
    if (not terminal or not terminal.connected or not info or info.login != account.login
            or info.server.strip() != account.server or info.company.strip() != account.company
            or {0:"Demo", 1:"Contest", 2:"Real"}.get(info.trade_mode) != account.mode):
        raise ValueError("Trading account changed or disconnected. Select it again.")
    return info, terminal


def history(req, status):
    # Native MT5 timestamps and the date picker both use the target server's calendar.
    today = datetime.fromtimestamp(status["server_time_ms"] / 1000, timezone.utc).date()
    end = today
    if req.period == "custom":
        start, end = req.start, req.end
        if not start or not end or end < start or end > today or start.year < 1970:
            raise ValueError("Choose a valid range ending no later than today (server time).")
    elif req.period == "yesterday":
        start = end = today - timedelta(days=1)
    else:
        start = today - timedelta(days=int(req.period if req.period != "today" else 1) - 1)
    # Large custom ranges are fetched one week at a time, newest first.
    if req.page * 7 > (end - start).days:
        raise ValueError("No older dates in this range.")
    end -= timedelta(days=req.page * 7)
    first = max(start, end - timedelta(days=6))
    since = datetime.combine(first, datetime.min.time(), timezone.utc)
    until = datetime.combine(end, datetime.max.time(), timezone.utc)
    deals = mt5.history_deals_get(since, until)
    if deals is None:
        raise ValueError("MT5 could not load deals.")
    rows = [[d.ticket, datetime.fromtimestamp(d.time, timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
             d.symbol, "Buy" if d.type == 0 else "Sell", d.volume, d.price,
             round(d.profit + d.swap + d.commission + getattr(d, "fee", 0), 2)]
            for d in reversed(deals) if d.type in (0, 1) and since.timestamp() <= d.time <= until.timestamp()]
    return dict(rows=rows, first=str(first), end=str(end), older=first > start)


KINDS = {getattr(mt5, 'ORDER_TYPE_' + k): k.replace('_', ' ').title() for k in
         ('BUY','SELL','BUY_LIMIT','SELL_LIMIT','BUY_STOP','SELL_STOP','BUY_STOP_LIMIT','SELL_STOP_LIMIT')}


def snapshot(symbol, status):
    positions, orders = mt5.positions_get(), mt5.orders_get()
    if positions is None or orders is None:
        raise ValueError("MT5 could not read open trades.")
    info = mt5.symbol_info(symbol)
    if info and info.name == symbol and not info.visible:
        mt5.symbol_select(symbol, True)
    tick = mt5.symbol_info_tick(symbol) if info and info.name == symbol else None
    account = mt5.account_info()
    if account is None:
        raise ValueError("Could not refresh MT5 account totals.")
    offset_ms = int(status.get("server_offset_ms") or 0)
    offset_sec = int(round(offset_ms / 1000))
    return dict(balance=status["account_balance"], equity=status["account_equity"],
                margin=account.margin, free=account.margin_free, level=account.margin_level,
                leverage=account.leverage, floating=account.profit, swap=sum(p.swap for p in positions),
                digits=info.digits if info else None, maximum=info.volume_max if info else None,
                tickProfit=info.trade_tick_value_profit if info else None,
                tickLoss=info.trade_tick_value_loss if info else None,
                positionTimes={p.ticket: p.time * 1000 - offset_ms for p in positions},
                currency=status["account_currency"], bid=tick.bid if tick else None,
                ask=tick.ask if tick else None, minimum=info.volume_min if info else None,
                step=info.volume_step if info else None, tickSize=(info.trade_tick_size or info.point) if info else None,
                stopDistance=info.trade_stops_level * info.point if info else None,
                plans={key: plan["settings"] for key, plan in _plans.items() if plan["account"] == identity(status)},
                notices=[v for a,v in _notices if a == identity(status)][-3:],
                positions=[[p.ticket,p.symbol,KINDS.get(p.type),p.volume,p.price_open,p.sl,p.tp,p.profit]
                           for p in positions],
                orders=[[o.ticket,o.symbol,KINDS.get(o.type),o.volume_current,o.price_open,o.sl,o.tp,o.price_stoplimit,
                         (o.time_expiration - offset_sec) if o.time_expiration else 0]
                        for o in orders])


def multiple(value, step):
    return step > 0 and Decimal(str(value)) % Decimal(str(step)) == 0


def build_order(symbol, ticket, details, server_offset_sec=0):
    kind = ticket.kind
    if kind == "CANCEL":
        orders = mt5.orders_get(ticket=ticket.ticket) if ticket.ticket else None
        if not orders or orders[0].symbol != symbol or orders[0].ticket != ticket.ticket:
            raise ValueError("Pending order no longer matches this chart.")
        o = orders[0]
        details["pending"] = f"{KINDS.get(o.type)} · {o.volume_current} lots @ {o.price_open}"
        return dict(action=mt5.TRADE_ACTION_REMOVE, order=ticket.ticket, symbol=symbol)
    info = mt5.symbol_info(symbol)
    if not info or info.name != symbol:
        raise ValueError("Exact symbol unavailable on this account. No symbol conversion is used.")
    result = dict(symbol=symbol, comment="RawCharting")
    volume = ticket.volume
    step = info.trade_tick_size or info.point
    if ticket.expires and ticket.expires <= time.time():
        raise ValueError("Choose a future expiration.")
    if kind == "MODIFY":
        orders = mt5.orders_get(ticket=ticket.ticket) if ticket.ticket else None
        if not orders or orders[0].symbol != symbol or orders[0].ticket != ticket.ticket:
            raise ValueError("Order changed. Refresh pending orders.")
        o = orders[0]
        if o.type not in KINDS or o.volume_current != volume or o.price_open != ticket.expected:
            raise ValueError("Pending entry or volume changed. Refresh first.")
        details["pending"] = f"{KINDS[o.type]} · {o.volume_current} lots @ {o.price_open}"
        details["prior"] = (o.sl, o.tp, o.price_stoplimit, o.time_expiration, o.type_time)
        kind = KINDS[o.type].replace(" ", "_").upper()
    if kind in ("PROTECT","PLAN"):
        positions = mt5.positions_get(ticket=ticket.ticket) if ticket.ticket else None
        if not positions or positions[0].ticket != ticket.ticket or positions[0].symbol != symbol:
            raise ValueError("Position no longer matches this chart.")
        p = positions[0]
        if p.volume != volume:
            raise ValueError("Position size changed. Refresh first.")
        details.update(side=KINDS[p.type], prior=(p.price_open,p.sl,p.tp))
        if kind == "PLAN":
            # The active trail may advance while its replacement is being reviewed.
            # Neither editing nor stopping a plan writes the previous SL back.
            details["prior"] = (p.price_open, p.tp)
            validate_plan(ticket, p, info)
            return None
        for price in (ticket.sl, ticket.tp):
            if price and not multiple(price, step):
                raise ValueError(f"Price must follow the tick size of {step}.")
        return dict(action=mt5.TRADE_ACTION_SLTP, position=p.ticket, symbol=symbol,
                    sl=ticket.sl or 0.0, tp=ticket.tp or 0.0)
    closing = kind in ("CLOSE", "CLOSE_BY")
    if closing:
        positions = mt5.positions_get(ticket=ticket.ticket) if ticket.ticket else None
        if not positions or positions[0].symbol != symbol or positions[0].ticket != ticket.ticket:
            raise ValueError("Position no longer matches this chart.")
        position = positions[0]
        details["side"] = KINDS.get(position.type)
        if position.volume != (ticket.expected or volume) or not volume or volume > position.volume:
            raise ValueError("Position size changed. Refresh and review again.")
        remaining = round(position.volume - volume, 8)
        if remaining and (remaining < info.volume_min or not multiple(remaining,info.volume_step)):
            raise ValueError("Remaining position is below the minimum size or off step.")
        result["position"] = position.ticket
        if kind == "CLOSE_BY":
            other = mt5.positions_get(ticket=ticket.opposite) if ticket.opposite else None
            if not other or other[0].symbol != symbol or other[0].type == position.type or other[0].ticket != ticket.opposite:
                raise ValueError("Select an opposite position on the same symbol.")
            details["paired"] = f"{KINDS.get(other[0].type)} · {other[0].volume} lots"
            return dict(result, action=mt5.TRADE_ACTION_CLOSE_BY, position_by=ticket.opposite)
        kind = "SELL" if position.type == mt5.POSITION_TYPE_BUY else "BUY"
    if (not volume or not info.volume_min <= volume <= info.volume_max or not multiple(volume, info.volume_step)):
        raise ValueError(f"Use {info.volume_min}–{info.volume_max} lots in steps of {info.volume_step}.")
    tick = mt5.symbol_info_tick(symbol)
    if not tick or not 0 < tick.bid <= tick.ask:
        raise ValueError("No valid bid and ask for this symbol.")
    pending = kind not in ("BUY","SELL")
    buy = kind.startswith("BUY")
    quote = tick.ask if buy else tick.bid
    if pending != bool(ticket.price) or kind.endswith("STOP_LIMIT") != bool(ticket.limit):
        raise ValueError("Check the order type, entry price and stop-limit price.")
    for price in (ticket.price, ticket.limit, ticket.sl, ticket.tp):
        if price and not multiple(price, info.trade_tick_size or info.point):
            raise ValueError(f"Price must follow the tick size of {info.trade_tick_size or info.point}.")
    direction = 1 if buy else -1
    if pending:
        above = buy == ('STOP' in kind)
        if (ticket.price <= quote if above else ticket.price >= quote):
            label = kind.replace('_', ' ').title()
            side = "above" if above else "below"
            reference = "Ask" if buy else "Bid"
            raise ValueError(
                f"{symbol} {label} entry {ticket.price} must be {side} the {reference} "
                f"of {quote} at the time of review."
            )
        if ticket.limit and (ticket.limit - ticket.price) * direction > 0:
            raise ValueError("Buy stop-limit needs a limit at or below the stop. Sell requires the reverse.")
    entry = ticket.limit or ticket.price or quote
    if ((ticket.sl and (ticket.sl - entry) * direction >= 0)
            or (ticket.tp and (ticket.tp - entry) * direction <= 0)):
        raise ValueError("Check the stop loss and take profit direction.")
    result.update(action=mt5.TRADE_ACTION_PENDING if pending else mt5.TRADE_ACTION_DEAL,
                  type=getattr(mt5, 'ORDER_TYPE_' + kind), volume=volume,
                  type_filling=mt5.ORDER_FILLING_RETURN)
    if pending:
        result.update(price=ticket.price, type_time=mt5.ORDER_TIME_GTC)
        if ticket.expires:
            result.update(type_time=mt5.ORDER_TIME_SPECIFIED, expiration=int(ticket.expires) + int(server_offset_sec))
        if ticket.kind == "MODIFY":
            result.update(action=mt5.TRADE_ACTION_MODIFY, order=ticket.ticket)
            for key in ("volume","type","type_filling","comment"):
                result.pop(key)
        if ticket.limit:
            result["stoplimit"] = ticket.limit
    elif info.trade_exemode == mt5.SYMBOL_TRADE_EXECUTION_MARKET:
        if not info.filling_mode & 3:
            raise ValueError("No supported market filling mode.")
        result["type_filling"] = mt5.ORDER_FILLING_FOK if info.filling_mode & 1 else mt5.ORDER_FILLING_IOC
    else:
        result.update(price=quote, deviation=10)
    if not closing:
        result.update(sl=ticket.sl or 0.0, tp=ticket.tp or 0.0)
    return result


# A confirmation can execute the reviewed ticket once, on this worker only.
_reviews = {}


def trade(action, req):
    if req.account != req.chart:
        raise ValueError("Trading requires the exact terminal and login selected on the chart.")
    ticket = req.ticket
    if action == "send":
        review = _reviews.pop(req.token, None)
        if not review or review[0] < time.monotonic() or review[1:4] != (req.chart, req.account, req.symbol):
            raise ValueError("Review expired or already used. Check MT5 before trying again.")
        ticket = review[4]
    status = connect(req.account.path)
    if identity(status) != req.account:
        raise ValueError("Trading account changed. Select it again.")
    if action in ("snapshot", "history"):
        data = snapshot(req.symbol, status) if action == "snapshot" else history(req, status)
        check_identity(req.account)
        return data
    if action not in ("review", "send") or not ticket:
        raise ValueError("Missing order details.")
    details = {}
    offset_sec = int(round((status.get("server_offset_ms") or 0) / 1000))
    order = build_order(req.symbol, ticket, details, server_offset_sec=offset_sec)
    account, terminal = check_identity(req.account)
    stopping = ticket.kind == "PLAN" and not (ticket.trail or ticket.targets)
    if not stopping and (not account.trade_allowed or not account.trade_expert or
                         not terminal.trade_allowed or terminal.tradeapi_disabled):
        raise ValueError("MT5 or the account has disabled automated trading.")
    checked = check_order(order) if order is not None else None
    if action == "review":
        now = time.monotonic()
        for key in list(_reviews):
            if _reviews[key][0] < now:
                del _reviews[key]
        token = secrets.token_urlsafe(32)
        _reviews[token] = (now + 30, req.chart, req.account, req.symbol, ticket, order, details)
        tick = mt5.symbol_info_tick(req.symbol)
        return dict(token=token, margin_free=checked.margin_free if checked else None, details=details,
                    bid=tick.bid if tick else None, ask=tick.ask if tick else None)
    previous = review[5]
    if ticket.kind in ("BUY","SELL","CLOSE") and "price" in previous:
        previous = dict(previous, price=order.get("price"))
    if previous != order or details != review[6] or time.monotonic() >= review[0]:
        raise ValueError("Trade details changed. Review again.")
    check_identity(req.account)
    if ticket.kind == "PLAN":
        _plans.pop(ticket.ticket, None)
        enabled = bool(ticket.trail or ticket.targets)
        if enabled:
            _plans[ticket.ticket] = dict(account=req.account, symbol=req.symbol,
                fingerprint=(details["side"], details["prior"][0], ticket.volume),
                settings=dict(trail=ticket.trail, targets=ticket.targets.copy()))
        return dict(order=ticket.ticket, managed=enabled, comment="Management enabled" if enabled else "Management stopped")
    result = mt5.order_send(order)
    if result is None:
        raise ValueError("Unknown result. Verify in MT5 before placing another order.")
    if result.retcode not in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_PLACED, mt5.TRADE_RETCODE_DONE_PARTIAL):
        raise ValueError(f"MT5 {result.retcode}: {result.comment}. Check MT5 before retrying.")
    if ticket.kind in ("CLOSE","CLOSE_BY"):
        _plans.pop(ticket.ticket, None)
        _plans.pop(ticket.opposite, None)
    return dict(order=result.order, deal=result.deal, volume=result.volume, price=result.price,
                partial=result.retcode == mt5.TRADE_RETCODE_DONE_PARTIAL, comment=result.comment)


_plans = {}
_notices = []


def check_order(order):
    checked = mt5.order_check(order)
    if checked is None or checked.retcode != 0:
        raise ValueError(checked.comment if checked else f"MT5 check failed: {mt5.last_error()}")
    return checked


def validate_plan(ticket, position, info):
    step = info.trade_tick_size or getattr(info, "point", 0)
    stops = float(getattr(info, "trade_stops_level", 0) or 0) * float(getattr(info, "point", 0) or 0)
    if ticket.trail:
        if not multiple(ticket.trail, step):
            raise ValueError(f"Trail distance must follow tick size {step}.")
        if stops and ticket.trail + 1e-12 < stops:
            raise ValueError(f"Trail distance must be at least broker stop distance ({stops}).")
    if not ticket.targets:
        return
    tick = mt5.symbol_info_tick(position.symbol)
    if not tick or not 0 < tick.bid <= tick.ask:
        raise ValueError("Quote unavailable.")
    buy = position.type == mt5.POSITION_TYPE_BUY
    last = max(tick.bid,position.price_open) if buy else min(tick.ask,position.price_open)
    remaining = position.volume
    for price, lots in ticket.targets:
        if price <= 0 or not multiple(price, step) or (price <= last if buy else price >= last):
            raise ValueError("Enter targets in profit order beyond entry and the current exit quote.")
        if position.tp and (price >= position.tp if buy else price <= position.tp):
            raise ValueError("Scale-out levels must precede the existing broker TP.")
        if not info.volume_min <= lots <= min(remaining,info.volume_max) or not multiple(lots,info.volume_step):
            raise ValueError("Target size exceeds remaining lots or violates the volume step.")
        remaining = round(remaining-lots,8)
        if remaining and remaining < info.volume_min:
            raise ValueError("Target leaves a position smaller than the broker minimum.")
        last = price


def service_plans(chart):
    # Only a confirmed PLAN can install a rule. No persistence or retries of uncertain fills.
    for key, plan in list(_plans.items()):
        account, symbol = plan["account"], plan["symbol"]
        try:
            if account != chart or identity(connect(account.path)) != account:
                raise ValueError("Chart account changed or disconnected.")
            positions = mt5.positions_get(ticket=key)
            if not positions or positions[0].symbol != symbol or positions[0].ticket != key:
                raise ValueError("Position unavailable.")
            p = positions[0]
            if (KINDS[p.type],p.price_open,p.volume) != plan["fingerprint"]:
                raise ValueError("Position changed outside this plan.")
            tick = mt5.symbol_info_tick(symbol)
            info = mt5.symbol_info(symbol)
            if not tick or not info or not 0 < tick.bid <= tick.ask:
                continue
            side = 1 if p.type == mt5.POSITION_TYPE_BUY else -1
            mark = tick.bid if side == 1 else tick.ask
            settings = plan["settings"]
            targets, trail = settings["targets"], settings["trail"]
            closing = bool(targets and (mark - targets[0][0])*side >= 0)
            if closing:
                lots = targets[0][1]
                change = Ticket(kind="CLOSE", ticket=key, volume=lots, expected=p.volume)
            elif trail and (mark-p.price_open)*side >= trail:
                step = info.trade_tick_size or getattr(info, "point", 0)
                if step > 0:
                    step_dec = Decimal(str(step))
                    raw_stop = Decimal(str(mark)) - Decimal(str(side)) * Decimal(str(trail))
                    stop = float((raw_stop / step_dec).quantize(Decimal("1"), rounding=ROUND_HALF_UP) * step_dec)
                else:
                    stop = round(mark - side*trail, info.digits)
                if p.sl and (stop-p.sl)*side <= 0:
                    continue
                change = Ticket(kind="PROTECT", ticket=key, sl=stop, tp=p.tp or None, volume=p.volume)
            else:
                continue
            order = build_order(symbol, change, {})
            check_order(order)
            ai, ti = check_identity(account)
            if not ai.trade_allowed or not ai.trade_expert or not ti.trade_allowed or ti.tradeapi_disabled:
                raise ValueError("Automated trading disabled.")
            fresh = mt5.positions_get(ticket=key)
            if not fresh or fresh[0].volume != p.volume or fresh[0].sl != p.sl or fresh[0].tp != p.tp:
                raise ValueError("Position changed during check.")
            result = mt5.order_send(order)
            if not result or result.retcode != mt5.TRADE_RETCODE_DONE:
                raise ValueError("Check MT5 before resuming. " + (result.comment if result else "Unknown result."))
            if closing:
                targets.pop(0)
                left = round(p.volume-lots,8)
                plan["fingerprint"] = (KINDS[p.type],p.price_open,left)
                if not left or not (targets or trail):
                    del _plans[key]
        except Exception as exc:
            _plans.pop(key,None)
            _notices.append((account,f"#{key} management stopped. {exc}"))
            del _notices[:-20]
    return bool(_plans)
