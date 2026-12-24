from __future__ import annotations

import json
import os
import sqlite3
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from datetime import UTC, datetime
from functools import lru_cache, wraps
from pathlib import Path
from threading import local
from typing import Protocol, TypeVar

from pydantic import BaseModel

from app.coach_schemas import (
    BodyCheckInResponse,
    CoachProfile,
    WeightLogResponse,
    WellnessCheckInResponse,
    WorkoutPlanResponse,
    WorkoutSessionResponse,
)
from app.services.persistence import DEFAULT_API_DATA_PATH, PersistenceError


ModelT = TypeVar("ModelT", bound=BaseModel)


def now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="microseconds")


def one_connection(function: Callable[..., ModelT]) -> Callable[..., ModelT]:
    """Screens read many record kinds; opening a database connection for each one is the slow part."""

    @wraps(function)
    def wrapper(*args, **kwargs):
        scope = getattr(kwargs.get("repository"), "connection_scope", None)
        if scope is None:
            return function(*args, **kwargs)
        with scope():
            return function(*args, **kwargs)

    return wrapper


class CoachRepository(Protocol):
    def save_profile(self, profile: CoachProfile) -> CoachProfile: ...

    def get_profile(self, profile_id: str) -> CoachProfile | None: ...

    def list_profiles_for_owner(self, owner_id: str) -> list[CoachProfile]: ...

    def has_underage_profile(self, owner_id: str) -> bool: ...

    def save_weight_log(self, value: WeightLogResponse) -> WeightLogResponse: ...

    def list_weight_logs(self, profile_id: str) -> list[WeightLogResponse]: ...

    def save_wellness(self, value: WellnessCheckInResponse) -> WellnessCheckInResponse: ...

    def list_wellness(self, profile_id: str) -> list[WellnessCheckInResponse]: ...

    def save_body_check_in(self, value: BodyCheckInResponse) -> BodyCheckInResponse: ...

    def list_body_check_ins(self, profile_id: str) -> list[BodyCheckInResponse]: ...

    def save_workout_plan(self, value: WorkoutPlanResponse) -> WorkoutPlanResponse: ...

    def get_workout_plan(self, profile_id: str) -> WorkoutPlanResponse | None: ...

    def save_workout_session(self, value: WorkoutSessionResponse) -> WorkoutSessionResponse: ...

    def list_workout_sessions(self, profile_id: str) -> list[WorkoutSessionResponse]: ...

    def delete_profile(self, profile_id: str) -> bool: ...

    def save_record(self, kind: str, value: ModelT) -> ModelT: ...

    def replace_record(self, kind: str, value: ModelT) -> ModelT: ...

    def get_record(self, profile_id: str, kind: str, record_id: str, model: type[ModelT]) -> ModelT | None: ...

    def list_records(self, profile_id: str, kind: str, model: type[ModelT], *, latest: int | None = None) -> list[ModelT]: ...

    def count_records_since(self, profile_ids: list[str], kind: str, since_iso: str) -> int: ...

    def delete_record(self, profile_id: str, kind: str, record_id: str) -> bool: ...

    def delete_records(self, profile_id: str, kind: str) -> int: ...


