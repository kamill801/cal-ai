from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date

from fastapi import APIRouter, Depends

from app.coach_routes import _not_found, _persistence_error, _validation_error, authorized_coach_repository
from app.coach_schemas import WorkoutPlanResponse, WorkoutRoutinesResponse
from app.services import training
from app.services.coach_common import CoachNotFoundError, CoachValidationError
from app.services.coach_repository import CoachRepository
from app.services.persistence import PersistenceError
from app.training_schemas import CatalogExercise, CustomExerciseRequest, ExerciseLibraryResponse, RoutineRequest, TrainingStatsResponse

router = APIRouter(prefix="/v1/profiles", tags=["training"])


@contextmanager
def training_errors() -> Iterator[None]:
    try:
        yield
    except CoachValidationError as exc:
        raise _validation_error(exc) from exc
    except CoachNotFoundError as exc:
        raise _not_found(exc) from exc
    except PersistenceError as exc:
        raise _persistence_error() from exc


@router.get("/{profile_id}/exercises", response_model=ExerciseLibraryResponse)
def get_exercises(profile_id: str, repository: CoachRepository = Depends(authorized_coach_repository)) -> ExerciseLibraryResponse:
    with training_errors():
        return training.exercise_library(profile_id, repository=repository)


@router.post("/{profile_id}/exercises", response_model=CatalogExercise)
def create_exercise(
    profile_id: str, payload: CustomExerciseRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> CatalogExercise:
    with training_errors():
        return training.add_custom_exercise(profile_id, payload, repository=repository)


@router.delete("/{profile_id}/exercises/{exercise_id}")
def remove_exercise(
    profile_id: str, exercise_id: str, repository: CoachRepository = Depends(authorized_coach_repository),
) -> dict[str, str]:
    with training_errors():
        training.delete_custom_exercise(profile_id, exercise_id, repository=repository)
        return {"exercise_id": exercise_id, "status": "deleted"}


@router.put("/{profile_id}/workout-plan/days/{day_id}", response_model=WorkoutPlanResponse)
def put_plan_day(
    profile_id: str, day_id: str, payload: RoutineRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> WorkoutPlanResponse:
    with training_errors():
        return training.update_plan_day(profile_id, day_id, payload, repository=repository)


@router.get("/{profile_id}/workout-routines", response_model=WorkoutRoutinesResponse)
def get_routines(profile_id: str, repository: CoachRepository = Depends(authorized_coach_repository)) -> WorkoutRoutinesResponse:
    with training_errors():
        return training.list_routines(profile_id, repository=repository)


@router.post("/{profile_id}/workout-routines", response_model=WorkoutRoutinesResponse)
def create_routine(
    profile_id: str, payload: RoutineRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> WorkoutRoutinesResponse:
    with training_errors():
        return training.save_routine(profile_id, payload, repository=repository)


@router.put("/{profile_id}/workout-routines/{routine_id}", response_model=WorkoutRoutinesResponse)
def put_routine(
    profile_id: str, routine_id: str, payload: RoutineRequest, repository: CoachRepository = Depends(authorized_coach_repository),
) -> WorkoutRoutinesResponse:
    with training_errors():
        return training.save_routine(profile_id, payload, repository=repository, routine_id=routine_id)


@router.delete("/{profile_id}/workout-routines/{routine_id}", response_model=WorkoutRoutinesResponse)
def remove_routine(
    profile_id: str, routine_id: str, repository: CoachRepository = Depends(authorized_coach_repository),
) -> WorkoutRoutinesResponse:
    with training_errors():
        return training.delete_routine(profile_id, routine_id, repository=repository)


@router.delete("/{profile_id}/workout-sessions/{session_id}")
def remove_session(
    profile_id: str, session_id: str, repository: CoachRepository = Depends(authorized_coach_repository),
) -> dict[str, str]:
    with training_errors():
        training.delete_workout_session(profile_id, session_id, repository=repository)
        return {"session_id": session_id, "status": "deleted"}


@router.get("/{profile_id}/training-stats", response_model=TrainingStatsResponse)
def get_training_stats(
    profile_id: str, end: date | None = None, repository: CoachRepository = Depends(authorized_coach_repository),
) -> TrainingStatsResponse:
    with training_errors():
        return training.training_stats(profile_id, repository=repository, end=end)
