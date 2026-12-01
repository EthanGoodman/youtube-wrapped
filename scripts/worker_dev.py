"""Build the site and run the Cloudflare Worker locally with the site keys from your keychain.

    python scripts/worker_dev.py

Builds the cloud version of the site first (Wrangler reads the list of site files when it starts, so a site
built while it runs would load blank until a restart), then the same as `npm run dev` in worker/, plus the
site's secrets handed to Wrangler for this run only: read from the
keychain into this process's environment, never written to a file or printed.
    ACCOUNTS_KEY          encrypts 2FA secrets (the same key the Python app made on first use)
    GOOGLE_CLIENT_ID/...  "Continue with Google"
    LASTFM_API_KEY        music genres (Spotify)
    STEAM_API_KEY         linked Steam libraries
    TMDB_TOKEN            show and movie lookups (Netflix, Prime Video)
    YOUTUBE_API_KEY       title lookups
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from ytw import secrets  # noqa: E402

KEYS = ("ACCOUNTS_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "LASTFM_API_KEY", "STEAM_API_KEY", "TMDB_TOKEN", "YOUTUBE_API_KEY")


def main() -> int:
    env = dict(os.environ)
    for name in KEYS:
        value = secrets.get(name)
        if value:
            env[name] = value
        else:
            print(f"{name} isn't saved in the keychain (python backend/cli.py secrets set {name}).")
    npm = "npm.cmd" if os.name == "nt" else "npm"
    print("Building the site (npm run build:cloud)...")
    built = subprocess.run([npm, "run", "build:cloud"], cwd=ROOT / "frontend", capture_output=True, text=True)
    if built.returncode != 0:
        print(built.stdout[-4000:] + built.stderr[-4000:])
        print("The site didn't build; fix the errors above and run this again.")
        return built.returncode
    return subprocess.call([npm, "run", "dev"], cwd=ROOT / "worker", env=env)


if __name__ == "__main__":
    sys.exit(main())
