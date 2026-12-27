"""Local classification and complete-calendar ingestion; no model calls."""
from __future__ import annotations

import copy
import hashlib
import json
import re
import unicodedata
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from icalendar.timezone.windows_to_olson import WINDOWS_TO_OLSON

from .capture import CaptureError, iso, lesson_number, normalize_event, teaching_period, timestamp

UNTITLED = "Lezione senza titolo"
NOT_A_LESSON = "Non è una lezione dei tuoi corsi: non si registra."
# Why an event was left out: the code for the apps, the sentence for the student.
LEFT_OUT = {
    "ALL_DAY_EVENT": "Dura tutto il giorno: non c’è un’ora in cui cominciare a registrare.",
    "INVALID_START": "Nel calendario manca l’ora di inizio, o non è valida.",
    "MISSING_END": "Nel calendario manca l’ora di fine.",
    "INVALID_END": "Nel calendario l’ora di fine non è valida.",
    "INVALID_TIMEZONE": "Il fuso orario non è riconosciuto, oppure quell’ora non esiste per il cambio dell’ora.",
    "INVALID_DURATION": "Dura più di dodici ore, il massimo per una registrazione.",
    "INVALID_RECURRENCE": "Il calendario la ripete in un modo che non si riesce a leggere.",
    "INVALID_EVENT": "Nel calendario ha dati che non si riescono a leggere.",
    "UNKNOWN_COURSE": "Il suo corso non c’è più in MyNotes.",
}


def known_zone(name):
    """The zone a calendar means: by its IANA name, also at the end of a path, or by the name Windows gives it."""
    parts = name.split("/")
    for candidate in (name, WINDOWS_TO_OLSON.get(name), "/".join(parts[-3:]), "/".join(parts[-2:])):
        try:
            if candidate:
                return ZoneInfo(candidate)
        except (KeyError, ValueError, OSError):
            continue
    return None


def prepare_event_timezones(component, fallback):
    """Localize before recurrence/window filtering and reject silent TZID fallback."""
    start = component.get("DTSTART")
    for name in ("DTSTART", "DTEND", "RECURRENCE-ID", "RDATE", "EXDATE"):
        properties = component.get(name)
        if properties is None:
            continue
        for prop in properties if isinstance(properties, list) else [properties]:
            explicit = prop.params.get("TZID")
            written = str(explicit) if explicit else fallback
            zone = known_zone(written)
            for item in getattr(prop, "dts", [prop]):
                value = getattr(item, "dt", None)
                if not isinstance(value, datetime):
                    continue
                if zone is None:
                    if value.tzinfo is None:
                        raise CaptureError("Unknown event timezone: " + written)
                    continue  # The calendar describes this zone itself.
                if value.tzinfo is None or explicit:
                    # An unqualified repeated/skipped local hour is unsafe for
                    # recording. A UTC instant remains an unambiguous input.
                    timestamp(value.replace(tzinfo=None), zone.key)
                if value.tzinfo is None or explicit and written != zone.key:
                    item.dt = value.replace(tzinfo=zone)
                    prop.params["TZID"] = zone.key
    if start is not None and start.params.get("TZID"):
        zone = known_zone(str(start.params["TZID"]))
        return zone.key if zone else fallback
    value = component.decoded("DTSTART", None)
    return "UTC" if isinstance(value, datetime) and value.tzinfo is not None else fallback


def include_last_day(component, zone):
    """A series that ends on a day, written without a time, has the lesson of that day too."""
    rules = component.get("RRULE", [])
    for rule in rules if isinstance(rules, list) else [rules]:
        if "UNTIL" in rule:
            rule["UNTIL"] = [value if isinstance(value, datetime) else timestamp(datetime.combine(value, time(23, 59, 59)), zone) for value in rule["UNTIL"]]


def one_line(component):
    """The title of an event: calendars also write it on several lines."""
    return re.sub(r"[\x00-\x1f]+", " ", str(component.get("SUMMARY", ""))).strip()


def first_moment(component, fallback):
    """When an event that is left out begins, as far as its calendar says: an instant, a day, or None."""
    try:
        start = component.decoded("DTSTART")
        return iso(timestamp(start, fallback)) if isinstance(start, datetime) else start.isoformat()
    except (AttributeError, KeyError, ValueError, TypeError):
        return None


def shared_uids(calendar, fallback):
    """UIDs that a calendar gives to separate lessons, as one for each course. Another SEQUENCE alone is a new version of the same event."""
    starts = {}
    for component in calendar.walk("VEVENT"):
        if "RECURRENCE-ID" not in component and "DTSTART" in component:
            starts.setdefault((str(component.get("UID", "")), str(component.get("SEQUENCE", 0))), set()).add(first_moment(component, fallback))
    return {uid for (uid, _), moments in starts.items() if len(moments) > 1}


