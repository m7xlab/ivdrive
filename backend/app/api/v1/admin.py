import asyncio
import secrets
import uuid
from datetime import UTC, datetime
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, or_, select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.announcement import Announcement
from app.models.invite import InviteRequest
from app.models.user import User
from app.models.vehicle import UserVehicle, ConnectorSession
from app.services.login_status import LOGIN_DEAD_STATUSES, dead_login_user_ids, public_api_active
from app.models.telemetry import Trip, ChargingSession
from app.api.v1.dependencies import get_current_superuser
from app.schemas.announcement import (
    AnnouncementCreate,
    AnnouncementResponse,
    AnnouncementAudienceItem,
    AnnouncementTemplateInfo,
    UserAnnouncementSend,
    UserAnnouncementSendItem,
    UserAnnouncementSendResult,
)
from app.schemas.invite import (
    InviteRequestResponse,
    InviteApprovalRequest,
    PromoteUserRequest
)
from app.config import settings
from app.services.email import (
    ANNOUNCEMENT_TEMPLATES,
    MAX_ANNOUNCEMENT_STRIKES,
    announcement_counts_strike,
    send_invite_email,
    send_user_announcement_email,
)

router = APIRouter()

@router.get("/invites", response_model=list[InviteRequestResponse])
async def list_invites(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser)
):
    result = await db.execute(select(InviteRequest).order_by(InviteRequest.created_at.desc()))
    return result.scalars().all()

@router.post("/invites/approve")
async def approve_invite(
    body: InviteApprovalRequest,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser)
):
    result = await db.execute(select(InviteRequest).where(InviteRequest.email == body.email))
    invite = result.scalar_one_or_none()
    
    if not invite:
        raise HTTPException(status_code=404, detail="Invite request not found")
    
    if invite.status != "pending":
        raise HTTPException(status_code=400, detail=f"Invite is already {invite.status}")

    token = secrets.token_hex(32)
    invite.status = "approved"
    invite.token = token
    invite.approved_at = datetime.utcnow()
    
    await db.commit()
    
    invite_link = f"{settings.app_base_url}/register?token={token}"

    email_sent = send_invite_email(body.email, invite_link, token)

    return {
        "message": "Invite approved",
        "invite_link": invite_link,
        "email_sent": email_sent,
    }

