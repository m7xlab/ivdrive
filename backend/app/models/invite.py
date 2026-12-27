import uuid
from datetime import datetime
from sqlalchemy import Boolean, DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, generate_uuid

class InviteRequest(Base):
    __tablename__ = "invite_requests"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=generate_uuid)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True, nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="pending", nullable=False)  # pending, approved, rejected, used
    token: Mapped[str | None] = mapped_column(String(128), unique=True, index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow, nullable=False)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Admin-triggered "finish your sign-up" announcement strikes for an approved-but-never-used
    # invite (feat: user announcements). After 3 the invite is flagged for one-click admin removal.
    finalize_strikes: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    finalize_strike_last_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finalize_removal_flagged: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