class SqlCoachRepository:
    def __init__(self, location: str) -> None:
        self._location = location
        self._postgres = location.startswith(("postgres://", "postgresql://"))
        self._shared = local()
        self._ensure_schema()

    def save_profile(self, profile: CoachProfile) -> CoachProfile:
        with self._connection() as conn:
            conn.execute(
                self._sql(
                    "insert into coach_profiles (profile_id, payload_json, created_at, updated_at) values (?, ?, ?, ?) "
                    "on conflict(profile_id) do update set payload_json = excluded.payload_json, updated_at = excluded.updated_at"
                ),
                (profile.profile_id, self._dump(profile), profile.created_at, now_iso()),
            )
        return profile

    def get_profile(self, profile_id: str) -> CoachProfile | None:
        with self._connection() as conn:
            row = conn.execute(self._sql("select payload_json from coach_profiles where profile_id = ?"), (profile_id,)).fetchone()
        return CoachProfile.model_validate_json(row["payload_json"]) if row else None

    def list_profiles_for_owner(self, owner_id: str) -> list[CoachProfile]:
        owner_filter = (
            "payload_json::jsonb ->> 'owner_id' = ?"
            if self._postgres
            else "json_extract(payload_json, '$.owner_id') = ?"
        )
        with self._connection() as conn:
            rows = conn.execute(
                self._sql(f"select payload_json from coach_profiles where {owner_filter} order by created_at, profile_id"),
                (owner_id,),
            ).fetchall()
        return [CoachProfile.model_validate_json(row["payload_json"]) for row in rows]

    def has_underage_profile(self, owner_id: str) -> bool:
        owner_filter = (
            "payload_json::jsonb ->> 'owner_id' = ?"
            if self._postgres
            else "json_extract(payload_json, '$.owner_id') = ?"
        )
        age_filter = (
            "cast(payload_json::jsonb -> 'onboarding' ->> 'age' as numeric) < 18"
            if self._postgres
            else "cast(json_extract(payload_json, '$.onboarding.age') as real) < 18"
        )
        with self._connection() as conn:
            if self._postgres:
                conn.execute("select set_config('statement_timeout', '2000', true)")
                conn.execute("select set_config('lock_timeout', '2000', true)")
            else:
                conn.execute("pragma busy_timeout = 2000")
            # Any owned underage record wins, even after newer adult onboarding.
            row = conn.execute(
                self._sql(f"select 1 as underage from coach_profiles where {owner_filter} and {age_filter} limit 1"),
                (owner_id,),
            ).fetchone()
        return row is not None

    def save_weight_log(self, value: WeightLogResponse) -> WeightLogResponse:
        return self._save_event("weight", value)

    def list_weight_logs(self, profile_id: str) -> list[WeightLogResponse]:
        return self._list_events(profile_id, "weight", WeightLogResponse)

    def save_wellness(self, value: WellnessCheckInResponse) -> WellnessCheckInResponse:
        return self._save_event("wellness", value)

    def list_wellness(self, profile_id: str) -> list[WellnessCheckInResponse]:
        return self._list_events(profile_id, "wellness", WellnessCheckInResponse)

    def save_body_check_in(self, value: BodyCheckInResponse) -> BodyCheckInResponse:
        return self._save_event("body", value)

    def list_body_check_ins(self, profile_id: str) -> list[BodyCheckInResponse]:
        return self._list_events(profile_id, "body", BodyCheckInResponse)

    def save_workout_plan(self, value: WorkoutPlanResponse) -> WorkoutPlanResponse:
        with self._connection() as conn:
            conn.execute(
                self._sql(
                    "insert into workout_plans (plan_id, profile_id, payload_json, created_at) values (?, ?, ?, ?) "
                    "on conflict(profile_id) do update set plan_id = excluded.plan_id, payload_json = excluded.payload_json, created_at = excluded.created_at"
                ),
                (value.id, value.profile_id, self._dump(value), value.generated_at),
            )
        return value

    def get_workout_plan(self, profile_id: str) -> WorkoutPlanResponse | None:
        with self._connection() as conn:
            row = conn.execute(self._sql("select payload_json from workout_plans where profile_id = ?"), (profile_id,)).fetchone()
        return WorkoutPlanResponse.model_validate_json(row["payload_json"]) if row else None

    def save_workout_session(self, value: WorkoutSessionResponse) -> WorkoutSessionResponse:
        return self._save_event("workout", value)

    def list_workout_sessions(self, profile_id: str) -> list[WorkoutSessionResponse]:
        return self._list_events(profile_id, "workout", WorkoutSessionResponse)

    def delete_profile(self, profile_id: str) -> bool:
        with self._connection() as conn:
            existing = conn.execute(
                self._sql("select profile_id from coach_profiles where profile_id = ?"),
                (profile_id,),
            ).fetchone()
            if existing is None:
                return False
            conn.execute(self._sql("delete from coach_events where profile_id = ?"), (profile_id,))
            conn.execute(self._sql("delete from workout_plans where profile_id = ?"), (profile_id,))
            conn.execute(self._sql("delete from coach_profiles where profile_id = ?"), (profile_id,))
        return True

    # Newer record kinds share coach_events, so account and profile deletion already cover them.
    def save_record(self, kind: str, value: ModelT) -> ModelT:
        return self._save_event(kind, value)

    def replace_record(self, kind: str, value: ModelT) -> ModelT:
        with self._connection() as conn:
            conn.execute(
                self._sql(
                    "insert into coach_events (event_id, profile_id, event_type, payload_json, created_at) values (?, ?, ?, ?, ?) "
                    "on conflict(event_id) do update set payload_json = excluded.payload_json "
                    "where coach_events.profile_id = excluded.profile_id and coach_events.event_type = excluded.event_type"
                ),
                (str(getattr(value, "id")), str(getattr(value, "profile_id")), kind, self._dump(value), str(getattr(value, "created_at"))),
            )
        return value

    def get_record(self, profile_id: str, kind: str, record_id: str, model: type[ModelT]) -> ModelT | None:
        with self._connection() as conn:
            row = conn.execute(
                self._sql("select payload_json from coach_events where event_id = ? and profile_id = ? and event_type = ?"),
                (record_id, profile_id, kind),
            ).fetchone()
        return model.model_validate_json(row["payload_json"]) if row else None

    def list_records(self, profile_id: str, kind: str, model: type[ModelT], *, latest: int | None = None) -> list[ModelT]:
        if latest is None:
            return self._list_events(profile_id, kind, model)
        with self._connection() as conn:
            rows = conn.execute(
                self._sql(
                    "select payload_json from coach_events where profile_id = ? and event_type = ? "
                    "order by created_at desc, event_id desc limit ?"
                ),
                (profile_id, kind, latest),
            ).fetchall()
        return [model.model_validate_json(row["payload_json"]) for row in reversed(rows)]

    def count_records_since(self, profile_ids: list[str], kind: str, since_iso: str) -> int:
        if not profile_ids:
            return 0
        marks = ", ".join("?" for _ in profile_ids)
        with self._connection() as conn:
            row = conn.execute(
                self._sql(f"select count(*) as total from coach_events where profile_id in ({marks}) and event_type = ? and created_at >= ?"),
                (*profile_ids, kind, since_iso),
            ).fetchone()
        return int(row["total"])

    def delete_record(self, profile_id: str, kind: str, record_id: str) -> bool:
        with self._connection() as conn:
            cursor = conn.execute(
                self._sql("delete from coach_events where event_id = ? and profile_id = ? and event_type = ?"),
                (record_id, profile_id, kind),
            )
        return cursor.rowcount > 0

    def delete_records(self, profile_id: str, kind: str) -> int:
        with self._connection() as conn:
            cursor = conn.execute(
                self._sql("delete from coach_events where profile_id = ? and event_type = ?"), (profile_id, kind)
            )
        return max(0, cursor.rowcount)

    def _save_event(self, event_type: str, value: ModelT) -> ModelT:
        event_id = str(getattr(value, "id"))
        profile_id = str(getattr(value, "profile_id"))
        created_at = str(getattr(value, "created_at"))
        with self._connection() as conn:
            conn.execute(
                self._sql("insert into coach_events (event_id, profile_id, event_type, payload_json, created_at) values (?, ?, ?, ?, ?)"),
                (event_id, profile_id, event_type, self._dump(value), created_at),
            )
        return value

    def _list_events(self, profile_id: str, event_type: str, model: type[ModelT]) -> list[ModelT]:
        with self._connection() as conn:
            rows = conn.execute(
                self._sql("select payload_json from coach_events where profile_id = ? and event_type = ? order by created_at, event_id"),
                (profile_id, event_type),
            ).fetchall()
        return [model.model_validate_json(row["payload_json"]) for row in rows]

    def _ensure_schema(self) -> None:
        statements = (
            "create table if not exists coach_profiles (profile_id text primary key, payload_json text not null, created_at text not null, updated_at text not null)",
            "create table if not exists coach_events (event_id text primary key, profile_id text not null, event_type text not null, payload_json text not null, created_at text not null)",
            "create index if not exists coach_events_profile_type_idx on coach_events(profile_id, event_type, created_at)",
            "create table if not exists workout_plans (plan_id text not null, profile_id text primary key, payload_json text not null, created_at text not null)",
        )
        if not self._postgres and self._location != ":memory:":
            Path(self._location).parent.mkdir(parents=True, exist_ok=True)
        with self._connection() as conn:
            for statement in statements:
                conn.execute(statement)

    @contextmanager
    def connection_scope(self) -> Iterator[None]:
        """Reuse one connection in this thread. Every statement block still commits on its own."""
        if getattr(self._shared, "connection", None) is not None:
            yield
            return
        with self._open_connection() as conn:
            self._shared.connection = conn
            try:
                yield
            finally:
                self._shared.connection = None

    @contextmanager
    def _connection(self) -> Iterator[object]:
        shared = getattr(self._shared, "connection", None)
        if shared is None:
            with self._open_connection() as conn:
                yield conn
            return
        try:
            yield shared
            shared.commit()
        except BaseException:
            shared.rollback()
            raise

    @contextmanager
    def _open_connection(self) -> Iterator[object]:
        if not self._postgres:
            try:
                with sqlite3.connect(self._location) as conn:
                    conn.row_factory = sqlite3.Row
                    yield conn
                return
            except sqlite3.Error as exc:
                raise PersistenceError("persistence_unavailable") from exc
        try:
            import psycopg
            from psycopg.rows import dict_row
        except ImportError as exc:
            raise PersistenceError("persistence_unavailable") from exc
        try:
            # Pooled Neon connections move between servers, so never rely on prepared statements.
            with psycopg.connect(self._location, row_factory=dict_row, prepare_threshold=None) as conn:
                yield conn
        except psycopg.Error as exc:
            raise PersistenceError("persistence_unavailable") from exc

    def _sql(self, statement: str) -> str:
        return statement.replace("?", "%s") if self._postgres else statement

    @staticmethod
    def _dump(value: BaseModel) -> str:
        return json.dumps(value.model_dump(mode="json"), ensure_ascii=False, sort_keys=True)


def _coach_repository_location(env: Mapping[str, str]) -> str:
    return env.get("DATABASE_URL") or env.get("CAL_AI_API_DATA_PATH") or str(DEFAULT_API_DATA_PATH)


@lru_cache(maxsize=8)
def _coach_repository_for_location(location: str) -> CoachRepository:
    return SqlCoachRepository(location)


def _create_coach_repository(env: Mapping[str, str]) -> CoachRepository:
    return _coach_repository_for_location(_coach_repository_location(env))


def get_coach_repository(environ: dict[str, str] | None = None) -> CoachRepository:
    return _create_coach_repository(os.environ if environ is None else environ)
