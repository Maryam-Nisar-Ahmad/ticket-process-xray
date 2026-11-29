"""Read a ticket event log (XES file) into a simple pandas table.

The table always has these columns:
    case_id    one ticket
    activity   the step the ticket was in
    timestamp  when the step happened (UTC)
plus any extra columns the log has, with short names (priority, team, resource, ...).
Rows are sorted by ticket and time. When two events of one ticket have the same
time, they keep the order they had in the file.
"""

import contextlib
import io
from pathlib import Path

import pandas as pd

# XES attribute name -> our column name
RENAME = {
    "case:concept:name": "case_id",
    "time:timestamp": "timestamp",
    "concept:name": "status",
    "lifecycle:transition": "sub_status",
    "impact": "priority",
    "org:group": "team",
    "org:resource": "resource",
    "org:role": "role",
    "organization involved": "organization",
    "resource country": "resource_country",
    "organization country": "organization_country",
}

CORE = ["case_id", "activity", "timestamp"]


def to_table(raw):
    """Turn a raw event table (XES column names) into our clean table.

    The activity is the status plus the sub status, for example
    "Accepted / In Progress". If there is no sub status, the status alone is used.
    """
    df = raw.rename(columns=RENAME).copy()
    if "status" not in df.columns:
        raise ValueError("the log has no concept:name column, so there is no activity")

    status = df["status"].astype("string")
    if "sub_status" in df.columns:
        sub = df["sub_status"].astype("string")
        joined = status + " / " + sub
        df["activity"] = joined.where(sub.notna() & (sub != ""), status)
    else:
        df["activity"] = status

    df["case_id"] = df["case_id"].astype("string")
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True, errors="coerce", format="mixed")

    extra = [c for c in df.columns if c not in CORE]
    df = df[CORE + extra]
    # a stable sort keeps the file order for events with the same time
    df = df.sort_values(["case_id", "timestamp"], kind="mergesort", na_position="last")
    return df.reset_index(drop=True)


def read_xes(path):
    """Read an XES or XES.GZ file with pm4py and return the clean table."""
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(f"log file not found: {path}")
    # pm4py prints a welcome banner on import, keep the output clean
    with contextlib.redirect_stdout(io.StringIO()):
        import pm4py
    raw = pm4py.read_xes(str(path), show_progress_bar=False)
    return to_table(raw)


def facts(df):
    """Simple facts about the table: tickets, events, date range, activities."""
    return {
        "tickets": int(df["case_id"].nunique()),
        "events": int(len(df)),
        "first_event": df["timestamp"].min(),
        "last_event": df["timestamp"].max(),
        "activities": int(df["activity"].nunique()),
    }
