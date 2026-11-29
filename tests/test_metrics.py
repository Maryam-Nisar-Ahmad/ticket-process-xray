import pandas as pd

from ticket_xray.metrics import clean_events, directly_follows


def log(rows):
    """Build a tiny log from (case, activity, time) rows."""
    df = pd.DataFrame(rows, columns=["case_id", "activity", "timestamp"])
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    return df


# Ticket 1: A -> B -> C          (A to B 1 hour, B to C 2 hours)
# Ticket 2: A -> B -> A -> B -> C (A to B 3 hours, B to A 1 hour, A to B 4 hours, B to C 1 hour)
# Ticket 3: A -> C               (A to C 24 hours)
SMALL = [
    ("1", "A", "2024-01-01 08:00"),
    ("1", "B", "2024-01-01 09:00"),
    ("1", "C", "2024-01-01 11:00"),
    ("2", "A", "2024-01-02 08:00"),
    ("2", "B", "2024-01-02 11:00"),
    ("2", "A", "2024-01-02 12:00"),
    ("2", "B", "2024-01-02 16:00"),
    ("2", "C", "2024-01-02 17:00"),
    ("3", "A", "2024-01-03 08:00"),
    ("3", "C", "2024-01-04 08:00"),
]


def pair_value(table, source, target, column):
    row = table[(table["source"] == source) & (table["target"] == target)]
    assert len(row) == 1, f"pair {source} -> {target} not found once"
    return row.iloc[0][column]


def test_directly_follows_counts():
    df = directly_follows(log(SMALL))
    assert pair_value(df, "A", "B", "count") == 3
    assert pair_value(df, "A", "B", "tickets") == 2
    assert pair_value(df, "B", "C", "count") == 2
    assert pair_value(df, "B", "A", "count") == 1
    assert pair_value(df, "A", "C", "count") == 1
    assert len(df) == 4
    # biggest first
    assert df.iloc[0]["source"] == "A" and df.iloc[0]["target"] == "B"


def test_directly_follows_does_not_cross_tickets():
    df = directly_follows(log(SMALL))
    # C is the last step of ticket 1 and A the first of ticket 2: no C -> A pair
    assert not ((df["source"] == "C") & (df["target"] == "A")).any()


def test_rows_out_of_order_are_sorted_by_time():
    rows = [("1", "B", "2024-01-01 09:00"), ("1", "A", "2024-01-01 08:00")]
    df = directly_follows(log(rows))
    assert pair_value(df, "A", "B", "count") == 1


def test_ties_keep_input_order():
    rows = [("1", "A", "2024-01-01 08:00"), ("1", "B", "2024-01-01 08:00")]
    df = directly_follows(log(rows))
    assert pair_value(df, "A", "B", "count") == 1
    assert len(df) == 1


def test_bad_rows_are_skipped_and_counted():
    df = log(SMALL)
    df.loc[1, "timestamp"] = pd.NaT  # ticket 1 loses step B
    df.loc[9, "activity"] = None  # ticket 3 loses step C
    clean, skipped = clean_events(df)
    assert skipped == 2
    assert len(clean) == 8
    dfg = directly_follows(df)
    assert pair_value(dfg, "A", "C", "count") == 1  # ticket 1 is now A -> C
    assert pair_value(dfg, "A", "B", "count") == 2


def test_empty_log_does_not_crash():
    df = directly_follows(log([]))
    assert len(df) == 0


def test_handover_waits_by_hand():
    from ticket_xray.metrics import handover_waits

    df = handover_waits(log(SMALL))
    # A to B waits: 1, 3, 4 hours -> median 3, p90 = 3 + 0.8 * (4 - 3) = 3.8
    assert pair_value(df, "A", "B", "count") == 3
    assert pair_value(df, "A", "B", "median_hours") == 3.0
    assert abs(pair_value(df, "A", "B", "p90_hours") - 3.8) < 1e-9
    assert pair_value(df, "A", "B", "total_hours") == 8.0
    # B to C waits: 2 and 1 hours -> median 1.5
    assert pair_value(df, "B", "C", "median_hours") == 1.5
    # A to C is the slowest (24 hours), so it comes first
    assert df.iloc[0]["source"] == "A" and df.iloc[0]["target"] == "C"
    assert df.iloc[0]["median_hours"] == 24.0


def test_handover_waits_same_time_is_zero():
    from ticket_xray.metrics import handover_waits

    rows = [("1", "A", "2024-01-01 08:00"), ("1", "B", "2024-01-01 08:00")]
    df = handover_waits(log(rows))
    assert pair_value(df, "A", "B", "median_hours") == 0.0


