"""Build all JSON files for the web page from the real ticket log.

Run from the project folder:
    python scripts/build_site_data.py

If the log is not in data/raw/ yet, the script downloads it from
4TU.ResearchData (about 1.3 MB) and checks it.
"""

import argparse
import hashlib
import shutil
import ssl
import sys
import urllib.request
from pathlib import Path

import certifi

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from ticket_xray.export import write_site_data  # noqa: E402
from ticket_xray.load import facts, read_xes  # noqa: E402

LOG_FILE = ROOT / "data" / "raw" / "BPI_Challenge_2013_incidents.xes.gz"
LOG_URL = (
    "https://data.4tu.nl/file/0fc5c579-e544-4fab-9143-fab1f5192432/"
    "aa51ffbb-25fd-4b5a-b0b8-9aba659b7e8c"
)
LOG_MD5 = "d4809bd55e3e1c15b017ab4e58228297"

CLOSED_STEP = "Completed / Closed"
IMPACT_ORDER = ["Low", "Medium", "High", "Major"]

SOURCE = {
    "citation": (
        "Steeman, W. (2013): BPI Challenge 2013, incidents. Ghent University. "
        "Dataset. https://doi.org/10.4121/uuid:500573e6-accc-4b0c-9576-aa5468b10cee"
    ),
    "doi_url": "https://doi.org/10.4121/uuid:500573e6-accc-4b0c-9576-aa5468b10cee",
    "page_url": "https://data.4tu.nl/articles/_/12693914/1",
    "licence": "4TU General Terms of Use",
    "licence_url": "https://doi.org/10.4121/resource:terms_of_use",
    "simulated": False,
}


def md5(path):
    digest = hashlib.md5()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def ensure_log(path):
    """Download the log if it is missing, and check the file."""
    path = Path(path)
    if not path.exists():
        print(f"Downloading the log from 4TU.ResearchData to {path} ...")
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".part")
        # check the server certificate against the certifi list of trusted
        # roots, so the download works the same way on every system
        context = ssl.create_default_context(cafile=certifi.where())
        with urllib.request.urlopen(LOG_URL, timeout=120, context=context) as response:
            with open(tmp, "wb") as out:
                shutil.copyfileobj(response, out)
        tmp.replace(path)
    if path == LOG_FILE and md5(path) != LOG_MD5:
        raise SystemExit(f"{path} does not match the checksum on 4TU. Delete it and run again.")
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--log", default=str(LOG_FILE), help="path to the XES log")
    parser.add_argument("--out", default=str(ROOT / "site" / "data"), help="output folder")
    args = parser.parse_args()

    log_path = ensure_log(args.log)
    print(f"Reading {log_path} ...")
    df = read_xes(log_path)
    f = facts(df)
    print(f"{f['tickets']:,} tickets, {f['events']:,} events, {f['activities']} steps, "
          f"{f['first_event']:%Y-%m-%d} to {f['last_event']:%Y-%m-%d}")

    out = Path(args.out)
    for old in out.glob("**/*.json"):
        old.unlink()
    written = write_site_data(
        df,
        out,
        closed_step=CLOSED_STEP,
        filter_column="priority",
        filter_label="Impact",
        filter_order=IMPACT_ORDER,
        source=SOURCE,
    )
    total = 0
    for path in written:
        size = path.stat().st_size
        total += size
        print(f"{size / 1024:8.1f} KB  {path.relative_to(out).as_posix()}")
    print(f"{total / 1024:8.1f} KB  total in {len(written)} files")
    if total > 5 * 1024 * 1024:
        print("WARNING: the files are bigger than 5 MB")


if __name__ == "__main__":
    main()