def title_key(value):
    return " ".join(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold(), re.UNICODE))


# The number of one lesson, which changes along a series: "Analisi 2" is a name, "Lezione 2" is not.
LESSON_WORD = re.compile(r"\b(?:L|Lesson\s*|Lecture\s*|Lezione\s*|Session\s*)\d{1,3}\b", re.I)


def name_key(title):
    """The same for every event of a series, whatever the number of the lesson."""
    return title_key(LESSON_WORD.sub(" ", title)) or title_key(re.sub(r"\d", " ", title)) or title.strip()


def series_name(title):
    """The title that a series shares, to be shown."""
    return re.sub(r"\(\s*\)|\[\s*\]|\s+", " ", LESSON_WORD.sub(" ", title)).strip(" -–—:·,|") or title


def named_rule(source, title):
    """What the student said of this name in this calendar: `courseCode` is None when it is not a lesson."""
    named = [m for m in source.get("mappings", []) if m.get("exact")]
    name = name_key(title) if named else None
    return next((m for m in named if name_key(m["match"]) == name), None)


def with_rule(mappings, rule):
    """The rules of a calendar with this one: it takes the place of what was said before of the same name."""
    name = name_key(rule["match"])
    return [m for m in mappings if m["match"] != rule["match"] and not (m.get("exact") and name_key(m["match"]) == name)] + [rule]


def contains(title, phrase):
    haystack, needle = title_key(title), title_key(phrase)
    return bool(needle) and f" {needle} " in f" {haystack} "


def starts_words(title, text):
    """What a search of the student finds: the words typed, the last one also only begun."""
    haystack, needle = title_key(title), title_key(text)
    return bool(needle) and f" {needle}" in f" {haystack}"


def classify(title, source, courses, details):
    said = named_rule(source, title)
    if said and (said["courseCode"] is None or said["courseCode"] in courses):
        return said["courseCode"], [said["courseCode"]] if said["courseCode"] else []
    rules = [(m["match"], m["courseCode"], starts_words if m.get("search") else contains)
             for m in source.get("mappings", []) if not m.get("exact") and m["courseCode"] in courses]
    known = details or [{"code": c, "name": c} for c in courses]
    # The name of a course is only its own, also when it is still the code of one that had it before.
    real = {title_key(c["name"]) for c in known}
    names = [(c["name"], c["code"]) for c in known]
    names += [(other, c["code"]) for c in known for other in [c["code"], *c.get("aliases", [])] if title_key(other) not in real]
    found = [(phrase, finds) for phrase, _, finds in rules if finds(title, phrase)] + [(phrase, contains) for phrase, _ in names if contains(title, phrase)]
    # "Economia" says nothing of a title that has the whole "Economia aziendale".
    whole = {phrase for phrase, finds in found if not any(finds(longer, phrase) and not finds(phrase, longer) for longer, _ in found)}
    ruled = [(code, finds) for phrase, code, finds in rules if phrase in whole and finds(title, phrase)]
    # Of two searches that find the same name the later one counts: that is how a student corrects the first.
    searched = [code for code, finds in ruled if finds is starts_words]
    candidates = set(searched[-1:]) or {code for code, _ in ruled} or {code for phrase, code in names if phrase in whole}
    ordered = sorted(candidates & courses)
    return (ordered[0] if len(ordered) == 1 else None), ordered


def association_state(course, candidates):
    return "resolved" if course else "ambiguous" if candidates else "pending"


def recognize_again(events, source, details, now):
    """The courses that the next reading would give to the lessons still to come: a new rule does not wait for the network."""
    mine = [event for event in events if event["sourceID"] == source["sourceID"]]
    ahead = [event for event in mine if event.get("recordingID") and event["startsAt"] > now]
    for event in ahead:
        course, candidates = classify(event["title"], source, {c["code"] for c in details}, details)
        number = official_number(event["title"], next((c for c in details if c["code"] == course), None))
        event.update(courseCode=course, lessonNumber=number, associationState=association_state(course, candidates), candidateCourses=candidates)
    leave_repeated_numbers(mine, {event["id"] for event in mine} - {event["id"] for event in ahead})


