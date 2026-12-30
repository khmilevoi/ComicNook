"""Локальная конфигурация подготовки библиотеки. Читается только при запуске команды."""
import json
import os
from pathlib import Path, PureWindowsPath
import re


def directory(stage):
    root = Path(os.environ.get("PANEL_LIBRARY_PROFILE", stage / "library-profile")).absolute()
    if not root.is_dir() or root.resolve() != root:
        raise ValueError(f"Недоступен каталог профиля: {root}")
    return root


def read(stage, name="profile.json"):
    path = directory(stage) / name
    if not path.is_file() or path.resolve() != path:
        raise ValueError(f"Недоступен файл профиля: {path}")

    def unique(pairs):
        data = dict(pairs)
        if len(data) != len(pairs):
            raise ValueError(f"Повторный ключ в {path}")
        return data

    data = json.loads(path.read_bytes(), object_pairs_hook=unique)
    if not isinstance(data, dict):
        raise ValueError(f"Нужен объект JSON: {path}")
    return data


def books(stage, section):
    rows = read(stage, "imports.json").get(section)
    if not isinstance(rows, list) or not rows:
        raise ValueError(f"Нет записей импорта: {section}")
    seen = set()
    for row in rows:
        key, name, pages = row["id"], row["file"], row["pages"]
        if not (re.fullmatch("[a-z0-9][a-z0-9-]{0,80}", key) and key not in seen
                and isinstance(row["title"], str) and row["title"].strip()
                and name and PureWindowsPath(name).name == name and name not in (".", "..")
                and ":" not in name and "**" not in name
                and type(pages) is int and 1 <= pages <= 10000):
            raise ValueError(f"Неверная запись импорта: {key}")
        seen.add(key)
    return rows
