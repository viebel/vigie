(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  /* ——— Échanges avec le serveur ——— */

  async function read(response) {
    const data = await response.json().catch(() => ({ error: response.statusText }));
    if (!response.ok) throw new Error(data.error || response.statusText);
    return data;
  }
  const api = {
    get: (path) => fetch(path).then(read),
    post: (path, body) =>
      fetch(path, {
        method: "POST",
        headers: { "x-vigie": "1", "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      }).then(read),
  };
  const enc = encodeURIComponent;

  /* ——— Petits outils de DOM ——— */

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs ?? {})) {
      if (value == null || value === false) continue;
      if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else if (key === "class") el.className = value;
      else if (key === "text") el.textContent = value;
      else if (key in el && typeof el[key] !== "object") el[key] = value;
      else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }

  const ICONS = {
    play: '<path d="M5 3.2v9.6L13 8z" fill="currentColor"/>',
    stop: '<rect x="4" y="4" width="8" height="8" rx="1.6" fill="currentColor"/>',
    restart: '<path d="M12.6 8.2A4.6 4.6 0 1 1 11.2 4.8M12.8 2.6v3h-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    open: '<path d="M9 2.8h4.2V7M13.2 2.8 7.4 8.6M11.4 9.4v3.8H2.8V4.6h3.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    branch: '<g fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="5.5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.1c0 2.4-2.4 2.9-7 3.4"/></g>',
    grid: '<g fill="currentColor"><rect x="2" y="2" width="5" height="5" rx="1.2"/><rect x="9" y="2" width="5" height="5" rx="1.2"/><rect x="2" y="9" width="5" height="5" rx="1.2"/><rect x="9" y="9" width="5" height="5" rx="1.2"/></g>',
    refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    warn: '<path d="M8 1.8 15 14H1z" fill="currentColor" opacity=".2"/><path d="M8 1.8 15 14H1z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M8 6v3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.8" r=".9" fill="currentColor"/>',
    check: '<circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="m5 8.2 2 2 4-4.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    terminal: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="m4.5 6.2 2 1.8-2 1.8M8 10h3.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
    up: '<path d="M8 13V3.5M4 7.3 8 3.3l4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
    down: '<path d="M8 3v9.5M4 8.7l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
    fetch: '<path d="M8 2.5v8M4.8 7.6 8 10.8l3.2-3.2M3 13.5h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    commit: '<g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="2.6"/><path d="M1.5 8h3.9M10.6 8h3.9"/></g>',
    history: '<g fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.4 1.6"/></g>',
  };
  function icon(name, cls = "") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", `icon ${cls}`.trim());
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = ICONS[name];
    return svg;
  }

  /** Remplace le contenu de `el` seulement s'il diffère : rien ne clignote, aucun clic ne se perd. */
  function swap(el, ...nodes) {
    const next = h("div", {}, nodes);
    if (next.innerHTML !== el.innerHTML) el.replaceChildren(...next.childNodes);
  }

  let toastTimer;
  function toast(message, bad = false) {
    const el = $("toast");
    el.textContent = message;
    el.className = "show" + (bad ? " bad" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.className = bad ? "bad" : ""), bad ? 7000 : 2600);
  }

  /* ——— État ——— */

  const store = {
    projects: [],
    git: {},
    loaded: false,
    route: { project: null, tab: "summary" },
    filter: "all",
    search: "",
    pending: new Set(),
    outputs: new Map(),
  };
  const uiStates = new Map();
  function ui(name) {
    if (!uiStates.has(name)) {
      uiStates.set(name, {
        unchecked: new Set(),
        file: null,
        commit: null,
        logServer: null,
        textarea: null,
        diffKey: null,
      });
    }
    return uiStates.get(name);
  }
  const projectByName = (name) => store.projects.find((p) => p.name === name);
  const pretty = (path) => (path ?? "").replace(/^\/Users\/[^/]+\//, "~/");

  function since(seconds) {
    if (seconds == null) return "";
    if (seconds < 60) return "a few seconds";
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`;
    const days = Math.floor(seconds / 86400);
    return `${days} day${days > 1 ? "s" : ""}`;
  }
  /** “3 days ago”, from a Unix timestamp. */
  function ago(time) {
    const s = Math.max(0, Date.now() / 1000 - time);
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    const days = Math.floor(s / 86400);
    if (days < 31) return `${days} day${days > 1 ? "s" : ""} ago`;
    return new Date(time * 1000).toLocaleDateString("en-US", { day: "numeric", month: "short", year: days > 300 ? "numeric" : undefined });
  }
  const plural = (n, one, many = one + "s") => `${n} ${n > 1 ? many : one}`;

  function projectStatus(p) {
    if (p.servers.some((s) => s.state === "busy" || s.state === "crashed")) return "bad";
    if (p.strays.length) return "warn";
    if (p.servers.some((s) => s.state === "starting")) return "starting";
    if (p.servers.some((s) => s.state === "running")) return "running";
    return p.servers.length ? "stopped" : "none";
  }
  const isOn = (s) => s.state === "running" || s.state === "starting";

  function stateText(s) {
    switch (s.state) {
      case "running":
        return `Running${s.uptime != null ? ` for ${since(s.uptime)}` : ""}${s.byVigie ? ", started by Vigie" : ""}`;
      case "starting":
        return "Starting…";
      case "crashed":
        return `Exited with an error (code ${s.exit.code})`;
      case "busy":
        return `Port ${s.port} is used by ${pretty(s.by)}`;
      default:
        return "Stopped";
    }
  }
  const stateClass = (s) => (s.state === "busy" || s.state === "crashed" ? "bad-text" : s.state === "starting" ? "warn-text" : "muted");

  const filters = {
    all: { label: "All", test: () => true },
    running: { label: "Running", test: (p) => p.servers.some(isOn) || p.strays.length > 0 },
    dirty: { label: "Uncommitted", test: (p) => (store.git[p.name]?.files?.length ?? 0) > 0 },
    sync: { label: "Out of sync", test: (p) => Boolean(store.git[p.name]?.ahead || store.git[p.name]?.behind) },
  };

  /* ——— Actions ——— */

  /** Une action à la fois par clé ; les boutons concernés restent grisés pendant ce temps. */
  async function act(key, work, after) {
    if (store.pending.has(key)) return;
    store.pending.add(key);
    render();
    try {
      await work();
    } catch (error) {
      toast(error.message, true);
    } finally {
      store.pending.delete(key);
      await after?.();
      render();
    }
  }
  const pendingKey = (kind, id) => `${kind}:${id}`;
  const isPending = (kind, id) => store.pending.has(pendingKey(kind, id));

  function serverAction(project, server, kind) {
    act(
      pendingKey("server", server.id),
      async () => {
        await api.post(`/api/server/${enc(server.id)}/${kind}`);
        if (kind !== "stop") {
          ui(project.name).logServer = server.id;
          toast(`${server.label ?? project.name}: ${kind === "start" ? "starting" : "restarting"}.`);
        } else toast(`${server.label ?? project.name} stopped.`);
      },
      refreshServers,
    );
  }

  function stopStray(project, port) {
    act(pendingKey("stray", `${project.name}@${port}`), async () => {
      await api.post(`/api/project/${enc(project.name)}/stop-port/${port}`);
      toast(`The server on port ${port} stopped.`);
    }, refreshServers);
  }

  function gitAction(project, what) {
    act(
      pendingKey("git", project.name),
      async () => {
        const result = await api.post(`/api/git/${enc(project.name)}/${what}`);
        store.outputs.set(project.name, result);
        toast(result.ok ? `${project.name}: ${what} done.` : `${project.name}: ${what} failed.`, !result.ok);
      },
      () => refreshGit(project.name),
    );
  }

  function commit(project) {
    const state = ui(project.name);
    const message = state.textarea?.value.trim();
    const paths = selectedPaths(project.name);
    if (!message) {
      state.textarea?.focus();
      return toast("Write a commit message first.", true);
    }
    if (!paths.length) return toast("No file selected.", true);
    act(
      pendingKey("git", project.name),
      async () => {
        const result = await api.post(`/api/git/${enc(project.name)}/commit`, { message, paths });
        store.outputs.set(project.name, result);
        if (!result.ok) throw new Error(result.output || "The commit failed.");
        state.textarea.value = "";
        state.unchecked.clear();
        state.file = null;
        toast(`${project.name}: committed.`);
      },
      () => refreshGit(project.name),
    );
  }

  function selectedPaths(name) {
    const files = store.git[name]?.files ?? [];
    const state = ui(name);
    return files.filter((f) => !state.unchecked.has(f.path)).map((f) => f.path);
  }

  /* ——— Navigation ——— */

  const TABS = [
    ["summary", "Summary"],
    ["changes", "Changes"],
    ["history", "History"],
    ["log", "Log"],
  ];

  function readRoute() {
    const [, kind, name, tab] = location.hash.split("/");
    if (kind === "p" && name) store.route = { project: decodeURIComponent(name), tab: TABS.some(([t]) => t === tab) ? tab : "summary" };
    else store.route = { project: null, tab: "summary" };
  }
  function go(project, tab = "summary") {
    location.hash = project ? `#/p/${enc(project)}/${tab}` : "#/";
  }

  /* ——— Barre latérale ——— */

  function renderNav() {
    const nav = $("nav");
    const query = store.search.trim().toLowerCase();
    const items = store.projects.filter((p) => !query || p.name.toLowerCase().includes(query));
    const overview = h(
      "a",
      { class: "nav-item", href: "#/", "aria-current": store.route.project ? null : "page" },
      icon("grid"),
      h("span", { class: "name" }, "Overview"),
    );
    swap(
      nav,
      overview,
      h("div", { class: "nav-title" }, "Projects"),
      items.length
        ? items.map((p) => {
            const st = store.git[p.name];
            const changes = st?.files?.length ?? 0;
            return h(
              "a",
              {
                class: "nav-item",
                href: `#/p/${enc(p.name)}/${store.route.project ? store.route.tab : "summary"}`,
                "aria-current": store.route.project === p.name ? "page" : null,
                title: pretty(p.dir),
              },
              h("span", { class: `dot ${projectStatus(p)}` }),
              h("span", { class: "name" }, p.name),
              st?.ahead ? h("span", { class: "badge blue", title: `${plural(st.ahead, "commit")} to push` }, `↑${st.ahead}`) : null,
              changes ? h("span", { class: "badge", title: `${plural(changes, "changed file")}` }, changes) : null,
            );
          })
        : h("div", { class: "nav-empty" }, "No matching project."),
    );
  }

  function renderFoot() {
    const running = store.projects.flatMap((p) => p.servers).filter((s) => s.state === "running").length;
    const dirty = store.projects.filter(filters.dirty.test).length;
    const problems = store.projects.filter((p) => ["bad", "warn"].includes(projectStatus(p))).length;
    swap(
      $("foot"),
      h("div", {}, h("b", {}, running), ` server${running > 1 ? "s" : ""} running`),
      h("div", {}, h("b", {}, dirty), ` repo${dirty > 1 ? "s" : ""} with uncommitted changes`),
      problems ? h("div", { class: "warn-text" }, h("b", { class: "warn-text" }, problems), ` project${problems > 1 ? "s" : ""} need${problems > 1 ? "" : "s"} attention`) : null,
    );
  }

  /* ——— Barre d’outils ——— */

  function serverButtons(project, server, mode = "full") {
    const busy = isPending("server", server.id);
    const on = isOn(server);
    const blocked = !on && (server.state === "busy" || project.strays.length > 0);
    const why = server.state === "busy"
      ? stateText(server)
      : project.strays.length
        ? `A ${project.name} server is already running on port ${project.strays.map((s) => s.port).join(", ")}`
        : null;
    const who = project.servers.length > 1 ? ` ${server.label}` : "";
    if (mode === "icon") {
      return on
        ? h("button", { class: "round", title: `Stop${who}`, disabled: busy, onclick: () => serverAction(project, server, "stop") }, icon("stop", "sm"))
        : h("button", { class: "round primary", title: why ?? `Start${who}`, disabled: busy || blocked, onclick: () => serverAction(project, server, "start") }, icon("play", "sm"));
    }
    const name = mode === "compact" ? who : "";
    return [
      on && mode === "full"
        ? h("button", { class: "plain", title: "Restart", disabled: busy, onclick: () => serverAction(project, server, "restart") }, icon("restart"))
        : null,
      on
        ? h("button", { disabled: busy, onclick: () => serverAction(project, server, "stop") }, icon("stop", "sm"), busy ? "Stopping…" : `Stop${name}`)
        : h(
            "button",
            { class: "primary", disabled: busy || blocked, title: why, onclick: () => serverAction(project, server, "start") },
            icon("play", "sm"),
            busy ? "Starting…" : `Start${name}`,
          ),
    ];
  }

  function renderToolbar() {
    const bar = $("toolbar");
    const project = store.route.project && projectByName(store.route.project);
    if (!project) {
      const running = store.projects.flatMap((p) => p.servers).filter((s) => s.state === "running").length;
      swap(
        bar,
        h("div", { class: "title" }, h("h1", {}, "Overview"), h("div", { class: "subtitle" }, `${plural(store.projects.length, "project")} · ${plural(running, "server")} running`)),
        h(
          "div",
          { class: "segmented", role: "group", "aria-label": "Filtrer" },
          Object.entries(filters).map(([key, f]) =>
            h(
              "button",
              { "aria-pressed": String(store.filter === key), onclick: () => ((store.filter = key), render()) },
              f.label,
              h("span", { class: "count" }, store.projects.filter(f.test).length),
            ),
          ),
        ),
        h("div", { class: "actions" }, h("button", { class: "plain", title: "Refresh (⌘R)", onclick: refreshAll }, icon("refresh"))),
      );
      return;
    }
    const st = store.git[project.name];
    const changes = st?.files?.length ?? 0;
    swap(
      bar,
      h(
        "div",
        { class: "title" },
        h("h1", {}, project.name),
        h("div", { class: "subtitle" }, pretty(project.dir), st?.branch ? [" · ", icon("branch"), st.branch] : null),
      ),
      h(
        "div",
        { class: "segmented", role: "tablist" },
        TABS.map(([key, label]) =>
          h(
            "button",
            { role: "tab", "aria-pressed": String(store.route.tab === key), onclick: () => go(project.name, key) },
            label,
            key === "changes" && changes ? h("span", { class: "count" }, changes) : null,
          ),
        ),
      ),
      h(
        "div",
        { class: "actions" },
        project.servers.length === 1 && isOn(project.servers[0])
          ? h("button", { class: "plain", title: `Open https://${project.servers[0].host}`, onclick: () => window.open(`https://${project.servers[0].host}`, "_blank", "noopener") }, icon("open"))
          : null,
        project.servers.map((s) => serverButtons(project, s, "compact")),
      ),
    );
  }

  /* ——— Vue d’ensemble ——— */

  function renderOverview(view) {
    const rows = store.projects.filter(filters[store.filter].test);
    if (!rows.length) {
      swap(view, empty("check", "Nothing here", "No project matches this filter."));
      return;
    }
    swap(
      view,
      h(
        "table",
        { class: "table" },
        h(
          "thead",
          {},
          h("tr", {}, ["Project", "Server", "Status", "Branch", "Changes", "Sync", ""].map((t) => h("th", {}, t))),
        ),
        h(
          "tbody",
          {},
          rows.map((p) => {
            const st = store.git[p.name];
            const changes = st?.files?.length ?? 0;
            return h(
              "tr",
              { onclick: () => go(p.name) },
              h("td", {}, h("div", { class: "proj" }, h("span", { class: `dot ${projectStatus(p)}` }), p.name)),
              h(
                "td",
                {},
                h(
                  "div",
                  { class: "stack" },
                  p.servers.length
                    ? p.servers.map((s) =>
                        h(
                          "div",
                          { class: "line" },
                          isOn(s)
                            ? h("a", { href: `https://${s.host}`, target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, s.host)
                            : h("span", { class: "muted" }, s.host),
                          h("span", { class: "mono muted" }, `:${s.port}`),
                        ),
                      )
                    : h("div", { class: "line muted" }, "—"),
                ),
              ),
              h(
                "td",
                {},
                h(
                  "div",
                  { class: "stack" },
                  p.servers.map((s) => h("div", { class: `line ${stateClass(s)}` }, stateText(s).replace(/, started by Vigie$/, ""))),
                  p.strays.map((x) => h("div", { class: "line warn-text" }, icon("warn", "sm"), `also on port ${x.port}`)),
                ),
              ),
              h("td", {}, h("div", { class: "line mono" }, st?.branch ?? h("span", { class: "muted" }, st?.error ? "no repo" : ""))),
              h("td", {}, h("div", { class: "line" }, changes ? h("span", { class: "warn-text" }, plural(changes, "file")) : st?.error ? "" : h("span", { class: "muted" }, "clean"))),
              h("td", {}, h("div", { class: "line" }, syncText(st))),
              h(
                "td",
                { onclick: (e) => e.stopPropagation() },
                h("div", { class: "stack" }, p.servers.map((s) => h("div", { class: "line end" }, serverButtons(p, s, "icon")))),
              ),
            );
          }),
        ),
      ),
    );
  }

  function syncText(st) {
    if (!st || st.error) return "";
    if (!st.upstream) return h("span", { class: "muted" }, "no upstream");
    if (!st.ahead && !st.behind) return h("span", { class: "muted" }, "up to date");
    return h(
      "span",
      { class: "blue-text", title: `${plural(st.ahead, "commit")} to push, ${st.behind} to pull` },
      st.ahead ? `↑${st.ahead} ` : "",
      st.behind ? `↓${st.behind}` : "",
    );
  }

  function empty(iconName, title, text, ...extra) {
    return h("div", { class: "empty" }, icon(iconName), h("strong", {}, title), text ? h("div", {}, text) : null, extra);
  }

  /* ——— Aperçu d’un projet ——— */

  function renderApercu(view, project) {
    const st = store.git[project.name];
    const output = store.outputs.get(project.name);
    const gitBusy = isPending("git", project.name);
    const page = h("div", { class: "page" });

    for (const stray of project.strays) {
      const busy = isPending("stray", `${project.name}@${stray.port}`);
      page.append(
        h(
          "div",
          { class: "banner" },
          icon("warn"),
          h(
            "div",
            { class: "text" },
            h("strong", {}, `A ${project.name} server is running on port ${stray.port}, which is not its own.`),
            `Two dev servers on the same folder corrupt each other’s build: stop this one before starting another. (pid ${stray.pid}${stray.uptime != null ? `, running for ${since(stray.uptime)}` : ""})`,
          ),
          h("button", { disabled: busy, onclick: () => stopStray(project, stray.port) }, icon("stop", "sm"), busy ? "Stopping…" : `Stop port ${stray.port}`),
        ),
      );
    }

    if (project.servers.length) {
      page.append(
        h(
          "section",
          {},
          h("h2", { class: "group-title" }, project.servers.length > 1 ? "Servers" : "Server"),
          project.servers.map((s) =>
            h(
              "div",
              { class: "group", style: "margin-bottom:12px" },
              h(
                "div",
                { class: "server-head" },
                h("span", { class: `dot ${s.state}` }),
                h(
                  "div",
                  { class: "what" },
                  h(
                    "div",
                    { class: "host" },
                    isOn(s) ? h("a", { href: `https://${s.host}`, target: "_blank", rel: "noopener" }, `https://${s.host}`) : `https://${s.host}`,
                    s.label ? h("span", { class: "muted" }, ` — ${s.label}`) : null,
                  ),
                  h("div", { class: `state ${stateClass(s)}` }, stateText(s)),
                ),
                h(
                  "div",
                  { class: "buttons" },
                  h("button", { class: "plain", title: "Show log", onclick: () => ((ui(project.name).logServer = s.id), go(project.name, "log")) }, icon("terminal")),
                  serverButtons(project, s),
                ),
              ),
              row("Port", h("span", { class: "mono selectable" }, s.port)),
              row("Command", h("span", { class: "mono selectable" }, s.cmd)),
              s.pid && s.state !== "stopped" ? row("Process", h("span", { class: "mono selectable" }, s.pid)) : null,
            ),
          ),
        ),
      );
    }

    if (st && !st.error) {
      page.append(
        h(
          "section",
          {},
          h("h2", { class: "group-title" }, "Git"),
          h(
            "div",
            { class: "group" },
            row("Branch", h("span", { class: "mono" }, st.branch ?? "—")),
            row("Upstream", st.upstream ? h("span", { class: "mono" }, st.upstream) : h("span", { class: "muted" }, "none")),
            row(
              "Sync",
              h(
                "div",
                { style: "display:flex;align-items:center;gap:10px" },
                h("span", { style: "flex:1" }, syncText(st)),
                h("button", { disabled: gitBusy, onclick: () => gitAction(project, "fetch") }, icon("fetch", "sm"), "Fetch"),
                h("button", { disabled: gitBusy || !st.upstream, onclick: () => gitAction(project, "pull") }, icon("down", "sm"), st.behind ? `Pull (${st.behind})` : "Pull"),
                h("button", { disabled: gitBusy, class: st.ahead ? "primary" : "", onclick: () => gitAction(project, "push") }, icon("up", "sm"), st.ahead ? `Push (${st.ahead})` : "Push"),
              ),
            ),
            row(
              "Changes",
              st.files.length
                ? h("a", { href: `#/p/${enc(project.name)}/changes` }, plural(st.files.length, "changed file"))
                : h("span", { class: "muted" }, "none, everything is committed"),
            ),
            st.stashes ? row("Stashes", `${st.stashes}`) : null,
            st.log[0]
              ? row(
                  "Last commit",
                  h("a", { href: `#/p/${enc(project.name)}/history` }, st.log[0].subject),
                  h("span", { class: "muted" }, ` — ${ago(st.log[0].time)}`),
                )
              : null,
            output ? h("pre", { class: "output" + (output.ok ? "" : " bad") }, output.output || (output.ok ? "Done." : "Failed.")) : null,
          ),
        ),
      );
    } else if (st?.error) {
      page.append(h("section", {}, h("h2", { class: "group-title" }, "Git"), h("div", { class: "group" }, row("Repository", h("span", { class: "muted" }, st.error)))));
    }
    swap(view, page);
  }

  function row(label, ...value) {
    return h("div", { class: "row" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value));
  }

  /* ——— Modifications ——— */

  function paintDiff(el, text) {
    el.replaceChildren(
      ...text.split("\n").map((line) => {
        let kind = "";
        if (/^(diff |index |\+\+\+ |--- |new file|deleted file|similarity|rename )/.test(line)) kind = "meta";
        else if (line.startsWith("@@")) kind = "hunk";
        else if (line[0] === "+") kind = "add";
        else if (line[0] === "-") kind = "del";
        return h("span", { class: `ln ${kind}` }, line);
      }),
    );
  }

  async function loadDiff(project, path, viewer) {
    const state = ui(project.name);
    const key = `${path}`;
    state.diffKey = key;
    if (!viewer.childElementCount) viewer.replaceChildren(h("span", { class: "ln meta" }, "Loading…"));
    try {
      const { kind, text } = await api.get(`/api/diff/${enc(project.name)}?path=${enc(path)}`);
      if (state.diffKey !== key) return;
      if (kind === "diff" || kind === "new") paintDiff(viewer, text || "(no content changes)");
      else if (kind === "directory") paintDiff(viewer, text.split("\n").filter(Boolean).map((f) => "+ " + f).join("\n"));
      else viewer.replaceChildren(h("span", { class: "ln meta" }, text));
    } catch (error) {
      viewer.replaceChildren(h("span", { class: "ln meta" }, error.message));
    }
  }

  function renderChanges(view, project, { reloadDiff = false } = {}) {
    const st = store.git[project.name];
    if (!st) return view.replaceChildren(empty("history", "Loading…"));
    if (st.error) return view.replaceChildren(empty("warn", "Not a git repository", st.error));
    const state = ui(project.name);
    if (!st.files.length) {
      return view.replaceChildren(
        empty("check", "Nothing to commit", "The working tree is clean.", st.ahead ? h("div", { style: "margin-top:10px" }, h("button", { class: "primary", onclick: () => gitAction(project, "push") }, icon("up", "sm"), `Push ${plural(st.ahead, "commit")}`)) : null),
      );
    }
    for (const path of [...state.unchecked]) if (!st.files.some((f) => f.path === path)) state.unchecked.delete(path);
    if (!state.file || !st.files.some((f) => f.path === state.file)) state.file = st.files[0].path;

    if (!state.textarea) {
      state.textarea = h("textarea", {
        placeholder: "Commit message",
        spellcheck: true,
        onkeydown: (event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            commit(projectByName(project.name));
          }
        },
      });
    }

    const selected = selectedPaths(project.name).length;
    const all = selected === st.files.length;
    const master = h("input", {
      type: "checkbox",
      checked: selected > 0,
      title: all ? "Deselect all" : "Select all",
      onchange: () => {
        state.unchecked = all ? new Set(st.files.map((f) => f.path)) : new Set();
        renderChanges(view, project);
      },
    });
    master.indeterminate = selected > 0 && !all;

    const busy = isPending("git", project.name);
    const list = h(
      "div",
      { class: "list" },
      st.files.map((f) => {
        const letter = f.x === "?" ? "N" : (f.x !== " " ? f.x : f.y);
        const parts = f.path.replace(/\/$/, "").split("/");
        const base = parts.pop() + (f.path.endsWith("/") ? "/" : "");
        const box = h("input", {
          type: "checkbox",
          checked: !state.unchecked.has(f.path),
          onclick: (event) => event.stopPropagation(),
          onchange: (event) => {
            if (event.target.checked) state.unchecked.delete(f.path);
            else state.unchecked.add(f.path);
            renderChanges(view, project);
          },
        });
        return h(
          "div",
          {
            class: "list-item" + (state.file === f.path ? " current" : ""),
            title: `${f.kind}${f.orig ? ` (from ${f.orig})` : ""}`,
            onclick: () => {
              state.file = f.path;
              renderChanges(view, project);
            },
          },
          box,
          h("span", { class: `status-letter ${letter}` }, letter),
          h("div", { class: "file" }, h("span", { class: "base" }, base), parts.length ? h("span", { class: "dir muted" }, parts.join("/")) : null),
        );
      }),
    );

    const current = st.files.find((f) => f.path === state.file);
    let split = view.querySelector(".split.changes");
    const fresh = !split || split.dataset.project !== project.name;
    if (fresh) {
      split = h("div", { class: "split changes" }, h("div", { class: "pane left" }), h("div", { class: "pane" }, h("div", { class: "pane-head" }), h("div", { class: "code-view selectable" })));
      split.dataset.project = project.name;
      view.replaceChildren(split);
    }
    const oldLeft = split.firstElementChild;
    const scroll = oldLeft.querySelector(".list")?.scrollTop ?? 0;
    const typing = document.activeElement === state.textarea;
    const [start, end] = [state.textarea.selectionStart, state.textarea.selectionEnd];

    const left = h(
      "div",
      { class: "pane left" },
      h("div", { class: "pane-head" }, master, h("span", { class: "grow" }, `${selected} of ${plural(st.files.length, "file")}`)),
      list,
      h(
        "div",
        { class: "composer" },
        state.textarea,
        h(
          "div",
          { class: "row" },
          h("span", { class: "hint" }, "⌘↩ to commit"),
          h(
            "button",
            { class: "primary", disabled: busy || !selected, onclick: () => commit(projectByName(project.name)) },
            icon("commit", "sm"),
            busy ? "Committing…" : all ? "Commit" : `Commit ${plural(selected, "file")}`,
          ),
        ),
      ),
    );
    oldLeft.replaceWith(left);
    left.querySelector(".list").scrollTop = scroll;
    if (typing) {
      state.textarea.focus();
      state.textarea.setSelectionRange(start, end);
    }
    const right = split.lastElementChild;
    swap(right.firstElementChild, h("span", { class: "grow path selectable" }, current.orig ? `${current.orig} → ${current.path}` : current.path), h("span", {}, current.kind));
    if (fresh || reloadDiff || state.diffKey !== state.file) loadDiff(project, state.file, right.lastElementChild);
  }

  /* ——— Historique ——— */

  function renderHistory(view, project) {
    const st = store.git[project.name];
    if (!st) return view.replaceChildren(empty("history", "Loading…"));
    if (st.error) return view.replaceChildren(empty("warn", "Not a git repository", st.error));
    if (!st.log.length) return view.replaceChildren(empty("history", "No commits", "This repository has no history yet."));
    const state = ui(project.name);
    if (!state.commit || !st.log.some((c) => c.hash === state.commit)) state.commit = st.log[0].hash;
    let split = view.querySelector(".split.history");
    if (!split || split.dataset.project !== project.name) {
      split = h("div", { class: "split history" }, h("div", { class: "pane left" }), h("div", { class: "pane" }, h("div", { class: "pane-head" }), h("div", { class: "code-view prose selectable" })));
      split.dataset.project = project.name;
      view.replaceChildren(split);
    }
    const oldLeft = split.firstElementChild;
    const scroll = oldLeft.querySelector(".list")?.scrollTop ?? 0;
    const viewer = split.lastElementChild.lastElementChild;
    const sameCommit = viewer.dataset.hash === state.commit;
    const left = h(
      "div",
      { class: "pane left" },
      h("div", { class: "pane-head" }, h("span", { class: "grow" }, `${plural(st.log.length, "recent commit")}`)),
      h(
        "div",
        { class: "list" },
        st.log.map((c) =>
          h(
            "div",
            {
              class: "commit-item" + (c.hash === state.commit ? " current" : ""),
              onclick: () => {
                state.commit = c.hash;
                renderHistory(view, project);
              },
            },
            h("span", { class: "subject" }, c.subject),
            h("span", { class: "meta muted" }, h("span", { class: "mono" }, c.hash), ` · ${c.author} · ${ago(c.time)}`),
          ),
        ),
      ),
    );
    oldLeft.replaceWith(left);
    left.querySelector(".list").scrollTop = scroll;
    swap(split.lastElementChild.firstElementChild, h("span", { class: "grow path selectable" }, state.commit));
    if (!sameCommit) {
      viewer.dataset.hash = state.commit;
      viewer.replaceChildren(h("span", { class: "ln meta" }, "Loading…"));
      const hash = state.commit;
      api
        .get(`/api/show/${enc(project.name)}/${hash}`)
        .then(({ text }) => {
          if (viewer.dataset.hash !== hash) return;
          viewer.replaceChildren(...text.trimEnd().split("\n").map((line) => h("span", { class: "ln" + (/^\s.*\|\s+\d+/.test(line) ? " meta" : "") }, line)));
        })
        .catch((error) => viewer.replaceChildren(h("span", { class: "ln meta" }, error.message)));
    }
  }

  /* ——— Journal ——— */

  function renderJournal(view, project) {
    if (!project.servers.length) return view.replaceChildren(empty("terminal", "No server", `${project.name} has no dev server.`));
    const state = ui(project.name);
    if (!project.servers.some((s) => s.id === state.logServer)) state.logServer = project.servers[0].id;
    const server = project.servers.find((s) => s.id === state.logServer);
    let terminal = view.querySelector(".terminal");
    const keep = terminal && terminal.dataset.server === server.id;
    if (!keep) {
      terminal = h("div", { class: "terminal" }, h("div", { class: "pane-head" }), h("pre", { class: "selectable" }));
      terminal.dataset.server = server.id;
      terminal.lastElementChild.dataset.server = server.id;
      view.replaceChildren(terminal);
    }
    swap(
      terminal.firstElementChild,
      project.servers.length > 1
        ? h(
            "div",
            { class: "segmented" },
            project.servers.map((s) =>
              h("button", { "aria-pressed": String(s.id === server.id), onclick: () => ((state.logServer = s.id), render()) }, h("span", { class: `dot ${s.state}` }), s.label),
            ),
          )
        : h("span", { class: `dot ${server.state}` }),
      h("span", { class: `grow ${stateClass(server)}` }, stateText(server)),
      serverButtons(project, server),
    );
    if (!keep) refreshLog();
  }

  async function refreshLog() {
    const pre = document.querySelector(".terminal pre");
    if (!pre) return;
    const id = pre.dataset.server;
    const stuck = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 30;
    try {
      const { text } = await api.get(`/api/logs/${enc(id)}`);
      if (pre.dataset.server !== id) return;
      const next = text ?? `No log: this server was not started by Vigie.\nStart it from here to follow its output.`;
      if (pre.textContent !== next) pre.textContent = next;
    } catch (error) {
      pre.textContent = error.message;
    }
    if (stuck) pre.scrollTop = pre.scrollHeight;
  }

  /* ——— Rendu ——— */

  function render(reason = "all") {
    renderNav();
    renderFoot();
    renderToolbar();
    const view = $("view");
    const project = store.route.project && projectByName(store.route.project);
    if (!store.loaded) return view.replaceChildren(empty("history", "Loading…"));
    if (store.route.project && !project) return view.replaceChildren(empty("warn", "Project not found", store.route.project, h("div", { style: "margin-top:10px" }, h("a", { href: "#/" }, "Back to the overview"))));
    if (!project) return renderOverview(view);
    document.title = `${project.name} — Vigie`;
    switch (store.route.tab) {
      case "changes":
        // Servers change every two seconds: no need to rebuild the file list for them.
        if (reason === "servers" && view.querySelector(".split")) return;
        return renderChanges(view, project, { reloadDiff: reason === "git" });
      case "history":
        if (reason === "servers" && view.querySelector(".split")) return;
        return renderHistory(view, project);
      case "log":
        return renderJournal(view, project);
      default:
        return renderApercu(view, project);
    }
  }

  async function refreshServers() {
    try {
      const { projects } = await api.get("/api/state");
      store.projects = projects;
      store.loaded = true;
      render("servers");
    } catch (error) {
      toast(`Vigie is not responding: ${error.message}`, true);
    }
  }

  async function refreshAllGit() {
    try {
      store.git = await api.get("/api/git");
      render("git");
    } catch (error) {
      toast(error.message, true);
    }
  }

  async function refreshGit(name) {
    try {
      store.git[name] = await api.get(`/api/git/${enc(name)}`);
      render("git");
    } catch (error) {
      toast(error.message, true);
    }
  }

  function refreshAll() {
    return Promise.all([refreshServers(), refreshAllGit()]).then(() => toast("Up to date."));
  }

  /* ——— Clavier ——— */

  document.addEventListener("keydown", (event) => {
    const mod = event.metaKey || event.ctrlKey;
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);
    if (mod && event.key.toLowerCase() === "f") {
      event.preventDefault();
      $("search").focus();
      $("search").select();
      return;
    }
    if (mod && event.key.toLowerCase() === "r" && !event.shiftKey) {
      event.preventDefault();
      refreshAll();
      return;
    }
    if (mod && /^[1-4]$/.test(event.key) && store.route.project) {
      event.preventDefault();
      go(store.route.project, TABS[Number(event.key) - 1][0]);
      return;
    }
    if (typing || mod || event.altKey) return;
    if (event.key === "/") {
      event.preventDefault();
      $("search").focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "j" || event.key === "k") {
      const query = store.search.trim().toLowerCase();
      const names = [null, ...store.projects.filter((p) => !query || p.name.toLowerCase().includes(query)).map((p) => p.name)];
      const at = names.indexOf(store.route.project);
      const step = event.key === "ArrowDown" || event.key === "j" ? 1 : -1;
      const next = names[Math.max(0, Math.min(names.length - 1, at + step))];
      event.preventDefault();
      go(next, store.route.tab);
    }
  });

  $("search").addEventListener("input", (event) => {
    store.search = event.target.value;
    renderNav();
  });
  $("search").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.target.value = "";
      store.search = "";
      renderNav();
      event.target.blur();
    } else if (event.key === "Enter") {
      const first = store.projects.find((p) => p.name.toLowerCase().includes(store.search.trim().toLowerCase()));
      if (first) go(first.name, store.route.project ? store.route.tab : "summary");
      event.target.blur();
    }
  });

  window.addEventListener("hashchange", () => {
    readRoute();
    if (!store.route.project) document.title = "Vigie";
    $("view").scrollTop = 0;
    render();
  });
  window.addEventListener("focus", () => refreshAllGit());

  readRoute();
  render();
  refreshServers().then(refreshAllGit);
  setInterval(refreshServers, 2000);
  setInterval(refreshAllGit, 15000);
  setInterval(() => {
    if (store.route.tab === "log") refreshLog();
  }, 1500);
})();
