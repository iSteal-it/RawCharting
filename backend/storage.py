from __future__ import annotations

import base64
import copy
import hashlib
import json
import math
import os
import re
import threading
import time
import uuid
from decimal import Decimal, ROUND_HALF_UP
from functools import lru_cache
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from database import DASHBOARD_SQL, Database, encode
from config import (
    AI_SETTINGS_FILE,
    DRAWINGS_DIR,
    INDICATORS_DIR,
    INDICATORS_INDEX_FILE,
    JOURNAL_BOOKS_DIR,
    JOURNAL_BOOKS_REGISTRY_FILE,
    JOURNAL_DIR,
    JOURNAL_SNAPSHOTS_DIR,
    MT5_SLTP_CACHE_FILE,
    NEWS_SETTINGS_FILE,
    NOTES_CHART_CARDS_DIR,
    NOTES_DIR,
    NOTES_INDEX_FILE,
    NOTES_SNAPSHOTS_DIR,
    PREFERENCES_FILE,
    SKILLS_DIR,
    SKILLS_INDEX_FILE,
    TERMINAL_SETTINGS_FILE,
    WATCHLIST_FILE,
    initialize_profile,
    ensure_data_dirs,
)
from timeframes import (
    DEFAULT_TOOLBAR_TIMEFRAMES,
    normalize_timeframe,
    sanitize_timeframe_list,
)

_lock = threading.RLock()
_watchlist_state_cache: dict[str, Any] | None = None
_watchlist_cache_path: Path | None = None
_preferences_cache: tuple[Path, dict[str, Any]] | None = None
_ai_settings_cache: tuple[Path, dict[str, Any]] | None = None
_news_settings_cache: tuple[Path, dict[str, Any]] | None = None
_terminal_settings_cache: tuple[Path, dict[str, Any]] | None = None
WATCHLIST_FLAG_COLORS = frozenset({"red", "orange", "yellow", "green", "cyan", "blue", "purple"})
DEFAULT_WATCHLIST_SYMBOLS = ("EURUSD", "GBPUSD", "USDJPY", "XAUUSD")


