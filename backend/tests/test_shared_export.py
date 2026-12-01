"""The TypeScript side's copies of the platform descriptors and personalities match the Python sources."""
import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_generated_files_are_up_to_date():
    spec = importlib.util.spec_from_file_location("export_shared", ROOT / "scripts" / "export_shared.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    for name, text in mod.files().items():
        path = ROOT / "shared" / "src" / "generated" / name
        assert path.exists() and path.read_text(encoding="utf-8") == text, \
            f"shared/src/generated/{name} is out of date: run python scripts/export_shared.py"