def leave_out_what_is_no_lesson(events, config, keep):
    """Only lessons are recorded: what a calendar has besides them stays in sight, and one event can still be recorded (`keep`).

    `all_timed` calendars record every event, except the names that the student said are not lessons.
    """
    sources = {source["sourceID"]: source for source in config.get("sources", [])}
    for event in events:
        source = sources.get(event["sourceID"])
        if source is None or event["eligibility"] != "SCHEDULED" or event["id"] in keep:
            continue
        said = named_rule(source, event["title"])
        excluded = said is not None and said["courseCode"] is None
        # An event of an older `mapped` calendar always has a course: there the rule alone decides.
        if event["courseCode"] is not None and (event.get("recordingID") or not excluded):
            continue
        if excluded or source.get("importMode", "mapped") != "all_timed":
            event.update(eligibility="CANCELLED", reasonCode="NOT_A_LESSON", reason=NOT_A_LESSON)


def all_timed_events(data, source, old, courses, *, course_details=None, report=None, now=None):
    import icalendar
    import recurring_ical_events

    calendar = icalendar.Calendar.from_ical(data)
    if calendar.name != "VCALENDAR" or calendar.errors:
        raise CaptureError("A questo indirizzo non c’è un calendario: copia il link di sottoscrizione iCal.")
    summary = {"imported": 0, "recognizedCourses": 0, "pending": 0, "excluded": 0, "issues": []}
    valid = []
    cancelled_uids, cancelled_instances = set(), set()
    invalid_uids = {}
    invalid_instances = {}
    uids = {str(component.get("UID", "")) for component in calendar.walk("VEVENT")}
    shared = shared_uids(calendar, source["timezone"])
    recurring_uids = shared | {str(c.get("UID", "")) for c in calendar.subcomponents if "RRULE" in c or "RDATE" in c or "RECURRENCE-ID" in c}

    def issue(uid, title, code, component=None):
        # A cancellation identifies what to stop through UID/RECURRENCE-ID;
        # RFC cancellation tombstones need not repeat start/end properties.
        if uid and component is not None and str(component.get("STATUS", "")).upper() == "CANCELLED":
            if "RECURRENCE-ID" not in component and uid in cancelled_uids:
                return
            try:
                occurrence = iso(timestamp(component.decoded("RECURRENCE-ID"), source["timezone"]))
                if (uid, occurrence) in cancelled_instances:
                    return
            except (ValueError, TypeError, KeyError):
                pass
        summary["excluded"] += 1
        reason = LEFT_OUT[code]
        summary["issues"].append({"uid": uid, "title": title, "code": code, "reason": reason, "startsAt": first_moment(component, source["timezone"]),
                                  "repeats": component is not None and any(key in component for key in ("RRULE", "RDATE"))})
        if uid:
            if component is not None and "RECURRENCE-ID" in component:
                try:
                    occurrence = iso(timestamp(component.decoded("RECURRENCE-ID"), source["timezone"]))
                    invalid_instances[(uid, occurrence)] = (code, reason)
                    return
                except (ValueError, TypeError, KeyError):
                    pass
            if uid not in shared:
                invalid_uids[uid] = (code, reason)

    for component in calendar.subcomponents:
        if component.name != "VEVENT":
            valid.append(component)
            continue
        uid, title = str(component.get("UID", "")), one_line(component)
        if str(component.get("STATUS", "")).upper() == "CANCELLED":
            occurrence = "RECURRENCE-ID" if "RECURRENCE-ID" in component else "DTSTART"
            if "RECURRENCE-ID" in component or uid in shared and "DTSTART" in component:
                try:
                    cancelled_instances.add((uid, iso(timestamp(component.decoded(occurrence), source["timezone"]))))
                except (ValueError, TypeError):
                    pass
            else:
                cancelled_uids.add(uid)
        dtstart = component.decoded("DTSTART", None)
        if dtstart is not None and not isinstance(dtstart, datetime):
            issue(uid, title, "ALL_DAY_EVENT", component)
            continue
        if not uid or dtstart is None:
            issue(uid, title, "INVALID_START" if uid else "INVALID_EVENT", component)
            continue
        try:
            include_last_day(component, prepare_event_timezones(component, source["timezone"]))
        except (ValueError, TypeError, KeyError):
            issue(uid, title, "INVALID_TIMEZONE", component)
            continue
        if component.errors:
            code = "INVALID_RECURRENCE" if any(key in component for key in ("RRULE", "RDATE", "RECURRENCE-ID")) else "INVALID_EVENT"
            issue(uid, title, code, component)
            continue
        if "DTEND" not in component and "DURATION" not in component:
            issue(uid, title, "MISSING_END", component)
            continue
        # Validate source values before recurrence expansion. The library may
        # otherwise repair a negative window into an apparently valid event.
        try:
            window_start = timestamp(dtstart, source["timezone"])
        except (ValueError, TypeError, KeyError):
            issue(uid, title, "INVALID_START", component)
            continue
        try:
            if "DTEND" in component:
                window_end = timestamp(component.decoded("DTEND"), source["timezone"])
            else:
                duration = component.decoded("DURATION")
                if not isinstance(duration, timedelta):
                    raise CaptureError("Invalid duration")
                window_end = window_start + duration
            if window_end <= window_start:
                raise CaptureError("Invalid end")
        except (ValueError, TypeError, KeyError):
            issue(uid, title, "INVALID_END", component)
            continue
        if window_end - window_start > timedelta(hours=12):
            issue(uid, title, "INVALID_DURATION", component)
            continue
        valid.append(component)
    calendar.subcomponents = valid
    start, end = teaching_period(source)
    # Expand a UID (master plus overrides) independently: one broken recurrence
    # must not prevent unrelated valid lectures from reaching the recorder.
    expanded = []
    groups = {}
    for component in valid:
        if component.name == "VEVENT":
            groups.setdefault(str(component.get("UID", "")), []).append(component)
    for uid, components in groups.items():
        changes = [c for c in components if "RECURRENCE-ID" in c]
        for lesson in [[c, *changes] for c in components if "RECURRENCE-ID" not in c] if uid in shared else [components]:
            group = copy.copy(calendar)
            group.subcomponents = copy.deepcopy([c for c in valid if c.name != "VEVENT"] + lesson)
            try:
                expanded.extend(sorted(recurring_ical_events.of(group).between(start, end), key=lambda c: timestamp(c.decoded("DTSTART"), source["timezone"])))
            except (ValueError, TypeError, KeyError, OverflowError):
                issue(uid, one_line(lesson[0]), "INVALID_RECURRENCE", lesson[0])
    previous = {e["id"]: e for e in old if e["sourceID"] == source["sourceID"]}
    latest = sorted(previous.values(), key=lambda e: e["eligibility"] in {"SCHEDULED", "CONFLICT"})
    known = {(e.get("calendarUID"), e.get("originalOccurrence")): e["id"] for e in latest}
    gone = gone_events(latest, uids)
    now = iso(now or datetime.now(UTC))
    events, recognized, seen, used, begun = [], set(), set(), set(), set()
    for component in expanded:
        uid, title = str(component.get("UID", "")), one_line(component)
        dtstart, dtend = component.decoded("DTSTART", None), component.decoded("DTEND", None)
        original = component.decoded("RECURRENCE-ID", dtstart)
        identity, code = None, "INVALID_EVENT"
        try:
            moments = tuple(iso(timestamp(value, source["timezone"])) for value in (original, dtstart))
            if (uid, moments) in seen:
                continue
            seen.add((uid, moments))
            # After a change of "this and the following" every lesson names the first one: then its own start tells it apart.
            for moment in moments:
                occurrence = moment if uid in recurring_uids else "single"
                identity = known.get((uid, moment), source["sourceID"] + ":" + uid + ":" + occurrence)
                if identity not in used:
                    break
            else:
                continue
            used.add(identity)
            is_cancelled = uid in cancelled_uids or (uid, moment) in cancelled_instances
            blocked = invalid_instances.get((uid, moment)) or invalid_uids.get(uid)
            if blocked and not is_cancelled:
                # Removing an invalid override must not restore the master's
                # old occurrence as a new, apparently usable lecture.
                if identity in previous:
                    code, reason = blocked
                    events.append({**previous[identity], "eligibility": "NEEDS_REVIEW", "reason": reason, "reasonCode": code})
                continue
            code = "INVALID_END"
            if not isinstance(dtend, datetime):
                raise CaptureError(LEFT_OUT[code])
            code = "INVALID_TIMEZONE"
            event_zone = prepare_event_timezones(component, source["timezone"])
            code = "INVALID_END"
            window_start, window_end = timestamp(dtstart, source["timezone"]), timestamp(dtend, source["timezone"])
            if window_end <= window_start:
                raise CaptureError(LEFT_OUT[code])
            code = "INVALID_DURATION"
            if window_end - window_start > timedelta(hours=12):
                raise CaptureError(LEFT_OUT[code])
            same = gone.get((iso(window_start), iso(window_end), title or UNTITLED))
            if same and identity not in previous:
                identity = same.pop()
            prior = previous.get(identity)
            course, candidates = classify(title, source, courses, course_details)
            detail = next((c for c in (course_details or []) if c['code'] == course), None)
            number = official_number(title, detail)
            if prior and prior.get("courseCode") is not None:
                # Independent identities are safe to reclassify. Explicit links
                # live in associations.json and are applied after ingestion.
                # Legacy course/lesson identities are recording destinations.
                if not prior.get("recordingID"):
                    course, number = prior["courseCode"], prior["lessonNumber"]
                elif prior["courseCode"] in courses and prior["startsAt"] <= now and prior["eligibility"] != "CONFLICT":
                    course = prior["courseCode"]  # Its recording and its notes are already there, with this number.
                    if prior.get("lessonNumber") is not None:
                        number = prior["lessonNumber"]
                        begun.add(identity)
            raw = {"id": identity, "sourceID": source["sourceID"], "courseCode": course, "lessonNumber": number,
                   "title": title or UNTITLED, "startsAt": dtstart, "endsAt": dtend, "timezone": event_zone,
                   "associationState": association_state(course, candidates), "candidateCourses": candidates,
                   "calendarUID": uid, "originalOccurrence": moment}
            if not prior or prior.get("recordingID"):
                raw["recordingID"] = (prior or {}).get("recordingID") or hashlib.sha256(json.dumps([source["sourceID"], uid, occurrence], ensure_ascii=False).encode()).hexdigest()[:32]
            if str(component.get("STATUS", "")).upper() == "CANCELLED" or is_cancelled:
                raw.update(eligibility="CANCELLED", reason="Calendar cancellation", reasonCode="CALENDAR_CANCELLED")
            code = "UNKNOWN_COURSE" if course is not None and course not in courses else "INVALID_EVENT"
            event = normalize_event(raw, courses, source["sourceID"])
            events.append(event)
            summary["imported"] += 1
            if course:
                recognized.add(course)
            else:
                summary["pending"] += 1
        except (ValueError, TypeError, KeyError):
            issue(uid, title, code, component)
            if identity in previous:
                events.append({**previous[identity], "eligibility": "NEEDS_REVIEW", "reason": LEFT_OUT[code], "reasonCode": code})
    leave_repeated_numbers(events, begun)
    current = {e["id"] for e in events}
    for identity, event in previous.items():
        if identity in current:
            continue
        cancelled = event.get("calendarUID") in cancelled_uids or (event.get("calendarUID"), event.get("originalOccurrence")) in cancelled_instances
        if cancelled or event.get("eligibility") == "CANCELLED":
            events.append({**event, "eligibility": "CANCELLED", "reason": "Calendar cancellation", "reasonCode": "CALENDAR_CANCELLED"})
        elif (event.get("calendarUID"), event.get("originalOccurrence")) in invalid_instances or event.get("calendarUID") in invalid_uids:
            code, reason = invalid_instances.get((event.get("calendarUID"), event.get("originalOccurrence"))) or invalid_uids[event["calendarUID"]]
            events.append({**event, "eligibility": "NEEDS_REVIEW", "reason": reason, "reasonCode": code})
        else:
            events.append({**event, "eligibility": "NEEDS_REVIEW", "reason": "Event disappeared from calendar; verify before recording", "reasonCode": "EVENT_DISAPPEARED"})
    summary["recognizedCourses"] = len(recognized)
    if report is not None:
        report.update(summary)
    return events


