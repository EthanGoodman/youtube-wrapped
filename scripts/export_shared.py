"""Copy what the TypeScript side needs from the Python app into shared/src/generated/.

    python scripts/export_shared.py

    platforms.json              every platform's descriptor, as /api/platforms describes it (social apps left out,
                                as on the public site)
    personalities-<id>.json     the Wrapped personalities (personalities*.toml), for each platform the browser computes

Rerun after changing a platform's manifest or a personalities file; backend/tests/test_shared_export.py fails
until you do.
"""
from __future__ import annotations

import json
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "shared" / "src" / "generated"
sys.path.insert(0, str(ROOT / "backend"))

from ytw import platforms  # noqa: E402
from ytw.wrapped import GAMES_METRICS, METRICS, MUSIC_METRICS, NETFLIX_METRICS, load_personalities, personalities_file  # noqa: E402

# platforms whose stats the browser computes (the rest still run on the Python app)
IN_BROWSER = {"youtube": METRICS, "netflix": NETFLIX_METRICS, "prime_video": NETFLIX_METRICS, "spotify": MUSIC_METRICS,
              "steam": GAMES_METRICS, "epic": GAMES_METRICS, "playstation": GAMES_METRICS}


def files() -> dict[str, str]:
    """File name -> exact contents."""
    descriptors = [p.to_dict() for p in platforms.PLATFORMS.values() if p.family != "social"]
    out = {"platforms.json": descriptors}
    for pid, metrics in IN_BROWSER.items():
        path = personalities_file(ROOT, pid)
        load_personalities(path, metrics)  # same checks as the server
        with open(path, "rb") as f:
            out[f"personalities-{pid}.json"] = tomllib.load(f)
    return {name: json.dumps(data, ensure_ascii=False, indent=1) + "\n" for name, data in out.items()}


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, text in files().items():
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote shared/src/generated/{name}")


if __name__ == "__main__":
    main()
