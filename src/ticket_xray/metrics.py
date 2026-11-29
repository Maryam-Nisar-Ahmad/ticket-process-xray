"""The core numbers of the process map.

Every function takes the clean table from load.py (columns case_id, activity,
timestamp) and returns plain pandas tables or dicts.

Words used here:
    step      one activity, for example "Accepted / In Progress"
    handover  one step directly followed by the next step inside the same ticket
"""

import pandas as pd

HOUR = pd.Timedelta(hours=1)


def clean_events(df):
    """Drop rows that have no ticket, no activity, or no valid time.

    Returns (clean table, number of skipped rows). The clean table is sorted by
    ticket and time. Events with the same time keep their order in the input.
    """
    bad = df["case_id"].isna() | df["activity"].isna() | df["timestamp"].isna()
    clean = df.loc[~bad].sort_values(["case_id", "timestamp"], kind="mergesort")
    return clean.reset_index(drop=True), int(bad.sum())


def handover_rows(df):
    """One row per handover: case_id, source, target, wait (a time span)."""
    clean, _ = clean_events(df)
    by_case = clean.groupby("case_id", sort=False)
    rows = pd.DataFrame(
        {
            "case_id": clean["case_id"],
            "source": clean["activity"],
            "target": by_case["activity"].shift(-1),
            "wait": by_case["timestamp"].shift(-1) - clean["timestamp"],
        }
    )
    return rows.dropna(subset=["target"]).reset_index(drop=True)


def directly_follows(df):
    """Count how often step B comes directly after step A inside a ticket.

    Returns a table with columns source, target, count (times it happened) and
    tickets (how many different tickets had it), biggest count first.
    """
    rows = handover_rows(df)
    out = (
        rows.groupby(["source", "target"])
        .agg(count=("case_id", "size"), tickets=("case_id", "nunique"))
        .reset_index()
    )
    out = out.sort_values(["count", "source", "target"], ascending=[False, True, True])
    return out.reset_index(drop=True)
