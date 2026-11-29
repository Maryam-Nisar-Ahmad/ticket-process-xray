"""Write the JSON files the web page reads.

Only totals, medians and counts go into the files. No ticket ids, no person
names, no single events.

For every group (all tickets, and one group per filter value) four files:
    graph.json     steps (nodes) and handovers (edges) with counts and waits
    variants.json  the most common paths
    insights.json  the plain sentences for the panels
    summary.json   the key numbers of the group
Plus filters.json at the top, which lists the groups.
"""

import json
import re
from pathlib import Path

from . import insights as ins
from .metrics import (
    clean_events,
    directly_follows,
    handover_waits,
    lifetime,
    reopened,
    rework,
    ticket_paths,
    variants,
)

# a group with fewer tickets than this gets a "small sample" note on the page
SMALL_SAMPLE = 30


def rounded(x, digits=3):
    return None if x is None else round(float(x), digits)


def build_graph(df):
    """Nodes and edges of the process map."""
    clean, _ = clean_events(df)
    paths = ticket_paths(clean)
    starts = paths.map(lambda p: p[0]).value_counts()
    ends = paths.map(lambda p: p[-1]).value_counts()
    by_step = clean.groupby("activity")["case_id"]
    events = by_step.size()
    tickets = by_step.nunique()
    # where a step usually sits inside a ticket: 0 = first event, 1 = last event
    by_case = clean.groupby("case_id")
    index = by_case.cumcount()
    length = by_case["activity"].transform("size")
    relative = (index / (length - 1).clip(lower=1)).where(length > 1, 0.5)
    position = relative.groupby(clean["activity"]).mean()

    nodes = []
    for step in sorted(events.index):
        nodes.append(
            {
                "id": step,
                "events": int(events[step]),
                "tickets": int(tickets[step]),
                "starts": int(starts.get(step, 0)),
                "ends": int(ends.get(step, 0)),
                "position": rounded(position[step]),
            }
        )

    marked = ins.mark_handovers(handover_waits(clean))
    edges = []
    for row in marked.sort_values("count", ascending=False).itertuples():
        edges.append(
            {
                "source": row.source,
                "target": row.target,
                "count": int(row.count),
                "tickets": int(row.tickets),
                "median_hours": rounded(row.median_hours),
                "p90_hours": rounded(row.p90_hours),
                "total_hours": rounded(row.total_hours, 1),
                "automatic": bool(row.automatic),
                "repeat": bool(row.repeat),
                "fixable": bool(row.fixable),
            }
        )
    return {"nodes": nodes, "edges": edges}


def build_variants(df, top=20):
    v = variants(df, top=top)
    return {
        "tickets": v["tickets"],
        "distinct": v["distinct"],
        "top_share": rounded(v["top_share"], 4),
        "variants": [
            {"steps": list(row.variant), "tickets": int(row.tickets), "share": rounded(row.share, 4)}
            for row in v["table"].itertuples()
        ],
    }


def build_insights(df, closed_step):
    waits = handover_waits(df)
    r = rework(df)
    stuck = ins.stuck_sentences(waits)
    life = lifetime(df)
    return {
        "key_findings": ins.key_findings(
            life["median_hours"], stuck, r["tickets_with_back"], r["tickets"]
        ),
        "stuck": stuck,
        "automatic": ins.automatic_sentences(waits),
        "loops": ins.loop_sentences(r),
        "reopened": ins.reopened_sentence(reopened(df, closed_step), closed_step),
        "rules": {
            "min_tickets": ins.MIN_TICKETS,
            "auto_tolerance": ins.AUTO_TOLERANCE,
            "auto_min_count": ins.AUTO_MIN_COUNT,
        },
    }


def build_summary(df, label, skipped=0):
    clean, more_skipped = clean_events(df)
    life = lifetime(clean)
    r = rework(clean)
    v = variants(clean, top=1)
    n = r["tickets"]
    return {
        "label": label,
        "tickets": n,
        "events": int(len(clean)),
        "skipped_rows": int(skipped + more_skipped),
        "first_event": clean["timestamp"].min().strftime("%Y-%m-%d") if n else None,
        "last_event": clean["timestamp"].max().strftime("%Y-%m-%d") if n else None,
        "steps": int(clean["activity"].nunique()),
        "distinct_paths": v["distinct"],
        "lifetime_median_hours": rounded(life["median_hours"]),
        "lifetime_p90_hours": rounded(life["p90_hours"]),
        "lifetime_mean_hours": rounded(life["mean_hours"]),
        "tickets_with_back": r["tickets_with_back"],
        "tickets_with_rework": r["tickets_with_rework"],
        "small_sample": n < SMALL_SAMPLE,
    }


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")


def write_json(obj, path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))
    return path


def write_group(df, folder, label, closed_step, skipped=0):
    folder = Path(folder)
    return [
        write_json(build_graph(df), folder / "graph.json"),
        write_json(build_variants(df), folder / "variants.json"),
        write_json(build_insights(df, closed_step), folder / "insights.json"),
        write_json(build_summary(df, label, skipped), folder / "summary.json"),
    ]


def write_site_data(df, out_dir, closed_step, filter_column=None, filter_label=None,
                    filter_order=None, source=None):
    """Write all JSON files. Returns the list of written paths."""
    out_dir = Path(out_dir)
    clean, skipped = clean_events(df)
    written = write_group(clean, out_dir, "All tickets", closed_step, skipped)
    choices = [{"value": "all", "label": "All tickets", "tickets": int(clean["case_id"].nunique()),
                "small_sample": False, "folder": ""}]

    if filter_column and filter_column in clean.columns:
        values = [v for v in clean[filter_column].dropna().unique()]
        if filter_order:
            values.sort(key=lambda v: filter_order.index(v) if v in filter_order else len(filter_order))
        for value in values:
            part = clean[clean[filter_column] == value]
            folder = f"{slug(filter_label or filter_column)}-{slug(value)}"
            written += write_group(part, out_dir / folder, str(value), closed_step)
            n = int(part["case_id"].nunique())
            choices.append({"value": str(value), "label": str(value), "tickets": n,
                            "small_sample": n < SMALL_SAMPLE, "folder": folder + "/"})

    filters = {"label": filter_label, "choices": choices, "source": source}
    written.append(write_json(filters, out_dir / "filters.json"))
    return written
