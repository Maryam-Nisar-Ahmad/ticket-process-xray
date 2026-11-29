// Ticket Process X-Ray: draws the process map and the panels from the JSON files in data/.
(function () {
  "use strict";

  const START = "__start";
  const END = "__end";

  const state = {
    filters: null,
    choice: null, // current filter choice
    group: null, // {graph, variants, insights, summary}
    cy: null,
    cache: {},
    showAll: false, // slider at the far right: every path
    paths: 10, // how many paths to show when not showing all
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

  // ---------- layout ----------

  // Each step goes into a column by where it usually sits inside a ticket
  // (position 0 = first event, 1 = last event), rounded to fifths. Only the
  // steps on the map are placed and empty columns are dropped, so the map
  // stays compact. Wide screens: columns run left to right, and a tall column
  // zigzags a little so arrows inside it stay visible. Phones: columns run
  // top to bottom with at most 2 steps side by side.
  // box sizes: wide screens and phones (smaller boxes so 2 fit side by side)
  const SIZES = {
    wide: { w: 210, h: 62, font: 18, cross: 56, pad: 14 },
    narrow: { w: 160, h: 68, font: 16, cross: 22, pad: 8 },
  };
  const END_SIZE = 56;
  const FLOW_GAP = 56; // space between two columns
  const SUB_GAP = 30; // space between two rows of one column (phone)
  const ZIGZAG = 60;
  const LABEL_ROOM = { wide: 120, narrow: 70 }; // extra space for the automatic wait label

  function sizes(narrow) {
    return narrow ? SIZES.narrow : SIZES.wide;
  }

  function isNarrow() {
    return $("map").clientWidth < 600;
  }

  function columnOf(n) {
    return Math.round((n.position == null ? 0.5 : n.position) * 5);
  }

  // roomBefore: columns that get extra space in front of them, so the label
  // of a "probably automatic wait" arrow fits between two columns
  function computePositions(nodes, narrow, roomBefore) {
    const groups = new Map();
    nodes.forEach((n) => {
      const c = columnOf(n);
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push(n);
    });
    const keys = Array.from(groups.keys()).sort((a, b) => a - b);
    const S = sizes(narrow);
    const maxPerLine = narrow ? 2 : 8;
    const flowSize = narrow ? S.h : S.w;
    const crossSize = narrow ? S.w : S.h;
    const place = (flow, cross) => (narrow ? { x: cross, y: flow } : { x: flow, y: cross });

    const pos = {};
    pos[START] = place(END_SIZE / 2, 0);
    let cursor = END_SIZE + FLOW_GAP;
    keys.forEach((key) => {
      if (roomBefore.has(key)) cursor += narrow ? LABEL_ROOM.narrow : LABEL_ROOM.wide;
      const group = groups.get(key).sort((a, b) => b.events - a.events);
      const lines = Math.ceil(group.length / maxPerLine);
      const perLine = Math.ceil(group.length / lines);
      const zig = !narrow && group.length > 3 ? ZIGZAG : 0;
      for (let l = 0; l < lines; l++) {
        const members = group.slice(l * perLine, (l + 1) * perLine);
        const flow = cursor + zig + l * (flowSize + SUB_GAP) + flowSize / 2;
        members.forEach((n, i) => {
          const cross = (i - (members.length - 1) / 2) * (crossSize + S.cross);
          pos[n.id] = place(flow + (i % 2 === 0 ? -zig : zig), cross);
        });
      }
      cursor += lines * flowSize + (lines - 1) * SUB_GAP + 2 * zig + FLOW_GAP;
    });
    pos[END] = place(cursor + END_SIZE / 2, 0);
    return pos;
  }

  // ---------- map ----------

  function edgeWidth(count, max) {
    return 2 + 14 * Math.sqrt(count / Math.max(max, 1));
  }

  function pathCount() {
    return Number($("variant-slider").value);
  }

  // The arrows to draw: either all arrows of the group, or only the arrows
  // used by the top K paths (then counts come from those paths only).
  function visibleEdges(k) {
    const g = state.group.graph;
    const full = new Map(g.edges.map((e) => [edgeId(e.source, e.target), e]));
    const startEdges = [];
    const endEdges = [];
    let edges;

    if (showingAll()) {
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

  function buildElements(k, narrow) {
    const g = state.group.graph;
    const { edges, startEdges, endEdges } = visibleEdges(k);
    const used = new Set();
    edges.concat(startEdges, endEdges).forEach((e) => {
      used.add(e.source);
      used.add(e.target);
    });
    const shownNodes = g.nodes.filter((n) => used.has(n.id));
    const byId = new Map(shownNodes.map((n) => [n.id, n]));
    const roomBefore = new Set();
    edges.forEach((e) => {
      if (!e.automatic || e.repeat) return;
      const a = columnOf(byId.get(e.source));
      const b = columnOf(byId.get(e.target));
      if (a !== b) roomBefore.add(Math.max(a, b));
    });
    const P = computePositions(shownNodes, narrow, roomBefore);
    const max = Math.max(1, ...edges.map((e) => e.shown), ...startEdges.map((e) => e.shown));
    const els = [];

    els.push({ data: { id: START, label: "Start", kind: "end" }, position: P[START] });
    els.push({ data: { id: END, label: "End", kind: "end" }, position: P[END] });
    // move each automatic wait label off its arrow: sideways from the arrow,
    // to the upper side (or the right side when the arrow runs straight down)
    edges.forEach((e) => {
      if (!e.automatic || e.repeat) return;
      const a = P[e.source];
      const b = P[e.target];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      let nx = -(b.y - a.y) / len;
      let ny = (b.x - a.x) / len;
      if (ny > 0.1 || (Math.abs(ny) <= 0.1 && nx < 0)) {
        nx = -nx;
        ny = -ny;
      }
      const off = Math.abs(nx) * 62 + Math.abs(ny) * 24 + 20;
      e.labelDx = Math.round(nx * off);
      e.labelDy = Math.round(ny * off);
    });

    const S = sizes(narrow);
    shownNodes.forEach((n) => {
      const look = { label: splitLabel(n.id), kind: "step", w: S.w, h: S.h, font: S.font, tw: S.w - 12 };
      els.push({ data: Object.assign(look, n), position: P[n.id] });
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
          labelDx: e.labelDx || 0,
          labelDy: e.labelDy || 0,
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
        width: "data(w)",
        height: "data(h)",
        "background-color": "#ffffff",
        "border-width": 2,
        "border-color": "#7d8696",
        label: "data(label)",
        "text-wrap": "wrap",
        "text-max-width": "data(tw)",
        "text-valign": "center",
        "font-size": "data(font)",
        "line-height": 1.2,
        color: "#1d2330",
      },
    },
    {
      selector: "node[kind = 'end']",
      style: {
        shape: "ellipse",
        width: END_SIZE,
        height: END_SIZE,
        "background-color": "#1d2330",
        label: "data(label)",
        color: "#ffffff",
        "text-valign": "center",
        "font-size": 16,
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
        "font-size": 15,
        "text-wrap": "wrap",
        "text-max-width": 100,
        color: "#2f3746",
        "text-background-color": "#ffffff",
        "text-background-opacity": 1,
        "text-background-padding": 3,
        "text-background-shape": "round-rectangle",
        "text-border-width": 1,
        "text-border-color": "#c4cad4",
        "text-border-opacity": 1,
        "text-margin-x": "data(labelDx)",
        "text-margin-y": "data(labelDy)",
        "z-index": 20,
        opacity: 1,
      },
    },
    {
      selector: "edge[?repeat]",
      style: { "loop-direction": "-20deg", "loop-sweep": "-50deg", "control-point-step-size": 44 },
    },
    { selector: ".faded", style: { opacity: 0.12 } },
    { selector: "node.hl", style: { "border-width": 3.5, "border-color": "#2b59c3" } },
    { selector: "edge.hl", style: { opacity: 1, "z-index": 10 } },
  ];

  // Size the map box to the shape of the drawing, then fit it snugly, so the
  // map is centred with no big empty area above or below.
  function fitMap() {
    const cy = state.cy;
    const box = $("map");
    const narrow = isNarrow();
    const pad = sizes(narrow).pad;
    const bb = cy.elements().boundingBox();
    const scale = Math.min((box.clientWidth - 2 * pad) / bb.w, 1.1);
    const height = Math.round(bb.h * scale + 2 * pad);
    const maxHeight = narrow ? 1400 : 760;
    box.style.height = Math.max(220, Math.min(height, maxHeight)) + "px";
    cy.resize();
    cy.fit(undefined, pad);
  }

  function drawMap() {
    const narrow = isNarrow();
    const els = buildElements(pathCount(), narrow);
    if (!state.cy) {
      state.cy = cytoscape({
        container: $("map"),
        elements: els,
        style: STYLE,
        layout: { name: "preset" },
        minZoom: 0.1,
        maxZoom: 2.5,
        autoungrabify: true,
        boxSelectionEnabled: false,
        userZoomingEnabled: false,
        userPanningEnabled: false,
      });
      bindMapEvents(state.cy);
    } else {
      state.cy.elements().remove();
      state.cy.add(els);
    }
    fitMap();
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
    if (!showingAll()) {
      text += fmtCount(d.shown) + " times in the shown paths. ";
    } else {
      text += plural(d.count, "time") + " in " + plural(d.tickets, "ticket") + ". ";
    }
    text += "Median wait " + fmtDuration(d.median_hours) + ", 90 percent of waits are " +
      fmtDuration(d.p90_hours) + " or less";
    if (!showingAll()) text += " (waits are for all tickets in this group)";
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

  // "all" when the slider is at the far right, or when the group has no more
  // paths than the slider asks for
  function showingAll() {
    return state.showAll || state.paths >= state.group.variants.variants.length + 1;
  }

  function showAllPaths() {
    if (showingAll()) return;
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

    const findings = $("key-findings");
    findings.textContent = "";
    (ins.key_findings || []).forEach((text) => {
      const li = document.createElement("li");
      li.textContent = text;
      findings.append(li);
    });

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
    slider.value = showingAll() ? top + 1 : Math.min(state.paths, top);
    const k = Number(slider.value);
    let text;
    if (showingAll()) {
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
      $("variant-slider").addEventListener("input", (evt) => {
        const value = Number(evt.target.value);
        state.showAll = value >= Number(evt.target.max);
        if (!state.showAll) state.paths = value;
        updateVariantNote();
        clearHighlight();
        drawMap();
      });
      $("fix-select").addEventListener("change", updateFix);
      $("fix-slider").addEventListener("input", updateFix);
      let timer = null;
      window.addEventListener("resize", () => {
        clearTimeout(timer);
        timer = setTimeout(() => state.group && drawMap(), 200);
      });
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
