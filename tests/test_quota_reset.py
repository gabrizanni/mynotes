"""One row, one way an agent says when its quota is back."""
from datetime import datetime, timezone

import pytest

from mynotes.quota_reset import in_words, quota_returns

NOW = datetime(2026, 12, 24, 10, 0, tzinfo=timezone.utc)  # 11:00 in Rome


@pytest.mark.parametrize('said,returns', [
    ('RESOURCE_EXHAUSTED: You have reached your quota limit. Resets in 3h', '2026-12-24T13:00'),
    ('Your quota will reset after 3h24m12s.', '2026-12-24T13:24'),
    ("You've hit your usage limit. Upgrade to Pro or try again in 2 days 3 hours 5 minutes.", '2026-12-26T13:05'),
    ("You've hit your usage limit. Try again at Dec 26th, 2026 3:45 PM (Europe/Rome).", '2026-12-26T14:45'),
    ("You've hit your limit \u00b7 resets 3pm (Europe/Rome)", '2026-12-24T14:00'),
    ("You've hit your weekly limit \u00b7 resets Mon 12:00am (Europe/Rome)", '2026-12-27T23:00'),  # Claude Code's documentation.
    ("You've hit your weekly limit \u00b7 resets Thu 9am (Europe/Rome)", '2026-12-31T08:00'),  # Thursday is today, 9 has passed.
    ('Your limit will reset at 9am (Europe/Rome).', '2026-12-25T08:00'),  # Already past today.
    ('Weekly limit reached, resets Jan 2 at 12am (Europe/Rome)', '2027-01-01T23:00'),
    ('Claude AI usage limit reached|1798113600', '2026-12-24T12:00'),
    ('Rate limit exceeded, retry after 30 seconds', '2026-12-24T10:00'),
    ('You have reached your quota limit.', None),
    ('Resets 3 of your settings', None),
    ('resets 31pm', None),
    ('resets 3pm (Mars/Olympus)', None),
    ('try again in 900 days', None),
])
def test_when_the_quota_is_back(said, returns):
    found = quota_returns(said, NOW)
    assert (found and f'{found:%Y-%m-%dT%H:%M}') == returns


def test_the_student_reads_an_hour_never_a_code():
    said = in_words(quota_returns('Resets in 3h', NOW), NOW)
    assert said.startswith('La quota dell\u2019assistente AI è finita: torna ') and 'alle ' in said
    assert 'dovrebbe essere tornata' in in_words(NOW, NOW)
