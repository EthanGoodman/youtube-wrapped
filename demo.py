"""A demo of My Media Shelf with made-up people, for seeing the social side and the empty states.

    python demo.py               # your real shelf (read-only) + 50 made-up people
    python demo.py --empty-me    # the same 50 people, but your own shelf is empty
    python demo.py --empty-all   # nobody has any data, not even you: every page's empty state
    python demo.py --port 8020 --seed 7 --no-browser

Everything lives in a throwaway folder that's deleted when you stop it: a fresh accounts database, made-up
people, their pictures. Your real accounts database and keychain are never opened. With your real shelf,
app data is read-only: importing, syncing and deleting apps are switched off, so nothing in data/ changes.

Log in as  you  /  demo password for testing  (every made-up person has the same password, so you can
log in as them too, e.g. to accept a request you sent).
"""
from __future__ import annotations

import argparse
import atexit
import copy
import io
import math
import os
import random
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PASSWORD = "demo password for testing"
VIEWER = "you"

FIRST = ["Maya", "Jordan", "Sam", "Priya", "Leo", "Kai", "Nina", "Theo", "Bea", "Marcus", "Amara", "Rosa", "Alex",
         "Dee", "Omar", "Hana", "Felix", "Ivy", "Mateo", "Zoe", "Ravi", "Lena", "Noah", "Yuki", "Grace", "Eli", "Sofia",
         "Malik", "Tess", "Jonah", "Aria", "Diego", "Mei", "Owen", "Lila", "Cole", "Nadia", "Ezra", "June", "Arlo",
         "Sana", "Milo", "Iris", "Kofi", "Wren", "Luca", "Pia", "Reid", "Ines", "Tobi"]
LAST = ["Chen", "Reyes", "Okafor", "Shah", "Martin", "Novak", "Park", "Silva", "Kim", "Brooks", "Haddad", "Larsen",
        "Moreau", "Tanaka", "Ward", "Costa", "Ibrahim", "Bauer", "Quinn", "Nakamura", "Ortiz", "Hale", "Varga", "Lund"]
BIOS = ["Rocket League at 2am, Radiohead on the walk home.", "Anime first, everything else second.", "Mostly speedruns.",
        "Always one more episode.", "Vinyl at home, Spotify everywhere else.", "Here for the leaderboards.",
        "Comfort shows on repeat.", "If it has a soundtrack, I'm in.", "Documentaries and long video essays.",
        "Collecting achievements like stamps.", "Will watch anything with subtitles.", "Podcasts in the morning, games at night.",
        None, None, None]

# Titles people might have (shared between people, so matches happen)
POOL = {
    "game": ["Rocket League", "Minecraft", "Elden Ring", "Hades", "Stardew Valley", "Apex Legends", "Fortnite", "Celeste",
             "Hollow Knight", "Outer Wilds", "Baldur's Gate 3", "The Witcher 3", "Portal 2", "Overwatch 2", "Valorant",
             "Counter-Strike 2", "Terraria", "Dead Cells", "Disco Elysium", "Hades II", "Cyberpunk 2077", "Red Dead Redemption 2",
             "Destiny 2", "League of Legends", "Among Us", "Fall Guys", "Slay the Spire", "Balatro", "Helldivers 2", "Brawlhalla"],
    "show": ["Naruto", "Attack on Titan", "Breaking Bad", "Severance", "The Office", "Stranger Things", "One Piece",
             "Jujutsu Kaisen", "Frieren", "The Bear", "Succession", "Arcane", "Demon Slayer", "Better Call Saul",
             "Fullmetal Alchemist: Brotherhood", "Hunter x Hunter", "Grey's Anatomy", "The Walking Dead", "Dark", "Spy x Family",
             "Chainsaw Man", "Fleabag", "Shogun", "The Boys", "Death Note", "Bojack Horseman", "Avatar: The Last Airbender"],
    "movie": ["Interstellar", "Project Hail Mary", "Dune", "Dune: Part Two", "Spirited Away", "Everything Everywhere All at Once",
              "Inception", "Oppenheimer", "Past Lives", "The Social Network", "Parasite", "Whiplash", "Arrival", "Barbie",
              "Spider-Man: Across the Spider-Verse", "Mad Max: Fury Road", "La La Land", "Your Name", "Knives Out", "Her"],
    "artist": ["Radiohead", "Coldplay", "Billy Joel", "Neutral Milk Hotel", "Taylor Swift", "Kendrick Lamar", "Frank Ocean",
               "Phoebe Bridgers", "Daft Punk", "The Beatles", "Tame Impala", "SZA", "Fleetwood Mac", "Mitski", "Arctic Monkeys",
               "Bon Iver", "Tyler, The Creator", "Lorde", "Gorillaz", "The Strokes", "Joji", "Beach House", "Olivia Rodrigo"],
    "album": ["OK Computer", "In the Aeroplane Over the Sea", "Blonde", "To Pimp a Butterfly", "Rumours", "Currents",
              "Punisher", "The Stranger", "Random Access Memories", "Abbey Road", "folklore", "SOS", "AM", "Melodrama",
              "Igor", "Kid A", "For Emma, Forever Ago", "Be the Cowboy", "In Rainbows", "Channel Orange"],
    "song": ["Let Down", "Viva La Vida", "We Didn't Start the Fire", "Reckoner", "Pink + White", "Motion Sickness",
             "Dreams", "Get Lucky", "Here Comes the Sun", "The Less I Know the Better", "Kill Bill", "Do I Wanna Know?",
             "Holocene", "Nobody", "Green Light", "Piano Man", "Nights", "Cruel Summer", "Alright", "Fix You"],
    "channel": ["IMPAULSIVE", "Blooprint", "Wally1k", "JomezPro", "Yes Theory", "Stevie", "3Blue1Brown", "Kurzgesagt",
                "Veritasium", "Mark Rober", "MKBHD", "Tom Scott", "Wendover Productions", "Linus Tech Tips",
                "Dylan Anderson", "Pirate Software", "Good Mythical Morning", "Hot Ones", "NileRed", "Smarter Every Day"],
}
KIND_APPS = {"game": ["steam", "playstation", "epic"], "show": ["netflix", "crunchyroll", "prime_video"],
             "movie": ["netflix", "prime_video"], "artist": ["spotify"], "album": ["spotify"], "song": ["spotify"],
             "channel": ["youtube"]}
