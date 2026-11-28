"""Secrets at rest. 2FA secrets are encrypted (AES-256-GCM) with a server key that never sits in the
database, so a leaked database copy can't generate anyone's codes. Session and email tokens are high-
entropy random values stored only as SHA-256 hashes; recovery codes as keyed HMACs."""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets as _secrets

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

KEY_NAME = "ACCOUNTS_KEY"


class Keys:
    def __init__(self, master: bytes):
        if len(master) != 32:
            raise ValueError("the accounts key must be 32 bytes")
        # separate keys for separate jobs, derived from one master key
        self._enc = hmac.new(master, b"mms:encrypt", "sha256").digest()
        self._mac = hmac.new(master, b"mms:mac", "sha256").digest()

    @classmethod
    def from_store(cls) -> "Keys":
        """The key from the secrets store (OS keychain), made on first use."""
        from .. import secrets
        value = secrets.get(KEY_NAME)
        if not value:
            value = base64.urlsafe_b64encode(_secrets.token_bytes(32)).decode()
            secrets.store().set(KEY_NAME, value)
            secrets.register(value)
        return cls(base64.urlsafe_b64decode(value))

    def seal(self, plaintext: str, context: str) -> bytes:
        """Encrypt; `context` (e.g. the user id) is bound in, so a value can't be moved to another row."""
        nonce = os.urandom(12)
        return nonce + AESGCM(self._enc).encrypt(nonce, plaintext.encode(), context.encode())

    def open(self, sealed: bytes, context: str) -> str:
        return AESGCM(self._enc).decrypt(sealed[:12], sealed[12:], context.encode()).decode()

    def mac(self, value: str) -> str:
        return hmac.new(self._mac, value.encode(), "sha256").hexdigest()


def new_token() -> str:
    """256 random bits, URL-safe (sessions, email links, CSRF)."""
    return _secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
