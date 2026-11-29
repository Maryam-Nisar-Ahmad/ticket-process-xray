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


def handover_waits(df):
    """For each handover A to B, how long tickets wait between A and B.

    Returns a table with columns source, target, count, tickets (how many
    different tickets), median_hours, p90_hours (90 percent of the waits are
    this long or shorter) and total_hours (all waits added up).
    Slowest median first.
    """
    rows = handover_rows(df)
    rows["hours"] = rows["wait"] / HOUR
    by_pair = rows.groupby(["source", "target"])
    grouped = by_pair["hours"]
    out = pd.DataFrame(
        {
            "count": grouped.size(),
            "tickets": by_pair["case_id"].nunique(),
            "median_hours": grouped.median(),
            "p90_hours": grouped.quantile(0.9),
            "total_hours": grouped.sum(),
        }
    ).reset_index()
    out = out.sort_values(["median_hours", "count"], ascending=[False, False])
    return out.reset_index(drop=True)


def ticket_paths(df):
    """The path of every ticket as a tuple of steps, indexed by case_id."""
    clean, _ = clean_events(df)
    return clean.groupby("case_id", sort=False)["activity"].agg(tuple)


def variants(df, top=20):
    """Each different path (variant) with the number of tickets that took it.

    Returns a dict:
        table      the top variants: columns variant (tuple), tickets, share
        distinct   how many different paths exist
        tickets    how many tickets there are in total
        top_share  the share of all tickets the top variants cover (0 to 1)
    """
    paths = ticket_paths(df)
    total = int(len(paths))
    counts = paths.value_counts()
    table = pd.DataFrame({"variant": counts.index, "tickets": counts.to_numpy()})
    # same count: shorter path first, then alphabetical, so the order is stable
    table["length"] = table["variant"].map(len)
    table["key"] = table["variant"].map(" > ".join)
    table = table.sort_values(["tickets", "length", "key"], ascending=[False, True, True])
    table = table.drop(columns=["length", "key"]).head(top).reset_index(drop=True)
    table["share"] = table["tickets"] / total if total else 0.0
    return {
        "table": table,
        "distinct": int(len(counts)),
        "tickets": total,
        "top_share": float(table["share"].sum()) if total else 0.0,
    }


def rework(df):
    """Find tickets that repeat a step or go back to an earlier step.

    A handover X to Y is
        a "repeat" when Y is the same step as X, and
        a "back" step when Y first showed up in the ticket before X did.
    So the path A, B, A, B, C has one loop: B back to A.

    Returns a dict:
        tickets               tickets in total
        tickets_with_rework   tickets with at least one repeat or back step
        tickets_with_back     tickets with at least one back step
        loops                 table: source, target, kind, occurrences, tickets
    """
    paths = ticket_paths(df)
    records = []
    with_rework = 0
    with_back = 0
    for case_id, path in paths.items():
        first_seen = {}
        for i, step in enumerate(path):
            first_seen.setdefault(step, i)
        found_any = False
        found_back = False
        for prev, step in zip(path, path[1:]):
            if step == prev:
                kind = "repeat"
            elif first_seen[step] < first_seen[prev]:
                kind = "back"
                found_back = True
            else:
                continue
            found_any = True
            records.append((case_id, prev, step, kind))
        with_rework += found_any
        with_back += found_back

    rows = pd.DataFrame(records, columns=["case_id", "source", "target", "kind"])
    loops = (
        rows.groupby(["source", "target", "kind"])
        .agg(occurrences=("case_id", "size"), tickets=("case_id", "nunique"))
        .reset_index()
        .sort_values(["tickets", "occurrences"], ascending=[False, False])
        .reset_index(drop=True)
    )
    return {
        "tickets": int(len(paths)),
        "tickets_with_rework": int(with_rework),
        "tickets_with_back": int(with_back),
        "loops": loops,
    }


def lifetime(df):
    """Time from the first to the last event of each ticket.

    Returns a dict:
        per_ticket    hours per ticket (a Series indexed by case_id)
        median_hours  half of the tickets live this long or shorter
        p90_hours     90 percent of the tickets live this long or shorter
        mean_hours    the average lifetime
    A ticket with only one event has a lifetime of 0 hours.
    """
    clean, _ = clean_events(df)
    times = clean.groupby("case_id")["timestamp"]
    hours = (times.max() - times.min()) / HOUR
    empty = len(hours) == 0
    return {
        "per_ticket": hours,
        "median_hours": None if empty else float(hours.median()),
        "p90_hours": None if empty else float(hours.quantile(0.9)),
        "mean_hours": None if empty else float(hours.mean()),
    }


def reopened(df, closed_step):
    """Tickets that moved on to another step after the closed step.

    Returns a dict: tickets, times (how many handovers), median_hours (the
    median wait between the closed step and the next step), and next_steps
    (a table: target, times, tickets).
    """
    rows = handover_rows(df)
    rows = rows[(rows["source"] == closed_step) & (rows["target"] != closed_step)]
    next_steps = (
        rows.groupby("target")
        .agg(times=("case_id", "size"), tickets=("case_id", "nunique"))
        .reset_index()
        .sort_values(["times", "target"], ascending=[False, True])
        .reset_index(drop=True)
    )
    hours = rows["wait"] / HOUR
    return {
        "tickets": int(rows["case_id"].nunique()),
        "times": int(len(rows)),
        "median_hours": float(hours.median()) if len(rows) else None,
        "next_steps": next_steps,
    }
