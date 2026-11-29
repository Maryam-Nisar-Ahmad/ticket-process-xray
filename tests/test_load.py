import pandas as pd
import pytest

from ticket_xray.load import facts, read_xes, to_table


def raw_table():
    # a tiny hand-made log with XES column names, rows not in order
    return pd.DataFrame(
        {
            "case:concept:name": ["T2", "T1", "T1", "T1", "T2"],
            "concept:name": ["Queued", "Accepted", "Accepted", "Completed", "Accepted"],
            "lifecycle:transition": ["Awaiting Assignment", "In Progress", "Wait", "Closed", None],
            "time:timestamp": [
                "2024-01-02 09:00",
                "2024-01-01 10:00",
                "2024-01-01 12:00",
                "2024-01-03 08:00",
                "2024-01-02 09:00",
            ],
            "impact": ["Low", "High", "High", "High", "Low"],
            "org:group": ["G1", "G2", "G2", "G2", "G1"],
        }
    )


def test_columns_are_renamed():
    df = to_table(raw_table())
    assert list(df.columns[:3]) == ["case_id", "activity", "timestamp"]
    assert "priority" in df.columns
    assert "team" in df.columns


def test_activity_joins_status_and_sub_status():
    df = to_table(raw_table())
    t1 = df[df["case_id"] == "T1"]["activity"].tolist()
    assert t1 == ["Accepted / In Progress", "Accepted / Wait", "Completed / Closed"]


def test_missing_sub_status_uses_status_only():
    df = to_table(raw_table())
    t2 = df[df["case_id"] == "T2"]["activity"].tolist()
    assert t2 == ["Queued / Awaiting Assignment", "Accepted"]


def test_sorted_by_case_then_time_and_ties_keep_file_order():
    df = to_table(raw_table())
    assert df["case_id"].tolist() == ["T1", "T1", "T1", "T2", "T2"]
    # the two T2 events have the same time, so the file order stays
    assert df["activity"].tolist()[3:] == ["Queued / Awaiting Assignment", "Accepted"]


def test_facts():
    f = facts(to_table(raw_table()))
    assert f["tickets"] == 2
    assert f["events"] == 5
    assert f["activities"] == 5
    assert f["first_event"] == pd.Timestamp("2024-01-01 10:00", tz="UTC")
    assert f["last_event"] == pd.Timestamp("2024-01-03 08:00", tz="UTC")


def test_bad_timestamp_becomes_missing_not_a_crash():
    raw = raw_table()
    raw.loc[0, "time:timestamp"] = "not a date"
    df = to_table(raw)
    assert df["timestamp"].isna().sum() == 1


def test_missing_file_gives_clear_error(tmp_path):
    with pytest.raises(FileNotFoundError):
        read_xes(tmp_path / "nope.xes")
