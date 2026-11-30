"""Content sheet rows (columns: date, title, content) and reminder timing.

A slot is a date at SLOT_TIME IST. The reminder fires REMIND_BEFORE earlier and stays due for
REMIND_WINDOW so a 10-minute trigger cannot miss it.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
SLOT_TIME = time(10, 0)            # owner slot time (IST); change here only
REMIND_BEFORE = timedelta(hours=5)
REMIND_WINDOW = timedelta(minutes=15)


@dataclass(frozen=True)
class Row:
    row: int          # 1-based sheet row number (header is row 1)
    date: date
    title: str
    content: str


def parse_rows(values: list[list[str]]) -> tuple[list[Row], list[str]]:
    """Parse sheet values (header first). Returns (rows, problems). Bad rows are reported, not guessed."""
    rows: list[Row] = []
    problems: list[str] = []
    for i, raw in enumerate(values[1:], start=2):
        cells = [(c or "").strip() for c in raw] + ["", "", ""]
        d, title, body = cells[0], cells[1], cells[2]
        if not d and not title and not body:
            continue
        try:
            when = date.fromisoformat(d)
        except ValueError:
            problems.append(f"row {i}: date must be YYYY-MM-DD, got {d!r}")
            continue
        if not title:
            problems.append(f"row {i}: title is empty")
            continue
        rows.append(Row(i, when, title, body))
    return rows, problems


def slot_at(d: date, slot: time | None = None) -> datetime:
    return datetime.combine(d, slot or SLOT_TIME, tzinfo=IST)


def reminder_at(d: date, slot: time | None = None, before: timedelta | None = None) -> datetime:
    return slot_at(d, slot) - (before or REMIND_BEFORE)


def due_reminders(rows: list[Row], now: datetime) -> list[Row]:
    """Rows whose reminder time has passed, within the window, and whose slot has not started."""
    out = []
    for r in rows:
        start = reminder_at(r.date)
        if start <= now < start + REMIND_WINDOW and now < slot_at(r.date):
            out.append(r)
    return out


def next_row(rows: list[Row], today: date) -> Row | None:
    upcoming = sorted((r for r in rows if r.date >= today), key=lambda r: (r.date, r.row))
    return upcoming[0] if upcoming else None
