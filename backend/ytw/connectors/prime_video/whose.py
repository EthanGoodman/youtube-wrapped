"""Whose viewing is it? Amazon's export covers the whole account, so after the import the person picks which
devices are theirs, then unticks shows and movies on those devices that weren't them. Their choices live in
account-choices.json next to the export, and the import applies them.

Devices are named from the export's own fields (a friendly name like "Fire TV" plus the model code) and shown
with their top titles, which is how people actually recognize their own TV or phone.
"""
from __future__ import annotations

import csv
import io
import json
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from pydantic import BaseModel, Field

from ...imports import Source


class Choices(BaseModel):
    devices: list[str] = Field(max_length=200)
    skip: list[str] = Field(default_factory=list, max_length=5000)

CHOICES = "account-choices.json"
UNKNOWN = "Unknown device"
_BLANK = {"", "not available", "unknown", "n/a"}


def _val(r: dict, col: str) -> str:
    v = (r.get(col) or "").strip()
    return "" if v.lower() in _BLANK else v


def device_label(r: dict) -> str:
    """One device's stable name in the export: Amazon's model name, else maker + model, else the browser or system."""
    amz = _val(r, "Amazon Device Model Name")
    if amz:
        return f"Amazon {amz}"
    made = " ".join(x for x in (_val(r, "Device Manufacturer Name"), _val(r, "Device Model")) if x)
    return made or _val(r, "Browser") or _val(r, "Operating System Name") or UNKNOWN


def friendly(label: str, os_name: str = "") -> str:
    """'Amazon AFTSSS' -> 'Fire TV', 'Apple IPHONE14,7' -> 'iPhone', 'Samsung UTU700D' -> 'Samsung TV'."""
    low, osl = label.lower(), os_name.lower()
    if low.startswith("amazon aft") or low.startswith("amazon"):
        return "Fire TV" if "aft" in low else "Amazon device"
    if "iphone" in low:
        return "iPhone"
    if "ipad" in low:
        return "iPad"
    if "appletv" in low or "apple tv" in low:
        return "Apple TV"
    if low.startswith("apple"):
        return "Apple device"
    if low.startswith("roku"):
        return "Roku"
    if low.startswith("samsung"):
        return "Samsung TV" if "tizen" in osl or "tv" in low or not osl.startswith("android") else "Samsung phone or tablet"
    if low.startswith("lg"):
        return "LG TV"
    if low.startswith(("vizio", "hisense", "tcl", "sony", "mediatek", "mstar")):
        return "Smart TV"
    if low.startswith(("chrome", "firefox", "safari", "edge")):
        return f"Web browser ({label.split()[0]})"
    if low.startswith("google") or "chromecast" in low:
        return "Google TV / Chromecast"
    if low.startswith("android") or osl.startswith("android"):
        return "Android device"
    return label if label != UNKNOWN else "Unknown device"


def title_key(kind: str, show: str | None, title: str) -> str:
    """What a show-or-movie tick is about: the show for an episode, the movie's own title."""
    return f"show:{(show or title).strip().lower()}" if kind == "episode" else f"movie:{title.strip().lower()}"


def read_choices(folder: Path) -> dict | None:
    p = folder / CHOICES
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(d, dict) or not isinstance(d.get("devices"), list) or not isinstance(d.get("skip"), list):
        return None
    return {"devices": [str(x) for x in d["devices"]], "skip": [str(x) for x in d["skip"]]}


def save_choices(folder: Path, devices: list[str], skip: list[str]) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / CHOICES).write_text(json.dumps({"devices": devices, "skip": skip}, indent=1), encoding="utf-8")


def summarize(export: Path, member: str, counted: frozenset[str], split, clean) -> dict:
    """Devices (with hours, years and top titles) and titles (with hours per device), for the checklist."""
    with Source(export) as src:
        text = src.read_text(member)
    dev = defaultdict(lambda: {"secs": 0.0, "plays": 0, "years": set(), "titles": defaultdict(float), "os": ""})
    titles: dict[str, dict] = {}
    rows = [r for r in csv.DictReader(io.StringIO(text)) if r.get("Material Type Description") in counted]
    from .ingest import shows_in
    shows = shows_in(r.get("Title") or "" for r in rows)
    for r in rows:
        try:
            secs = float(r.get("Seconds Viewed") or 0)
            start = datetime.fromisoformat((r.get("Playback Start Datetime (UTC)") or "").replace("Z", "+00:00"))
        except ValueError:
            continue
        if secs <= 0 or start.year < 2000:
            continue
        label = device_label(r)
        kind, show, _season, _episode = split(r.get("Title") or "", shows)
        name = show if kind == "episode" else clean(r.get("Title") or "")
        key = title_key(kind, show, name)
        d = dev[label]
        d["secs"] += secs
        d["plays"] += 1
        d["years"].add(start.astimezone(timezone.utc).year if start.tzinfo else start.year)
        d["titles"][name] += secs
        d["os"] = d["os"] or _val(r, "Operating System Name")
        t = titles.setdefault(key, {"key": key, "name": name, "kind": "show" if kind == "episode" else "movie", "by_device": defaultdict(float)})
        t["by_device"][label] += secs
    devices = [{
        "key": label, "name": friendly(label, d["os"]), "code": label, "hours": round(d["secs"] / 3600, 1), "plays": d["plays"],
        "years": [min(d["years"]), max(d["years"])] if d["years"] else None,
        "top": [n for n, _ in sorted(d["titles"].items(), key=lambda x: -x[1])[:3]],
    } for label, d in dev.items()]
    devices.sort(key=lambda x: -x["hours"])
    out_titles = [{**t, "by_device": {k: round(v / 3600, 2) for k, v in t["by_device"].items()}} for t in titles.values()]
    out_titles.sort(key=lambda t: -sum(t["by_device"].values()))
    return {"devices": devices, "titles": out_titles}


def add_routes(app, folder_of) -> None:
    """GET/PUT /api/sources/prime_video/whose: the checklist's devices and titles, and the person's choices."""
    from fastapi import HTTPException

    from . import ingest as pv

    def export_of(folder: Path):
        exports, histories, _ = pv.find_files(folder)
        if histories:
            return None, True                       # your copy with profile histories: no checklist needed
        if not exports:
            raise HTTPException(404, "Add your Prime Video export first.")
        return exports[-1], False

    @app.get("/api/sources/prime_video/whose")
    def get_whose():
        folder = folder_of()
        export, profiles = export_of(folder)
        if profiles:
            return {"mode": "profiles"}
        s = summarize(export[0], export[1], pv.COUNTED, pv.split_export_title, pv.clean_title)
        return {"mode": "account", **s, "choices": read_choices(folder)}

    @app.put("/api/sources/prime_video/whose")
    def put_whose(body: Choices):
        folder = folder_of()
        export, profiles = export_of(folder)
        if profiles:
            raise HTTPException(409, "This shelf already knows which profile is yours.")
        s = summarize(export[0], export[1], pv.COUNTED, pv.split_export_title, pv.clean_title)
        known_d, known_t = {d["key"] for d in s["devices"]}, {t["key"] for t in s["titles"]}
        devices = [d for d in dict.fromkeys(body.devices) if d in known_d]
        if not devices:
            raise HTTPException(422, "Pick at least one device.")
        save_choices(folder, devices, [t for t in dict.fromkeys(body.skip) if t in known_t])
        return {"choices": read_choices(folder)}
