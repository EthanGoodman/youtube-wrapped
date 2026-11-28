

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

TEST_TOKEN = "test-token-0123456789abcdef0123456789abcdef"


def make_client(app) -> TestClient:
    """A client that talks to the app like its own page: localhost Host header + the install token."""
    return TestClient(app, base_url="http://127.0.0.1", headers={"X-Wrapped-Token": app.state.token})


@pytest.fixture(autouse=True, scope="session")
def _no_token_file():
    """Tests never create data/.app_token: every app gets a fixed test token (session-wide, so
    module-scoped fixtures that build an app are covered too)."""
    from ytw import security
    mp = pytest.MonkeyPatch()
    mp.setattr(security, "load_or_create_token", lambda path: TEST_TOKEN)
    yield
    mp.undo()


@pytest.fixture(autouse=True, scope="session")
def _social_apps_on():
    """The tests cover every connector, social ones too (config.toml turns them off for the app itself)."""
    from ytw.config import Config
    mp = pytest.MonkeyPatch()
    mp.setattr(Config, "social_apps", property(lambda self: True))
    yield
    mp.undo()


@pytest.fixture(autouse=True, scope="session")
def _no_auto_details():
    """Imports in tests never go on to look up details online (no network in tests)."""
    from ytw import sources
    mp = pytest.MonkeyPatch()
    mp.setattr(sources, "AUTO_DETAILS_AFTER", frozenset())
    yield
    mp.undo()


@pytest.fixture(autouse=True, scope="session")
def _no_real_accounts_key():
    """Tests never read or create the real accounts key in the OS keychain: they pass their own Keys."""
    from ytw.accounts import crypto

    def refuse(cls):
        raise RuntimeError("tests must build Accounts with their own Keys, not the keychain")
    mp = pytest.MonkeyPatch()
    mp.setattr(crypto.Keys, "from_store", classmethod(refuse))
    yield
    mp.undo()
