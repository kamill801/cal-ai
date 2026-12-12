"""The same retry contract against the isolated PostgreSQL fixture."""
from test_account_deletion import admin  # noqa: F401 - pytest fixture
from test_account_deletion_postgres import postgres  # noqa: F401 - pytest fixture
from test_meal_journey import journey, test_lost_save_response_can_be_retried_without_a_second_meal as assert_save_retry  # noqa: F401


def test_real_postgres_concurrent_meal_save_and_retry(postgres, journey):
    assert_save_retry(journey)
