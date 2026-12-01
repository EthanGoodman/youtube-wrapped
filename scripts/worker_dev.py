"""Run the Cloudflare Worker locally with the site keys from your keychain.

    python scripts/worker_dev.py

Same as `npm run dev` in worker/, plus YOUTUBE_API_KEY (for title lookups) handed to Wrangler for this run
only: it's read from the keychain into this process's environment, never written to a file or printed.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from ytw import secrets  # noqa: E402

KEYS = ("YOUTUBE_API_KEY",)


def main() -> int:
    env = dict(os.environ)
    for name in KEYS:
        value = secrets.get(name)
        if value:
            env[name] = value
        else:
            print(f"{name} isn't saved (python backend/cli.py secrets set {name}): titles won't be looked up.")
    npm = "npm.cmd" if os.name == "nt" else "npm"
    return subprocess.call([npm, "run", "dev"], cwd=ROOT / "worker", env=env)


if __name__ == "__main__":
    sys.exit(main())
