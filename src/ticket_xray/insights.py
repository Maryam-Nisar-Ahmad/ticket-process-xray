"""Turn the numbers from metrics.py into short plain sentences.

Rules the sentences follow:
    every number comes from the tables passed in, nothing is typed in by hand
    a sentence never claims a cause the data does not show
"""

# only handovers seen in at least this many tickets are ranked or used in the
# "If we fixed this" box, so rare pairs do not fill the lists
MIN_TICKETS = 30

# a handover is "probably automatic" when its median and 90th percentile wait
# are within 10 percent of each other and it happened at least 100 times
AUTO_TOLERANCE = 0.10
AUTO_MIN_COUNT = 100


def fmt_count(n):
    """1204 -> '1,204'."""
    return f"{int(n):,}"


def fmt_number_of(n, word):
    """(1, 'ticket') -> '1 ticket', (1204, 'ticket') -> '1,204 tickets'."""
    return f"{fmt_count(n)} {word}" if n == 1 else f"{fmt_count(n)} {word}s"


def fmt_percent(share):
    """0.5946 -> '59.5 percent'."""
    return f"{share * 100:.1f} percent"


def fmt_duration(hours):
    """Show a time span in minutes, hours or days, whichever reads best."""
    if hours < 1:
        minutes = round(hours * 60)
        return f"{minutes} minute" if minutes == 1 else f"{minutes} minutes"
    if hours < 48:
        return f"{hours:.1f} hours"
    return f"{hours / 24:.1f} days"


def is_probably_automatic(median_hours, p90_hours, count):
    """True when almost every wait on a handover takes the same time."""
    if count < AUTO_MIN_COUNT or median_hours <= 0:
        return False
    return (p90_hours - median_hours) / median_hours <= AUTO_TOLERANCE


def mark_handovers(waits, min_tickets=MIN_TICKETS):
    """Add three yes/no columns to the handover_waits table.

    automatic  probably an automatic wait (see is_probably_automatic)
    repeat     the step follows itself, so it is not a handover between steps
    fixable    can be ranked as "stuck" and used in the "If we fixed this" box
    """
    out = waits.copy()
    out["automatic"] = [
        is_probably_automatic(m, p, c)
        for m, p, c in zip(out["median_hours"], out["p90_hours"], out["count"])
    ]
    out["repeat"] = out["source"] == out["target"]
    out["fixable"] = (out["tickets"] >= min_tickets) & ~out["repeat"]
    return out


def stuck_sentences(waits, top=5, min_tickets=MIN_TICKETS):
    """The slowest handovers as sentences, probably automatic ones left out."""
    marked = mark_handovers(waits, min_tickets)
    ranked = marked[marked["fixable"] & ~marked["automatic"]]
    ranked = ranked.sort_values(["median_hours", "tickets"], ascending=[False, False])
    out = []
    for row in ranked.head(top).itertuples():
        out.append(
            {
                "source": row.source,
                "target": row.target,
                "median_hours": float(row.median_hours),
                "tickets": int(row.tickets),
                "text": (
                    f"Tickets wait a median of {fmt_duration(row.median_hours)} "
                    f"between {row.source} and {row.target} "
                    f"({fmt_number_of(row.tickets, 'ticket')}, {fmt_number_of(row.count, 'time')})."
                ),
            }
        )
    return out


def automatic_sentences(waits, min_tickets=MIN_TICKETS):
    """One sentence for each handover that is probably an automatic wait."""
    marked = mark_handovers(waits, min_tickets)
    auto = marked[marked["automatic"] & ~marked["repeat"]]
    out = []
    for row in auto.sort_values("count", ascending=False).itertuples():
        out.append(
            {
                "source": row.source,
                "target": row.target,
                "text": (
                    f"{row.source} to {row.target} takes a median of "
                    f"{fmt_duration(row.median_hours)}, and 90 percent of these waits are "
                    f"{fmt_duration(row.p90_hours)} or less ({fmt_number_of(row.count, 'time')}). "
                    "The wait is almost the same every time, so this is probably an "
                    "automatic wait. The data does not prove it."
                ),
            }
        )
    return out


def loop_sentences(rework_result, top=3):
    """Sentences for the loops panel: steps back first, repeated steps apart."""
    total = rework_result["tickets"]
    if total == 0:
        return {"lead": None, "back": [], "repeats": []}
    back_tickets = rework_result["tickets_with_back"]
    lead = (
        f"{fmt_count(back_tickets)} of {fmt_count(total)} tickets "
        f"({fmt_percent(back_tickets / total)}) went back to an earlier step at least once."
    )
    loops = rework_result["loops"]
    back = []
    for row in loops[loops["kind"] == "back"].head(top).itertuples():
        back.append(
            {
                "source": row.source,
                "target": row.target,
                "text": (
                    f"From {row.source} back to {row.target}: "
                    f"{fmt_number_of(row.tickets, 'ticket')}, {fmt_number_of(row.occurrences, 'time')}."
                ),
            }
        )
    repeats = []
    for row in loops[loops["kind"] == "repeat"].head(top).itertuples():
        repeats.append(
            {
                "source": row.source,
                "target": row.target,
                "text": (
                    f"{row.source} followed by itself again: "
                    f"{fmt_number_of(row.tickets, 'ticket')} "
                    f"({fmt_percent(row.tickets / total)}), {fmt_number_of(row.occurrences, 'time')}."
                ),
            }
        )
    return {"lead": lead, "back": back, "repeats": repeats}


def reopened_sentence(reopened_result, closed_step):
    """One sentence about closed tickets that moved on to another step."""
    n = reopened_result["tickets"]
    if n == 0:
        return f"No ticket moved on to another step after {closed_step}."
    return (
        f"{fmt_number_of(n, 'ticket')} moved on to another step after {closed_step} "
        f"({fmt_number_of(reopened_result['times'], 'time')}), "
        f"after a median of {fmt_duration(reopened_result['median_hours'])}."
    )


def key_findings(lifetime_median_hours, stuck, tickets_with_back, tickets):
    """Three short sentences for the top of the page.

    lifetime_median_hours  from metrics.lifetime
    stuck                  the list from stuck_sentences (slowest first)
    tickets_with_back      from metrics.rework
    tickets                number of tickets in the group
    """
    out = []
    if lifetime_median_hours is not None:
        out.append(
            "The median ticket lifetime, from the first to the last event, is "
            f"{fmt_duration(lifetime_median_hours)}."
        )
    if stuck:
        top = stuck[0]
        out.append(
            f"The slowest common handover is {top['source']} to {top['target']}, "
            f"with a median wait of {fmt_duration(top['median_hours'])} "
            f"({fmt_number_of(top['tickets'], 'ticket')})."
        )
    else:
        out.append(f"No handover was seen in at least {MIN_TICKETS} tickets, so none is ranked as slow.")
    if tickets:
        out.append(
            f"{fmt_percent(tickets_with_back / tickets)} of tickets "
            f"({fmt_count(tickets_with_back)} of {fmt_count(tickets)}) went back to an "
            "earlier step at least once."
        )
    return out
