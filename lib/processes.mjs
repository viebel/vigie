import { execFile, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readSync, statSync, writeSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { LOG_DIR } from "./config.mjs";

const run = promisify(execFile);

/**
 * Au-delà, ce sont des ports éphémères : ceux que Next, Vite ou un outil
 * ouvrent pour eux-mêmes, pas un serveur de dev qu'on viendrait voir.
 */
const EPHEMERAL = 49152;

/** Les serveurs lancés par la Vigie, tant qu'elle tourne. */
const children = new Map();

const inside = (path, dir) => path === dir || path.startsWith(dir + sep);

async function lsof(args) {
  try {
    const { stdout } = await run("lsof", args, { maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    // lsof sort en 1 quand il ne trouve rien, ou qu'un des processus a disparu entre-temps.
    if (error.code === 1) return error.stdout ?? "";
    throw error;
  }
}

/** Les sockets TCP en écoute : [{ pid, command, port }]. */
async function listeners() {
  const out = await lsof(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]);
  const found = new Map();
  let pid = 0;
  let command = "";
  for (const line of out.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") pid = Number(value);
    else if (line[0] === "c") command = value;
    else if (line[0] === "n") {
      const port = Number(value.slice(value.lastIndexOf(":") + 1));
      if (port && port < EPHEMERAL) found.set(`${pid}:${port}`, { pid, command, port });
    }
  }
  return [...found.values()];
}

/** Le dossier courant de chaque processus : Map(pid → chemin). */
async function cwds(pids) {
  const unique = [...new Set(pids)].filter(Boolean);
  const map = new Map();
  if (!unique.length) return map;
  const out = await lsof(["-a", "-d", "cwd", "-p", unique.join(","), "-Fpn"]);
  let pid = 0;
  for (const line of out.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n") map.set(pid, line.slice(1));
  }
  return map;
}

async function processTable() {
  const { stdout } = await run("ps", ["-Axo", "pid=,ppid=,args="], { maxBuffer: 16 * 1024 * 1024 });
  const table = new Map();
  for (const line of stdout.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (match) table.set(Number(match[1]), { pid: Number(match[1]), ppid: Number(match[2]), args: match[3] });
  }
  return table;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

/** Un shell où l'on tape des commandes, par opposition à `sh -c …` ou `zsh -lc …`. */
function isInteractiveShell(args) {
  const [first, ...rest] = args.split(/\s+/);
  const name = basename(first).replace(/^-/, "");
  if (!["zsh", "bash", "sh", "dash", "fish", "tcsh", "ksh"].includes(name)) return false;
  return !rest.some((flag) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(flag));
}

/** L'état de tous les serveurs, projet par projet. */
export async function serverStates(projects) {
  const all = await listeners();
  const where = await cwds(all.map((l) => l.pid));
  for (const l of all) l.cwd = where.get(l.pid) ?? null;

  const result = projects.map((project) => {
    const ports = new Set(project.servers.map((s) => s.port));
    const ownListeners = all.filter((l) => l.cwd && inside(l.cwd, project.dir));
    const strays = dedupe(ownListeners.filter((l) => !ports.has(l.port)));

    const servers = project.servers.map((server) => {
      const atPort = all.filter((l) => l.port === server.port);
      const mine = atPort.filter((l) => l.cwd && inside(l.cwd, project.dir));
      const child = children.get(server.id);
      const base = { id: server.id, label: server.label, port: server.port, host: server.host, cmd: server.cmd };
      if (mine.length) {
        return { ...base, state: "running", pid: mine[0].pid, byVigie: Boolean(child && !child.exit), since: child?.startedAt ?? null };
      }
      if (atPort.length) {
        const other = atPort[0];
        return { ...base, state: "busy", pid: other.pid, by: other.cwd ?? other.command };
      }
      if (child && !child.exit) return { ...base, state: "starting", pid: child.pid, since: child.startedAt };
      if (child?.exit) return { ...base, state: child.exit.code ? "crashed" : "stopped", exit: child.exit };
      return { ...base, state: "stopped" };
    });

    return { name: project.name, dir: project.dir, servers, strays };
  });
  return withUptime(result);
}

/** Depuis combien de secondes tourne chaque processus qui écoute (`ps -o etime`). */
async function withUptime(projects) {
  const pids = projects.flatMap((p) => [...p.servers.map((s) => s.state === "running" && s.pid), ...p.strays.map((s) => s.pid)]).filter(Boolean);
  if (!pids.length) return projects;
  const ages = new Map();
  try {
    const { stdout } = await run("ps", ["-o", "pid=,etime=", "-p", [...new Set(pids)].join(",")]);
    for (const line of stdout.trim().split("\n")) {
      const [pid, etime] = line.trim().split(/\s+/);
      const [, days, rest] = etime.match(/^(?:(\d+)-)?(.*)$/);
      const parts = rest.split(":").map(Number).reverse();
      ages.set(Number(pid), (Number(days ?? 0) * 86400) + parts[0] + (parts[1] ?? 0) * 60 + (parts[2] ?? 0) * 3600);
    }
  } catch {}
  for (const p of projects) {
    for (const s of p.servers) if (s.state === "running") s.uptime = ages.get(s.pid) ?? null;
    for (const s of p.strays) s.uptime = ages.get(s.pid) ?? null;
  }
  return projects;
}

function dedupe(list) {
  const seen = new Map();
  for (const l of list) if (!seen.has(l.port)) seen.set(l.port, { pid: l.pid, port: l.port, command: l.command });
  return [...seen.values()];
}

export const logFile = (id) => resolve(LOG_DIR, `${id.replace(/[^a-zA-Z0-9._-]/g, "_")}.log`);

export async function startServer(project, server) {
  const [state] = await serverStates([project]);
  const current = state.servers.find((s) => s.id === server.id);
  if (current.state === "running") throw new Error(`${server.id} is already running (pid ${current.pid}).`);
  if (current.state === "starting") throw new Error(`${server.id} is already starting.`);
  if (current.state === "busy") throw new Error(`Port ${server.port} is used by ${current.by} (pid ${current.pid}).`);
  // Deux serveurs de dev sur le même dossier se corrompent leur build.
  if (state.strays.length) {
    const ports = state.strays.map((s) => s.port).join(", ");
    throw new Error(`A ${project.name} server is already running on port ${ports}. Stop it first.`);
  }

  mkdirSync(LOG_DIR, { recursive: true });
  const file = logFile(server.id);
  const fd = openSync(file, "w");
  writeSync(fd, `$ ${server.cmd}   (${project.dir}, ${new Date().toLocaleString("en-US")})\n\n`);
  // Un shell de connexion, pour retrouver le PATH du terminal même quand la Vigie est lancée par launchd.
  // Détaché : le serveur survit à un redémarrage de la Vigie.
  const child = spawn("/bin/zsh", ["-lc", server.cmd], {
    cwd: project.dir,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, PORT: String(server.port), BROWSER: "none" },
  });
  closeSync(fd);
  child.unref();
  const record = { pid: child.pid, startedAt: Date.now(), exit: null };
  children.set(server.id, record);
  child.on("exit", (code, signal) => {
    record.exit = { code, signal, at: Date.now() };
  });
  child.on("error", (error) => {
    record.exit = { code: -1, signal: null, at: Date.now(), error: error.message };
  });
  return { pid: child.pid };
}

/**
 * Arrête le serveur et toute sa descendance, sans toucher au shell d'où il a été lancé
 * ni à un processus d'un autre dossier : on remonte depuis le processus qui écoute tant
 * que le parent travaille dans le dossier du projet et n'est pas un shell interactif.
 */
export async function stopServer(project, server) {
  const [state] = await serverStates([project]);
  const current = state.servers.find((s) => s.id === server.id);
  const child = children.get(server.id);
  const starts = [];
  if (current.state === "running") starts.push(current.pid);
  if (child && !child.exit) starts.push(child.pid);
  if (!starts.length) {
    if (current.state === "busy") throw new Error(`Port ${server.port} is used by ${current.by}, not by ${project.name}.`);
    throw new Error(`${server.id} is not running.`);
  }

  const table = await processTable();
  const protectedPids = new Set();
  for (let pid = process.pid; pid > 1 && !protectedPids.has(pid); pid = table.get(pid)?.ppid ?? 0) protectedPids.add(pid);

  const chains = starts.map((start) => {
    const chain = [];
    for (let pid = start; pid > 1 && !protectedPids.has(pid) && table.has(pid); pid = table.get(pid).ppid) chain.push(pid);
    return chain;
  });
  const where = await cwds(chains.flat());

  const tops = chains.map((chain) => {
    let top = chain[0];
    for (const pid of chain.slice(1)) {
      const cwd = where.get(pid);
      if (!cwd || !inside(cwd, project.dir) || isInteractiveShell(table.get(pid).args)) break;
      top = pid;
    }
    return top;
  });

  const kids = new Map();
  for (const p of table.values()) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  const targets = new Set();
  const queue = [...tops];
  while (queue.length) {
    const pid = queue.shift();
    if (targets.has(pid) || protectedPids.has(pid)) continue;
    targets.add(pid);
    queue.push(...(kids.get(pid) ?? []));
  }

  const signal = (sig) => {
    for (const pid of targets) {
      try {
        process.kill(pid, sig);
      } catch {}
    }
  };
  signal("SIGTERM");
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && [...targets].some(alive)) await new Promise((r) => setTimeout(r, 250));
  const stubborn = [...targets].filter(alive);
  if (stubborn.length) signal("SIGKILL");
  return { killed: [...targets], forced: stubborn.length > 0 };
}

/**
 * Arrête le serveur d'un projet qui écoute sur un port qui n'est pas le sien :
 * même règle que stopServer, qui refuse si ce port appartient à un autre dossier.
 */
export function stopPort(project, port) {
  const server = { id: `${project.name}@${port}`, port };
  return stopServer({ ...project, servers: [server] }, server);
}

/** La fin du journal d'un serveur lancé par la Vigie, sans les codes de couleur. */
export function readLog(id, max = 64 * 1024) {
  const file = logFile(id);
  let size;
  try {
    size = statSync(file).size;
  } catch {
    return null;
  }
  const length = Math.min(size, max);
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, "r");
  readSync(fd, buffer, 0, length, size - length);
  closeSync(fd);
  let text = buffer.toString("utf8");
  if (size > max) text = text.slice(text.indexOf("\n") + 1);
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r(?!\n)/g, "\n");
}
