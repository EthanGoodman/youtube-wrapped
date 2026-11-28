"""Prime Video's "whose viewing is it" checklist: devices first, then titles (made-up data)."""
import zipfile
from zoneinfo import ZoneInfo

from conftest import make_client

from ytw import db
from ytw.api import create_app
from ytw.config import load_config
from ytw.connectors.prime_video import ingest as pv
from ytw.connectors.prime_video import whose

UTC = ZoneInfo("UTC")
HEAD = "Title,Material Type Description,Playback Start Datetime (UTC),Seconds Viewed,Device Manufacturer Name,Device Model,Amazon Device Model Name,Operating System Name,City\n"


def row(title, start, secs, maker, model, amazon="Not available", os_name="Tizen5.5"):
    return f"{title},Full,{start}Z,{secs},{maker},{model},{amazon},{os_name},Springfield\n"


ROWS = (row("Low Tide-Glass Harbor - Season 1", "2025-03-01T20:05:00", 2700, "Samsung", "UTU700D")
        + row("Undertow-Glass Harbor - Season 1", "2025-03-01T20:55:00", 2600, "Samsung", "UTU700D")
        + row("Paper Comet", "2025-03-05T20:00:00", 6000, "Samsung", "UTU700D")
        + row("Kitchen Wars", "2024-02-02T18:30:00", 5000, "Roku", "3960X", os_name="RokuOS")
        + row("Pilot-Bake Off - Season 2", "2024-02-03T18:30:00", 3000, "Amazon", "Not available", amazon="AFTSSS", os_name="Android9"))


def setup(tmp_path):
    folder = tmp_path / "prime_video"
    folder.mkdir()
    with zipfile.ZipFile(folder / "Prime Video.zip", "w") as z:
        z.writestr("Your Prime Video Viewing Activity/Viewing History.csv", HEAD + ROWS)
    return db.connect(tmp_path / "prime_video.db"), folder


def test_devices_get_friendly_names_and_top_titles(tmp_path):
    _, folder = setup(tmp_path)
    s = whose.summarize(folder / "Prime Video.zip", "Your Prime Video Viewing Activity/Viewing History.csv",
                        pv.COUNTED, pv.split_export_title, pv.clean_title)
    names = {d["key"]: d["name"] for d in s["devices"]}
    assert names == {"Samsung UTU700D": "Samsung TV", "Roku 3960X": "Roku", "Amazon AFTSSS": "Fire TV"}
    tv = next(d for d in s["devices"] if d["key"] == "Samsung UTU700D")
    assert tv["top"] == ["Paper Comet", "Glass Harbor"] and tv["years"] == [2025, 2025]
    assert {t["key"] for t in s["titles"]} == {"show:glass harbor", "movie:paper comet", "movie:kitchen wars", "show:bake off"}


def test_choices_keep_your_devices_minus_the_titles_you_untick(tmp_path):
    conn, folder = setup(tmp_path)
    assert pv.ingest(conn, folder, UTC)["mine"] == 5                       # no choices yet: the whole account
    whose.save_choices(folder, ["Samsung UTU700D", "Amazon AFTSSS"], ["show:bake off"])
    r = pv.ingest(conn, folder, UTC)
    assert r["mine"] == 3 and r["others"] == 2
    assert {t for (t,) in conn.execute("SELECT COALESCE(show, title) FROM views")} == {"Glass Harbor", "Paper Comet"}


def test_the_api_checks_choices(tmp_path):
    _, folder = setup(tmp_path)
    cfg = load_config()
    cfg.raw = {**cfg.raw, "general": {**cfg.raw["general"], "data_dir": str(tmp_path)}}
    c = make_client(create_app(cfg, static_dir=tmp_path / "nodist"))
    got = c.get("/api/sources/prime_video/whose").json()
    assert got["mode"] == "account" and got["choices"] is None and len(got["devices"]) == 3
    assert c.put("/api/sources/prime_video/whose", json={"devices": ["Made Up Device"], "skip": []}).status_code == 422
    r = c.put("/api/sources/prime_video/whose", json={"devices": ["Roku 3960X", "Nope"], "skip": ["movie:kitchen wars", "nope"]})
    assert r.status_code == 200, r.text
    assert r.json()["choices"] == {"devices": ["Roku 3960X"], "skip": ["movie:kitchen wars"]}