def gone_events(previous, uids):
    """The lessons whose UID is no longer in the calendar, by hours and title: some calendars give new UIDs at every download."""
    gone = {}
    for event in previous:
        if event.get("calendarUID") and event["calendarUID"] not in uids:
            gone.setdefault((event["startsAt"], event["endsAt"], event["title"].strip()), []).append(event["id"])
    return gone


def leave_repeated_numbers(events, begun):
    """A number that returns at another time, as in a weekly "Fisica 2", is not the number of a lesson."""
    times = {}
    for event in events:
        if event["eligibility"] == "SCHEDULED":
            times.setdefault(lesson_number(event), set()).add(event["startsAt"])
    for event in events:
        if event.get("recordingID") and event["id"] not in begun and len(times.get(lesson_number(event), ())) > 1:
            event["lessonNumber"] = None


def official_number(title, course=None):
    explicit = re.search(r"\b(?:L|Lesson\s*|Lecture\s*|Lezione\s*|Session\s*)(\d{1,3})\b", title, re.I)
    if explicit:
        number = int(explicit[1])
        return number if 1 <= number <= 999 else None
    suffix = re.fullmatch(r"(.+?)\s+(\d{1,3})", title.strip())
    if suffix and course and any(title_key(suffix[1]) == title_key(x) for x in [course['code'], course['name'], *course.get('aliases', [])]):
        number = int(suffix[2])
        return number if 1 <= number <= 999 else None
    return None
