# Ticket Process X-Ray

Where do support tickets get stuck? This project takes a real log of IT incident tickets, draws the path the tickets really took as a map, and points at the slow handovers and the loops.

**Live demo:** https://maryam-nisar-ahmad.github.io/ticket-process-xray/

![The page: key findings and the process map](docs/screenshot.png)

## What it does

The method is called **process mining**: you rebuild a real business process from the time stamps a system logs. Every time a ticket changes status, the system writes one row (an **event**). This project reads 65,533 such events for 7,554 tickets and shows:

- **A process map.** Boxes are steps (statuses). Arrows show how tickets move from one step to the next. A thicker arrow means more tickets. The colour shows the median wait on the arrow, from green (under 1 hour) to red (1 week or more).
- **Where tickets get stuck.** The 5 slowest **handovers** (the move of a ticket from one step to the next), written as plain sentences.
- **Loops and rework.** How many tickets went back to an earlier step, and which steps back are most common.
- **A filter** by Impact (Low, Medium, High, Major), with the ticket count for each choice.
- **A slider** to show only the most common paths, so the map goes from simple to full detail.
- **"If we fixed this".** Pick one handover, make it faster, and see the new average ticket lifetime.

Some results from the real data:

- The median ticket lifetime, from the first to the last event, is 7.5 days.
- The slowest common handover is from Completed / Closed back to Accepted / In Progress, with a median wait of 3.7 days (103 tickets). These are closed tickets that were opened again.
- 59.5 percent of tickets (4,492 of 7,554) went back to an earlier step at least once.
- Resolved to Closed takes almost exactly 7.4 days every time (5,704 times). That looks like the system closing tickets by itself, so the page marks it as a "probably automatic wait" and does not rank it as stuck. The data cannot prove this.

## How to run it

You need Python 3.11 or newer. The commands work on Windows, macOS and Linux.

It is best to use a virtual environment (a private folder for this project's packages) first:

```
python -m venv .venv
```

Then turn it on. Windows: `.venv\Scripts\activate`. macOS or Linux: `source .venv/bin/activate`.

Then 3 commands:

```
python -m pip install -r requirements.txt
python scripts/build_site_data.py
python -m http.server 8000 --directory site
```

1. The first command installs the packages (pm4py, pandas, pytest, and certifi for a safe download).
2. The second downloads the ticket log from 4TU.ResearchData (1.3 MB, only the first time), checks it, and writes the JSON files in `site/data/`.
3. The third starts a small local web server. Open http://localhost:8000 in your browser.

The page needs a web server because browsers do not let a page read local files directly. It needs no internet, because the map library is stored in `site/vendor/`. No keys or settings are needed.

To run the tests:

```
python -m pytest
```

## How the numbers are computed

- `src/ticket_xray/load.py` reads the log (an XES file, the standard format for event logs) with pm4py. A step is the status plus the sub status, for example "Accepted / In Progress".
- `src/ticket_xray/metrics.py` sorts each ticket's events by time and looks at each pair of events that follow each other directly. From these pairs it counts how often each handover happens, and the median and 90th percentile wait. The median is the middle value, so a few very slow tickets do not distort it. The 90th percentile is the wait that 90 percent of the handovers stay under.
- A **step back** is a move to a step the ticket had already been in before the current one. The same step logged twice in a row is counted apart, as a **repeated status update**.
- A handover is marked **probably automatic** when its median and 90th percentile wait are within 10 percent of each other and it happened at least 100 times.
- Only handovers seen in at least 30 tickets are ranked as "stuck" or offered in "If we fixed this", so rare cases do not fill the lists.
- **If we fixed this:** a ticket's lifetime is the sum of all its waits. So the new average lifetime is the old average minus the chosen percent of all the waiting time on that handover, divided by the number of tickets.
- `src/ticket_xray/insights.py` turns the numbers into sentences. Every number in a sentence comes from the data.
- `src/ticket_xray/export.py` and `scripts/build_site_data.py` save only totals, medians and step names as small JSON files (about 100 KB in total). There is no server: the page in `site/` just reads these files.

## Project layout

```
src/ticket_xray/      Python code: load, metrics, insights, export
scripts/              build_site_data.py, runs everything
tests/                pytest tests, each with a small example worked out by hand
site/                 the web page (index.html, style.css, app.js)
site/data/            the JSON files the page reads
site/vendor/          local copy of Cytoscape.js
.github/workflows/    publishes site/ to GitHub Pages
```

## Data credit and licence

The ticket log is the BPI Challenge 2013 incident log from the incident management system of Volvo IT Belgium:

Steeman, W. (2013): BPI Challenge 2013, incidents. Ghent University. Dataset. https://doi.org/10.4121/uuid:500573e6-accc-4b0c-9576-aa5468b10cee

- Licence: [4TU General Terms of Use](https://doi.org/10.4121/resource:terms_of_use). The rights holder is the creator named above.
- The data is used here for non-commercial purposes only.
- Anyone who shares the data or the numbers from this project further must include this credit to the source.
- The raw log is not stored in this repository. The build script downloads it from 4TU.ResearchData.
- Only totals and medians are published. No ticket ids or person names.

Software used:

- [pm4py](https://github.com/process-intelligence-solutions/pm4py) to read the XES log. pm4py is licensed under AGPL v3. This project only uses it as an installed package and does not include its code.
- [pandas](https://pandas.pydata.org/) for the tables, [pytest](https://pytest.org/) for the tests.
- [Cytoscape.js](https://js.cytoscape.org/) 3.30.2 to draw the map (MIT licence, copy in `site/vendor/`).

## Limits

This project is honest about what it does not do:

- **One old log.** The data comes from one company, from March 2010 to May 2012. The results describe that system at that time, not support teams in general.
- **Steps are status changes.** The map shows what the system logged, not what people really did between two status changes.
- **Clock time, not working time.** Waits include nights, weekends and holidays. There is no business hours calendar.
- **"Probably automatic" is a guess.** It is based on how regular the wait is. The data does not say which steps are automatic.
- **No causes.** The page shows where tickets wait and loop. It does not say why. A "step back" is not always a mistake, and a repeated status may be a normal update.
- **Simple what-if.** "If we fixed this" assumes nothing else changes. In a real team, a faster step can make the next queue longer.
- **Small groups.** Some Impact groups are small (Major has 3 tickets), so their numbers can change a lot by chance. The page shows a note for groups under 30 tickets.
- **Top paths only.** The slider covers the 20 most common paths (about 54 percent of tickets) or all tickets. There are 2,278 different paths in total.
- **No team or person view.** The log has 649 support groups, which is too many for one filter, and person names are left out on purpose.
- **Map layout.** Steps are placed by a simple rule (where they usually sit in a ticket's path). With all paths shown, the map has many arrows.
- **Licences.** The MIT licence covers the code in this repository only. The data stays under the 4TU terms (non-commercial use, credit required).

## Licence

Code: MIT licence, see [LICENSE](LICENSE). Copyright 2026 Maryam Nisar Ahmad.
