// Ticket Process X-Ray: draws the process map and the panels from the JSON files in data/.
(function () {
  "use strict";

  const START = "__start";
  const END = "__end";

  const state = {
    filters: null,
    choice: null, // current filter choice
    group: null, // {graph, variants, insights, summary}
    positions: null, // fixed box positions, worked out once from all tickets
    cy: null,
    cache: {},
    showAll: true, // slider at the far right: every path
  };

  // ---------- small helpers ----------

  const $ = (id) => document.getElementById(id);

  function fmtCount(n) {
    return Math.round(n).toLocaleString("en-US");
  }

  function fmtDuration(hours) {
    if (hours == null) return "n/a";
    if (hours < 1) {
      const m = Math.round(hours * 60);
      return m === 1 ? "1 minute" : m + " minutes";
    }
    if (hours < 48) return hours.toFixed(1) + " hours";
    return (hours / 24).toFixed(1) + " days";
  }

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function fmtDate(iso) {
    if (!iso) return "n/a";
    const [y, m, d] = iso.split("-").map(Number);
    return d + " " + MONTHS[m - 1] + " " + y;
  }

  function fmtPercent(share) {
    return (share * 100).toFixed(1) + " percent";
  }

  function plural(n, word) {
    return fmtCount(n) + " " + word + (n === 1 ? "" : "s");
  }

  function splitLabel(step) {
    const i = step.indexOf(" / ");
    return i < 0 ? step : step.slice(0, i) + "\n" + step.slice(i + 3);
  }

  function edgeId(source, target) {
    return "e|" + source + "|" + target;
  }

  async function getJSON(path) {
    if (!state.cache[path]) {
      const res = await fetch(path);
      if (!res.ok) throw new Error("Could not load " + path + " (" + res.status + ")");
      state.cache[path] = await res.json();
    }
    return state.cache[path];
  }

  // Wait colour: green under 1 hour, yellow about 1 day, red 1 week or more.
  const STOPS = [
    [0.0, [26, 152, 80]],
    [0.25, [145, 207, 96]],
    [0.5, [254, 224, 139]],
    [0.75, [252, 141, 89]],
    [1.0, [215, 48, 39]],
  ];

  function waitPosition(hours) {
    if (hours <= 1) return 0;
    if (hours <= 24) return 0.5 * (Math.log(hours) / Math.log(24));
    if (hours >= 168) return 1;
    return 0.5 + 0.5 * (Math.log(hours / 24) / Math.log(7));
  }

  function waitColour(hours) {
    const t = waitPosition(hours);
    for (let i = 1; i < STOPS.length; i++) {
      if (t <= STOPS[i][0]) {
        const [t0, c0] = STOPS[i - 1];
        const [t1, c1] = STOPS[i];
        const f = (t - t0) / (t1 - t0);
        const c = c0.map((v, k) => Math.round(v + f * (c1[k] - v)));
        return "rgb(" + c.join(",") + ")";
      }
    }
    return "rgb(215,48,39)";
  }

  // ---------- layout: left to right columns ----------

  // Each step goes into a column by where it usually sits inside a ticket
  // (position 0 = first event, 1 = last event), rounded to fifths. Empty
  // columns are dropped. Inside a column, the busiest step is on top. Tall
  // columns zigzag left and right, so arrows inside the column stay visible.
  const COLUMN_GAP = 260;
  const ROW_GAP = 78;

  function computePositions(graph) {
    const byColumn = new Map();
    graph.nodes.forEach((n) => {
      const c = Math.round((n.position == null ? 0.5 : n.position) * 5);
      if (!byColumn.has(c)) byColumn.set(c, []);
      byColumn.get(c).push(n);
    });
    const columns = Array.from(byColumn.keys()).sort((a, b) => a - b);
    const pos = {};
    columns.forEach((c, i) => {
      const col = byColumn.get(c).sort((a, b) => b.events - a.events);
      const zigzag = col.length > 3 ? 62 : 0;
      col.forEach((n, r) => {
        const shift = r % 2 === 0 ? -zigzag : zigzag;
        pos[n.id] = { x: (i + 1) * COLUMN_GAP + shift, y: (r - (col.length - 1) / 2) * ROW_GAP };
      });
    });
    pos[START] = { x: 0, y: 0 };
    pos[END] = { x: (columns.length + 1) * COLUMN_GAP, y: 0 };
    return pos;
  }

  // ---------- map ----------

  function edgeWidth(count, max) {
    return 1.5 + 12 * Math.sqrt(count / Math.max(max, 1));
  }

  // The arrows to draw: either all arrows of the group, or only the arrows
  // used by the top K paths (then counts come from those paths only).
  function visibleEdges(k) {
    const g = state.group.graph;
    const full = new Map(g.edges.map((e) => [edgeId(e.source, e.target), e]));
    const startEdges = [];
    const endEdges = [];
    let edges;

    if (state.showAll) {
      edges = g.edges.map((e) => Object.assign({ shown: e.count, shownTickets: e.tickets }, e));
      g.nodes.forEach((n) => {
        if (n.starts) startEdges.push({ source: START, target: n.id, shown: n.starts });
        if (n.ends) endEdges.push({ source: n.id, target: END, shown: n.ends });
      });
    } else {
      const counts = new Map();
      const tickets = new Map();
      const starts = new Map();
      const ends = new Map();
      state.group.variants.variants.slice(0, k).forEach((v) => {
        const s = v.steps;
        starts.set(s[0], (starts.get(s[0]) || 0) + v.tickets);
        ends.set(s[s.length - 1], (ends.get(s[s.length - 1]) || 0) + v.tickets);
        const seen = new Set();
        for (let i = 0; i + 1 < s.length; i++) {
          const id = edgeId(s[i], s[i + 1]);
          counts.set(id, (counts.get(id) || 0) + v.tickets);
          if (!seen.has(id)) tickets.set(id, (tickets.get(id) || 0) + v.tickets);
          seen.add(id);
        }
      });
      edges = [];
      counts.forEach((c, id) => {
        const e = full.get(id);
        if (e) edges.push(Object.assign({}, e, { shown: c, shownTickets: tickets.get(id) }));
      });
      starts.forEach((c, id) => startEdges.push({ source: START, target: id, shown: c }));
      ends.forEach((c, id) => endEdges.push({ source: id, target: END, shown: c }));
    }
    return { edges, startEdges, endEdges };
  }

  function buildElements(k) {
    const g = state.group.graph;
    const { edges, startEdges, endEdges } = visibleEdges(k);
    const used = new Set();
    edges.concat(startEdges, endEdges).forEach((e) => {
      used.add(e.source);
      used.add(e.target);
    });
    const max = Math.max(1, ...edges.map((e) => e.shown), ...startEdges.map((e) => e.shown));
    const els = [];
    const P = state.positions;

    els.push({ data: { id: START, label: "Start", kind: "end" }, position: P[START] });
    els.push({ data: { id: END, label: "End", kind: "end" }, position: P[END] });
    g.nodes.forEach((n) => {
      if (!used.has(n.id) || !P[n.id]) return;
      els.push({ data: Object.assign({ label: splitLabel(n.id), kind: "step" }, n), position: P[n.id] });
    });
    edges.forEach((e) => {
      els.push({
        data: Object.assign({}, e, {
          id: edgeId(e.source, e.target),
          kind: "step",
          width: edgeWidth(e.shown, max),
          fade: 0.3 + 0.65 * Math.sqrt(e.shown / max),
          colour: waitColour(e.median_hours),
          autoLabel: e.automatic ? "probably automatic wait" : "",
        }),
      });
    });
    startEdges.concat(endEdges).forEach((e) => {
      els.push({
        data: Object.assign({}, e, {
          id: edgeId(e.source, e.target),
          kind: "end",
          width: edgeWidth(e.shown, max),
        }),
      });
    });
    return els;
  }

  const STYLE = [
    {
      selector: "node[kind = 'step']",
      style: {
        shape: "round-rectangle",
        width: 160,
        height: 46,
        "background-color": "#ffffff",
        "border-width": 1.5,
        "border-color": "#8a94a6",
        label: "data(label)",
        "text-wrap": "wrap",
        "text-max-width": 152,
        "text-valign": "center",
        "font-size": 12,
        color: "#1d2330",
      },
    },
    {
      selector: "node[kind = 'end']",
      style: {
        shape: "ellipse",
        width: 54,
        height: 54,
        "background-color": "#1d2330",
        label: "data(label)",
        color: "#ffffff",
        "text-valign": "center",
        "font-size": 12,
        "font-weight": "bold",
      },
    },
    {
      selector: "edge",
      style: {
        "curve-style": "bezier",
        "control-point-step-size": 36,
        width: "data(width)",
        "target-arrow-shape": "triangle",
        "arrow-scale": 0.9,
        opacity: 0.85,
      },
    },
    {
      selector: "edge[kind = 'step']",
      style: { "line-color": "data(colour)", "target-arrow-color": "data(colour)", opacity: "data(fade)" },
    },
    {
      selector: "edge[kind = 'end']",
      style: { "line-color": "#c4cad4", "target-arrow-color": "#c4cad4", "line-style": "dotted" },
    },
    {
      selector: "edge[?automatic]",
      style: {
        "line-style": "dashed",
        "line-dash-pattern": [10, 6],
        label: "data(autoLabel)",
        "font-size": 11,
        color: "#4a5363",
        "text-background-color": "#ffffff",
        "text-background-opacity": 0.9,
        "text-background-padding": 2,
        "text-rotation": "autorotate",
        "text-margin-y": -10,
        "z-index": 20,
        opacity: 1,
      },
    },
    {
      selector: "edge[?repeat]",
      style: { "loop-direction": "0deg", "loop-sweep": "-60deg", "control-point-step-size": 70 },
    },
    { selector: ".faded", style: { opacity: 0.12 } },
    { selector: "node.hl", style: { "border-width": 3, "border-color": "#2b59c3" } },
    { selector: "edge.hl", style: { opacity: 1, "z-index": 10 } },
  ];

  function drawMap() {
    const k = Number($("variant-slider").value);
    const els = buildElements(k);
    if (!state.cy) {
      state.cy = cytoscape({
        container: $("map"),
        elements: els,
        style: STYLE,
        layout: { name: "preset" },
        minZoom: 0.15,
        maxZoom: 2.5,
        autoungrabify: true,
        boxSelectionEnabled: false,
      });
      bindMapEvents(state.cy);
    } else {
      state.cy.elements().remove();
      state.cy.add(els);
    }
    state.cy.fit(undefined, 24);
  }

  function describe(ele) {
    const d = ele.data();
    if (ele.isNode()) {
      if (d.kind === "end") return d.label;
      return (
        d.id + ": " + plural(d.events, "event") + " in " + plural(d.tickets, "ticket") + ". " +
        plural(d.starts, "ticket") + " start here, " + plural(d.ends, "ticket") + " end here."
      );
    }
    if (d.kind === "end") {
      const word = d.source === START ? "start at " + d.target : "end at " + d.source;
      return plural(d.shown, "ticket") + " " + word + ".";
    }
    let text = d.source + " → " + d.target + ": ";
    if (!state.showAll) {
      text += fmtCount(d.shown) + " times in the shown paths. ";
    } else {
      text += plural(d.count, "time") + " in " + plural(d.tickets, "ticket") + ". ";
    }
    text += "Median wait " + fmtDuration(d.median_hours) + ", 90 percent of waits are " +
      fmtDuration(d.p90_hours) + " or less";
    if (!state.showAll) text += " (waits are for all tickets in this group)";
    text += ".";
    if (d.automatic) text += " Probably an automatic wait.";
    return text;
  }

  function clearHighlight() {
    if (state.cy) state.cy.elements().removeClass("faded hl");
    document.querySelectorAll(".variants li").forEach((li) => li.classList.remove("active"));
  }

  function highlight(collection) {
    const cy = state.cy;
    cy.elements().removeClass("hl").addClass("faded");
    collection.removeClass("faded").addClass("hl");
  }

  function bindMapEvents(cy) {
    const tip = $("tooltip");
    cy.on("mouseover", "node, edge", (evt) => {
      const p = evt.renderedPosition || evt.target.renderedPosition();
      const map = $("map");
      tip.textContent = describe(evt.target);
      tip.hidden = false;
      const left = Math.min(map.offsetLeft + p.x + 14, map.offsetLeft + map.clientWidth - 300);
      tip.style.left = Math.max(map.offsetLeft, left) + "px";
      tip.style.top = map.offsetTop + p.y + 14 + "px";
    });
    cy.on("mouseout", "node, edge", () => (tip.hidden = true));
    cy.on("tap", "node", (evt) => {
      const n = evt.target;
      clearHighlight();
      highlight(n.closedNeighborhood());
      $("map-detail").textContent = describe(n);
    });
    cy.on("tap", "edge", (evt) => {
      const e = evt.target;
      clearHighlight();
      highlight(e.union(e.connectedNodes()));
      $("map-detail").textContent = describe(e);
    });
    cy.on("tap", (evt) => {
      if (evt.target === cy) {
        clearHighlight();
        $("map-detail").textContent = "Tap a box or an arrow to see its numbers here.";
      }
    });
  }

  function highlightPath(steps) {
    const cy = state.cy;
    let col = cy.collection();
    const ids = [START].concat(steps, [END]);
    for (let i = 0; i + 1 < ids.length; i++) {
      col = col.union(cy.getElementById(ids[i])).union(cy.getElementById(ids[i + 1]));
      col = col.union(cy.getElementById(edgeId(ids[i], ids[i + 1])));
    }
    highlight(col);
  }

  // ---------- panels ----------

  function renderStats() {
    const s = state.group.summary;
    const tiles = [
      [fmtCount(s.tickets), "tickets"],
      [fmtCount(s.events), "status changes (events)"],
      [[fmtDate(s.first_event), " to ", fmtDate(s.last_event)], "date range"],
      [fmtDuration(s.lifetime_median_hours), "median ticket lifetime"],
      [fmtDuration(s.lifetime_p90_hours), "90 percent of tickets are done within"],
    ];
    const box = $("stats");
    box.textContent = "";
    tiles.forEach(([value, label]) => {
      const div = document.createElement("div");
      div.className = "stat";
      const v = document.createElement("div");
      v.className = "value";
      if (Array.isArray(value)) {
        v.classList.add("small");
        value.forEach((part, i) => {
          const span = document.createElement("span");
          span.textContent = part;
          if (i % 2 === 0) span.className = "nowrap";
          v.append(span);
        });
      } else {
        v.textContent = value;
      }
      const l = document.createElement("div");
      l.className = "label";
      l.textContent = label;
      div.append(v, l);
      box.append(div);
    });
  }

  function fillList(el, items, emptyText, clickable) {
    el.textContent = "";
    if (!items.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = emptyText;
      el.append(li);
      return;
    }
    items.forEach((item) => {
      const li = document.createElement("li");
      li.textContent = item.text;
      if (clickable && item.source) {
        li.className = "clickable";
        li.title = "Show on the map";
        li.addEventListener("click", () => focusEdge(item.source, item.target));
      }
      el.append(li);
    });
  }

  function showAllPaths() {
    if (state.showAll) return;
    state.showAll = true;
    updateVariantNote();
    drawMap();
  }

  function focusEdge(source, target) {
    showAllPaths();
    const e = state.cy.getElementById(edgeId(source, target));
    if (e.empty()) return;
    clearHighlight();
    highlight(e.union(e.connectedNodes()));
    $("map-detail").textContent = describe(e);
    $("map").scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function renderInsights() {
    const ins = state.group.insights;
    const min = ins.rules.min_tickets;
    document.querySelectorAll(".min-tickets").forEach((el) => (el.textContent = min));
    $("auto-tol").textContent = Math.round(ins.rules.auto_tolerance * 100);
    $("auto-min").textContent = ins.rules.auto_min_count;

    fillList($("stuck-list"), ins.stuck,
      "No handover in this group was seen in at least " + min + " tickets, so nothing is ranked.", true);

    const auto = $("auto-box");
    auto.textContent = "";
    if (ins.automatic.length) {
      const head = document.createElement("strong");
      head.textContent = "Not ranked: probably automatic waits";
      auto.append(head);
      ins.automatic.forEach((a) => {
        const p = document.createElement("p");
        p.className = "sentence";
        p.textContent = a.text;
        auto.append(p);
      });
    }

    $("loops-lead").textContent = ins.loops.lead || "No tickets in this group.";
    fillList($("back-list"), ins.loops.back, "No steps back in this group.", true);
    fillList($("repeat-list"), ins.loops.repeats, "No repeated steps in this group.", false);
    $("reopened").textContent = ins.reopened;
  }

  function renderVariants() {
    const v = state.group.variants;
    const list = $("variant-list");
    list.textContent = "";
    v.variants.slice(0, 10).forEach((item) => {
      const li = document.createElement("li");
      const meta = document.createElement("div");
      meta.className = "meta";
      meta.textContent = plural(item.tickets, "ticket") + " (" + fmtPercent(item.share) + ")";
      const path = document.createElement("div");
      path.className = "path";
      path.textContent = item.steps.join(" → ");
      li.append(meta, path);
      li.addEventListener("click", () => {
        showAllPaths();
        clearHighlight();
        li.classList.add("active");
        highlightPath(item.steps);
        $("map-detail").textContent = "Highlighted path: " + plural(item.tickets, "ticket") + " took exactly this path.";
        $("map").scrollIntoView({ behavior: "smooth", block: "center" });
      });
      list.append(li);
    });
  }

  function updateVariantNote() {
    const v = state.group.variants;
    const top = v.variants.length;
    const slider = $("variant-slider");
    slider.max = top + 1;
    if (state.showAll) slider.value = top + 1;
    const k = Number(slider.value);
    let text;
    if (state.showAll) {
      text = "Showing all " + fmtCount(v.distinct) + " different paths (every ticket). Move the slider left for a simpler map.";
    } else {
      const share = v.variants.slice(0, k).reduce((s, x) => s + x.share, 0);
      text = "Showing the " + (k === 1 ? "most common path" : k + " most common paths") +
        ", which cover " + fmtPercent(share) + " of the tickets in this group.";
    }
    $("variant-note").textContent = text;
  }

  function renderFix() {
    const select = $("fix-select");
    const edges = state.group.graph.edges
      .filter((e) => e.fixable)
      .sort((a, b) => b.total_hours - a.total_hours);
    const previous = select.value;
    select.textContent = "";
    edges.forEach((e) => {
      const opt = document.createElement("option");
      opt.value = edgeId(e.source, e.target);
      opt.textContent = e.source + " → " + e.target + " (median " + fmtDuration(e.median_hours) + ")";
      select.append(opt);
    });
    select.disabled = edges.length === 0;
    $("fix-slider").disabled = edges.length === 0;
    if (edges.some((e) => edgeId(e.source, e.target) === previous)) select.value = previous;
    updateFix();
  }

  function updateFix() {
    const pct = Number($("fix-slider").value);
    $("fix-pct").textContent = pct;
    const s = state.group.summary;
    const e = state.group.graph.edges.find((x) => edgeId(x.source, x.target) === $("fix-select").value);
    if (!e) {
      $("fix-result").textContent = "No handover in this group was seen in at least " +
        state.group.insights.rules.min_tickets + " tickets.";
      return;
    }
    const saved = (pct / 100) * e.total_hours / s.tickets;
    const before = s.lifetime_mean_hours;
    const after = before - saved;
    const share = before > 0 ? saved / before : 0;
    $("fix-result").textContent =
      "Average ticket lifetime: " + fmtDuration(before) + " now, about " + fmtDuration(after) +
      " after the fix (" + fmtDuration(saved) + " shorter, " + fmtPercent(share) + ").";
  }

  function renderFilters() {
    const box = $("impact-filter");
    box.textContent = "";
    $("impact-label").textContent = state.filters.label || "Group";
    state.filters.choices.forEach((c) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", c === state.choice ? "true" : "false");
      b.append(c.label + " ");
      const n = document.createElement("span");
      n.className = "count";
      n.textContent = "(" + fmtCount(c.tickets) + ")";
      b.append(n);
      b.addEventListener("click", () => selectChoice(c));
      box.append(b);
    });
    const note = $("sample-note");
    if (state.choice.small_sample) {
      note.hidden = false;
      note.textContent = "Small sample: only " + plural(state.choice.tickets, "ticket") +
        " in this group, so these numbers can change a lot by chance.";
    } else {
      note.hidden = true;
    }
  }

  function renderCredit() {
    const src = state.filters.source || {};
    const cite = $("citation");
    cite.textContent = "";
    if (src.citation) {
      const parts = src.citation.split(src.doi_url);
      cite.append(parts[0]);
      if (parts.length > 1) {
        const a = document.createElement("a");
        a.href = src.doi_url;
        a.textContent = src.doi_url;
        cite.append(a, parts[1]);
      }
    }
    if (src.licence_url) $("licence-link").href = src.licence_url;
    $("sim-banner").hidden = !src.simulated;
  }

  async function loadGroup(choice) {
    const base = "data/" + choice.folder;
    const [graph, variants, insights, summary] = await Promise.all([
      getJSON(base + "graph.json"),
      getJSON(base + "variants.json"),
      getJSON(base + "insights.json"),
      getJSON(base + "summary.json"),
    ]);
    return { graph, variants, insights, summary };
  }

  async function selectChoice(choice) {
    state.choice = choice;
    state.group = await loadGroup(choice);
    renderFilters();
    renderStats();
    updateVariantNote();
    drawMap();
    renderInsights();
    renderVariants();
    renderFix();
    $("map-detail").textContent = "Tap a box or an arrow to see its numbers here.";
  }

  async function start() {
    try {
      state.filters = await getJSON("data/filters.json");
      renderCredit();
      const all = state.filters.choices[0];
      const allGroup = await loadGroup(all);
      state.positions = computePositions(allGroup.graph);
      $("variant-slider").addEventListener("input", (evt) => {
        state.showAll = Number(evt.target.value) >= Number(evt.target.max);
        updateVariantNote();
        clearHighlight();
        drawMap();
      });
      $("fix-select").addEventListener("change", updateFix);
      $("fix-slider").addEventListener("input", updateFix);
      $("fit-btn").addEventListener("click", () => state.cy && state.cy.fit(undefined, 24));
      await selectChoice(all);
    } catch (err) {
      const main = document.querySelector("main");
      const p = document.createElement("p");
      p.className = "note warn";
      p.textContent = "The data could not be loaded. Open this page through a web server " +
        "(for example: python -m http.server inside the site folder). Details: " + err.message;
      main.prepend(p);
    }
  }

  start();
})();
