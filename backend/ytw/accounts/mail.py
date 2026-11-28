"""Account emails (verify your address, reset your password, security notices).

Until an email provider is set up for the hosted site, emails are written as text files to
data/accounts/outbox/ so every flow can be tried locally. The provider goes behind `send()`."""
from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Mail:
    to: str
    subject: str
    body: str


class Outbox:
    def __init__(self, folder: Path | None):
        self.folder = folder
        self.sent: list[Mail] = []            # kept in memory too (tests read it)

    def send(self, to: str, subject: str, body: str) -> None:
        """Queue an email; it's written (later: handed to the provider) off the request, so whether an email
        was sent never shows in how long the answer took."""
        m = Mail(to, subject, body)
        self.sent.append(m)
        del self.sent[:-50]
        if self.folder:
            threading.Thread(target=self._write, args=(m,), daemon=True).start()

    def _write(self, m: Mail) -> None:
        to, subject, body = m.to, m.subject, m.body
        if self.folder:
            self.folder.mkdir(parents=True, exist_ok=True)
            safe = re.sub(r"[^a-z0-9]+", "-", to.lower())[:40]
            (self.folder / f"{time.time():.0f}-{safe}.txt").write_text(f"To: {to}\nSubject: {subject}\n\n{body}\n", encoding="utf-8")
