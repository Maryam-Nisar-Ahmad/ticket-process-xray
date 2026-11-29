import pandas as pd

from ticket_xray.insights import (
    automatic_sentences,
    fmt_duration,
    is_probably_automatic,
    key_findings,
    loop_sentences,
    mark_handovers,
    reopened_sentence,
    stuck_sentences,
)
from ticket_xray.metrics import handover_waits, reopened, rework


def log(rows):
    df = pd.DataFrame(rows, columns=["case_id", "activity", "timestamp"])
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    return df


def waits_table(rows):
    cols = ["source", "target", "count", "tickets", "median_hours", "p90_hours", "total_hours"]
    return pd.DataFrame(rows, columns=cols)


def test_fmt_duration():
    assert fmt_duration(0.5) == "30 minutes"
    assert fmt_duration(1 / 60) == "1 minute"
    assert fmt_duration(5.25) == "5.2 hours"
    assert fmt_duration(76.8) == "3.2 days"


def test_probably_automatic_rule():
    assert is_probably_automatic(100, 109, 100)
    assert not is_probably_automatic(100, 111, 100)  # more than 10 percent apart
    assert not is_probably_automatic(100, 105, 99)  # too few
    assert not is_probably_automatic(0, 0, 500)  # no wait at all


def test_stuck_sentence_from_a_known_example():
    # 31 tickets: A to B waits 3 days in each, B to C waits 1 hour
    rows = []
    for i in range(31):
        day = f"2024-02-{i % 28 + 1:02d}"
        rows += [
            (f"t{i}", "A", f"{day} 08:00"),
            (f"t{i}", "B", f"{day} 08:00"),
            (f"t{i}", "C", f"{day} 09:00"),
        ]
    # make A to B take 3 days: move B and C forward
    df = log(rows)
    df.loc[df["activity"].isin(["B", "C"]), "timestamp"] += pd.Timedelta(days=3)
    sentences = stuck_sentences(handover_waits(df))
    assert sentences[0]["text"] == (
        "Tickets wait a median of 3.0 days between A and B (31 tickets, 31 times)."
    )
    assert sentences[1]["text"] == (
        "Tickets wait a median of 1.0 hours between B and C (31 tickets, 31 times)."
    )


def test_stuck_leaves_out_rare_repeat_and_automatic():
    waits = waits_table(
        [
            ("A", "B", 200, 150, 170.0, 180.0, 34000.0),  # automatic
            ("A", "A", 90, 80, 500.0, 900.0, 45000.0),  # repeat
            ("C", "D", 10, 10, 400.0, 600.0, 4000.0),  # too few tickets
            ("B", "C", 60, 40, 10.0, 50.0, 600.0),  # the only one left
        ]
    )
    sentences = stuck_sentences(waits)
    assert [(s["source"], s["target"]) for s in sentences] == [("B", "C")]
    marked = mark_handovers(waits)
    assert marked["automatic"].tolist() == [True, False, False, False]
    assert marked["fixable"].tolist() == [True, False, False, True]


def test_automatic_sentence_says_probably():
    waits = waits_table([("Resolved", "Closed", 200, 150, 168.0, 180.0, 33600.0)])
    text = automatic_sentences(waits)[0]["text"]
    assert text.startswith("Resolved to Closed takes a median of 7.0 days")
    assert "90 percent of these waits are 7.5 days or less (200 times)" in text
    assert "probably" in text


def test_loop_sentences_by_hand():
    rows = [
        ("1", "A", "2024-01-01 08:00"),
        ("1", "B", "2024-01-01 09:00"),
        ("1", "A", "2024-01-01 10:00"),
        ("2", "A", "2024-01-02 08:00"),
        ("2", "A", "2024-01-02 09:00"),
        ("3", "A", "2024-01-03 08:00"),
        ("3", "B", "2024-01-03 09:00"),
        ("4", "A", "2024-01-04 08:00"),
    ]
    s = loop_sentences(rework(log(rows)))
    assert s["lead"] == "1 of 4 tickets (25.0 percent) went back to an earlier step at least once."
    assert s["back"][0]["text"] == "From B back to A: 1 ticket, 1 time."
    assert s["repeats"][0]["text"] == "A followed by itself again: 1 ticket (25.0 percent), 1 time."


def test_reopened_sentence_by_hand():
    rows = [
        ("1", "Open", "2024-01-01 08:00"),
        ("1", "Closed", "2024-01-01 10:00"),
        ("1", "Open", "2024-01-04 10:00"),
        ("2", "Open", "2024-01-02 08:00"),
        ("2", "Closed", "2024-01-02 09:00"),
    ]
    text = reopened_sentence(reopened(log(rows), "Closed"), "Closed")
    assert text == "1 ticket moved on to another step after Closed (1 time), after a median of 3.0 days."


def test_key_findings_from_a_known_example():
    stuck = [{"source": "A", "target": "B", "median_hours": 76.8, "tickets": 40}]
    lines = key_findings(181.2, stuck, 3, 8)
    assert lines == [
        "The median ticket lifetime, from the first to the last event, is 7.5 days.",
        "The slowest common handover is A to B, with a median wait of 3.2 days (40 tickets).",
        "37.5 percent of tickets (3 of 8) went back to an earlier step at least once.",
    ]


def test_key_findings_without_ranked_handover():
    lines = key_findings(None, [], 0, 3)
    assert lines[0].startswith("No handover was seen in at least 30 tickets")
    assert lines[1] == "0.0 percent of tickets (0 of 3) went back to an earlier step at least once."
