"""Who may see what. One function decides it for every profile, section, app and stat, so there is a
single place to get right (OWASP API Security #1 and #3: object- and property-level authorization).

Rules, in order:
1. The owner always sees their own things.
2. If either person has blocked the other, nothing is visible (not even that the profile exists).
3. Private: only the owner.
4. Friends: only friends (a friend request sent by one and accepted by the other).
5. Public: anyone, including people not signed in, unless the whole account is private: then only friends.
Nothing else can widen this: no referral unlock, admin view or "share link" overrides a person's choice.
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import Enum


class Visibility(str, Enum):
    PUBLIC = "public"
    FRIENDS = "friends"
    PRIVATE = "private"


@dataclass(frozen=True)
class Relation:
    """How the viewer stands to the owner. viewer_id None = not signed in."""
    viewer_id: str | None
    owner_id: str
    is_friend: bool = False          # an accepted friend request, either direction
    blocked: bool = False            # either one blocked the other
    owner_private: bool = False      # the owner's whole account is private (friends only)

    @property
    def is_owner(self) -> bool:
        return self.viewer_id is not None and self.viewer_id == self.owner_id

    @property
    def friends(self) -> bool:
        return self.viewer_id is not None and self.is_friend


def can_view(visibility: Visibility | str, rel: Relation) -> bool:
    v = Visibility(visibility)
    if rel.is_owner:
        return True
    if rel.blocked:
        return False
    if v is Visibility.PRIVATE:
        return False
    if v is Visibility.FRIENDS:
        return rel.friends
    # public
    if rel.owner_private:
        return rel.friends
    return True


def strictest(*levels: Visibility | str) -> Visibility:
    """A thing inside a section inside an app is only as visible as the strictest of the three."""
    order = [Visibility.PUBLIC, Visibility.FRIENDS, Visibility.PRIVATE]
    return max((Visibility(v) for v in levels), key=order.index, default=Visibility.PRIVATE)
