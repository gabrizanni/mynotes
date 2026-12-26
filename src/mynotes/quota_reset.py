"""When an agent's own words say that its quota comes back."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re
from zoneinfo import ZoneInfo

AGAIN = r'(?:reset\w*|try again|retry|available|refresh\w*)'
UNITS = {'d': 86400, 'h': 3600, 'm': 60, 's': 1}
LENGTH = re.compile(AGAIN + r'\D{0,20}?\b(?:in|after)\s+((?:\d+(?:\.\d+)?\s*[a-z]+[\s,]*(?:and\s+)?)+)', re.I)
MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split()
WEEK = 'mon tue wed thu fri sat sun'.split()
CLOCK = re.compile(AGAIN + r'\s*(?:at|on)?\s*(?:(?P<week>' + '|'.join(WEEK) + r')[a-z]*\.?,?\s+(?:at\s+)?)?(?:(?P<month>' + '|'.join(MONTHS) + r')[a-z]*\.?\s+(?P<day>\d{1,2})(?:st|nd|rd|th)?,?\s*'
                   r'(?:(?P<year>\d{4}),?\s*)?(?:at\s+)?)?(?P<hour>\d{1,2})(?::(?P<minute>\d\d))?\s*(?P<half>[ap]\.?m\b)?\.?\s*(?:\((?P<zone>[\w/+-]+)\))?', re.I)
STAMP = re.compile(r'(?:\||resets?_?at\W{1,4})(\d{10})\b', re.I)


def quota_returns(said: str, when: datetime) -> datetime | None:
    """`3h24m`, `resets 3pm (Europe/Rome)`, `resets Mon 12:00am`, `try again at Dec 26th, 2026 3:45 PM`: read at `when`. None if it does not say."""
    try:
        found = _read(said, when)
    except (ValueError, KeyError, OSError, OverflowError):  # An hour, a date or a zone that does not exist.
        return None
    return found if found and timedelta(0) < found - when < timedelta(days=40) else None


def _read(said, when):
    if stamp := STAMP.search(said):
        return datetime.fromtimestamp(int(stamp[1]), timezone.utc)
    if length := LENGTH.search(said):
        parts = re.findall(r'(\d+(?:\.\d+)?)\s*([a-z]+)', length[1], re.I)
        seconds = sum(float(number) * UNITS.get(unit[0].lower(), 0) for number, unit in parts if not unit.lower().startswith('mo'))
        return when + timedelta(seconds=seconds) if seconds else None
    clock = CLOCK.search(said)
    if not clock or not (clock['half'] or clock['minute']) or clock['half'] and not 1 <= int(clock['hour']) <= 12:
        return None
    zone = ZoneInfo(clock['zone']) if clock['zone'] else None
    here = when.astimezone(zone)
    hour = int(clock['hour']) % 12 + (12 if clock['half'][0].lower() == 'p' else 0) if clock['half'] else int(clock['hour'])
    day = here.replace(hour=hour, minute=int(clock['minute'] or 0), second=0, microsecond=0, tzinfo=None)
    if clock['month']:
        day = day.replace(month=MONTHS.index(clock['month'].lower()) + 1, day=int(clock['day']), year=int(clock['year'] or here.year))
        if not clock['year'] and day < here.replace(tzinfo=None):
            day = day.replace(year=here.year + 1)
    elif clock['week']:
        day += timedelta(days=(WEEK.index(clock['week'].lower()) - day.weekday()) % 7)
        if day <= here.replace(tzinfo=None):
            day += timedelta(days=7)
    elif day <= here.replace(tzinfo=None):
        day += timedelta(days=1)
    return day.replace(tzinfo=zone).astimezone(timezone.utc) if zone else day.astimezone(timezone.utc)


def in_words(returns: datetime, now: datetime) -> str:
    here, today = returns.astimezone(), now.astimezone().date()
    if returns <= now:
        return 'La quota dell’assistente AI era finita: a quest’ora dovrebbe essere tornata.'
    day = {0: '', 1: 'domani '}.get((here.date() - today).days, f'il {here:%d/%m} ')
    return f'La quota dell’assistente AI è finita: torna {day}alle {here:%H:%M}.'
