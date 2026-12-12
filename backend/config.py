from __future__ import annotations

import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
RUNTIME_DIR = ROOT_DIR / "data"
PROFILE_ROOT = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "RawCharting"
DATA_DIR = Path(os.environ.get("RAWCHARTING_DATA_DIR") or PROFILE_ROOT / "profile").expanduser().resolve()
CONFIG_PATH = DATA_DIR / "config.json"
VERSION_PATH = ROOT_DIR / "version.json"
DRAWINGS_DIR = DATA_DIR / "drawings"
INDICATORS_DIR = DATA_DIR / "indicators"
INDICATORS_INDEX_FILE = INDICATORS_DIR / "index.json"
SKILLS_DIR = DATA_DIR / "skills"
SKILLS_INDEX_FILE = SKILLS_DIR / "index.json"
NOTES_DIR = DATA_DIR / "notes"
NOTES_INDEX_FILE = NOTES_DIR / "index.json"
NOTES_SNAPSHOTS_DIR = NOTES_DIR / "snapshots"
NOTES_CHART_CARDS_DIR = NOTES_DIR / "chart_cards"
JOURNAL_DIR = DATA_DIR / "journal"
JOURNAL_INDEX_FILE = JOURNAL_DIR / "index.json"
JOURNAL_SETTINGS_FILE = JOURNAL_DIR / "settings.json"
JOURNAL_SNAPSHOTS_DIR = JOURNAL_DIR / "snapshots"
JOURNAL_BOOKS_DIR = JOURNAL_DIR / "books"
JOURNAL_BOOKS_REGISTRY_FILE = JOURNAL_DIR / "journals.json"
MT5_SLTP_CACHE_FILE = DATA_DIR / "mt5_sltp_cache.json"
UPDATES_DIR = RUNTIME_DIR / "updates"
PREFERENCES_FILE = DATA_DIR / "preferences.json"
WATCHLIST_FILE = DATA_DIR / "watchlist.json"
AI_SETTINGS_FILE = DATA_DIR / "ai_settings.json"
NEWS_SETTINGS_FILE = DATA_DIR / "news_settings.json"
TERMINAL_SETTINGS_FILE = DATA_DIR / "terminal_settings.json"

DEFAULT_CONFIG: dict[str, Any] = {
    "mt5_terminal_path": "",
    "backend_host": "127.0.0.1",
    "backend_port": 8765,
    "frontend_port": 5173,
    "github_repo": "",
    "check_updates_on_launch": True,
}


def initialize_profile() -> None:
    """Publish a complete first-run copy. Never merge old data into an existing profile."""
    if DATA_DIR.is_dir():
        return
    DATA_DIR.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=".profile-", dir=DATA_DIR.parent))
    try:
        if RUNTIME_DIR.is_dir():
            for src in RUNTIME_DIR.iterdir():
                if src.name in {"updates", ".running_pids.json"} or src.name.endswith(".tmp"):
                    continue
                if src.is_dir():
                    if stage.is_relative_to(src.resolve()):
                        raise ValueError("Choose a profile outside the legacy data folder")
                    shutil.copytree(src, stage / src.name)
                elif src.is_file():
                    shutil.copy2(src, stage / src.name)
        config = ROOT_DIR / "config.json"
        if not config.exists():
            config = ROOT_DIR / "config.example.json"
        if config.is_file():
            shutil.copy2(config, stage / "config.json")
        try:
            stage.rename(DATA_DIR)
        except OSError:
            if not DATA_DIR.is_dir():
                raise
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def load_config(*, initialize: bool = True) -> dict[str, Any]:
    if initialize:
        initialize_profile()
    path = CONFIG_PATH if DATA_DIR.is_dir() else ROOT_DIR / "config.json"
    cfg = dict(DEFAULT_CONFIG)
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                cfg.update(raw)
        except Exception:
            pass
    return cfg


def load_version_info() -> dict[str, Any]:
    info: dict[str, Any] = {
        "version": "1.0.0",
        "github_repo": "",
        "channel": "releases",
    }
    if VERSION_PATH.exists():
        try:
            raw = json.loads(VERSION_PATH.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                info.update(raw)
        except Exception:
            pass
    return info


def ensure_data_dirs() -> None:
    initialize_profile()
    DRAWINGS_DIR.mkdir(parents=True, exist_ok=True)
    INDICATORS_DIR.mkdir(parents=True, exist_ok=True)
    SKILLS_DIR.mkdir(parents=True, exist_ok=True)
    NOTES_DIR.mkdir(parents=True, exist_ok=True)
    NOTES_SNAPSHOTS_DIR.mkdir(parents=True, exist_ok=True)
    NOTES_CHART_CARDS_DIR.mkdir(parents=True, exist_ok=True)
    JOURNAL_DIR.mkdir(parents=True, exist_ok=True)
    JOURNAL_SNAPSHOTS_DIR.mkdir(parents=True, exist_ok=True)
    JOURNAL_BOOKS_DIR.mkdir(parents=True, exist_ok=True)
    UPDATES_DIR.mkdir(parents=True, exist_ok=True)