def test_variants_by_hand():
    from ticket_xray.metrics import variants

    rows = SMALL + [
        ("4", "A", "2024-01-05 08:00"),
        ("4", "B", "2024-01-05 09:00"),
        ("4", "C", "2024-01-05 10:00"),
    ]
    v = variants(log(rows))
    assert v["tickets"] == 4
    assert v["distinct"] == 3
    table = v["table"]
    assert table.iloc[0]["variant"] == ("A", "B", "C")
    assert table.iloc[0]["tickets"] == 2
    assert table.iloc[0]["share"] == 0.5
    # two paths with 1 ticket each: the shorter one comes first
    assert table.iloc[1]["variant"] == ("A", "C")
    assert table.iloc[2]["variant"] == ("A", "B", "A", "B", "C")
    assert v["top_share"] == 1.0


def test_variants_top_limit():
    from ticket_xray.metrics import variants

    v = variants(log(SMALL), top=1)
    assert len(v["table"]) == 1
    assert abs(v["top_share"] - 1 / 3) < 1e-9
    assert v["distinct"] == 3


def test_rework_by_hand():
    from ticket_xray.metrics import rework

    rows = SMALL + [
        ("4", "A", "2024-01-05 08:00"),
        ("4", "A", "2024-01-05 09:00"),
        ("4", "C", "2024-01-05 10:00"),
    ]
    r = rework(log(rows))
    assert r["tickets"] == 4
    # ticket 2 goes back (B to A), ticket 4 repeats A
    assert r["tickets_with_rework"] == 2
    assert r["tickets_with_back"] == 1
    loops = r["loops"]
    assert len(loops) == 2
    back = loops[loops["kind"] == "back"].iloc[0]
    assert (back["source"], back["target"], back["occurrences"]) == ("B", "A", 1)
    repeat = loops[loops["kind"] == "repeat"].iloc[0]
    assert (repeat["source"], repeat["target"]) == ("A", "A")


def test_rework_counts_every_loop_but_tickets_once():
    from ticket_xray.metrics import rework

    rows = [
        ("1", "A", "2024-01-01 08:00"),
        ("1", "B", "2024-01-01 09:00"),
        ("1", "A", "2024-01-01 10:00"),
        ("1", "B", "2024-01-01 11:00"),
        ("1", "A", "2024-01-01 12:00"),
    ]
    r = rework(log(rows))
    loops = r["loops"]
    assert loops.iloc[0]["occurrences"] == 2
    assert loops.iloc[0]["tickets"] == 1
    assert r["tickets_with_back"] == 1


def test_rework_none():
    from ticket_xray.metrics import rework

    rows = [("1", "A", "2024-01-01 08:00"), ("1", "B", "2024-01-01 09:00")]
    r = rework(log(rows))
    assert r["tickets_with_rework"] == 0
    assert len(r["loops"]) == 0


def test_lifetime_by_hand():
    from ticket_xray.metrics import lifetime

    t = lifetime(log(SMALL))
    # ticket 1: 3 hours, ticket 2: 9 hours, ticket 3: 24 hours
    assert t["per_ticket"].to_dict() == {"1": 3.0, "2": 9.0, "3": 24.0}
    assert t["median_hours"] == 9.0
    assert t["mean_hours"] == 12.0
    # p90 = 9 + 0.8 * (24 - 9) = 21
    assert abs(t["p90_hours"] - 21.0) < 1e-9


def test_lifetime_single_event_and_empty():
    from ticket_xray.metrics import lifetime

    t = lifetime(log([("1", "A", "2024-01-01 08:00")]))
    assert t["median_hours"] == 0.0
    assert lifetime(log([]))["median_hours"] is None


def test_handover_waits_counts_tickets():
    from ticket_xray.metrics import handover_waits

    df = handover_waits(log(SMALL))
    # A to B happens 3 times, but in only 2 tickets
    assert pair_value(df, "A", "B", "tickets") == 2


def test_reopened_by_hand():
    from ticket_xray.metrics import reopened

    rows = [
        ("1", "Open", "2024-01-01 08:00"),
        ("1", "Closed", "2024-01-01 10:00"),
        ("1", "Open", "2024-01-01 16:00"),
        ("1", "Closed", "2024-01-01 17:00"),
        ("1", "Open", "2024-01-02 03:00"),
        ("1", "Closed", "2024-01-02 04:00"),
        ("2", "Open", "2024-01-02 08:00"),
        ("2", "Closed", "2024-01-02 09:00"),
        ("2", "Closed", "2024-01-02 10:00"),
    ]
    r = reopened(log(rows), "Closed")
    # ticket 1 reopened twice (after 6 and 10 hours), ticket 2 only repeats Closed
    assert r["tickets"] == 1
    assert r["times"] == 2
    assert r["median_hours"] == 8.0
    assert r["next_steps"].iloc[0]["target"] == "Open"


def test_reopened_none():
    from ticket_xray.metrics import reopened

    r = reopened(log(SMALL), "C")
    assert r["tickets"] == 0
    assert r["median_hours"] is None