TASTE_SOURCES = {"show": ("top/channels", ["netflix", "crunchyroll", "prime_video"]),
                 "movie": ("top/movies", ["netflix", "prime_video"]),
                 "game": ("top/channels", ["allgames", "steam", "playstation", "epic"]),
                 "song": ("top/videos", ["spotify"]), "album": ("top/albums", ["spotify"]),
                 "artist": ("top/channels", ["spotify"]), "channel": ("top/channels", ["youtube"])}
# Groups of people with overlapping taste: which kinds they care about. Group 0 leans toward your own shelf.
CIRCLES = [("like you", ["game", "show", "artist", "album", "song", "channel", "movie"]),
           ("anime", ["show", "movie", "song"]), ("gamers", ["game", "channel"]), ("indie music", ["artist", "album", "song"]),
           ("prestige tv", ["show", "movie"]), ("youtube", ["channel", "game"])]

# app writes that would change your real data: off when the demo reads your real shelf
REAL_DATA_WRITES = ("/api/sources", "/api/secrets", "/api/oauth")


def your_taste(reader) -> dict[str, list[dict]]:
    """Your top 25 per kind, read from your real shelf (the same lists your profile sends for matching)."""
    have = {p["id"] for p in reader.get("/api/platforms").json() if p.get("has_data")}
    out = {}
    for kind, (path, sources) in TASTE_SOURCES.items():
        ids = [i for i in sources if i in have]
        if kind == "game" and "allgames" in ids:
            ids = ["allgames"]
        items = []
        for pid in ids:
            r = reader.get(f"/api/{path}?platform={pid}&range=all&limit=50")
            if r.status_code != 200:
                continue
            for i in r.json().get("items", []):
                if kind == "channel" and i.get("count", 0) > 0 and (i.get("shorts") or 0) >= i["count"]:
                    continue
                items.append({"title": (i.get("title") or "").strip(), "platform": pid, "time": i.get("time_s") or 0,
                              "image": i.get("avatar_url") or i.get("thumb") or i.get("cover")})
        seen, clean = set(), []
        for it in sorted(items, key=lambda x: -x["time"]):
            k = "".join(ch for ch in it["title"].casefold() if ch.isalnum())
            if k and k not in seen:
                seen.add(k)
                clean.append({"title": it["title"], "platform": it["platform"], "image": it["image"]})
        if clean:
            out[kind] = clean[:25]
    return out


