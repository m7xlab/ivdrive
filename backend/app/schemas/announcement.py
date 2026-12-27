import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


AnnouncementType = Literal["info", "success", "warning", "critical"]


# ── Admin schemas ──────────────────────────────────────────────────────────────


class AnnouncementCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    message: str = Field(min_length=1)
    type: AnnouncementType = "info"
    expires_at: datetime | None = None


class AnnouncementResponse(BaseModel):
    id: uuid.UUID
    title: str
    message: str
    type: str
    created_at: datetime
    expires_at: datetime | None
    is_active: bool

    model_config = {"from_attributes": True}


# ── User schemas ───────────────────────────────────────────────────────────────


class UserAnnouncementResponse(BaseModel):
    """An announcement from the user's perspective, with dismissal info."""

    id: uuid.UUID
    title: str
    message: str
    type: str
    created_at: datetime
    expires_at: datetime | None
    dismissed: bool

    model_config = {"from_attributes": True}


# ── Admin user-announcement emails (templated strike emails) ─────────────────────────────────────

UserAnnouncementTemplate = Literal["credentials", "no_vehicle", "finalize_login", "custom"]


class AnnouncementTemplateInfo(BaseModel):
    """A sendable template the admin can pick in the User-emails panel."""
    key: UserAnnouncementTemplate
    subject: str
    heading: str
    default_body: str
    cta_label: str | None = None
    counts_strike: bool


class AnnouncementAudienceItem(BaseModel):
    """One recipient matching a template's rule. ``kind`` is "user" (A/B) or "invite" (C)."""
    id: uuid.UUID
    email: str
    display_name: str | None = None
    kind: Literal["user", "invite"]
    strikes: int = 0
    flagged: bool = False


class UserAnnouncementSend(BaseModel):
    template: UserAnnouncementTemplate
    recipient_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    body_text: str = Field(default="", max_length=5000)


class UserAnnouncementSendItem(BaseModel):
    recipient_id: uuid.UUID
    sent: bool
    strikes: int = 0
    flagged: bool = False
    error: str | None = None


class UserAnnouncementSendResult(BaseModel):
    sent: int
    failed: int
    results: list[UserAnnouncementSendItem]
