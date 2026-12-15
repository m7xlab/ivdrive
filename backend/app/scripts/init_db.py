import asyncio
import os
import sys

# Ensure the app can be imported
sys.path.append(os.getcwd())

from app.database import engine
from app.models.base import Base
from app.services.ai_seed import ensure_ai_defaults
from app.services.battery_seed import ensure_battery_defaults
from app.services.schema_ensure import ensure_trip_edit_schema

async def init_db():
    async with engine.begin() as conn:
        print("Creating all tables from models...")
        await conn.run_sync(Base.metadata.create_all)
        if await ensure_ai_defaults(conn):
            print("AI tier defaults ensured.")
        if await ensure_battery_defaults(conn):
            print("Battery Passport tier defaults ensured.")
    # Tables that exist only as migration DDL (the documented next step, `alembic stamp head`,
    # records the migrations without running them): the same startup repair the API runs.
    if not await ensure_trip_edit_schema(engine):
        raise SystemExit("Could not create the migration-only tables; see the log above.")
    print("Database initialized successfully.")

if __name__ == "__main__":
    asyncio.run(init_db())