def picture(rng: random.Random, name: str) -> bytes:
    """A simple made-up profile picture: two colors and a shape (no real faces)."""
    from PIL import Image, ImageDraw
    colors = ["#E2A93B", "#2E6B63", "#B8322A", "#2A4FA0", "#7A5C99", "#A8366B", "#E07B2C", "#3F8F5F", "#C9A227", "#1F3F73"]
    a, b = rng.sample(colors, 2)
    im = Image.new("RGB", (400, 400), a)
    d = ImageDraw.Draw(im)
    shape = rng.randrange(3)
    if shape == 0:
        d.ellipse((60, 60, 340, 340), fill=b)
    elif shape == 1:
        d.polygon([(200, 40), (370, 360), (30, 360)], fill=b)
    else:
        for i in range(0, 400, 80):
            d.rectangle((i, 0, i + 40, 400), fill=b)
    d.ellipse((150, 150, 250, 250), fill="#F4EEE3")
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def seed(acc, prof, rng: random.Random, mine: dict, people: int, viewer_id: str) -> None:
    from ytw.accounts.passwords import hash_password
    from ytw.accounts.social import clean_taste, TasteBody
    pw = hash_password(PASSWORD)

    # each circle orders every pool its own way; circle 0 puts your own top picks first
    orders: dict[int, dict[str, list[dict]]] = {}
    for ci in range(len(CIRCLES)):
        orders[ci] = {}
        for kind, titles in POOL.items():
            generic = [{"title": t, "platform": rng.choice(KIND_APPS[kind])} for t in titles]
            yours = list(mine.get(kind, []))
            if ci == 0:
                order = yours + rng.sample(generic, len(generic))
            else:
                mixed = generic + rng.sample(yours, len(yours) // 3)
                order = rng.sample(mixed, len(mixed))
            orders[ci][kind] = order

    names = rng.sample([(f, s) for f in FIRST for s in LAST], people)
    ids = []
    for n, (first, last) in enumerate(names):
        username = f"{first.lower()}{rng.choice(['', '.', '_'])}{last.lower()[:rng.choice([1, 3, 10])]}"[:30]
        if any(acc.store.taken("", username)) or len(username) < 3:
            username = f"{first.lower()}{n}"
        u = acc.store.create_user(f"{username}@example.invalid", username, pw)
        acc.store.mark_verified(u.id)
        ids.append(u.id)

        if n % 10 == 9:
            print(f"  {n + 1} of {people}", flush=True)
        circle = 0 if n < people // 5 else rng.randrange(1, len(CIRCLES))
        kinds = CIRCLES[circle][1][:]
        rest = [k for k in POOL if k not in kinds]
        extra = rng.sample(rest, min(len(rest), rng.randrange(0, 3)))
        kinds += extra
        taste = {}
        for kind in kinds:
            order = orders[circle][kind]
            size = min(len(order), rng.randrange(8, 26))
            # mostly the circle's favorites, with some personal shuffle
            weights = [1 / (i + 1) ** 0.8 for i in range(len(order))]
            picked, pool, w = [], list(order), list(weights)
            while len(picked) < size and pool:
                i = rng.choices(range(len(pool)), weights=w)[0]
                picked.append(pool.pop(i))
                w.pop(i)
            taste[kind] = picked
        clean = clean_taste(TasteBody.model_validate({"kinds": taste}))
        favorites = [{"kind": k, "title": v[0]["title"], "subtitle": None, "image": None, "platform": v[0]["platform"]}
                     for k, v in taste.items() if v and rng.random() < 0.8]
        favorites.sort(key=lambda f: ["show", "movie", "game", "song", "album", "artist", "channel"].index(f["kind"]))

        app_ids = sorted({it["platform"] for v in taste.values() for it in v if it["platform"] != "allgames"})
        if rng.random() < 0.3:
            app_ids.append("instagram")
        apps, years = [], {}
        for pid in app_ids:
            if pid == "instagram":
                apps.append({"id": pid, "hours": None, "count": int(math.exp(rng.gauss(7, 1))), "unit": "likes", "since": "2016-04"})
                continue
            hours = round(min(18000, max(15, math.exp(rng.gauss(6.6, 1.3)))), 1)
            start = rng.randrange(2012, 2024)
            apps.append({"id": pid, "hours": hours, "count": None, "unit": None, "since": f"{start}-{rng.randrange(1, 13):02d}"})
            span = list(range(start, 2027))
            for y in span:
                years.setdefault(y, {})[pid] = round(hours / len(span) * rng.uniform(0.6, 1.4), 1)
        visibility = {"favorites": "public", "apps": "public", "years": "public"}
        if rng.random() < 0.25 and app_ids:
            visibility[f"app:{rng.choice(app_ids)}"] = "friends"
        if rng.random() < 0.1:
            visibility["favorites"] = "friends"
        prof.save(u.id, display_name=f"{first} {last}" if rng.random() < 0.8 else first, bio=rng.choice(BIOS),
                  account_private=rng.random() < 0.15, favorites=favorites, apps=apps,
                  years=[{"year": y, "hours": round(sum(v.values()), 1), "by_app": v} for y, v in sorted(years.items())],
                  visibility=visibility, taste=clean, discoverable=rng.random() > 0.05, leaderboard_public=rng.random() < 0.4)
        if rng.random() < 0.7:
            prof.store_avatar(u.id, picture(rng, username))

    # friends among the made-up people
    for i, a in enumerate(ids):
        for b in rng.sample(ids, rng.randrange(1, 6)):
            if a != b:
                prof.social.make_friends(a, b)
    # you: some friends, some requests waiting for you, some you've sent
    order = list(ids)
    rng.shuffle(order)
    for b in order[:8]:
        prof.social.make_friends(viewer_id, b)
    for b in order[8:11]:
        prof.social.send(b, viewer_id)
    for b in order[11:13]:
        prof.social.send(viewer_id, b)


def main() -> None:
    ap = argparse.ArgumentParser(description="My Media Shelf with made-up people (throwaway, deleted on exit).")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--empty-me", action="store_true", help="50 made-up people, but your own shelf is empty")
    mode.add_argument("--empty-all", action="store_true", help="nobody has data, not even you")
    ap.add_argument("--people", type=int, default=50)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--port", type=int, default=8010)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    venv_py = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if venv_py.exists() and Path(sys.executable).resolve() != venv_py.resolve():
        sys.exit(subprocess.call([str(venv_py), __file__, *sys.argv[1:]]))
    sys.path.insert(0, str(ROOT))
    import run
    sys.path.insert(0, str(ROOT / "backend"))
    from fastapi.responses import JSONResponse
    from fastapi.testclient import TestClient
    from ytw.accounts.api import Accounts, AuthSettings
    from ytw.accounts.crypto import Keys
    from ytw.accounts.google import Google
    from ytw.accounts.mail import Outbox
    from ytw.accounts.passwords import hash_password
    from ytw.accounts.store import Store
    from ytw.api import create_app
    from ytw.config import force_utf8_stdout, load_config
    force_utf8_stdout()
    sys.stdout.reconfigure(line_buffering=True)          # show progress as it happens, even into a file
    run.build_frontend(False)

    for old in Path(tempfile.gettempdir()).glob("mms-demo-*"):   # left over from a demo that was stopped hard
        shutil.rmtree(old, ignore_errors=True)
    tmp = Path(tempfile.mkdtemp(prefix="mms-demo-"))
    atexit.register(shutil.rmtree, tmp, True)             # gone on exit, even after an error
    real_shelf = not (args.empty_me or args.empty_all)
    cfg = load_config()
    if not real_shelf:                                    # an empty data folder of its own
        cfg = copy.copy(cfg)
        cfg.raw = copy.deepcopy(cfg.raw)
        cfg.raw.setdefault("general", {})["data_dir"] = str(tmp / "data")
        (tmp / "data").mkdir()
    base = f"http://localhost:{args.port}"
    acc = Accounts(Store(tmp / "accounts.db"), Keys(secrets.token_bytes(32)),       # a fresh key, never the keychain
                   AuthSettings(base_url=base), Outbox(tmp / "outbox"), google=Google(None, None, ""),
                   breach_fetch=lambda prefix: "", media_dir=tmp / "media")

    viewer = acc.store.create_user(f"{VIEWER}@example.invalid", VIEWER, hash_password(PASSWORD))
    acc.store.mark_verified(viewer.id)

    rng = random.Random(args.seed)
    if not args.empty_all:
        reader_app = create_app(cfg, dev=True, accounts=acc)
        mine = your_taste(TestClient(reader_app, base_url="http://localhost")) if real_shelf else {}
        prof = reader_app.state.profiles
        print(f"Making {args.people} made-up people…", flush=True)
        seed(acc, prof, rng, mine, args.people, viewer.id)
        if mine:
            from ytw.accounts.social import TasteBody, clean_taste
            prof.save(viewer.id, taste=clean_taste(TasteBody.model_validate({"kinds": mine})))

    app = create_app(cfg, accounts=acc)
    if real_shelf:
        @app.middleware("http")
        async def read_only(request, call_next):
            if request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path.startswith(REAL_DATA_WRITES):
                return JSONResponse({"detail": "Turned off in the demo, so your real data stays as it is."}, status_code=403)
            return await call_next(request)

    what = "your real shelf (read-only)" if real_shelf else "an empty shelf"
    people = "nobody else" if args.empty_all else f"{args.people} made-up people"
    print(f"\nDemo running at {base}  ({what}, {people})")
    print(f"Log in as  {VIEWER}  /  {PASSWORD}")
    print("Everything is deleted when you stop it (Ctrl+C).\n")
    if not args.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(base + "/login")).start()
    import uvicorn
    try:
        uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning", proxy_headers=False)
    finally:
        acc.store.conn.close()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
