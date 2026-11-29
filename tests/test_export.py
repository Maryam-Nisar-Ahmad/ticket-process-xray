import json

import pandas as pd

from ticket_xray.export import build_graph, build_summary, build_variants, write_site_data


def log():
    rows = [
        ("1", "A", "2024-01-01 08:00", "Low"),
        ("1", "B", "2024-01-01 09:00", "Low"),
        ("1", "C", "2024-01-01 11:00", "Low"),
        ("2", "A", "2024-01-02 08:00", "High"),
        ("2", "B", "2024-01-02 11:00", "High"),
        ("2", "A", "2024-01-02 12:00", "High"),
        ("2", "C", "2024-01-02 17:00", "High"),
    ]
    df = pd.DataFrame(rows, columns=["case_id", "activity", "timestamp", "priority"])
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    df["resource"] = "Some Person"
    return df


def test_graph_nodes_and_edges():
    g = build_graph(log())
    nodes = {n["id"]: n for n in g["nodes"]}
    assert nodes["A"]["events"] == 3
    assert nodes["A"]["tickets"] == 2
    assert nodes["A"]["starts"] == 2
    assert nodes["C"]["ends"] == 2
    # A is first in both tickets (0) and third of four in ticket 2 (2/3)
    assert nodes["A"]["position"] == round((0 + 0 + 2 / 3) / 3, 3)
    assert nodes["C"]["position"] == 1.0
    edges = {(e["source"], e["target"]): e for e in g["edges"]}
    assert edges[("A", "B")]["count"] == 2
    assert edges[("A", "B")]["median_hours"] == 2.0
    assert edges[("B", "A")]["count"] == 1
    assert edges[("A", "B")]["fixable"] is False  # fewer than 30 tickets


def test_variants_and_summary():
    v = build_variants(log())
    assert v["tickets"] == 2
    assert v["variants"][0]["steps"] == ["A", "B", "C"]
    s = build_summary(log(), "All tickets")
    assert s["tickets"] == 2
    assert s["events"] == 7
    assert s["lifetime_median_hours"] == 6.0
    assert s["tickets_with_back"] == 1
    assert s["small_sample"] is True
    assert s["first_event"] == "2024-01-01"


def test_written_files_have_no_ids_or_names(tmp_path):
    written = write_site_data(log(), tmp_path, closed_step="C", filter_column="priority",
                              filter_label="Impact", filter_order=["Low", "High"])
    # 4 files for all tickets, 4 for each of the 2 groups, plus filters.json
    assert len(written) == 13
    filters = json.loads((tmp_path / "filters.json").read_text(encoding="utf-8"))
    assert [c["value"] for c in filters["choices"]] == ["all", "Low", "High"]
    assert filters["choices"][1]["folder"] == "impact-low/"
    assert (tmp_path / "impact-high" / "graph.json").exists()
    for path in written:
        text = path.read_text(encoding="utf-8")
        assert "Some Person" not in text
        assert '"case_id"' not in text