def _read_json(path: Path, default: Any) -> Any:
    try:
        with path.open("r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    tmp.replace(path)


def _symbol_path(directory: Path, symbol: str) -> Path:
    # Old filenames collapsed punctuation to "_". Keep the original owner's file
    # while giving other symbols with the same filename their own stable path.
    name = symbol.strip()
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", name) or "UNKNOWN"
    original = directory / f"{cleaned}.json"
    if "_" not in cleaned and cleaned == name:
        return original
    digest = hashlib.sha256(name.encode("utf-8")).hexdigest()[:24]
    distinct = directory / f"symbol~{digest}.json"
    if distinct.exists():
        return distinct
    stored = _read_json(original, {})
    if stored and stored.get("symbol", name) != name:
        return distinct
    return original if stored or name == cleaned else distinct


def _normalize_theme(raw: Any) -> str:
    return "dark" if str(raw or "").lower() == "dark" else "light"


def _sanitize_native_indicators(raw: Any) -> list[dict[str, Any]] | None:
    if raw is None:
        return None
    if not isinstance(raw, list):
        return None
    result: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        ind_type = str(item.get("type") or "").strip()
        if not ind_type:
            continue
        inputs = item.get("inputs")
        entry: dict[str, Any] = {
            "type": ind_type,
            "visible": bool(item.get("visible", True)),
        }
        if isinstance(inputs, dict) and inputs:
            entry["inputs"] = inputs
        result.append(entry)
    return result


def _sanitize_timezone(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if not cleaned or len(cleaned) > 64:
        return None
    return cleaned


def _sanitize_custom_timezones(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    result: list[str] = []
    for item in raw:
        tz = _sanitize_timezone(item)
        if tz and tz not in seen:
            seen.add(tz)
            result.append(tz)
        if len(result) >= 12:
            break
    return result


def _sanitize_tool_default_entry(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    entry: dict[str, Any] = {}
    style = raw.get("style")
    if isinstance(style, dict):
        entry["style"] = copy.deepcopy(style)
    text = raw.get("text")
    if isinstance(text, dict):
        styling = {k: copy.deepcopy(v) for k, v in text.items() if k != "value"}
        entry["text"] = styling
    props = raw.get("props")
    if isinstance(props, dict):
        entry["props"] = copy.deepcopy(props)
    return entry or None


def _sanitize_drawing_tool_defaults(raw: Any) -> dict[str, dict[str, Any]] | None:
    if not isinstance(raw, dict):
        return None
    result: dict[str, dict[str, Any]] = {}
    for tool_type, value in raw.items():
        if not isinstance(tool_type, str):
            continue
        key = tool_type.strip()
        if not key:
            continue
        sanitized = _sanitize_tool_default_entry(value)
        if sanitized is not None:
            result[key] = sanitized
    return result


def _sanitize_drawing_tool_templates(raw: Any) -> dict[str, list[dict[str, Any]]] | None:
    if not isinstance(raw, dict):
        return None
    result: dict[str, list[dict[str, Any]]] = {}
    for tool_type, entries in raw.items():
        if not isinstance(tool_type, str) or not isinstance(entries, list):
            continue
        key = tool_type.strip()
        if not key:
            continue
        by_name: dict[str, dict[str, Any]] = {}
        for item in entries:
            if not isinstance(item, dict):
                continue
            raw_name = item.get("name")
            name = raw_name.strip()[:60] if isinstance(raw_name, str) else ""
            settings = _sanitize_tool_default_entry(item.get("settings"))
            if name and settings is not None:
                if name in by_name:
                    del by_name[name]
                by_name[name] = {"name": name, "settings": settings}
        if by_name:
            result[key] = list(by_name.values())
    return result


def _normalize_preferences(data: Any) -> dict[str, Any]:
    raw = data if isinstance(data, dict) else {}
    chart_config = raw.get("chart_config")
    return {
        "symbol": str(raw.get("symbol") or "EURUSD"),
        "timeframe": normalize_timeframe(str(raw.get("timeframe") or "1h")) or "1h",
        "toolbar_timeframes": sanitize_timeframe_list(
            raw.get("toolbar_timeframes"),
            fallback=DEFAULT_TOOLBAR_TIMEFRAMES,
            max_items=32,
        ),
        "custom_timeframes": sanitize_timeframe_list(
            raw.get("custom_timeframes"),
            fallback=[],
            max_items=32,
            custom_only=True,
        ),
        "watchlist_open": bool(raw.get("watchlist_open", True)),
        "volume_visible": bool(raw.get("volume_visible", True)),
        "trade_history_visible": bool(raw.get("trade_history_visible", False)),
        "theme": _normalize_theme(raw.get("theme")),
        "timezone": _sanitize_timezone(raw.get("timezone")),
        "custom_timezones": _sanitize_custom_timezones(raw.get("custom_timezones")),
        "chart_config": copy.deepcopy(chart_config) if isinstance(chart_config, dict) else None,
        "native_indicators": _sanitize_native_indicators(raw.get("native_indicators")),
        "drawing_tool_defaults": _sanitize_drawing_tool_defaults(raw.get("drawing_tool_defaults")),
        "drawing_tool_templates": _sanitize_drawing_tool_templates(raw.get("drawing_tool_templates")),
    }


def _get_preferences_cached() -> dict[str, Any]:
    global _preferences_cache
    with _lock:
        if _preferences_cache is not None and _preferences_cache[0] == PREFERENCES_FILE:
            return _preferences_cache[1]
        data = _read_json(
            PREFERENCES_FILE,
            {
                "symbol": "EURUSD",
                "timeframe": "1h",
                "toolbar_timeframes": list(DEFAULT_TOOLBAR_TIMEFRAMES),
                "custom_timeframes": [],
                "watchlist_open": True,
                "volume_visible": True,
                "trade_history_visible": False,
                "theme": "light",
                "timezone": None,
                "custom_timezones": [],
                "chart_config": None,
                "native_indicators": None,
                "drawing_tool_defaults": None,
                "drawing_tool_templates": None,
            },
        )
        normalized = _normalize_preferences(data)
        _preferences_cache = (PREFERENCES_FILE, normalized)
        return normalized


def get_preferences() -> dict[str, Any]:
    with _lock:
        return copy.deepcopy(_get_preferences_cached())


def save_preferences(
    symbol: str,
    timeframe: str,
    watchlist_open: bool | None = None,
    volume_visible: bool | None = None,
    trade_history_visible: bool | None = None,
    theme: str | None = None,
    timezone: str | None = None,
    custom_timezones: list[str] | None = None,
    chart_config: dict[str, Any] | None = None,
    native_indicators: list[dict[str, Any]] | None = None,
    toolbar_timeframes: list[str] | None = None,
    custom_timeframes: list[str] | None = None,
    drawing_tool_defaults: dict[str, Any] | None = None,
    drawing_tool_templates: dict[str, Any] | None = None,
) -> dict[str, Any]:
    global _preferences_cache
    with _lock:
        current = _get_preferences_cached()
        sanitized_native = (
            copy.deepcopy(current["native_indicators"])
            if native_indicators is None
            else _sanitize_native_indicators(native_indicators)
        )
        sanitized_drawing_defaults = (
            copy.deepcopy(current["drawing_tool_defaults"])
            if drawing_tool_defaults is None
            else _sanitize_drawing_tool_defaults(drawing_tool_defaults)
        )
        if drawing_tool_defaults is not None and sanitized_drawing_defaults is None:
            sanitized_drawing_defaults = copy.deepcopy(current["drawing_tool_defaults"])
        sanitized_drawing_templates = (
            copy.deepcopy(current["drawing_tool_templates"])
            if drawing_tool_templates is None
            else _sanitize_drawing_tool_templates(drawing_tool_templates)
        )
        if drawing_tool_templates is not None and sanitized_drawing_templates is None:
            sanitized_drawing_templates = copy.deepcopy(current["drawing_tool_templates"])
        sanitized_tz = current["timezone"] if timezone is None else _sanitize_timezone(timezone)
        sanitized_custom_tzs = (
            list(current["custom_timezones"])
            if custom_timezones is None
            else _sanitize_custom_timezones(custom_timezones)
        )
        sanitized_toolbar_tfs = (
            list(current["toolbar_timeframes"])
            if toolbar_timeframes is None
            else sanitize_timeframe_list(
                toolbar_timeframes,
                fallback=DEFAULT_TOOLBAR_TIMEFRAMES,
                max_items=32,
            )
        )
        sanitized_custom_tfs = (
            list(current["custom_timeframes"])
            if custom_timeframes is None
            else sanitize_timeframe_list(
                custom_timeframes,
                fallback=[],
                max_items=32,
                custom_only=True,
            )
        )
        payload = {
            "symbol": symbol,
            "timeframe": normalize_timeframe(timeframe) or current["timeframe"],
            "toolbar_timeframes": sanitized_toolbar_tfs,
            "custom_timeframes": sanitized_custom_tfs,
            "watchlist_open": current["watchlist_open"] if watchlist_open is None else bool(watchlist_open),
            "volume_visible": current["volume_visible"] if volume_visible is None else bool(volume_visible),
            "trade_history_visible": (
                current["trade_history_visible"]
                if trade_history_visible is None
                else bool(trade_history_visible)
            ),
            "theme": current["theme"] if theme is None else _normalize_theme(theme),
            "timezone": sanitized_tz,
            "custom_timezones": sanitized_custom_tzs,
            "chart_config": copy.deepcopy(current["chart_config"] if chart_config is None else chart_config),
            "native_indicators": sanitized_native,
            "drawing_tool_defaults": sanitized_drawing_defaults,
            "drawing_tool_templates": sanitized_drawing_templates,
        }
        _write_json(PREFERENCES_FILE, payload)
        _preferences_cache = (PREFERENCES_FILE, payload)
        return copy.deepcopy(payload)


def _sanitize_watchlist_flag(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    val = raw.strip().lower()
    return val if val in WATCHLIST_FLAG_COLORS else None


def _sanitize_watchlist_label(raw: Any) -> str:
    if raw is None:
        return ""
    return str(raw).strip()[:48]


def _sanitize_watchlist_flag_names(raw: Any) -> dict[str, str]:
    if not isinstance(raw, dict):
        return {}
    result: dict[str, str] = {}
    for color, name in raw.items():
        c = _sanitize_watchlist_flag(color)
        if not c:
            continue
        cleaned = str(name or "").strip()[:32]
        if cleaned:
            result[c] = cleaned
    return result


def _sanitize_watchlist_items(raw_items: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_items, list):
        return []
    seen_symbols: set[str] = set()
    seen_sections: set[str] = set()
    items: list[dict[str, Any]] = []
    for raw in raw_items:
        if isinstance(raw, str):
            sym = raw.strip()
            if sym and sym not in seen_symbols:
                seen_symbols.add(sym)
                items.append({
                    "type": "symbol",
                    "symbol": sym,
                    "flag": None,
                    "label": "",
                })
            continue
        if not isinstance(raw, dict):
            continue
        item_type = str(raw.get("type") or "").strip().lower()
        if item_type == "section":
            raw_id = re.sub(r"[^A-Za-z0-9_-]", "", str(raw.get("id") or ""))
            sec_id = raw_id or f"sec_{uuid.uuid4().hex[:10]}"
            while sec_id in seen_sections:
                sec_id = f"sec_{uuid.uuid4().hex[:10]}"
            seen_sections.add(sec_id)
            title = str(raw.get("title") or "").strip()[:60] or "Section"
            items.append({
                "type": "section",
                "id": sec_id,
                "title": title,
                "collapsed": bool(raw.get("collapsed", False)),
            })
            continue

        if item_type in ("symbol", "") and raw.get("symbol") is not None:
            sym = str(raw.get("symbol") or "").strip()
            if not sym or sym in seen_symbols:
                continue
            seen_symbols.add(sym)
            items.append({
                "type": "symbol",
                "symbol": sym,
                "flag": _sanitize_watchlist_flag(raw.get("flag")),
                "label": _sanitize_watchlist_label(raw.get("label")),
            })
    return items


def _extract_watchlist_symbols(items: list[dict[str, Any]]) -> list[str]:
    return [item["symbol"] for item in items if item.get("type") == "symbol" and item.get("symbol")]


def _clone_watchlist_state(state: dict[str, Any]) -> dict[str, Any]:
    return copy.deepcopy(state)


def _normalize_watchlist_state(raw: Any) -> dict[str, Any]:
    data = raw if isinstance(raw, dict) else {}
    raw_lists = data.get("lists")
    lists: list[dict[str, Any]] = []
    seen_list_ids: set[str] = set()

    if isinstance(raw_lists, list) and len(raw_lists) > 0:
        for idx, raw_list in enumerate(raw_lists):
            if not isinstance(raw_list, dict):
                continue
            raw_id = re.sub(r"[^A-Za-z0-9_-]", "", str(raw_list.get("id") or ""))
            lid = raw_id or ("default" if idx == 0 else f"wl_{uuid.uuid4().hex[:8]}")
            while lid in seen_list_ids:
                lid = f"wl_{uuid.uuid4().hex[:8]}"
            seen_list_ids.add(lid)
            name = str(raw_list.get("name") or "").strip()[:48] or (
                "Watchlist" if idx == 0 else f"Watchlist {idx + 1}"
            )
            items = _sanitize_watchlist_items(raw_list.get("items"))
            lists.append({
                "id": lid,
                "name": name,
                "items": items,
            })

    if not lists:
        legacy_symbols = data.get("symbols")
        if not isinstance(legacy_symbols, list):
            legacy_symbols = list(DEFAULT_WATCHLIST_SYMBOLS)
        lists = [{
            "id": "default",
            "name": "Watchlist",
            "items": _sanitize_watchlist_items(legacy_symbols),
        }]

    raw_active = str(data.get("active_id") or "").strip()
    active_list = next((lst for lst in lists if lst["id"] == raw_active), lists[0])
    flag_names = _sanitize_watchlist_flag_names(data.get("flag_names"))
    return {
        "active_id": active_list["id"],
        "lists": lists,
        "flag_names": flag_names,
        "symbols": _extract_watchlist_symbols(active_list["items"]),
    }


def _get_watchlist_state_cached() -> dict[str, Any]:
    global _watchlist_state_cache, _watchlist_cache_path
    with _lock:
        if _watchlist_state_cache is None or _watchlist_cache_path != WATCHLIST_FILE:
            raw = _read_json(WATCHLIST_FILE, {"symbols": list(DEFAULT_WATCHLIST_SYMBOLS)})
            _watchlist_state_cache = _normalize_watchlist_state(raw)
            _watchlist_cache_path = WATCHLIST_FILE
        return _watchlist_state_cache


def get_watchlist_state() -> dict[str, Any]:
    with _lock:
        return _clone_watchlist_state(_get_watchlist_state_cached())


def save_watchlist_state(
    *,
    active_id: str | None = None,
    lists: list[dict[str, Any]] | None = None,
    flag_names: dict[str, str] | None = None,
    symbols: list[str] | None = None,
) -> dict[str, Any]:
    global _watchlist_state_cache, _watchlist_cache_path
    with _lock:
        current = get_watchlist_state()
        next_lists = current["lists"] if lists is None else lists
        next_active = current["active_id"] if active_id is None else active_id
        next_flag_names = current["flag_names"] if flag_names is None else flag_names

        if lists is None and symbols is not None:
            # Preserve section headers and symbol flags/labels when legacy callers send symbols[]
            cleaned_syms: list[str] = []
            seen: set[str] = set()
            for s in symbols:
                sym = str(s).strip()
                if sym and sym not in seen:
                    seen.add(sym)
                    cleaned_syms.append(sym)

            target_list = next(
                (lst for lst in next_lists if lst["id"] == next_active),
                next_lists[0],
            )
            existing_items = target_list.get("items", [])
            meta_by_sym = {
                it["symbol"]: it
                for it in existing_items
                if it.get("type") == "symbol"
            }
            old_order = [
                it["symbol"] for it in existing_items if it.get("type") == "symbol"
            ]

            if cleaned_syms[: len(old_order)] == old_order:
                # Pure append at end
                new_items = list(existing_items)
                for sym in cleaned_syms[len(old_order) :]:
                    new_items.append({
                        "type": "symbol",
                        "symbol": sym,
                        "flag": None,
                        "label": "",
                    })
            elif set(cleaned_syms).issubset(set(old_order)) and cleaned_syms == [
                s for s in old_order if s in seen
            ]:
                # Pure removal preserving relative order and sections
                new_items = [
                    it
                    for it in existing_items
                    if it.get("type") == "section" or it.get("symbol") in seen
                ]
            else:
                new_items = [
                    {
                        "type": "symbol",
                        "symbol": sym,
                        "flag": meta_by_sym.get(sym, {}).get("flag"),
                        "label": meta_by_sym.get(sym, {}).get("label", ""),
                    }
                    for sym in cleaned_syms
                ]
            target_list["items"] = new_items

        normalized = _normalize_watchlist_state({
            "active_id": next_active,
            "lists": next_lists,
            "flag_names": next_flag_names,
        })
        _write_json(WATCHLIST_FILE, normalized)
        _watchlist_state_cache = normalized
        _watchlist_cache_path = WATCHLIST_FILE
        return _clone_watchlist_state(normalized)


def get_watchlist() -> list[str]:
    with _lock:
        return list(_get_watchlist_state_cached()["symbols"])


def save_watchlist(symbols: list[str]) -> list[str]:
    return save_watchlist_state(symbols=symbols)["symbols"]


def get_drawings(symbol: str) -> dict[str, Any]:
    with _lock:
        path = _symbol_path(DRAWINGS_DIR, symbol)
        data = _read_json(path, {"symbol": symbol, "drawings": [], "groups": []})
        return {
            "symbol": data.get("symbol", symbol),
            "drawings": data.get("drawings", []),
            "groups": data.get("groups", []),
            "updated_at": data.get("updated_at"),
        }


def save_drawings(
    symbol: str,
    drawings: list[dict[str, Any]],
    groups: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    with _lock:
        path = _symbol_path(DRAWINGS_DIR, symbol)
        if not drawings and not groups:
            path.unlink(missing_ok=True)
            return {
                "symbol": symbol,
                "drawings": [],
                "updated_at": int(time.time()),
            }
        payload: dict[str, Any] = {
            "symbol": symbol,
            "drawings": drawings,
            "updated_at": int(time.time()),
        }
        if groups:
            payload["groups"] = groups
        _write_json(path, payload)
        return payload


def _read_indicator_index() -> list[dict[str, Any]]:
    data = _read_json(INDICATORS_INDEX_FILE, {"indicators": []})
    return list(data.get("indicators", []))


def _write_indicator_index(items: list[dict[str, Any]]) -> None:
    _write_json(INDICATORS_INDEX_FILE, {"indicators": items})


def list_indicators() -> list[dict[str, Any]]:
    with _lock:
        items = _read_indicator_index()
        result: list[dict[str, Any]] = []
        for meta in items:
            ind_id = str(meta.get("id", ""))
            pine_path = INDICATORS_DIR / f"{ind_id}.pine"
            code = ""
            if pine_path.exists():
                code = pine_path.read_text(encoding="utf-8")
            result.append({
                "id": ind_id,
                "name": meta.get("name", "Untitled Indicator"),
                "code": code,
                "active": bool(meta.get("active", True)),
                "visible": bool(meta.get("visible", True)),
                "inputs": meta.get("inputs", {}),
                "props": meta.get("props", {}),
                "created_at": meta.get("created_at"),
                "updated_at": meta.get("updated_at"),
            })
        return result


def save_indicator(
    name: str,
    code: str,
    indicator_id: str | None = None,
    active: bool | None = None,
    visible: bool = True,
    inputs: dict[str, Any] | None = None,
    props: dict[str, Any] | None = None,
) -> dict[str, Any]:
    with _lock:
        ensure_data_dirs()
        now = int(time.time())
        items = _read_indicator_index()
        ind_id = re.sub(r"[^A-Za-z0-9_-]", "", indicator_id or "") or uuid.uuid4().hex[:12]

        pine_path = INDICATORS_DIR / f"{ind_id}.pine"
        pine_path.write_text(code, encoding="utf-8")

        existing_idx = next((i for i, item in enumerate(items) if item.get("id") == ind_id), None)
        existing_meta = items[existing_idx] if existing_idx is not None else {}
        created_at = existing_meta.get("created_at", now)
        meta = {
            "id": ind_id,
            "name": name.strip() or "Untitled Indicator",
            "active": bool(existing_meta.get("active", True) if active is None else active),
            "visible": bool(visible),
            "inputs": inputs if inputs is not None else existing_meta.get("inputs", {}),
            "props": props if props is not None else existing_meta.get("props", {}),
            "created_at": created_at,
            "updated_at": now,
        }
        if existing_idx is not None:
            items[existing_idx] = meta
        else:
            items.append(meta)
        _write_indicator_index(items)

        return {
            **meta,
            "code": code,
        }


def delete_indicator(indicator_id: str) -> bool:
    with _lock:
        ind_id = re.sub(r"[^A-Za-z0-9_-]", "", indicator_id)
        if not ind_id:
            return False
        items = _read_indicator_index()
        filtered = [item for item in items if item.get("id") != ind_id]
        deleted = len(filtered) != len(items)
        _write_indicator_index(filtered)
        pine_path = INDICATORS_DIR / f"{ind_id}.pine"
        if pine_path.exists():
            pine_path.unlink()
            deleted = True
        return deleted


def _mask_api_key(key: str) -> str:
    clean = key.strip()
    if not clean:
        return ""
    if len(clean) <= 6:
        return "•" * len(clean)
    return f"...{clean[-4:]}"


def _get_persisted_ai_settings() -> dict[str, Any]:
    global _ai_settings_cache
    with _lock:
        if _ai_settings_cache is not None and _ai_settings_cache[0] == AI_SETTINGS_FILE:
            return _ai_settings_cache[1]
        data = _read_json(
            AI_SETTINGS_FILE,
            {
                "api_key": "",
                "model": "gemini-4-hydrogen",
                "thinking_level": "XHIGH",
                "active_skill_ids": [],
                "panel_open": False,
            },
        )
        level = str(data.get("thinking_level") or "XHIGH").strip().upper()
        if level not in {"LOW", "MEDIUM", "HIGH", "XHIGH"}:
            level = "XHIGH"
        profiles = data.get("profiles") or {
            "google": {
                "api_key": str(data.get("api_key") or "").strip(),
                "model": str(data.get("model") or "gemini-4-hydrogen"),
                "tools": True,
            }
        }
        normalized = {
            "connection": data.get("connection") or "google",
            "profiles": profiles,
            "thinking_level": level,
            "active_skill_ids": [str(x).strip() for x in data.get("active_skill_ids", []) if str(x).strip()],
            "panel_open": bool(data.get("panel_open", False)),
        }
        _ai_settings_cache = (AI_SETTINGS_FILE, normalized)
        return normalized


def get_ai_settings(include_secret: bool = False) -> dict[str, Any]:
    with _lock:
        persisted = _get_persisted_ai_settings()
        from ai_providers import endpoint_for
        connection = persisted["connection"]
        profiles = persisted["profiles"]
        current = profiles[connection]
        provider, _, url = connection.partition("|")
        raw_key = current["api_key"]
        if provider == "google" and not raw_key:
            raw_key = os.environ.get("GEMINI_API_KEY", "").strip()
        result = {
            "connection": connection,
            "provider": provider,
            "endpoint": endpoint_for(provider, url),
            "tools": current.get("tools", True),
            "has_api_key": bool(raw_key),
            "api_key_masked": _mask_api_key(raw_key),
            "model": current["model"],
            "thinking_level": persisted["thinking_level"],
            "active_skill_ids": list(persisted["active_skill_ids"]),
            "panel_open": persisted["panel_open"],
            "profiles": {
                name: {"model": profile["model"], "tools": profile.get("tools", True),
                       "mask": _mask_api_key(profile["api_key"] or
                               (os.environ.get("GEMINI_API_KEY", "") if name == "google" else ""))}
                for name, profile in profiles.items()
            },
        }
        if include_secret:
            result["api_key"] = raw_key
        return result


def save_ai_settings(
    api_key: str | None = None,
    clear_api_key: bool = False,
    model: str | None = None,
    thinking_level: str | None = None,
    active_skill_ids: list[str] | None = None,
    panel_open: bool | None = None,
    provider: str | None = None,
    endpoint: str | None = None,
    tools: bool | None = None,
) -> dict[str, Any]:
    global _ai_settings_cache
    from ai_providers import endpoint_for
    with _lock:
        current = _get_persisted_ai_settings()
        connection = current["connection"]
        if provider is not None:
            url = endpoint_for(provider, endpoint or "")
            connection = "custom|" + url if provider == "custom" else provider
        profiles = current["profiles"].copy()
        profile = profiles.get(connection, {})
        next_key = profile.get("api_key", "")
        if clear_api_key:
            next_key = ""
        elif api_key is not None:
            next_key = api_key.strip()
        next_model = (model or profile.get("model", "")).strip()
        if not next_model:
            raise ValueError("Enter the exact model ID from your AI provider.")
        profiles[connection] = {
            "api_key": next_key,
            "model": next_model,
            "tools": tools if tools is not None else profile.get("tools", True),
        }

        next_level = (
            str(thinking_level).strip().upper()
            if thinking_level is not None and str(thinking_level).strip()
            else current["thinking_level"]
        )
        if next_level not in {"LOW", "MEDIUM", "HIGH", "XHIGH"}:
            next_level = "XHIGH"

        payload = {
            "profiles": profiles,
            "connection": connection,
            "thinking_level": next_level,
            "active_skill_ids": (
                [str(x).strip() for x in active_skill_ids if str(x).strip()]
                if active_skill_ids is not None
                else list(current["active_skill_ids"])
            ),
            "panel_open": current["panel_open"] if panel_open is None else bool(panel_open),
        }
        if payload != current or not AI_SETTINGS_FILE.exists():
            _write_json(AI_SETTINGS_FILE, payload)
        _ai_settings_cache = (AI_SETTINGS_FILE, payload)
        return get_ai_settings(include_secret=False)


def _read_skills_index() -> list[dict[str, Any]]:
    data = _read_json(SKILLS_INDEX_FILE, {"skills": []})
    return list(data.get("skills", []))


def _write_skills_index(items: list[dict[str, Any]]) -> None:
    _write_json(SKILLS_INDEX_FILE, {"skills": items})


def list_skills() -> list[dict[str, Any]]:
    with _lock:
        items = _read_skills_index()
        result: list[dict[str, Any]] = []
        for meta in items:
            skill_id = str(meta.get("id", ""))
            md_path = SKILLS_DIR / f"{skill_id}.md"
            instructions = ""
            if md_path.exists():
                instructions = md_path.read_text(encoding="utf-8")
            result.append({
                "id": skill_id,
                "name": meta.get("name", "Untitled Skill"),
                "description": meta.get("description", ""),
                "instructions": instructions,
                "enabled": bool(meta.get("enabled", True)),
                "created_at": meta.get("created_at"),
                "updated_at": meta.get("updated_at"),
            })
        return result


def save_skill(
    name: str,
    instructions: str,
    description: str = "",
    skill_id: str | None = None,
    enabled: bool | None = None,
) -> dict[str, Any]:
    with _lock:
        ensure_data_dirs()
        now = int(time.time())
        items = _read_skills_index()
        sid = re.sub(r"[^A-Za-z0-9_-]", "", skill_id or "") or uuid.uuid4().hex[:12]

        md_path = SKILLS_DIR / f"{sid}.md"
        md_path.write_text(instructions, encoding="utf-8")

        existing_idx = next((i for i, item in enumerate(items) if item.get("id") == sid), None)
        existing_meta = items[existing_idx] if existing_idx is not None else {}
        created_at = existing_meta.get("created_at", now)
        meta = {
            "id": sid,
            "name": name.strip() or "Untitled Skill",
            "description": description.strip(),
            "enabled": bool(existing_meta.get("enabled", True) if enabled is None else enabled),
            "created_at": created_at,
            "updated_at": now,
        }
        if existing_idx is not None:
            items[existing_idx] = meta
        else:
            items.append(meta)
        _write_skills_index(items)

        # Keep active_skill_ids in ai_settings synced when creating/toggling
        settings = _get_persisted_ai_settings()
        active = set(settings.get("active_skill_ids", []))
        if meta["enabled"]:
            active.add(sid)
        else:
            active.discard(sid)
        save_ai_settings(active_skill_ids=list(active))

        return {
            **meta,
            "instructions": instructions,
        }


def delete_skill(skill_id: str) -> bool:
    with _lock:
        sid = re.sub(r"[^A-Za-z0-9_-]", "", skill_id)
        if not sid:
            return False
        items = _read_skills_index()
        filtered = [item for item in items if item.get("id") != sid]
        deleted = len(filtered) != len(items)
        _write_skills_index(filtered)
        md_path = SKILLS_DIR / f"{sid}.md"
        if md_path.exists():
            md_path.unlink()
            deleted = True
        settings = _get_persisted_ai_settings()
        active = [x for x in settings.get("active_skill_ids", []) if x != sid]
        save_ai_settings(active_skill_ids=active)
        return deleted


MAX_NOTE_TITLE_LEN = 160
MAX_NOTE_HTML_LEN = 524288
MAX_SNAPSHOT_BYTES = 12 * 1024 * 1024
_SNAPSHOT_DATA_URL_RE = re.compile(
    r"^data:image/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$",
    re.IGNORECASE,
)
_SNAPSHOT_FILENAME_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}\.(?:png|jpg|jpeg|webp)$")
_SNAPSHOT_SRC_RE = re.compile(
    r"/api/storage/notes/snapshots/([A-Za-z0-9_-]{4,64}\.(?:png|jpg|jpeg|webp))"
)
_JOURNAL_SNAPSHOT_SRC_RE = re.compile(
    r"/api/storage/journal/snapshots/([A-Za-z0-9_-]{4,64}\.(?:png|jpg|jpeg|webp))"
)


def _extract_snapshot_filenames(html: str, pattern: re.Pattern[str] = _SNAPSHOT_SRC_RE) -> set[str]:
    if not html:
        return set()
    return set(pattern.findall(html))


def _snapshot_used(filename: str, journal=False) -> bool:
    if journal:
        token = "/api/storage/journal/snapshots/" + filename
        return bool(_db.run("SELECT 1 FROM trades WHERE instr(html,?) LIMIT 1", (token,)).fetchone())
    token = "/api/storage/notes/snapshots/" + filename
    return bool(_db.run("SELECT 1 FROM notes WHERE instr(html,?) LIMIT 1", (token,)).fetchone()
                or _db.run("SELECT 1 FROM documents WHERE key LIKE 'cards:%' AND instr(value,?) LIMIT 1",
                           (token,)).fetchone())


def _prune_unused_snapshots(candidates: set[str], *, journal=False) -> None:
    directory = JOURNAL_SNAPSHOTS_DIR if journal else NOTES_SNAPSHOTS_DIR
    for name in candidates:
        if _SNAPSHOT_FILENAME_RE.fullmatch(name) and not _snapshot_used(name, journal):
            _db.local.cleanup.append(directory / name)


def _save_snapshot_to_dir(
    image_data_url: str,
    snapshots_dir: Path,
    url_prefix: str,
) -> dict[str, Any]:
    raw_url = str(image_data_url or "").strip()
    match = _SNAPSHOT_DATA_URL_RE.match(raw_url)
    if not match:
        raise ValueError("Invalid image data URL; expected PNG, JPEG, or WebP base64 payload")
    fmt = match.group(1).lower()
    ext = "jpg" if fmt in ("jpeg", "jpg") else fmt
    b64_data = re.sub(r"\s+", "", match.group(2))
    try:
        img_bytes = base64.b64decode(b64_data, validate=True)
    except Exception as exc:
        raise ValueError(f"Invalid base64 image payload: {exc}") from exc

    if not img_bytes or len(img_bytes) > MAX_SNAPSHOT_BYTES:
        raise ValueError("Snapshot image size out of allowed bounds")

    if ext == "png" and not img_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Invalid PNG signature")
    if ext == "jpg" and not img_bytes.startswith(b"\xff\xd8\xff"):
        raise ValueError("Invalid JPEG signature")
    if ext == "webp" and not (len(img_bytes) >= 12 and img_bytes[:4] == b"RIFF" and img_bytes[8:12] == b"WEBP"):
        raise ValueError("Invalid WebP signature")

    with _lock:
        ensure_data_dirs()
        snap_id = uuid.uuid4().hex[:16]
        filename = f"{snap_id}.{ext}"
        target = snapshots_dir / filename
        tmp_path = snapshots_dir / f".{filename}.{os.getpid()}.tmp"
        try:
            tmp_path.write_bytes(img_bytes)
            os.replace(tmp_path, target)
        finally:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass
        return {
            "filename": filename,
            "url": f"{url_prefix}{filename}",
            "bytes": len(img_bytes),
        }


def save_note_snapshot(image_data_url: str) -> dict[str, Any]:
    """Decode and save a user note chart snapshot PNG/JPEG/WebP under `data/notes/snapshots/`."""
    return _save_snapshot_to_dir(
        image_data_url,
        NOTES_SNAPSHOTS_DIR,
        "/api/storage/notes/snapshots/",
    )


def _get_snapshot_path_in_dir(snapshots_dir: Path, filename: str) -> Path | None:
    clean = str(filename or "").strip()
    if not _SNAPSHOT_FILENAME_RE.match(clean):
        return None
    snap_root = snapshots_dir.resolve()
    candidate = (snapshots_dir / clean).resolve()
    if snap_root not in candidate.parents or not candidate.is_file():
        return None
    return candidate


def get_note_snapshot_path(filename: str) -> Path | None:
    return _get_snapshot_path_in_dir(NOTES_SNAPSHOTS_DIR, filename)


def delete_note_snapshot(filename: str) -> bool:
    clean = str(filename or "").strip()
    if not _SNAPSHOT_FILENAME_RE.match(clean):
        return False
    with _lock, _db.transaction():
        if _snapshot_used(clean):
            return False
        path = get_note_snapshot_path(clean)
        if not path:
            return False
        path.unlink()
        return True


def _sanitize_note_id(raw_id: str | None) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "", str(raw_id or ""))
    return cleaned[:48]


def _clamp_non_neg_int(val: Any) -> int:
    try:
        return max(0, int(val))
    except (TypeError, ValueError):
        return 0


def _note_body(nid: str, meta: dict[str, Any]) -> dict[str, Any]:
    note_path = NOTES_DIR / f"{nid}.json"
    body = _read_json(note_path, {}) if note_path.exists() else {}
    if not isinstance(body, dict):
        body = {}
    title = str(body.get("title", meta.get("title", "")) or "")[:MAX_NOTE_TITLE_LEN]
    content_html = str(body.get("content_html", "") or "")[:MAX_NOTE_HTML_LEN]
    todos_total = _clamp_non_neg_int(body.get("todos_total", meta.get("todos_total", 0)))
    todos_done = min(
        todos_total,
        _clamp_non_neg_int(body.get("todos_done", meta.get("todos_done", 0))),
    )
    created_at = _clamp_non_neg_int(body.get("created_at", meta.get("created_at", 0)))
    updated_at = _clamp_non_neg_int(body.get("updated_at", meta.get("updated_at", created_at)))
    return {
        "id": nid,
        "title": title,
        "content_html": content_html,
        "todos_total": todos_total,
        "todos_done": todos_done,
        "created_at": created_at,
        "updated_at": updated_at,
    }


def list_notes() -> list[dict[str, Any]]:
    with _lock, _db.transaction():
        return [dict(json.loads(meta), content_html=html) for meta, html in
                _db.run("SELECT metadata,html FROM notes ORDER BY updated_at DESC")]


def note_index(search: str = "") -> list[dict[str, Any]]:
    with _lock, _db.transaction():
        return _db.note_index(search.strip().casefold())


class _PreviewParser(HTMLParser):
    """Match the Notes drawer text, excluding snapshot controls and image metadata."""

    def __init__(self):
        super().__init__()
        self.text = []
        self.snapshots = []
        self.snapshot_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag != "div":
            return
        if self.snapshot_depth:
            self.snapshot_depth += 1
        elif ("data-snapshot", "true") in attrs:
            self.snapshot_depth = 1
            info = dict(attrs)
            parts = [v for v in (info.get("data-symbol"), info.get("data-tf")) if v]
            self.snapshots.append("[Snapshot] " + " · ".join(parts))

    def handle_endtag(self, tag):
        if tag == "div" and self.snapshot_depth:
            self.snapshot_depth -= 1

    def handle_data(self, data):
        if not self.snapshot_depth:
            self.text.append(data)


def _note_text(content: str) -> str:
    parser = _PreviewParser()
    parser.feed(content)
    parser.close()
    text = "".join(parser.text).replace("\u200b", "")
    preview = " ".join(text.split())
    if not preview and parser.snapshots:
        count = len(parser.snapshots)
        preview = parser.snapshots[0].strip() if count == 1 else f"[{count} Snapshots]"
    return preview


def _note_preview(content: str) -> str:
    return _note_text(content)[:90]


def note_bodies(ids: list[str]) -> list[dict[str, Any]]:
    with _lock, _db.transaction():
        rows = []
        for nid in dict.fromkeys(ids):
            row = _db.run("SELECT metadata,html FROM notes WHERE id=?", (nid,)).fetchone()
            if row:
                meta = json.loads(row[0])
                meta.pop("preview", None)
                rows.append(dict(meta, content_html=row[1]))
        return rows


def save_note(
    title: str,
    content_html: str,
    note_id: str | None = None,
    todos_total: int = 0,
    todos_done: int = 0,
) -> dict[str, Any]:
    """Create or update a note and its search index in one transaction."""
    with _lock, _db.transaction():
        ensure_data_dirs()
        now_ms = int(time.time() * 1000)
        nid = _sanitize_note_id(note_id) or uuid.uuid4().hex[:12]

        clean_title = str(title or "").strip()[:MAX_NOTE_TITLE_LEN]
        clean_html = str(content_html or "")[:MAX_NOTE_HTML_LEN]
        total_count = _clamp_non_neg_int(todos_total)
        done_count = min(total_count, _clamp_non_neg_int(todos_done))

        old_body = next(iter(note_bodies([nid])), {})
        created_at = old_body.get("created_at") or now_ms
        old_html = str(old_body.get("content_html", "") or "") if isinstance(old_body, dict) else ""

        meta = {
            "id": nid,
            "title": clean_title,
            "todos_total": total_count,
            "todos_done": done_count,
            "created_at": created_at,
            "updated_at": now_ms,
        }
        full_note = {
            **meta,
            "content_html": clean_html,
        }
        text = _note_text(clean_html)
        _db.save_note(dict(meta, preview=text[:90]), clean_html, text)
        removed_snaps = _extract_snapshot_filenames(old_html) - _extract_snapshot_filenames(clean_html)
        _prune_unused_snapshots(removed_snaps)
        return full_note


def delete_note(note_id: str) -> bool:
    with _lock, _db.transaction():
        rows = note_bodies([note_id])
        if not rows:
            return False
        _db.run("DELETE FROM notes WHERE id=?", (note_id,))
        _prune_unused_snapshots(_extract_snapshot_filenames(rows[0]["content_html"]))
        return True


def _sanitize_chart_cards(raw_cards: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_cards, list):
        return []
    out: list[dict[str, Any]] = []
    for raw in raw_cards[:120]:
        if not isinstance(raw, dict):
            continue
        cid = _sanitize_note_id(raw.get("id")) or uuid.uuid4().hex[:12]
        pane_id = str(raw.get("paneId") or "price")[:32] or "price"
        try:
            t_val = float(raw.get("time"))
            p_val = float(raw.get("price"))
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(t_val) and math.isfinite(p_val)):
            continue
        w_val = max(210, min(680, _clamp_non_neg_int(raw.get("w") or 290)))
        h_val = max(145, min(560, _clamp_non_neg_int(raw.get("h") or 220)))
        note_id = _sanitize_note_id(raw.get("noteId"))
        title = str(raw.get("title") or "")[:MAX_NOTE_TITLE_LEN]
        content_html = str(raw.get("contentHtml") or "")[:MAX_NOTE_HTML_LEN]
        out.append({
            "id": cid,
            "paneId": pane_id,
            "time": t_val,
            "price": p_val,
            "w": w_val,
            "h": h_val,
            "noteId": note_id,
            "title": title,
            "contentHtml": content_html,
            "toolbarCollapsed": bool(raw.get("toolbarCollapsed", False)),
        })
    return out


def get_chart_note_cards(symbol: str) -> dict[str, Any]:
    with _lock, _db.transaction():
        data = _db.get("cards:" + symbol, {})
        return {
            "symbol": data.get("symbol", symbol),
            "cards": _sanitize_chart_cards(data.get("cards", [])),
            "updated_at": data.get("updated_at"),
        }


def save_chart_note_cards(symbol: str, cards: list[dict[str, Any]]) -> dict[str, Any]:
    with _lock, _db.transaction():
        old_data = _db.get("cards:" + symbol, {})
        old_snaps: set[str] = set()
        if isinstance(old_data, dict):
            for c in old_data.get("cards", []):
                if isinstance(c, dict):
                    old_snaps |= _extract_snapshot_filenames(str(c.get("contentHtml") or ""))

        sanitized = _sanitize_chart_cards(cards)
        new_snaps: set[str] = set()
        for c in sanitized:
            new_snaps |= _extract_snapshot_filenames(c["contentHtml"])

        payload = {
            "symbol": symbol,
            "cards": sanitized,
            "updated_at": int(time.time()),
        }
        _db.put("cards:" + symbol, payload)
        _prune_unused_snapshots(old_snaps - new_snaps)
        return payload


DEFAULT_NEWS_BUILTINS: tuple[dict[str, Any], ...] = (
    {
        "id": "economies",
        "name": "Economies.com",
        "url": "https://www.economies.com",
        "description": "Forex, Commodities & Crypto technical analysis with charts and market news",
        "enabled": True,
    },
    {
        "id": "fxstreet",
        "name": "FXStreet",
        "url": "https://www.fxstreet.com",
        "description": "Real-time FX news, central bank insights, forecasts and chart analysis",
        "enabled": True,
    },
    {
        "id": "actionforex",
        "name": "ActionForex",
        "url": "https://www.actionforex.com",
        "description": "Daily technical outlooks, Action Insight research and contributor chart analysis",
        "enabled": True,
    },
    {
        "id": "marketpulse",
        "name": "MarketPulse (OANDA)",
        "url": "https://www.marketpulse.com",
        "description": "Institutional macro commentary, central bank playbooks and multi-asset charts",
        "enabled": True,
    },
    {
        "id": "fxempire",
        "name": "FX Empire",
        "url": "https://www.fxempire.com",
        "description": "Frequent FX, Gold, Oil, Indices and Crypto forecasts with annotated TradingView charts",
        "enabled": True,
    },
)

DEFAULT_NEWS_HOURS = 48
ALLOWED_NEWS_HOURS = (6, 12, 24, 48, 168, 720)


def _normalize_news_hours(raw: Any) -> int:
    try:
        val = int(raw)
    except (TypeError, ValueError):
        return DEFAULT_NEWS_HOURS
    return val if val in ALLOWED_NEWS_HOURS else DEFAULT_NEWS_HOURS


def _normalize_news_category(raw: Any) -> str:
    val = str(raw or "all").strip().lower()
    return val if val in {"all", "analysis", "news"} else "all"


def _sanitize_custom_sources(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    seen_urls: set[str] = set()
    result: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "").strip()
        if not re.match(r"^https?://", url, flags=re.IGNORECASE):
            continue
        url_key = url.rstrip("/").lower()
        if url_key in seen_urls:
            continue
        seen_urls.add(url_key)
        sid = re.sub(r"[^A-Za-z0-9_-]", "", str(item.get("id") or "")) or uuid.uuid4().hex[:10]
        name = str(item.get("name") or "").strip() or url
        result.append({
            "id": sid,
            "name": name[:80],
            "url": url,
            "category": _normalize_news_category(item.get("category")),
            "enabled": bool(item.get("enabled", True)),
            "created_at": item.get("created_at") or int(time.time()),
        })
    return result


def _format_news_settings(cached: dict[str, Any]) -> dict[str, Any]:
    builtin_map = cached["builtin_enabled"]
    builtins = [
        {
            **b,
            "enabled": bool(builtin_map.get(b["id"], b["enabled"])),
        }
        for b in DEFAULT_NEWS_BUILTINS
    ]
    return {
        "builtins": builtins,
        "custom_sources": copy.deepcopy(cached["custom_sources"]),
        "panel_open": cached["panel_open"],
        "default_hours": cached["default_hours"],
        "pair_only": cached["pair_only"],
        "category": cached["category"],
    }


def _get_news_settings_cached() -> dict[str, Any]:
    global _news_settings_cache
    with _lock:
        if _news_settings_cache is not None and _news_settings_cache[0] == NEWS_SETTINGS_FILE:
            return _news_settings_cache[1]
        data = _read_json(
            NEWS_SETTINGS_FILE,
            {
                "builtin_enabled": {b["id"]: bool(b["enabled"]) for b in DEFAULT_NEWS_BUILTINS},
                "custom_sources": [],
                "panel_open": True,
                "default_hours": DEFAULT_NEWS_HOURS,
                "pair_only": True,
                "category": "all",
            },
        )
        raw_builtin = data.get("builtin_enabled")
        raw_map = raw_builtin if isinstance(raw_builtin, dict) else {}
        builtin_enabled = {
            b["id"]: bool(raw_map.get(b["id"], b["enabled"]))
            for b in DEFAULT_NEWS_BUILTINS
        }
        normalized = {
            "builtin_enabled": builtin_enabled,
            "custom_sources": _sanitize_custom_sources(data.get("custom_sources")),
            "panel_open": bool(data.get("panel_open", True)),
            "default_hours": _normalize_news_hours(data.get("default_hours", DEFAULT_NEWS_HOURS)),
            "pair_only": bool(data.get("pair_only", True)),
            "category": _normalize_news_category(data.get("category", "all")),
        }
        _news_settings_cache = (NEWS_SETTINGS_FILE, normalized)
        return normalized


def get_news_settings() -> dict[str, Any]:
    with _lock:
        return _format_news_settings(_get_news_settings_cached())


def save_news_settings(
    *,
    builtin_enabled: dict[str, bool] | None = None,
    custom_sources: list[dict[str, Any]] | None = None,
    panel_open: bool | None = None,
    default_hours: int | None = None,
    pair_only: bool | None = None,
    category: str | None = None,
) -> dict[str, Any]:
    global _news_settings_cache
    with _lock:
        current = _get_news_settings_cached()
        cur_builtin = dict(current["builtin_enabled"])
        if isinstance(builtin_enabled, dict):
            for b in DEFAULT_NEWS_BUILTINS:
                bid = b["id"]
                if bid in builtin_enabled:
                    cur_builtin[bid] = bool(builtin_enabled[bid])

        next_custom = (
            _sanitize_custom_sources(custom_sources)
            if custom_sources is not None
            else copy.deepcopy(current["custom_sources"])
        )
        payload = {
            "builtin_enabled": cur_builtin,
            "custom_sources": next_custom,
            "panel_open": current["panel_open"] if panel_open is None else bool(panel_open),
            "default_hours": (
                current["default_hours"]
                if default_hours is None
                else _normalize_news_hours(default_hours)
            ),
            "pair_only": current["pair_only"] if pair_only is None else bool(pair_only),
            "category": (
                current["category"]
                if category is None
                else _normalize_news_category(category)
            ),
        }
        _write_json(NEWS_SETTINGS_FILE, payload)
        _news_settings_cache = (NEWS_SETTINGS_FILE, payload)
        return _format_news_settings(payload)


def add_custom_news_source(
    *,
    name: str,
    url: str,
    category: str = "all",
    enabled: bool = True,
) -> dict[str, Any]:
    with _lock:
        clean_url = url.strip()
        if not re.match(r"^https?://", clean_url, flags=re.IGNORECASE):
            raise ValueError("Source URL must start with http:// or https://")
        current = get_news_settings()
        custom = list(current["custom_sources"])
        url_key = clean_url.rstrip("/").lower()
        existing = next((c for c in custom if c["url"].rstrip("/").lower() == url_key), None)
        if existing is not None:
            existing["name"] = name.strip()[:80] or existing["name"]
            existing["category"] = _normalize_news_category(category)
            existing["enabled"] = bool(enabled)
            target = existing
        else:
            target = {
                "id": uuid.uuid4().hex[:10],
                "name": (name.strip()[:80] or clean_url),
                "url": clean_url,
                "category": _normalize_news_category(category),
                "enabled": bool(enabled),
                "created_at": int(time.time()),
            }
            custom.append(target)
        saved = save_news_settings(custom_sources=custom)
        return {"source": target, "settings": saved}


def toggle_custom_news_source(source_id: str, enabled: bool) -> dict[str, Any] | None:
    with _lock:
        current = get_news_settings()
        custom = list(current["custom_sources"])
        found = False
        for item in custom:
            if item["id"] == source_id:
                item["enabled"] = bool(enabled)
                found = True
                break
        if not found:
            return None
        return save_news_settings(custom_sources=custom)


def delete_custom_news_source(source_id: str) -> dict[str, Any] | None:
    with _lock:
        current = get_news_settings()
        custom = [item for item in current["custom_sources"] if item["id"] != source_id]
        if len(custom) == len(current["custom_sources"]):
            return None
        return save_news_settings(custom_sources=custom)


def _normalize_terminal_settings(data: Any) -> dict[str, Any]:
    raw = data if isinstance(data, dict) else {}
    default_path = raw.get("default_terminal_path")
    clean_default = (
        os.path.normcase(os.path.abspath(default_path))
        if isinstance(default_path, str) and default_path.strip()
        else None
    )
    known = raw.get("known_terminals")
    offsets = raw.get("server_offsets")
    return {
        "default_terminal_path": clean_default,
        "default_terminal_display_path": str(default_path).strip()
        if isinstance(default_path, str) and default_path.strip()
        else None,
        "known_terminals": copy.deepcopy(known) if isinstance(known, dict) else {},
        "server_offsets": {
            str(k): int(v)
            for k, v in (offsets.items() if isinstance(offsets, dict) else ())
            if isinstance(v, (int, float))
        },
    }


def _get_terminal_settings_cached() -> dict[str, Any]:
    global _terminal_settings_cache
    with _lock:
        if _terminal_settings_cache is not None and _terminal_settings_cache[0] == TERMINAL_SETTINGS_FILE:
            return _terminal_settings_cache[1]
        data = _read_json(
            TERMINAL_SETTINGS_FILE,
            {
                "default_terminal_path": None,
                "known_terminals": {},
                "server_offsets": {},
            },
        )
        normalized = _normalize_terminal_settings(data)
        _terminal_settings_cache = (TERMINAL_SETTINGS_FILE, normalized)
        return normalized


def get_terminal_settings() -> dict[str, Any]:
    with _lock:
        return copy.deepcopy(_get_terminal_settings_cached())


def save_terminal_settings(
    *,
    default_terminal_path: str | None | object = ...,
    known_terminals: dict[str, Any] | None = None,
    server_offsets: dict[str, int] | None = None,
) -> dict[str, Any]:
    global _terminal_settings_cache
    with _lock:
        current = _get_terminal_settings_cached()
        if default_terminal_path is ...:
            next_default = current["default_terminal_display_path"]
        elif isinstance(default_terminal_path, str) and default_terminal_path.strip():
            next_default = os.path.abspath(default_terminal_path.strip())
        else:
            next_default = None

        payload = {
            "default_terminal_path": next_default,
            "known_terminals": copy.deepcopy(current["known_terminals"])
            if known_terminals is None
            else copy.deepcopy(dict(known_terminals)),
            "server_offsets": dict(current["server_offsets"])
            if server_offsets is None
            else {str(k): int(v) for k, v in server_offsets.items()},
        }
        normalized = _normalize_terminal_settings(payload)
        if normalized != current or not TERMINAL_SETTINGS_FILE.exists():
            _write_json(TERMINAL_SETTINGS_FILE, payload)
        _terminal_settings_cache = (TERMINAL_SETTINGS_FILE, normalized)
        return copy.deepcopy(normalized)


def upsert_terminal_metadata(path: str, meta: dict[str, Any]) -> None:
    if not path.strip():
        return
    abs_path = os.path.abspath(path)
    key = os.path.normcase(abs_path)
    with _lock:
        current = _get_terminal_settings_cached()
        prev = current["known_terminals"].get(key)
        merged = dict(prev) if isinstance(prev, dict) else {}
        merged.update(meta)
        merged["path"] = abs_path
        if isinstance(prev, dict) and prev == merged:
            return
        known = dict(current["known_terminals"])
        known[key] = merged
        save_terminal_settings(known_terminals=known)


def save_server_offset(server_name: str, offset_sec: int) -> None:
    clean = server_name.strip()
    if not clean:
        return
    next_offset = int(offset_sec)
    with _lock:
        current = _get_terminal_settings_cached()
        if current["server_offsets"].get(clean) == next_offset:
            return
        offsets = dict(current["server_offsets"])
        offsets[clean] = next_offset
        save_terminal_settings(server_offsets=offsets)


# ---------------- Trade Journal Storage (`data/journal/`) ----------------

JOURNAL_OUTCOMES = frozenset({"win", "loss", "breakeven", "open", "planned"})
JOURNAL_SIDES = frozenset({"BUY", "SELL", ""})
JOURNAL_SOURCES = frozenset({"manual", "mt5", "replay", "live_demo"})


def _opt_float(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num):
        return None
    return round(num, 8)


def _sanitize_journal_tags(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        tag = str(item or "").strip()[:32]
        if not tag:
            continue
        key = tag.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(tag)
        if len(out) >= 16:
            break
    return out


def _sanitize_journal_custom_fields(raw: Any) -> dict[str, str]:
    if not isinstance(raw, dict):
        return {}
    seen: set[str] = set()
    out: dict[str, str] = {}
    for k, v in raw.items():
        key = str(k or "").strip()[:64]
        if not key:
            continue
        lower = key.lower()
        if lower in seen:
            continue
        seen.add(lower)
        val = str(v if v is not None else "").strip()[:240]
        out[key] = val
        if len(out) >= 30:
            break
    return out


CUSTOM_FIELD_TYPES = frozenset({"text", "number", "select", "boolean", "date", "rating"})
# Core trade fields (symbol, direction, outcome, open_time, close_time, entry_price, exit_price, sl_price, tp_price, pnl)
# cannot be removed because core P&L, pips, R:R, hold duration, calendar, and equity calculations depend on them.
REMOVABLE_BUILTIN_FIELDS = frozenset({
    "timeframe",
    "session",
    "setup",
    "lots",
    "pips",
    "rr",
    "emotion",
    "rating",
    "tags",
})
DEFAULT_HIDDEN_BUILTIN_FIELDS = ("timeframe", "session", "setup", "pips", "emotion", "rating", "tags")
BUILTIN_FIELDS_VERSION = 1


def _sanitize_journal_setup(raw: Any) -> int | None:
    if raw is None or raw == "" or isinstance(raw, bool):
        return None
    if isinstance(raw, float):
        if not math.isfinite(raw) or not raw.is_integer() or raw < 0:
            return None
        return int(raw)
    try:
        val = int(str(raw).strip())
    except (TypeError, ValueError):
        return None
    return val if val >= 0 else None


def _setup_sort_key(entry: dict[str, Any]) -> tuple[int, int, int, str, str]:
    start = int(entry.get("open_time") or entry.get("traded_at") or entry.get("created_at") or 0)
    traded = int(entry.get("traded_at") or entry.get("created_at") or 0)
    stable = str(entry.get("source_trade_id") or "").strip() or str(entry.get("id") or "")
    m = re.fullmatch(r"mt5:(?:deal|pos|bal)-(\d+)", stable, flags=re.IGNORECASE)
    mt5_num = int(m.group(1)) if m else -1
    return (start, traded, mt5_num, stable.lower(), str(entry.get("id") or ""))


def _validate_journal_setup(candidate: dict[str, Any], existing_entries: list[dict[str, Any]]) -> None:
    setup = _sanitize_journal_setup(candidate.get("setup"))
    if setup is None:
        return
    cand_id = candidate.get("id")
    cand_sym = str(candidate.get("symbol") or "").strip().upper()
    cand_side = _normalize_journal_side(candidate.get("side"))
    for other in existing_entries:
        if other.get("id") == cand_id:
            continue
        if _sanitize_journal_setup(other.get("setup")) != setup:
            continue
        if not cand_sym or not cand_side:
            raise ValueError(f"Set Symbol and Direction before sharing Setup {setup}.")
        other_sym = str(other.get("symbol") or "").strip().upper()
        other_side = _normalize_journal_side(other.get("side"))
        if not other_sym or not other_side or other_sym != cand_sym or other_side != cand_side:
            label = f"{str(other.get('symbol') or '').strip() or 'Unknown'} {other_side or '—'}"
            raise ValueError(
                f"Setup {setup} belongs to {label}. Only trades on the same pair and direction can share a Setup."
            )


def _plan_setup_cascade(
    candidate: dict[str, Any],
    existing_entries: list[dict[str, Any]],
) -> list[tuple[dict[str, Any], int]]:
    """Validate candidate's setup assignment and return cascaded (entry, new_setup) updates."""
    new_setup = _sanitize_journal_setup(candidate.get("setup"))
    if new_setup is None:
        return []
    cand_id = candidate.get("id")
    prev_rec = next((e for e in existing_entries if e.get("id") == cand_id), None)
    old_setup = _sanitize_journal_setup(prev_rec.get("setup")) if prev_rec else None
    if old_setup == new_setup:
        _validate_journal_setup(candidate, existing_entries)
        return []

    cand_sym = str(candidate.get("symbol") or "").strip().upper()
    cand_side = _normalize_journal_side(candidate.get("side"))
    ordered = sorted(
        [*(e for e in existing_entries if e.get("id") != cand_id), candidate],
        key=_setup_sort_key,
    )
    idx = next(i for i, e in enumerate(ordered) if e.get("id") == cand_id)

    owners_before: dict[int, tuple[str, str, str]] = {}
    prev_before: int | None = None
    for i in range(idx):
        e = ordered[i]
        num = _sanitize_journal_setup(e.get("setup"))
        if num is None:
            continue
        prev_before = num
        if num not in owners_before:
            sym = str(e.get("symbol") or "").strip().upper()
            side = _normalize_journal_side(e.get("side"))
            label = f"{str(e.get('symbol') or '').strip() or 'Unknown'} {side or '—'}"
            owners_before[num] = (sym, side, label)

    if new_setup in owners_before:
        owner_sym, owner_side, owner_label = owners_before[new_setup]
        if not cand_sym or not cand_side:
            raise ValueError(f"Set Symbol and Direction before sharing Setup {new_setup}.")
        if not owner_sym or not owner_side or owner_sym != cand_sym or owner_side != cand_side:
            raise ValueError(
                f"Setup {new_setup} belongs to {owner_label}. Only trades on the same pair and direction can share a Setup."
            )

    is_split_to_next = (
        new_setup == prev_before + 1 if prev_before is not None else (old_setup is not None and new_setup == 0)
    )
    should_cascade = old_setup is not None and (new_setup < old_setup or is_split_to_next)
    if not should_cascade:
        _validate_journal_setup(candidate, existing_entries)
        return []

    fixed_occupied = set(owners_before.keys())
    fixed_occupied.add(new_setup)
    cursor = new_setup + 1
    remap: dict[int, tuple[int, str, str]] = {}
    updates: list[tuple[dict[str, Any], int]] = []

    for i in range(idx + 1, len(ordered)):
        e = ordered[i]
        old_num = _sanitize_journal_setup(e.get("setup"))
        if old_num is None:
            continue
        sym = str(e.get("symbol") or "").strip().upper()
        side = _normalize_journal_side(e.get("side"))

        earlier = owners_before.get(old_num)
        if earlier and sym and side and earlier[0] == sym and earlier[1] == side:
            continue

        mapped = remap.get(old_num)
        if mapped and sym and side and mapped[1] == sym and mapped[2] == side:
            if mapped[0] != old_num:
                updates.append((e, mapped[0]))
            continue

        while cursor in fixed_occupied:
            cursor += 1
        target = cursor
        cursor += 1
        fixed_occupied.add(target)
        if old_num not in remap:
            remap[old_num] = (target, sym, side)
        if target != old_num:
            updates.append((e, target))

    return updates


def _assign_missing_setups(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ordered = sorted(entries, key=_setup_sort_key)
    occupied: set[int] = set()
    for e in ordered:
        num = _sanitize_journal_setup(e.get("setup"))
        if num is not None:
            occupied.add(num)
    changed: list[dict[str, Any]] = []
    prev_setup: int | None = None
    for e in ordered:
        existing = _sanitize_journal_setup(e.get("setup"))
        if existing is not None:
            prev_setup = existing
            continue
        candidate = 0 if prev_setup is None else prev_setup + 1
        while candidate in occupied:
            candidate += 1
        occupied.add(candidate)
        prev_setup = candidate
        e["setup"] = candidate
        changed.append(e)
    return changed


def _sanitize_hidden_builtin_fields(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        fid = str(item or "").strip().lower()[:40]
        if not fid or fid not in REMOVABLE_BUILTIN_FIELDS:
            continue
        if fid in seen:
            continue
        seen.add(fid)
        out.append(fid)
        if len(out) >= 30:
            break
    return out


def _sanitize_custom_field_defs(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "").strip()[:64]
        if not key:
            continue
        lower = key.lower()
        if lower in seen:
            continue
        seen.add(lower)
        ftype = str(item.get("type") or "text").strip().lower()
        if ftype not in CUSTOM_FIELD_TYPES:
            ftype = "text"
        entry: dict[str, Any] = {"key": key, "type": ftype}
        if ftype == "select":
            raw_opts = item.get("options")
            opts: list[str] = []
            seen_opts: set[str] = set()
            if isinstance(raw_opts, list):
                for raw_opt in raw_opts:
                    opt = str(raw_opt or "").strip()[:80]
                    if not opt:
                        continue
                    opt_low = opt.lower()
                    if opt_low in seen_opts:
                        continue
                    seen_opts.add(opt_low)
                    opts.append(opt)
                    if len(opts) >= 50:
                        break
            entry["options"] = opts
        out.append(entry)
        if len(out) >= 60:
            break
    return out


def _normalize_journal_side(raw: Any) -> str:
    s = str(raw or "").strip().upper()
    return s if s in JOURNAL_SIDES else ""


def _normalize_journal_outcome(raw: Any) -> str:
    s = str(raw or "").strip().lower()
    return s if s in JOURNAL_OUTCOMES else "planned"


def _normalize_journal_source(raw: Any) -> str:
    s = str(raw or "").strip().lower()
    return s if s in JOURNAL_SOURCES else "manual"


def _opt_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        num = int(val)
    except (TypeError, ValueError):
        return None
    return num if num >= 0 else None


def _opt_signed_int(val: Any, *, min_val: int = -50_400_000, max_val: int = 50_400_000) -> int | None:
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        num = int(val)
    except (TypeError, ValueError):
        return None
    return num if min_val <= num <= max_val else None


def _compute_journal_rr(
    side: Any,
    entry_price: Any,
    sl_price: Any,
    exit_price: Any,
    tp_price: Any,
) -> float | None:
    s = str(side or "").strip().upper()
    e = _opt_float(entry_price)
    sl = _opt_float(sl_price)
    ex = _opt_float(exit_price)
    tp = _opt_float(tp_price)
    if s not in ("BUY", "SELL") or e is None or sl is None:
        return None
    risk = (e - sl) if s == "BUY" else (sl - e)
    if risk <= 1e-9:
        return None
    target = ex if ex is not None else tp
    if target is None:
        return None
    reward = (target - e) if s == "BUY" else (e - target)
    return round(reward / risk, 2)


def _normalize_journal_record(raw: dict[str, Any], entry_id: str) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    created_at = _clamp_non_neg_int(raw.get("created_at")) or now_ms
    updated_at = _clamp_non_neg_int(raw.get("updated_at")) or created_at
    traded_at = _clamp_non_neg_int(raw.get("traded_at")) or created_at
    open_time = _opt_int(raw.get("open_time"))
    close_time = _opt_int(raw.get("close_time"))
    digits_raw = _opt_int(raw.get("digits"))
    digits = min(10, digits_raw) if digits_raw is not None else None
    todos_total = _clamp_non_neg_int(raw.get("todos_total", 0))
    todos_done = min(todos_total, _clamp_non_neg_int(raw.get("todos_done", 0)))
    rating_raw = _clamp_non_neg_int(raw.get("rating", 0))
    return {
        "id": entry_id,
        "title": str(raw.get("title") or "").strip()[:MAX_NOTE_TITLE_LEN],
        "symbol": str(raw.get("symbol") or "").strip()[:32],
        "timeframe": str(raw.get("timeframe") or "").strip()[:16],
        "side": _normalize_journal_side(raw.get("side")),
        "status": _normalize_journal_outcome(raw.get("status")),
        "session": str(raw.get("session") or "").strip()[:32],
        "lots": _opt_float(raw.get("lots")),
        "entry_price": _opt_float(raw.get("entry_price")),
        "exit_price": _opt_float(raw.get("exit_price")),
        "sl_price": _opt_float(raw.get("sl_price")),
        "tp_price": _opt_float(raw.get("tp_price")),
        "pnl": _opt_float(raw.get("pnl")),
        "rr": _opt_float(raw.get("rr")),
        "gross_profit": _opt_float(raw.get("gross_profit")),
        "commission": _opt_float(raw.get("commission")),
        "swap": _opt_float(raw.get("swap")),
        "fee": _opt_float(raw.get("fee")),
        "pips": _opt_float(raw.get("pips")),
        "pip_rule": str(raw.get("pip_rule") or "").strip()[:40],
        "pip_manual": bool(raw.get("pip_manual", raw.get("source") != "mt5" and raw.get("pips") is not None)),
        "reason": str(raw.get("reason") or "").strip()[:32],
        "open_time": open_time,
        "close_time": close_time,
        "digits": digits,
        "account_key": str(raw.get("account_key") or "").strip()[:160],
        "account_currency": str(raw.get("account_currency") or "").strip().upper()[:12],
        "position_id": _opt_int(raw.get("position_id")),
        "emotion": str(raw.get("emotion") or "").strip()[:40],
        "rating": min(5, rating_raw),
        "tags": _sanitize_journal_tags(raw.get("tags")),
        "custom_fields": _sanitize_journal_custom_fields(raw.get("custom_fields")),
        "setup": _sanitize_journal_setup(raw.get("setup")),
        "traded_at": traded_at,
        "source": _normalize_journal_source(raw.get("source")),
        "source_trade_id": str(raw.get("source_trade_id") or "").strip()[:64],
        "content_html": str(raw.get("content_html") or "")[:MAX_NOTE_HTML_LEN],
        "todos_total": todos_total,
        "todos_done": todos_done,
        "sl_edited": bool(raw.get("sl_edited")),
        "tp_edited": bool(raw.get("tp_edited")),
        "rr_edited": bool(raw.get("rr_edited")),
        "status_edited": bool(raw.get("status_edited")),
        "created_at": created_at,
        "updated_at": updated_at,
    }


def get_mt5_sltp_cache(account_login: Any, server: Any) -> dict[int, dict[str, Any]]:
    if not account_login:
        return {}
    account = f"{str(account_login).strip()}|{str(server or '').strip()}"
    with _lock, _db.transaction():
        return {pid: dict(sl=sl, tp=tp, updated_ms=ts) for pid, sl, tp, ts in
                _db.run("SELECT position,sl,tp,updated_ms FROM levels WHERE account=?", (account,))}


def upsert_mt5_sltp_cache(account_login, server, updates, now_ms=None):
    if not account_login or not updates:
        return
    account = f"{str(account_login).strip()}|{str(server or '').strip()}"
    ts = int(now_ms if now_ms is not None else time.time() * 1000)
    with _lock, _db.transaction():
        for pid, (sl, tp) in updates.items():
            if not isinstance(pid, int) or pid <= 0:
                continue
            sl, tp = _opt_float(sl), _opt_float(tp)
            if sl is None and tp is None and not _db.run(
                    "SELECT 1 FROM levels WHERE account=? AND position=?", (account, pid)).fetchone():
                continue
            _db.run("""INSERT INTO levels VALUES(?,?,?,?,?) ON CONFLICT(account,position)
                       DO UPDATE SET sl=excluded.sl,tp=excluded.tp,updated_ms=excluded.updated_ms
                       WHERE sl IS NOT excluded.sl OR tp IS NOT excluded.tp""", (account, pid, sl, tp, ts))
        _db.run("DELETE FROM levels WHERE rowid IN (SELECT rowid FROM levels ORDER BY updated_ms DESC LIMIT -1 OFFSET 2500)")


_JOURNAL_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
DEFAULT_JOURNAL_ID = "default"
DEFAULT_JOURNAL_NAME = "Main Journal"
MAX_JOURNAL_NAME_LEN = 60


def _sanitize_journal_id(raw: Any) -> str:
    s = str(raw or "").strip()
    return s if _JOURNAL_ID_RE.match(s) and s not in (".", "..", "snapshots", "books") else ""


def _sanitize_journal_name(raw: Any, fallback: str = DEFAULT_JOURNAL_NAME) -> str:
    clean = re.sub(r"\s+", " ", str(raw or "").strip())[:MAX_JOURNAL_NAME_LEN]
    return clean or fallback


def _initialize_database():
    """Import an existing profile once. Never alter the original JSON files."""
    now = int(time.time() * 1000)
    _db.put("namespace", uuid.uuid4().hex)
    registry = _read_json(JOURNAL_BOOKS_REGISTRY_FILE, None)
    if not registry:
        registry = {"active_journal_id": DEFAULT_JOURNAL_ID, "journals": [
            dict(id=DEFAULT_JOURNAL_ID, name=DEFAULT_JOURNAL_NAME, created_at=now, updated_at=now)]}
    _db.put("registry", registry)
    for book in registry["journals"]:
        jid = _sanitize_journal_id(book["id"])
        if not jid:
            raise ValueError("Invalid legacy journal identifier")
        directory = JOURNAL_BOOKS_DIR / jid
        settings_file = directory / "settings.json"
        if jid == DEFAULT_JOURNAL_ID and not (directory / "index.json").exists():
            directory = JOURNAL_DIR
            if not settings_file.is_file():
                settings_file = directory / "settings.json"
        _db.put("settings:" + jid, _read_json(settings_file, {}))
        for meta in _read_json(directory / "index.json", {}).get("entries", []):
            eid = _sanitize_note_id(meta["id"])
            body = _read_json(directory / (eid + ".json"), {})
            _db.save_trade(jid, _normalize_journal_record({**meta, **body}, eid))
    for meta in _read_json(NOTES_INDEX_FILE, {}).get("notes", []):
        nid = _sanitize_note_id(meta["id"])
        note = _note_body(nid, meta)
        html = note.pop("content_html")
        text = _note_text(html)
        _db.save_note(dict(note, preview=text[:90]), html, text)
    for path in NOTES_CHART_CARDS_DIR.glob("*.json"):
        cards = _read_json(path, {})
        _db.put("cards:" + cards.get("symbol", path.stem), cards)
    for key, row in _read_json(MT5_SLTP_CACHE_FILE, {}).get("positions", {}).items():
        account, _, pid = key.rpartition("|")
        if pid.isdigit():
            _db.run("INSERT OR REPLACE INTO levels VALUES(?,?,?,?,?)",
                    (account, int(pid), row.get("sl"), row.get("tp"), row.get("updated_ms", 0)))


_db = Database(JOURNAL_DIR.parent / "database" / "rawcharting.db", _initialize_database, initialize_profile)


def initialize_database():
    ensure_data_dirs()
    with _lock:
        existing = _db.path.exists()
        with _db.transaction():
            namespace = _db.get("namespace", "")
            if not namespace:
                namespace = uuid.uuid4().hex
                _db.put("namespace", namespace)
        if existing:
            _db.backup()
        return namespace


def _ensure_journals_initialized():
    return _db.get("registry")


def _resolve_journal_id(journal_id: str | None = None) -> str:
    reg = _ensure_journals_initialized()
    if journal_id is None or not str(journal_id).strip():
        return reg["active_journal_id"]
    jid = _sanitize_journal_id(journal_id)
    if not jid or not any(j["id"] == jid for j in reg["journals"]):
        raise ValueError("Journal not found")
    return jid


def _journal_entry_count(journal_id: str) -> int:
    return _db.run("SELECT count(*) FROM trades WHERE journal=?", (journal_id,)).fetchone()[0]


def _format_journals_response(reg: dict[str, Any]) -> dict[str, Any]:
    return {
        "active_journal_id": reg["active_journal_id"],
        "journals": [
            {
                **j,
                "entry_count": _journal_entry_count(j["id"]),
            }
            for j in reg["journals"]
        ],
    }


def list_journals() -> dict[str, Any]:
    with _lock, _db.transaction():
        reg = _ensure_journals_initialized()
        return _format_journals_response(reg)


def create_journal(name: str, *, activate: bool = True) -> dict[str, Any]:
    with _lock, _db.transaction():
        reg = _ensure_journals_initialized()
        now_ms = int(time.time() * 1000)
        existing_ids = {j["id"] for j in reg["journals"]}
        jid = uuid.uuid4().hex[:12]
        while jid in existing_ids:
            jid = uuid.uuid4().hex[:12]
        fallback_name = f"Journal {len(reg['journals']) + 1}"
        clean_name = _sanitize_journal_name(name, fallback_name)
        _db.put("settings:" + jid,
            {
                "last_account_key": "",
                "accounts": {},
                "hidden_builtin_fields": list(DEFAULT_HIDDEN_BUILTIN_FIELDS),
                "builtin_fields_version": BUILTIN_FIELDS_VERSION,
                "custom_field_defs": [],
                "journal_timezone": "local",
            },
        )

        new_journal = {
            "id": jid,
            "name": clean_name,
            "created_at": now_ms,
            "updated_at": now_ms,
        }
        journals = [*reg["journals"], new_journal]
        active_id = jid if activate else reg["active_journal_id"]
        next_reg = {"active_journal_id": active_id, "journals": journals}
        _db.put("registry", next_reg)
        resp = _format_journals_response(next_reg)
        resp["journal"] = {**new_journal, "entry_count": 0}
        return resp


def restore_journal_copy(data: dict) -> dict:
    """Publish a new book only after all of its records and snapshots are written."""
    if data.get("format") != "rawcharting-book-1" or not isinstance(data.get("entries"), list):
        raise ValueError("Expected a journal archive")
    cfg = data["settings"]
    binding = cfg.get("mt5_binding")
    key = str(cfg.get("last_account_key") or "")
    if binding is not None:
        if not key or binding.get("account_key") != key or not isinstance(binding.get("path"), str) or not binding["path"]:
            raise ValueError("Invalid binding")
        binding = {"account_key": key, "path": binding["path"]}
    overrides = cfg.get("pip_overrides", {})
    if not isinstance(overrides, dict) or any(
        not isinstance(k, str) or not k or isinstance(v, bool)
        or not isinstance(v, (int, float)) or not math.isfinite(v) or not 1e-10 <= v <= 1e10
        for k, v in overrides.items()
    ):
        raise ValueError("Invalid overrides")
    settings = {
        "mt5_binding": binding, "last_account_key": key, "pip_overrides": overrides,
        "accounts": {k: _normalize_account_config(v, k) for k, v in cfg.get("accounts", {}).items()},
        "hidden_builtin_fields": _sanitize_hidden_builtin_fields(cfg.get("hidden_builtin_fields", list(DEFAULT_HIDDEN_BUILTIN_FIELDS))),
        "builtin_fields_version": int(cfg.get("builtin_fields_version") or 0),
        "custom_field_defs": _sanitize_custom_field_defs(cfg.get("custom_field_defs")),
        "journal_timezone": _sanitize_journal_timezone(cfg.get("journal_timezone")),
    }
    rows = []
    seen = {"index", "settings"}
    for raw in data["entries"]:
        eid = _sanitize_note_id(raw["id"])
        if not eid or eid != raw["id"] or eid.lower() in seen:
            raise ValueError("Invalid or repeated entry")
        seen.add(eid.lower())
        row = _normalize_journal_record(raw, eid)
        if row["source"] == "mt5" and (not binding or row["account_key"] != key):
            raise ValueError("Mixed MT5 accounts")
        rows.append(row)
    with _lock, _db.transaction():
        registry = _ensure_journals_initialized()
        jid = uuid.uuid4().hex[:12]
        files = {}
        try:
            for row in rows:
                html = row["content_html"]
                for filename in _extract_snapshot_filenames(html, _JOURNAL_SNAPSHOT_SRC_RE):
                    if filename not in files:
                        files[filename] = save_journal_snapshot(data["images"][filename])["filename"]
                    html = html.replace("/api/storage/journal/snapshots/" + filename,
                                        "/api/storage/journal/snapshots/" + files[filename])
                row["content_html"] = html
                _db.save_trade(jid, row)
            _db.put("settings:" + jid, settings)
            _save_account_history(jid, key, data.get("cashflows"), data.get("points", []))
            if isinstance(data.get("review"), dict):
                _db.put("review:" + jid, data["review"])
            now = int(time.time() * 1000)
            book = {"id": jid, "name": _sanitize_journal_name(data["name"], "Restored journal"),
                    "created_at": now, "updated_at": now}
            _db.put("registry", {**registry, "journals": [*registry["journals"], book]})
            return book
        except Exception:
            for filename in files.values():
                (JOURNAL_SNAPSHOTS_DIR / filename).unlink(missing_ok=True)
            raise


def rename_journal(journal_id: str, name: str) -> dict[str, Any] | None:
    with _lock, _db.transaction():
        reg = _ensure_journals_initialized()
        jid = _sanitize_journal_id(journal_id)
        if not jid:
            return None
        now_ms = int(time.time() * 1000)
        target = None
        journals: list[dict[str, Any]] = []
        for j in reg["journals"]:
            if j["id"] == jid:
                updated = {
                    **j,
                    "name": _sanitize_journal_name(name, j["name"]),
                    "updated_at": now_ms,
                }
                target = updated
                journals.append(updated)
            else:
                journals.append(j)
        if target is None:
            return None
        next_reg = {"active_journal_id": reg["active_journal_id"], "journals": journals}
        _db.put("registry", next_reg)
        resp = _format_journals_response(next_reg)
        resp["journal"] = {**target, "entry_count": _journal_entry_count(jid)}
        return resp


def set_active_journal(journal_id: str) -> dict[str, Any] | None:
    with _lock, _db.transaction():
        reg = _ensure_journals_initialized()
        jid = _sanitize_journal_id(journal_id)
        if not jid or not any(j["id"] == jid for j in reg["journals"]):
            return None
        next_reg = {"active_journal_id": jid, "journals": reg["journals"]}
        _db.put("registry", next_reg)
        return _format_journals_response(next_reg)


def delete_journal(journal_id: str) -> tuple[bool, str, dict[str, Any] | None]:
    with _lock, _db.transaction():
        reg = _ensure_journals_initialized()
        jid = _sanitize_journal_id(journal_id)
        if not jid or not any(j["id"] == jid for j in reg["journals"]):
            return False, "Journal not found", None
        if len(reg["journals"]) <= 1:
            return False, "Cannot delete the only remaining journal. Create a new journal first.", None

        removed_snaps = set()
        for (html,) in _db.run("SELECT html FROM trades WHERE journal=?", (jid,)):
            removed_snaps.update(_extract_snapshot_filenames(html, _JOURNAL_SNAPSHOT_SRC_RE))
        for table in ("trades", "equity", "cashflows"):
            _db.run(f"DELETE FROM {table} WHERE journal=?", (jid,))
        _db.run("DELETE FROM documents WHERE key IN (?,?,?,?)",
                ("settings:" + jid, "review:" + jid, "revision:" + jid, "flows:" + jid))

        remaining = [j for j in reg["journals"] if j["id"] != jid]
        next_active = reg["active_journal_id"]
        if next_active == jid or not any(j["id"] == next_active for j in remaining):
            next_active = remaining[0]["id"]
        next_reg = {"active_journal_id": next_active, "journals": remaining}
        _db.put("registry", next_reg)

        _prune_unused_snapshots(removed_snaps, journal=True)
        return True, "", _format_journals_response(next_reg)


def _touch_journal_updated(journal_id: str, now_ms: int | None = None) -> None:
    reg = _ensure_journals_initialized()
    _db.put("revision:" + journal_id, uuid.uuid4().hex)
    ts = int(now_ms if now_ms is not None else time.time() * 1000)
    changed = False
    journals: list[dict[str, Any]] = []
    for j in reg["journals"]:
        if j["id"] == journal_id:
            if j.get("updated_at") != ts:
                journals.append({**j, "updated_at": ts})
                changed = True
            else:
                journals.append(j)
        else:
            journals.append(j)
    if changed:
        _db.put("registry",
            {"active_journal_id": reg["active_journal_id"], "journals": journals},
        )


def _read_journal_index(journal_id: str | None = None) -> list[dict[str, Any]]:
    jid = _resolve_journal_id(journal_id)
    return [json.loads(row[0]) for row in _db.run("SELECT metadata FROM trades WHERE journal=?", (jid,))]


def journal_price_ranges(journal_id: str, account: str, entry_id: str | None = None) -> list[dict]:
    """The index contains the fill times and symbol. Do not load notes for price requests."""
    with _lock, _db.transaction():
        result = []
        jid = _resolve_journal_id(journal_id)
        sql = "SELECT metadata FROM trades WHERE journal=? AND account=?"
        args = [jid, account]
        if entry_id is not None:
            sql += " AND id=?"
            args.append(entry_id)
        for (meta,) in _db.run(sql, args):
            row = json.loads(meta)
            if not isinstance(row, dict) or row.get("source") != "mt5" or row.get("account_key") != account:
                continue
            if entry_id is not None and row.get("id") != entry_id:
                continue
            if not row.get("symbol") or not row.get("open_time"):
                continue
            result.append({k: row.get(k) for k in ("symbol", "open_time", "close_time")})
        return result


def list_journal_entries(journal_id: str | None = None, **filters) -> list[dict[str, Any]]:
    with _lock, _db.transaction():
        return _db.trades(_resolve_journal_id(journal_id), **filters)


def edit_journal(journal_id, known_revision, *, payload=None, delete_id=None):
    """Return fresh totals only if the caller held every other row before this edit."""
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        same = known_revision is not None and known_revision == _db.get("revision:" + jid, "initial")
        if payload is not None:
            result = save_journal_entry(payload, journal_id=jid)
        else:
            if not delete_journal_entry(delete_id, journal_id=jid):
                raise ValueError("Journal entry not found")
            result = {"deleted": True, "id": delete_id}
        return {**result, **_dashboard_snapshot(jid)} if same else result


def save_journal_entry(payload: dict[str, Any], *, journal_id: str | None = None) -> dict[str, Any]:
    """Create or update a trade journal entry inside the selected journal."""
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        now_ms = int(time.time() * 1000)
        eid = _sanitize_note_id(payload.get("id")) or uuid.uuid4().hex[:12]

        prev_rec = next(iter(_db.trades(jid, entry_id=eid)), {})
        created_at = prev_rec.get("created_at") or now_ms
        old_html = prev_rec.get("content_html", "")
        has_prev = bool(prev_rec)
        # A position can close while its notes are being edited. An old editor
        # payload must never change the broker deal back into an open position.
        if (prev_rec.get("source") == "mt5" and prev_rec.get("status") != "open"
                and str(prev_rec.get("source_trade_id", "")).startswith("mt5:deal-")
                and str(payload.get("source_trade_id", "")).startswith("mt5:pos-")):
            if (payload.get("account_key") != prev_rec.get("account_key")
                    or payload.get("position_id") != prev_rec.get("position_id")):
                raise ValueError("The edited position differs from the closed deal.")
            editable = ("title", "content_html", "tags", "custom_fields", "session", "timeframe",
                        "todos_total", "todos_done", "rating", "emotion", "setup")
            payload = {**prev_rec, **{key: payload[key] for key in editable if key in payload}}
        sl_edited = bool(prev_rec.get("sl_edited"))
        tp_edited = bool(prev_rec.get("tp_edited"))
        rr_edited = bool(prev_rec.get("rr_edited"))
        status_edited = bool(prev_rec.get("status_edited"))
        incoming_status = _normalize_journal_outcome(payload.get("status"))
        prev_status = _normalize_journal_outcome(prev_rec.get("status")) if has_prev else ""
        if has_prev:
            if _opt_float(payload.get("sl_price")) != _opt_float(prev_rec.get("sl_price")):
                sl_edited = True
            if _opt_float(payload.get("tp_price")) != _opt_float(prev_rec.get("tp_price")):
                tp_edited = True
            if _opt_float(payload.get("rr")) != _opt_float(prev_rec.get("rr")) or sl_edited:
                rr_edited = True
            if (
                prev_status in ("win", "loss", "breakeven")
                and incoming_status in ("win", "loss", "breakeven")
                and incoming_status != prev_status
            ):
                status_edited = True
        else:
            if _opt_float(payload.get("sl_price")) is not None:
                sl_edited = True
            if _opt_float(payload.get("tp_price")) is not None:
                tp_edited = True
            if _opt_float(payload.get("rr")) is not None:
                rr_edited = True

        normalized = _normalize_journal_record(
            {
                **payload,
                "sl_edited": sl_edited,
                "tp_edited": tp_edited,
                "rr_edited": rr_edited,
                "status_edited": status_edited,
                "created_at": created_at,
                "updated_at": now_ms,
            },
            eid,
        )
        if normalized["source"] == "mt5" and (
            not has_prev or prev_rec.get("source") != "mt5"
            or prev_rec.get("source_trade_id") != normalized["source_trade_id"]
            or prev_rec.get("account_key") != normalized["account_key"]
        ):
            _require_journal_terminal(get_journal_settings(jid), payload.get("terminal_path") or "",
                                      normalized["account_key"])
        setup_enabled = "setup" not in get_journal_settings(jid)["hidden_builtin_fields"]
        setup_changed = (
            _sanitize_journal_setup(normalized.get("setup"))
            != _sanitize_journal_setup(prev_rec.get("setup") if has_prev else None)
        )
        cascade_updates = (
            _plan_setup_cascade(normalized, _db.trades(jid))
            if (setup_enabled or setup_changed)
            else []
        )
        _db.save_trade(jid, normalized)
        setup_updates: list[dict[str, Any]] = []
        for rec, next_setup in cascade_updates:
            updated_rec = {**rec, "setup": next_setup, "updated_at": now_ms}
            _db.save_trade(jid, updated_rec)
            setup_updates.append({"id": updated_rec["id"], "setup": next_setup, "updated_at": now_ms})
        _touch_journal_updated(jid, now_ms)

        removed_snaps = (
            _extract_snapshot_filenames(old_html, _JOURNAL_SNAPSHOT_SRC_RE)
            - _extract_snapshot_filenames(normalized["content_html"], _JOURNAL_SNAPSHOT_SRC_RE)
        )
        _prune_unused_snapshots(removed_snaps, journal=True)
        if setup_updates:
            return {**normalized, "setup_updates": setup_updates}
        return {**normalized, "setup_updates": []}


def delete_journal_entry(entry_id: str, *, journal_id: str | None = None) -> bool:
    """Delete a trade journal entry from the selected journal."""
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        row = _db.run("SELECT html FROM trades WHERE journal=? AND id=?", (jid, entry_id)).fetchone()
        if not row:
            return False
        _db.run("DELETE FROM trades WHERE journal=? AND id=?", (jid, entry_id))
        _touch_journal_updated(jid)
        _prune_unused_snapshots(_extract_snapshot_filenames(row[0], _JOURNAL_SNAPSHOT_SRC_RE), journal=True)
        return True


def save_journal_snapshot(image_data_url: str) -> dict[str, Any]:
    """Decode and save a trade journal snapshot PNG/JPEG/WebP under `data/journal/snapshots/`."""
    return _save_snapshot_to_dir(
        image_data_url,
        JOURNAL_SNAPSHOTS_DIR,
        "/api/storage/journal/snapshots/",
    )


def get_journal_snapshot_path(filename: str) -> Path | None:
    return _get_snapshot_path_in_dir(JOURNAL_SNAPSHOTS_DIR, filename)


def delete_journal_snapshot(filename: str) -> bool:
    clean = str(filename or "").strip()
    if not _SNAPSHOT_FILENAME_RE.match(clean):
        return False
    with _lock, _db.transaction():
        if _snapshot_used(clean, journal=True):
            return False
        path = get_journal_snapshot_path(clean)
        if not path:
            return False
        path.unlink()
        return True


_TZ_OFFSET_RE = re.compile(r"^([+-])(\d{1,2})(?::?(\d{2}))?$")
_TZ_IANA_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_+-]*(?:/[A-Za-z0-9_+-]+)+$")


def _sanitize_journal_timezone(raw: Any) -> str:
    val = str(raw or "").strip()[:64]
    if not val:
        return "local"
    low = val.lower()
    if low in ("local", "system"):
        return "local"
    if low in ("broker", "server", "mt5"):
        return "broker"
    if low in ("utc", "gmt", "z", "etc/utc", "etc/gmt"):
        return "Etc/UTC"
    m = _TZ_OFFSET_RE.match(val)
    if m:
        sign, hh_s, mm_s = m.group(1), m.group(2), m.group(3) or "00"
        hh, mm = int(hh_s), int(mm_s)
        if mm < 60 and hh * 60 + mm <= 14 * 60:
            if hh == 0 and mm == 0:
                return "+00:00"
            return f"{sign}{hh:02d}:{mm:02d}"
        return "local"
    if _TZ_IANA_RE.match(val):
        return val
    return "local"


def _normalize_account_config(raw: Any, key: str) -> dict[str, Any]:
    d = raw if isinstance(raw, dict) else {}
    end_mode = "custom" if str(d.get("end_mode") or "").lower() == "custom" else "present"
    start_entry_id = str(d.get("start_entry_id") or "").strip()[:64] or None
    start_entry_time_ms = _opt_int(d.get("start_entry_time_ms")) if start_entry_id else None
    start_entry_label = (
        (str(d.get("start_entry_label") or "").strip()[:120] or None) if start_entry_id else None
    )
    return {
        "account_key": key[:160],
        "broker_name": str(d.get("broker_name") or "").strip()[:64],
        "account_login": _opt_int(d.get("account_login")),
        "server": str(d.get("server") or "").strip()[:120],
        "broker_offset_ms": _opt_signed_int(d.get("broker_offset_ms")),
        "account_currency": str(d.get("account_currency") or "USD").strip().upper()[:12] or "USD",
        "account_balance": _opt_float(d.get("account_balance")),
        "account_equity": _opt_float(d.get("account_equity")),
        "start_date_ms": _opt_int(d.get("start_date_ms")),
        "start_entry_id": start_entry_id,
        "start_entry_time_ms": start_entry_time_ms,
        "start_entry_label": start_entry_label,
        "end_mode": end_mode,
        "end_date_ms": _opt_int(d.get("end_date_ms")),
        "last_synced_at": _opt_int(d.get("last_synced_at")),
    }


def bind_journal_terminal(journal_id: str, path: str, account_key: str) -> dict[str, Any]:
    """One-time binding. The caller verifies the live terminal before this atomic check."""
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        settings = get_journal_settings(jid)
        if settings["mt5_binding"]:
            _require_journal_terminal(settings, path, account_key)
            return settings
        used = {key for key, cfg in settings["accounts"].items()
                if cfg["start_date_ms"] is not None or cfg["last_synced_at"] is not None}
        used.update(str(row.get("account_key") or "") for row in _read_journal_index(jid)
                    if isinstance(row, dict) and row.get("source") == "mt5")
        if len(used) > 1 or "" in used:
            raise ValueError("This journal has mixed or unidentified MT5 history. Create a new journal to sync.")
        if used and account_key not in used:
            raise ValueError(f"This journal already uses account {next(iter(used))}. Choose its terminal.")
        settings["mt5_binding"] = {"path": path, "account_key": account_key}
        settings["last_account_key"] = account_key
        _db.put("settings:" + jid, settings)
        return settings


def _require_journal_terminal(settings: dict[str, Any], path: str, account_key: str) -> None:
    binding = settings.get("mt5_binding")
    if (not binding or not path or not account_key or binding.get("account_key") != account_key
            or os.path.normcase(binding.get("path", "")) != os.path.normcase(path)):
        raise ValueError("Use the journal's locked MT5 terminal and account or create a new journal.")


def get_journal_settings(journal_id: str | None = None) -> dict[str, Any]:
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        raw = _db.get("settings:" + jid,
            {
                "last_account_key": "",
                "accounts": {},
                "hidden_builtin_fields": list(DEFAULT_HIDDEN_BUILTIN_FIELDS),
                "builtin_fields_version": BUILTIN_FIELDS_VERSION,
                "custom_field_defs": [],
                "journal_timezone": "local",
            },
        )
        if not isinstance(raw, dict):
            raw = {}
        raw_accounts = raw.get("accounts") if isinstance(raw.get("accounts"), dict) else {}
        accounts = {
            str(k).strip()[:160]: _normalize_account_config(v, str(k).strip()[:160])
            for k, v in raw_accounts.items()
            if str(k).strip()
        }
        raw_hidden = (
            raw.get("hidden_builtin_fields")
            if "hidden_builtin_fields" in raw
            else list(DEFAULT_HIDDEN_BUILTIN_FIELDS)
        )
        raw_ver = int(raw.get("builtin_fields_version") or 0)
        hidden = _sanitize_hidden_builtin_fields(raw_hidden)
        # Keep the new Setup prebuilt field opt-in for journals saved before it existed.
        if raw_ver < BUILTIN_FIELDS_VERSION and "setup" not in hidden:
            hidden.append("setup")
        return {
            "mt5_binding": raw.get("mt5_binding"),
            "pip_overrides": raw.get("pip_overrides", {}),
            "last_account_key": str(raw.get("last_account_key") or "").strip()[:160],
            "accounts": accounts,
            "hidden_builtin_fields": hidden,
            "builtin_fields_version": raw_ver,
            "custom_field_defs": _sanitize_custom_field_defs(raw.get("custom_field_defs")),
            "journal_timezone": _sanitize_journal_timezone(raw.get("journal_timezone")),
        }


def save_journal_settings(
    *,
    last_account_key: str | None = None,
    account_config: dict[str, Any] | None = None,
    hidden_builtin_fields: list[str] | None = None,
    custom_field_defs: list[dict[str, Any]] | None = None,
    journal_timezone: str | None = None,
    journal_id: str | None = None,
) -> dict[str, Any]:
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        current = get_journal_settings(jid)
        accounts = dict(current["accounts"])
        next_last = current["last_account_key"]
        if last_account_key is not None:
            next_last = str(last_account_key).strip()[:160]
        if isinstance(account_config, dict):
            akey = str(account_config.get("account_key") or "").strip()[:160]
            if akey:
                prev = accounts.get(akey, {})
                merged = {**prev, **account_config, "account_key": akey}
                accounts[akey] = _normalize_account_config(merged, akey)
                if not next_last:
                    next_last = akey
        binding = current["mt5_binding"]
        if binding and (next_last != binding["account_key"] or
                        (account_config and account_config.get("account_key") != binding["account_key"])):
            raise ValueError("This journal is locked to a different MT5 account.")
        next_hidden = (
            _sanitize_hidden_builtin_fields(hidden_builtin_fields)
            if hidden_builtin_fields is not None
            else current["hidden_builtin_fields"]
        )
        next_ver = (
            BUILTIN_FIELDS_VERSION
            if hidden_builtin_fields is not None
            else current.get("builtin_fields_version", 0)
        )
        next_defs = (
            _sanitize_custom_field_defs(custom_field_defs)
            if custom_field_defs is not None
            else current["custom_field_defs"]
        )
        next_tz = (
            _sanitize_journal_timezone(journal_timezone)
            if journal_timezone is not None
            else current["journal_timezone"]
        )
        payload = {
            "mt5_binding": binding,
            "pip_overrides": current["pip_overrides"],
            "last_account_key": next_last,
            "accounts": accounts,
            "hidden_builtin_fields": next_hidden,
            "builtin_fields_version": next_ver,
            "custom_field_defs": next_defs,
            "journal_timezone": next_tz,
        }
        _db.put("settings:" + jid, payload)
        return payload


def enable_journal_setup(journal_id: str, *, known_revision: str | None = None) -> dict[str, Any]:
    """Unhide the Setup prebuilt field and chronologically auto-number any unnumbered entries."""
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        settings = get_journal_settings(jid)
        next_hidden = [k for k in settings["hidden_builtin_fields"] if k != "setup"]
        raw_settings = _db.get("settings:" + jid, {})
        if not isinstance(raw_settings, dict):
            raw_settings = {}
        raw_settings["hidden_builtin_fields"] = next_hidden
        raw_settings["builtin_fields_version"] = BUILTIN_FIELDS_VERSION
        _db.put("settings:" + jid, raw_settings)
        updated_settings = get_journal_settings(jid)

        now_ms = int(time.time() * 1000)
        all_entries = _db.trades(jid)
        changed = _assign_missing_setups(all_entries)
        for rec in changed:
            rec["updated_at"] = now_ms
            _db.save_trade(jid, rec)
        if changed:
            _touch_journal_updated(jid, now_ms)

        report = _dashboard_snapshot(jid)
        unchanged = not changed and report["revision"] == known_revision
        entries = [] if unchanged else sorted(
            all_entries, key=lambda e: (e["traded_at"], e["updated_at"]), reverse=True
        )
        return {
            **report,
            "settings": updated_settings,
            "entries": entries,
            "unchanged": unchanged,
            "updated": len(changed),
        }


def recalculate_journal_pips(journal_id: str, sizes: dict[str, float | None], *,
                             overrides: dict[str, float] | None = None,
                             visible: bool | None = None, preview: bool = False) -> dict[str, Any]:
    """Apply exact broker-symbol sizes to current prices under the journal lock."""
    for key, size in [*sizes.items(), *(overrides or {}).items()]:
        if not isinstance(key, str) or not key.strip() or len(key) > 64 or (
            size is not None and (
                isinstance(size, bool) or not isinstance(size, (int, float))
                or not math.isfinite(size) or not 1e-10 <= size <= 1e10
            )
        ):
            raise ValueError("Invalid pip rule")
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        settings = get_journal_settings(jid)
        binding = settings.get("mt5_binding")
        items = _db.trades(jid)
        changes = []
        for row in items:
            symbol = row.get("symbol", "")
            if symbol not in sizes or row.get("pip_manual"):
                continue
            if row.get("source") != "mt5" and "pip_manual" not in row and row.get("pips") is not None:
                continue
            if binding and row.get("account_key") and row["account_key"] != binding["account_key"]:
                continue
            eid = _sanitize_note_id(row.get("id"))
            if not eid:
                continue
            size = sizes[symbol]
            entry, exit_price = row.get("entry_price"), row.get("exit_price")
            pips = None
            if size and entry is not None and exit_price is not None and row.get("side") in ("BUY", "SELL"):
                move = Decimal(str(exit_price)) - Decimal(str(entry))
                if row["side"] == "SELL":
                    move = -move
                pips = float((move / Decimal(str(size))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
            if row.get("pips") != pips:
                row["pips"] = pips
                changes.append(row)
        if overrides is not None:
            settings["pip_overrides"] = overrides
        if visible is not None:
            hidden = [k for k in settings["hidden_builtin_fields"] if k != "pips"]
            settings["hidden_builtin_fields"] = hidden if visible else [*hidden, "pips"]
        if not preview:
            if overrides is not None or visible is not None:
                # Keep the original account and field metadata byte-for-value, including legacy keys.
                raw = _db.get("settings:" + jid, {})
                if overrides is not None:
                    raw["pip_overrides"] = overrides
                if visible is not None:
                    raw["hidden_builtin_fields"] = settings["hidden_builtin_fields"]
                _db.put("settings:" + jid, raw)
            for body in changes:
                _db.save_trade(jid, body)
            if changes:
                _touch_journal_updated(jid)
        return {"updated": len(changes), "settings": settings}


def _has_user_journal_annotations(entry: dict[str, Any]) -> bool:
    if str(entry.get("emotion") or "").strip():
        return True
    if int(entry.get("rating") or 0) > 0:
        return True
    if int(entry.get("todos_total") or 0) > 0:
        return True
    if entry.get("custom_fields"):
        return True
    if any(tag != "MT5" for tag in entry.get("tags", [])):
        return True
    if entry.get("sl_edited") or entry.get("tp_edited") or entry.get("rr_edited") or entry.get("status_edited"):
        return True
    html = str(entry.get("content_html") or "").strip()
    if html and not re.fullmatch(r"<p><strong>Synced from MT5</strong> \([^<>]*\)</p>", html):
        return True
    return False


def bulk_sync_mt5_journal_entries(
    account_key: str,
    trades: list[dict[str, Any]],
    *,
    terminal_path: str = "",
    prune_stale_open: bool = False,
    cashflows=None, merge_cashflows: bool = False, equity=None, known_revision=None,
    journal_id: str | None = None,
) -> dict[str, Any]:
    """Atomically upsert MT5 trades for an account while preserving user notes, ratings, and tags."""
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        clean_acct = str(account_key or "").strip()[:160]
        _require_journal_terminal(get_journal_settings(jid), terminal_path, clean_acct)
        if any(tr.get("account_key") and tr["account_key"] != clean_acct for tr in trades):
            raise ValueError("Trade account differs from the journal account.")

        now_ms = int(time.time() * 1000)

        _save_account_history(jid, clean_acct, cashflows, [equity] if equity else [],
                              merge_cashflows=merge_cashflows)
        # Load full bodies indexed by id and source_trade_id for this account.
        by_id: dict[str, dict[str, Any]] = {}
        by_source_id: dict[str, dict[str, Any]] = {}
        open_by_pos_id: dict[int, dict[str, Any]] = {}

        for full in _db.trades(jid):
            eid = full["id"]
            by_id[eid] = full
            if full.get("source") == "mt5" and full.get("account_key") == clean_acct and full.get("source_trade_id"):
                sid = full["source_trade_id"]
                by_source_id[sid] = full
                if full.get("status") == "open" and sid.startswith("mt5:pos-"):
                    pid = full.get("position_id")
                    if pid is None:
                        try:
                            pid = int(sid.split("mt5:pos-", 1)[1])
                        except (ValueError, IndexError):
                            pid = None
                    if pid is not None:
                        open_by_pos_id[pid] = full

        incoming_open_ids = {
            str(tr.get("source_trade_id") or "").strip()
            for tr in trades
            if isinstance(tr, dict) and str(tr.get("status") or "").lower() == "open"
        }

        created_count = 0
        updated_count = 0
        transitioned_open_ids: set[str] = set()
        setup_enabled = "setup" not in get_journal_settings(jid)["hidden_builtin_fields"]

        ordered_incoming = sorted(
            (tr for tr in trades if isinstance(tr, dict)),
            key=_setup_sort_key,
        )
        for raw_tr in ordered_incoming:
            src_id = str(raw_tr.get("source_trade_id") or "").strip()[:64]
            if not src_id:
                continue

            existing = by_source_id.get(src_id)
            if existing is None and src_id.startswith("mt5:deal-"):
                pid = _opt_int(raw_tr.get("position_id"))
                if pid is not None and f"mt5:pos-{pid}" not in incoming_open_ids:
                    candidate_open = open_by_pos_id.get(pid)
                    if candidate_open is not None and candidate_open["id"] not in transitioned_open_ids:
                        existing = candidate_open
                        transitioned_open_ids.add(candidate_open["id"])
                        open_by_pos_id.pop(pid, None)

            if existing is not None:
                # Merge authoritative broker execution metrics while preserving user notes/tags/ratings.
                old_snapshot = dict(existing)
                merged = dict(existing)
                merged["source"] = "mt5"
                merged["source_trade_id"] = src_id
                merged["account_key"] = clean_acct
                for fld in (
                    "symbol",
                    "side",
                    "lots",
                    "entry_price",
                    "exit_price",
                    "pnl",
                    "gross_profit",
                    "commission",
                    "swap",
                    "fee",
                    "open_time",
                    "close_time",
                    "traded_at",
                    "digits",
                    "account_currency",
                    "reason",
                    "position_id",
                ):
                    if fld in raw_tr:
                        merged[fld] = raw_tr[fld]

                was_open = existing.get("status") == "open"
                incoming_status = _normalize_journal_outcome(raw_tr.get("status"))
                status_user_locked = bool(existing.get("status_edited"))
                if "status" in raw_tr:
                    if was_open or incoming_status == "open":
                        merged["status"] = raw_tr["status"]
                        if was_open and incoming_status != "open":
                            merged["status_edited"] = False
                    elif not status_user_locked:
                        merged["status"] = raw_tr["status"]

                if not merged.get("pip_manual"):
                    merged["pips"] = raw_tr.get("pips")
                if raw_tr.get("pip_rule"):
                    merged["pip_rule"] = raw_tr["pip_rule"]

                # Fill optional fields unless user explicitly edited them; mirror open-position clearings too.
                is_now_open = str(merged.get("status") or "").lower() == "open"
                sl_user_locked = bool(merged.get("sl_edited"))
                tp_user_locked = bool(merged.get("tp_edited"))
                rr_user_locked = bool(merged.get("rr_edited"))

                if not sl_user_locked:
                    if raw_tr.get("sl_price") is not None:
                        merged["sl_price"] = raw_tr.get("sl_price")
                    elif was_open and is_now_open:
                        merged["sl_price"] = None
                if not tp_user_locked:
                    if raw_tr.get("tp_price") is not None:
                        merged["tp_price"] = raw_tr.get("tp_price")
                    elif was_open and is_now_open:
                        merged["tp_price"] = None

                sl_or_tp_changed = (
                    _opt_float(merged.get("sl_price")) != _opt_float(old_snapshot.get("sl_price"))
                    or _opt_float(merged.get("tp_price")) != _opt_float(old_snapshot.get("tp_price"))
                )
                if not rr_user_locked:
                    if raw_tr.get("rr") is not None and (merged.get("rr") is None or was_open or sl_or_tp_changed) and not sl_user_locked:
                        merged["rr"] = raw_tr.get("rr")
                    elif merged.get("rr") is None or sl_or_tp_changed or was_open:
                        recomputed_rr = _compute_journal_rr(
                            merged.get("side"),
                            merged.get("entry_price"),
                            merged.get("sl_price"),
                            merged.get("exit_price"),
                            merged.get("tp_price"),
                        )
                        if recomputed_rr is not None or (was_open and is_now_open):
                            merged["rr"] = recomputed_rr
                elif was_open and sl_user_locked and merged.get("exit_price") is not None and merged.get("status") != "open":
                    # Trade just closed after user entered custom SL while open: compute realized R:R from their custom SL & close price.
                    recomputed_rr = _compute_journal_rr(
                        merged.get("side"),
                        merged.get("entry_price"),
                        merged.get("sl_price"),
                        merged.get("exit_price"),
                        merged.get("tp_price"),
                    )
                    if recomputed_rr is not None:
                        merged["rr"] = recomputed_rr
                if not str(merged.get("session") or "").strip() and raw_tr.get("session"):
                    merged["session"] = raw_tr.get("session")
                if not str(merged.get("title") or "").strip() and raw_tr.get("title"):
                    merged["title"] = raw_tr.get("title")
                if not merged.get("tags") and raw_tr.get("tags"):
                    merged["tags"] = raw_tr.get("tags")

                normalized = _normalize_journal_record(
                    {**merged, "created_at": existing["created_at"], "updated_at": existing["updated_at"]},
                    existing["id"],
                )
                comparable_old = {k: v for k, v in old_snapshot.items() if k != "updated_at"}
                comparable_new = {k: v for k, v in normalized.items() if k != "updated_at"}
                if comparable_old != comparable_new:
                    normalized["updated_at"] = now_ms
                    _db.save_trade(jid, normalized)
                    by_id[normalized["id"]] = normalized
                    by_source_id[src_id] = normalized
                    updated_count += 1
            else:
                new_id = uuid.uuid4().hex[:12]
                new_raw = {
                    **raw_tr,
                    "account_key": clean_acct,
                    "source": "mt5",
                    "source_trade_id": src_id,
                    "created_at": now_ms,
                    "updated_at": now_ms,
                }
                if setup_enabled and _sanitize_journal_setup(new_raw.get("setup")) is None:
                    existing_ordered = sorted(by_id.values(), key=_setup_sort_key)
                    occupied = {
                        n for e in existing_ordered
                        if (n := _sanitize_journal_setup(e.get("setup"))) is not None
                    }
                    prev_setup = None
                    for e in existing_ordered:
                        n = _sanitize_journal_setup(e.get("setup"))
                        if n is not None:
                            prev_setup = n
                    candidate = 0 if prev_setup is None else prev_setup + 1
                    while candidate in occupied:
                        candidate += 1
                    new_raw["setup"] = candidate
                normalized = _normalize_journal_record(new_raw, new_id)
                _db.save_trade(jid, normalized)
                by_id[new_id] = normalized
                by_source_id[src_id] = normalized
                created_count += 1

        pruned = False
        if prune_stale_open:
            for eid, entry in list(by_id.items()):
                if (
                    entry.get("account_key") == clean_acct
                    and entry.get("status") == "open"
                    and str(entry.get("source_trade_id") or "").startswith("mt5:pos-")
                    and entry.get("source_trade_id") not in incoming_open_ids
                    and not _has_user_journal_annotations(entry)
                ):
                    pruned = True
                    by_id.pop(eid, None)
                    _db.run("DELETE FROM trades WHERE journal=? AND id=?", (jid, eid))

        if created_count or updated_count or pruned:
            _touch_journal_updated(jid, now_ms)

        report = _dashboard_snapshot(jid)
        unchanged = report["revision"] == known_revision
        entries = [] if unchanged else sorted(
            by_id.values(), key=lambda e: (e["traded_at"], e["updated_at"]), reverse=True)
        return {**report, "entries": entries, "unchanged": unchanged,
                "created": created_count, "updated": updated_count}


@lru_cache(maxsize=16)
def _dashboard_totals(jid, revision, account, start, end):
    # Revisions change on every trade mutation. Only compact totals are cached.
    cursor = _db.run(DASHBOARD_SQL, dict(journal=jid, account=account, start=start, end=end))
    return dict(zip((column[0] for column in cursor.description), cursor.fetchone()))


def _dashboard_snapshot(jid):
    settings = _db.get("settings:" + jid, {})
    account = (settings.get("mt5_binding") or {}).get("account_key") or settings.get("last_account_key") or ""
    cfg = settings.get("accounts", {}).get(account, {}) if account else {}
    start = cfg.get("start_date_ms")
    end = cfg.get("end_date_ms") if start is not None and cfg.get("end_mode") == "custom" else None
    # Include all ties at the start instant. The client handles any finer
    # per-ticket boundary if its selected row count differs.
    if start is not None and cfg.get("start_entry_id") and cfg.get("start_entry_time_ms") is not None:
        start = max(start, cfg["start_entry_time_ms"])
    revision = _db.get("revision:" + jid, "initial")
    totals = _dashboard_totals(jid, revision, account, start, end)
    return {"revision": revision, "summary": {**totals, "account": account, "start": start, "end": end}}


def _cashflow_dedupe_key(op):
    ticket = _opt_int(op.get("deal_ticket"))
    if ticket:
        return ("ticket", ticket)
    return (
        "fallback",
        _opt_int(op.get("time_ms")) or 0,
        str(op.get("op_type") or ""),
        _opt_float(op.get("amount")) or 0.0,
        str(op.get("comment") or ""),
    )


def _save_account_history(jid, account, cashflows=None, points=(), *, merge_cashflows=False):
    if cashflows is not None:
        if any(_opt_float(op.get("amount")) is None or _opt_int(op.get("time_ms")) is None
               for op in cashflows):
            raise ValueError("Invalid cash flow")
        if merge_cashflows:
            existing_ops = [json.loads(row[0]) for row in _db.run(
                "SELECT payload FROM cashflows WHERE journal=? AND account=? ORDER BY ordinal", (jid, account))]
            merged_by_key = {}
            for op in existing_ops:
                merged_by_key[_cashflow_dedupe_key(op)] = op
            for op in cashflows:
                merged_by_key[_cashflow_dedupe_key(op)] = op
            effective_cashflows = sorted(
                merged_by_key.values(),
                key=lambda op: (_opt_int(op.get("time_ms")) or 0, _opt_int(op.get("deal_ticket")) or 0),
            )
        else:
            effective_cashflows = cashflows
        signature = hashlib.sha256(encode([account, effective_cashflows]).encode()).hexdigest()
        if signature != _db.get("flows:" + jid):
            _db.run("DELETE FROM cashflows WHERE journal=? AND account=?", (jid, account))
            _db.local.connection.executemany("INSERT INTO cashflows VALUES(?,?,?,?)",
                ((jid, account, i, encode(op)) for i, op in enumerate(effective_cashflows)))
            _db.put("flows:" + jid, signature)
    for point in points:
        ts, val = _opt_int(point.get("time")), _opt_float(point.get("val"))
        if ts is None or val is None:
            raise ValueError("Invalid equity reading")
        _db.run("""INSERT INTO equity VALUES(?,?,?,?,?) ON CONFLICT(journal,account,minute)
                   DO UPDATE SET time=excluded.time,val=excluded.val WHERE excluded.time>=time""",
                (jid, account, ts // 60000, ts, val))
    if points:
        _db.run("""DELETE FROM equity WHERE rowid IN
                   (SELECT rowid FROM equity WHERE journal=? AND account=? ORDER BY minute DESC LIMIT -1 OFFSET 10000)""",
                (jid, account))


def save_review(journal_id, review):
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        _db.put("review:" + jid, review)


def journal_data(journal_id, known_revision=None, **filters):
    with _lock, _db.transaction():
        jid = _resolve_journal_id(journal_id)
        if any(filters.get(k) is not None for k in ("start", "end", "symbol")):
            return {"entries": _db.trades(jid, **filters)}
        if filters.get("offset"):
            return {"entries": _db.trades(jid, **filters), "revision": _db.get("revision:" + jid, "initial")}
        result = _dashboard_snapshot(jid)
        result["unchanged"] = known_revision == result["revision"]
        result["entries"] = [] if result["unchanged"] else _db.trades(jid, **filters)
        if filters.get("limit"):
            result["total"] = _journal_entry_count(jid)
        result["review"] = _db.get("review:" + jid)
        settings = _db.get("settings:" + jid, {})
        account = (settings.get("mt5_binding") or {}).get("account_key") or settings.get("last_account_key") or ""
        if account:
            points = [dict(time=ts, val=val, kind="MT5") for ts, val in _db.run(
                "SELECT time,val FROM equity WHERE journal=? AND account=? ORDER BY minute", (jid, account))]
            if points:
                result["equity"] = {"account": account, "points": points}
            ops = [json.loads(row[0]) for row in _db.run(
                "SELECT payload FROM cashflows WHERE journal=? AND account=? ORDER BY ordinal", (jid, account))]
            if ops or _db.get("flows:" + jid):
                result["cashflows"] = {account: ops}
        return result