@router.post("/invites/resend")
async def resend_invite(
    body: InviteApprovalRequest,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    result = await db.execute(select(InviteRequest).where(InviteRequest.email == body.email))
    invite = result.scalar_one_or_none()

    if not invite:
        raise HTTPException(status_code=404, detail="Invite request not found")

    if invite.status not in ("approved", "pending", "rejected"):
        raise HTTPException(status_code=400, detail=f"Cannot resend invite with status '{invite.status}'")

    token = secrets.token_hex(32)
    invite.status = "approved"
    invite.token = token
    invite.approved_at = datetime.utcnow()

    await db.commit()

    invite_link = f"{settings.app_base_url}/register?token={token}"
    email_sent = send_invite_email(body.email, invite_link, token)

    return {
        "message": "Invite resent",
        "invite_link": invite_link,
        "email_sent": email_sent,
    }


@router.delete("/invites/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_invite(
    invite_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    result = await db.execute(select(InviteRequest).where(InviteRequest.id == invite_id))
    invite = result.scalar_one_or_none()

    if not invite:
        raise HTTPException(status_code=404, detail="Invite not found")

    await db.delete(invite)
    await db.commit()


@router.post("/invites/cleanup")
async def cleanup_invites(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Remove used and rejected invites. Keep pending and approved."""
    result = await db.execute(
        delete(InviteRequest).where(InviteRequest.status.in_(("used", "rejected")))
    )
    await db.commit()
    return {"deleted": result.rowcount or 0}


@router.post("/invites/reject")
async def reject_invite(
    body: InviteApprovalRequest,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    result = await db.execute(select(InviteRequest).where(InviteRequest.email == body.email))
    invite = result.scalar_one_or_none()

    if not invite:
        raise HTTPException(status_code=404, detail="Invite request not found")

    if invite.status != "pending":
        raise HTTPException(status_code=400, detail=f"Invite is already {invite.status}")

    invite.status = "rejected"
    await db.commit()

    return {"message": f"Invite for {body.email} rejected"}


async def _login_status_by_user(db: AsyncSession) -> dict[str, str]:
    """Per-user MyŠkoda Login health from their cars' connector sessions.

    "failed" = at least one car needs re-auth / is suspended; "ok" = has a session, none failed;
    "none" = no login session at all. The "dead" rule is shared with the reminder job via
    `app.services.login_status`. Used for the admin Activeness column."""
    rows = (await db.execute(
        select(UserVehicle.user_id, ConnectorSession.status, ConnectorSession.needs_user_reauth_reason)
        .join(ConnectorSession, ConnectorSession.user_vehicle_id == UserVehicle.id)
    )).all()
    out: dict[str, str] = {}
    for uid, status_, needs_reauth in rows:
        key = str(uid)
        dead = status_ in LOGIN_DEAD_STATUSES or bool(needs_reauth)
        if dead:
            out[key] = "failed"
        elif out.get(key) != "failed":
            out[key] = "ok"
    return out


def _api_status(user: User) -> str:
    """Official Public-API key health: "failed" if a key is set but its last call errored,
    "ok" if a key works, "none" if no key."""
    if not getattr(user, "skoda_public_api_key_encrypted", None):
        return "none"
    return "failed" if getattr(user, "skoda_public_last_error", None) else "ok"


@router.get("/users")
async def list_users(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    result = await db.execute(select(User).order_by(User.created_at.desc()))
    users = result.scalars().all()
    count_rows = await db.execute(
        select(UserVehicle.user_id, func.count(UserVehicle.id)).group_by(UserVehicle.user_id)
    )
    vehicle_counts = {str(uid): n for uid, n in count_rows.all()}
    login_status = await _login_status_by_user(db)
    return [
        {
            "id": str(u.id),
            "email": u.email,
            "display_name": u.display_name,
            "is_active": u.is_active,
            "is_superuser": u.is_superuser,
            "created_at": u.created_at.isoformat() if u.created_at else None,
            "vehicle_count": vehicle_counts.get(str(u.id), 0),
            # Activeness: "ok" | "failed" | "none"
            "login_status": login_status.get(str(u.id), "none"),
            "api_status": _api_status(u),
            # Dead-login reminders (admin monitoring)
            "login_reminder_count": u.login_reminder_count,
            "login_removal_flagged": u.login_removal_flagged,
        }
        for u in users
    ]


@router.post("/users/promote")
async def promote_user(
    body: PromoteUserRequest,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser)
):
    result = await db.execute(select(User).where(User.email == body.email))
    user = result.scalar_one_or_none()
    
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    user.is_superuser = True
    await db.commit()
    
    return {"message": f"User {body.email} promoted to superuser"}


@router.post("/users/demote")
async def demote_user(
    body: PromoteUserRequest,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    result = await db.execute(select(User).where(User.email == body.email))
    user = result.scalar_one_or_none()

    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    user.is_superuser = False
    await db.commit()

    return {"message": f"User {body.email} demoted from superuser"}


@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user(
    user_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    if user_id == admin.id:
        raise HTTPException(status_code=400, detail="Cannot delete your own account")

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    await db.delete(user)
    await db.commit()


from app.services.events import publish_vehicle_refresh, publish_vehicle_refresh_many


@router.post("/users/{user_id}/refresh-vehicles", status_code=status.HTTP_202_ACCEPTED)
async def admin_refresh_user_vehicles(
    user_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """(Admin) Trigger a data collection refresh for all vehicles owned by a specific user."""
    result = await db.execute(select(UserVehicle).where(UserVehicle.user_id == user_id))
    vehicles = result.scalars().all()

    if not vehicles:
        return {"status": "no_vehicles", "message": "User has no vehicles to refresh."}

    counts = await publish_vehicle_refresh_many([str(v.id) for v in vehicles])
    return {
        "status": "queued",
        "queued": counts["queued"],
        "message": f"Queued refresh for {counts['queued']} vehicle(s) for user {user_id}.",
    }


@router.post("/vehicles/refresh-all", status_code=status.HTTP_202_ACCEPTED)
async def admin_refresh_all_vehicles(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Queue a sequential hard-refresh for every vehicle in the system.

    Collector drains the queue one vehicle at a time — never concurrent.
    """
    result = await db.execute(select(UserVehicle.id).order_by(UserVehicle.user_id, UserVehicle.id))
    vehicle_ids = [str(row[0]) for row in result.all()]

    if not vehicle_ids:
        return {"status": "no_vehicles", "queued": 0, "skipped": 0, "message": "No vehicles to refresh."}

    counts = await publish_vehicle_refresh_many(vehicle_ids)
    return {
        "status": "queued",
        "queued": counts["queued"],
        "skipped": counts["skipped"],
        "message": (
            f"Queued sequential refresh for {counts['queued']} vehicle(s)"
            + (f" ({counts['skipped']} already queued)." if counts["skipped"] else ".")
        ),
    }


@router.post("/vehicles/{vehicle_id}/refresh", status_code=status.HTTP_202_ACCEPTED)
async def admin_refresh_vehicle(
    vehicle_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """(Admin) Trigger a one-time out-of-band full telemetry fetch for any vehicle."""
    result = await db.execute(select(UserVehicle).where(UserVehicle.id == vehicle_id))
    vehicle = result.scalar_one_or_none()

    if not vehicle:
        raise HTTPException(status_code=404, detail="Vehicle not found")

    await publish_vehicle_refresh(str(vehicle.id))
    return {"status": "queued", "message": f"Manual refresh triggered for vehicle {vehicle.id}"}


# ── Announcement endpoints ─────────────────────────────────────────────────────


@router.post("/announcements", response_model=AnnouncementResponse, status_code=status.HTTP_201_CREATED)
async def create_announcement(
    body: AnnouncementCreate,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Create a new system-wide announcement broadcast."""
    announcement = Announcement(
        title=body.title,
        message=body.message,
        type=body.type,
        expires_at=body.expires_at,
    )
    db.add(announcement)
    await db.commit()
    await db.refresh(announcement)
    return AnnouncementResponse(
        id=announcement.id,
        title=announcement.title,
        message=announcement.message,
        type=announcement.type,
        created_at=announcement.created_at,
        expires_at=announcement.expires_at,
        is_active=announcement.is_active,
    )


@router.get("/announcements", response_model=list[AnnouncementResponse])
async def list_announcements(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """List all announcements (including expired ones)."""
    result = await db.execute(select(Announcement).order_by(Announcement.created_at.desc()))
    announcements = result.scalars().all()
    return [
        AnnouncementResponse(
            id=a.id,
            title=a.title,
            message=a.message,
            type=a.type,
            created_at=a.created_at,
            expires_at=a.expires_at,
            is_active=a.is_active,
        )
        for a in announcements
    ]


@router.delete("/announcements/{announcement_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_announcement(
    announcement_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Permanently remove an announcement."""
    result = await db.execute(select(Announcement).where(Announcement.id == announcement_id))
    announcement = result.scalar_one_or_none()
    if not announcement:
        raise HTTPException(status_code=404, detail="Announcement not found")
    await db.delete(announcement)
    await db.commit()

@router.get("/statistics")
async def admin_statistics(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser)
):
    # Total Users
    total_users = (await db.execute(select(func.count(User.id)))).scalar() or 0
    # Pending Invites
    pending_invites = (await db.execute(select(func.count(InviteRequest.id)).where(InviteRequest.status == 'pending'))).scalar() or 0
    # Total Vehicles
    total_vehicles = (await db.execute(select(func.count(UserVehicle.id)))).scalar() or 0
    
    # Vehicles by Country
    country_rows = await db.execute(select(UserVehicle.country_code, func.count(UserVehicle.id)).group_by(UserVehicle.country_code))
    vehicles_by_country = [{"name": row[0] or "Unknown", "value": row[1]} for row in country_rows]
    
    # Vehicles by Model
    model_rows = await db.execute(select(UserVehicle.model, func.count(UserVehicle.id)).group_by(UserVehicle.model))
    vehicles_by_model = [{"name": row[0] or "Unknown", "value": row[1]} for row in model_rows]
    
    # Connector Status Health (token_error, active, auth_failed, etc.)
    status_rows = await db.execute(select(ConnectorSession.status, func.count(ConnectorSession.id)).group_by(ConnectorSession.status))
    connector_status = [{"name": row[0] or "Unknown", "value": row[1]} for row in status_rows]
    
    # Total Telemetry
    total_trips = (await db.execute(select(func.count(Trip.id)))).scalar() or 0
    total_charging_sessions = (await db.execute(select(func.count(ChargingSession.id)))).scalar() or 0
    
    # Calculate Sync Error Rate
    total_connectors = sum(item["value"] for item in connector_status)
    error_statuses = {"token_error", "auth_failed", "connection_error"}
    error_connectors = sum(item["value"] for item in connector_status if item["name"] in error_statuses)
    sync_error_rate = (error_connectors / total_connectors * 100) if total_connectors > 0 else 0.0

    return {
        "total_users": total_users,
        "pending_invites": pending_invites,
        "total_vehicles": total_vehicles,
        "total_trips": total_trips,
        "total_charging_sessions": total_charging_sessions,
        "vehicles_by_country": sorted(vehicles_by_country, key=lambda x: x["value"], reverse=True),
        "vehicles_by_model": sorted(vehicles_by_model, key=lambda x: x["value"], reverse=True),
        "connector_status": sorted(connector_status, key=lambda x: x["value"], reverse=True),
        "sync_error_rate": round(sync_error_rate, 1)
    }


# ── User announcements (templated strike emails) ─────────────────────────────────────────────


@router.get("/announcement-templates", response_model=list[AnnouncementTemplateInfo])
async def list_announcement_templates(admin: User = Depends(get_current_superuser)):
    """The sendable email templates for the admin User-emails panel."""
    return [
        AnnouncementTemplateInfo(
            key=key,
            subject=t["subject"],
            heading=t["heading"],
            default_body=t["default_body"],
            cta_label=t["cta_label"],
            counts_strike=t["counts_strike"],
        )
        for key, t in ANNOUNCEMENT_TEMPLATES.items()
    ]


async def _audience_credentials(db: AsyncSession) -> list[AnnouncementAudienceItem]:
    """Users whose collection credentials need attention: a dead MyŠkoda login with no working
    Public-API fallback, or a Public-API key that is set but erroring. A dead login that still
    collects via a healthy key is left out (it is not actually broken)."""
    dead = await dead_login_user_ids(db)
    dead_uuids = [uuid.UUID(x) for x in dead]
    users = (await db.execute(
        select(User).where(
            User.is_active.is_(True),
            User.is_superuser.is_(False),
            or_(
                User.id.in_(dead_uuids) if dead_uuids else False,
                User.skoda_public_last_error.is_not(None),
            ),
        )
    )).scalars().all()
    out: list[AnnouncementAudienceItem] = []
    for u in users:
        is_dead = str(u.id) in dead
        broken_api = bool(u.skoda_public_last_error)
        if (is_dead and not public_api_active(u)) or broken_api:
            out.append(AnnouncementAudienceItem(
                id=u.id, email=u.email, display_name=u.display_name, kind="user",
                strikes=u.cred_strikes, flagged=u.login_removal_flagged,
            ))
    return out


async def _audience_no_vehicle(db: AsyncSession) -> list[AnnouncementAudienceItem]:
    """Active, non-admin users who signed in but never added a vehicle."""
    counts = {str(uid): n for uid, n in (await db.execute(
        select(UserVehicle.user_id, func.count(UserVehicle.id)).group_by(UserVehicle.user_id)
    )).all()}
    users = (await db.execute(select(User).where(User.is_active.is_(True)))).scalars().all()
    return [
        AnnouncementAudienceItem(
            id=u.id, email=u.email, display_name=u.display_name, kind="user",
            strikes=u.novehicle_strikes, flagged=u.login_removal_flagged,
        )
        for u in users
        if not u.is_superuser and counts.get(str(u.id), 0) == 0
    ]


async def _audience_finalize(db: AsyncSession) -> list[AnnouncementAudienceItem]:
    """Approved invites whose sign-up was never completed (status stays 'approved', not 'used')."""
    invites = (await db.execute(
        select(InviteRequest).where(InviteRequest.status == "approved")
    )).scalars().all()
    return [
        AnnouncementAudienceItem(
            id=i.id, email=i.email, display_name=None, kind="invite",
            strikes=i.finalize_strikes, flagged=i.finalize_removal_flagged,
        )
        for i in invites
    ]


@router.get("/announcement-audience", response_model=list[AnnouncementAudienceItem])
async def announcement_audience(
    template: str = Query(..., description="credentials | no_vehicle | finalize_login | custom"),
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Recipients matching a template's rule. 'custom' lists every active, non-admin user."""
    if template not in ANNOUNCEMENT_TEMPLATES:
        raise HTTPException(status_code=422, detail="Unknown template")
    if template == "credentials":
        return await _audience_credentials(db)
    if template == "no_vehicle":
        return await _audience_no_vehicle(db)
    if template == "finalize_login":
        return await _audience_finalize(db)
    users = (await db.execute(select(User).where(User.is_active.is_(True)))).scalars().all()
    return [
        AnnouncementAudienceItem(
            id=u.id, email=u.email, display_name=u.display_name, kind="user",
            strikes=0, flagged=u.login_removal_flagged,
        )
        for u in users if not u.is_superuser
    ]


@router.post("/user-announcements", response_model=UserAnnouncementSendResult)
async def send_user_announcements(
    body: UserAnnouncementSend,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Send a template to the selected recipients. A rule template advances that recipient's strike
    on a successful send and flags them for one-click admin removal at 3 (never auto-deleted); the
    custom template sends with no strike. SMTP blocking is offloaded; a failed send never advances
    the strike. Commits per successful send for crash-safety."""
    if body.template not in ANNOUNCEMENT_TEMPLATES:
        raise HTTPException(status_code=422, detail="Unknown template")
    if body.template == "custom" and not body.body_text.strip():
        raise HTTPException(status_code=422, detail="The custom template needs a message.")
    counts_strike = announcement_counts_strike(body.template)
    # De-duplicate (preserving order): a repeated id must not email or strike a recipient twice.
    recipient_ids = list(dict.fromkeys(body.recipient_ids))
    # Per-send commit would expire the ORM rows loaded below and the next attribute access would
    # trigger implicit async IO (MissingGreenlet). The request gets a fresh session, so scope it off.
    sync = getattr(db, "sync_session", None)
    if sync is not None:
        sync.expire_on_commit = False

    results: list[UserAnnouncementSendItem] = []
    sent = failed = 0
    now = datetime.now(UTC)

    if body.template == "finalize_login":
        # Re-check status here: an invite that completed sign-up (status 'used') after the admin
        # loaded the audience must not be emailed "finish sign-up" nor struck.
        rows = {i.id: i for i in (await db.execute(
            select(InviteRequest).where(
                InviteRequest.id.in_(recipient_ids),
                InviteRequest.status == "approved",
            )
        )).scalars().all()}
        for rid in recipient_ids:
            inv = rows.get(rid)
            if inv is None:
                results.append(UserAnnouncementSendItem(recipient_id=rid, sent=False, error="not found"))
                failed += 1
                continue
            strike_num = inv.finalize_strikes + 1 if counts_strike else None
            ok = await asyncio.to_thread(
                send_user_announcement_email, inv.email, None, body.template, body.body_text, strike_num
            )
            if ok and counts_strike:
                inv.finalize_strikes += 1
                inv.finalize_strike_last_at = now
                if inv.finalize_strikes >= MAX_ANNOUNCEMENT_STRIKES:
                    inv.finalize_removal_flagged = True
                await db.commit()
            if ok:
                results.append(UserAnnouncementSendItem(
                    recipient_id=rid, sent=True, strikes=inv.finalize_strikes, flagged=inv.finalize_removal_flagged))
                sent += 1
            else:
                results.append(UserAnnouncementSendItem(
                    recipient_id=rid, sent=False, strikes=inv.finalize_strikes,
                    flagged=inv.finalize_removal_flagged, error="send failed"))
                failed += 1
        await db.commit()
        return UserAnnouncementSendResult(sent=sent, failed=failed, results=results)

    # credentials / no_vehicle / custom → users
    field = {"credentials": "cred_strikes", "no_vehicle": "novehicle_strikes"}.get(body.template)
    last_field = {"credentials": "cred_strike_last_at", "no_vehicle": "novehicle_strike_last_at"}.get(body.template)
    # Re-apply the audience guard at send time (defense in depth): an account that was deactivated
    # or promoted to superuser after the admin loaded the list — or a crafted id — must never be
    # emailed or struck. A dropped id is reported as skipped, exactly like a missing one.
    rows = {u.id: u for u in (await db.execute(
        select(User).where(
            User.id.in_(recipient_ids),
            User.is_active.is_(True),
            User.is_superuser.is_(False),
        )
    )).scalars().all()}
    for rid in recipient_ids:
        u = rows.get(rid)
        if u is None:
            results.append(UserAnnouncementSendItem(recipient_id=rid, sent=False, error="not found"))
            failed += 1
            continue
        strike_num = (getattr(u, field) + 1) if (counts_strike and field) else None
        ok = await asyncio.to_thread(
            send_user_announcement_email, u.email, u.display_name, body.template, body.body_text, strike_num
        )
        if ok and counts_strike and field:
            setattr(u, field, getattr(u, field) + 1)
            setattr(u, last_field, now)
            if getattr(u, field) >= MAX_ANNOUNCEMENT_STRIKES:
                u.login_removal_flagged = True
                u.removal_reason = body.template
            await db.commit()
        strikes_now = getattr(u, field) if field else 0
        if ok:
            results.append(UserAnnouncementSendItem(
                recipient_id=rid, sent=True, strikes=strikes_now, flagged=u.login_removal_flagged))
            sent += 1
        else:
            results.append(UserAnnouncementSendItem(
                recipient_id=rid, sent=False, strikes=strikes_now,
                flagged=u.login_removal_flagged, error="send failed"))
            failed += 1
    await db.commit()
    return UserAnnouncementSendResult(sent=sent, failed=failed, results=results)
