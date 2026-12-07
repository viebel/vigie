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

/** `ps -o etime` (`[[jj-]hh:]mm:ss`) en secondes. */
function seconds(etime) {
  const [, days, rest] = etime.match(/^(?:(\d+)-)?(.*)$/);
  const parts = rest.split(":").map(Number).reverse();
  return Number(days ?? 0) * 86400 + parts[0] + (parts[1] ?? 0) * 60 + (parts[2] ?? 0) * 3600;
}

/**
 * Tous les processus : Map(pid → { pid, ppid, cpu, rss, uptime, args }).
 * `cpu` est le %CPU de `ps` (moyenne amortie sur la dernière minute, 100 = un cœur plein),
 * `rss` la mémoire résidente en octets (sous-estimée, voir `footprints`), `uptime` l'âge en secondes.
 */
async function processTable() {
  const { stdout } = await run("ps", ["-Axo", "pid=,ppid=,pcpu=,rss=,etime=,args="], { maxBuffer: 16 * 1024 * 1024 });
  const table = new Map();
  for (const line of stdout.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    table.set(pid, { pid, ppid: Number(match[2]), cpu: Number(match[3]), rss: Number(match[4]) * 1024, uptime: seconds(match[5]), args: match[6] });
  }
  return table;
}

/** La Vigie et ses ancêtres : on n'y touche jamais, on ne les compte jamais. */
function ancestorsOfVigie(table) {
  const pids = new Set();
  for (let pid = process.pid; pid > 1 && !pids.has(pid); pid = table.get(pid)?.ppid ?? 0) pids.add(pid);
  return pids;
}

/**
 * La branche d'un serveur, à partir du processus qui écoute : on remonte tant que le parent
 * travaille dans le dossier du projet et n'est pas un shell interactif, puis on prend toute
 * la descendance de ce sommet. C'est ce que Stop arrête, et ce dont on mesure la consommation.
 */
function chainOf(table, start, protectedPids = ancestorsOfVigie(table)) {
  const chain = [];
  for (let pid = start; pid > 1 && !protectedPids.has(pid) && table.has(pid); pid = table.get(pid).ppid) chain.push(pid);
  return chain;
}

/** `where` (le dossier courant des ancêtres, voir `cwds`) peut être fourni pour grouper les appels à lsof. */
async function branches(table, starts, dir, where = null) {
  const protectedPids = ancestorsOfVigie(table);
  const chains = starts.map((start) => chainOf(table, start, protectedPids));
  where ??= await cwds(chains.flat());
  const kids = new Map();
  for (const p of table.values()) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  return chains.map((chain) => {
    if (!chain.length) return new Set();
    let top = chain[0];
    for (const pid of chain.slice(1)) {
      const cwd = where.get(pid);
      if (!cwd || !inside(cwd, dir) || isInteractiveShell(table.get(pid).args)) break;
      top = pid;
    }
    const found = new Set();
    const queue = [top];
    while (queue.length) {
      const pid = queue.shift();
      if (found.has(pid) || protectedPids.has(pid)) continue;
      found.add(pid);
      queue.push(...(kids.get(pid) ?? []));
    }
    return found;
  });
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
  return withUsage(result);
}

const UNITS = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

/**
 * La mémoire de chaque processus, au sens du Moniteur d'activité (`phys_footprint`) : Map(pid → octets).
 * Le RSS de `ps` ne convient pas sur macOS : la mémoire compressée d'un serveur au repos n'y figure plus
 * (12 Mo de RSS pour 469 Mo de footprint sur un `next dev`). `top` donne le même chiffre mais coûte
 * 1,6 s de CPU à chaque appel ; `footprint` répond en quelques dizaines de millisecondes.
 */
async function footprints(pids) {
  const map = new Map();
  if (!pids.length) return map;
  try {
    const { stdout } = await run("footprint", ["--noCategories", ...pids.flatMap((pid) => ["-p", String(pid)])], { maxBuffer: 16 * 1024 * 1024 });
    for (const match of stdout.matchAll(/\[(\d+)\]: .*?Footprint: ([\d.]+) ([KMGT]?B)/g)) {
      map.set(Number(match[1]), Number(match[2]) * UNITS[match[3]]);
    }
  } catch {}
  return map;
}

/**
 * L'âge de chaque processus qui écoute, et la consommation de sa branche (voir `branches`) :
 * `usage = { cpu, memory, processes }`, et pour le projet la somme de ses serveurs.
 */
async function withUsage(projects) {
  const live = projects.flatMap((p) => [...p.servers.filter((s) => s.state === "running" || s.state === "starting"), ...p.strays]);
  if (!live.length) return projects;
  let table;
  try {
    table = await processTable();
  } catch {
    return projects;
  }
  const work = projects
    .map((p) => ({ p, own: [...p.servers.filter((s) => (s.state === "running" || s.state === "starting") && s.pid), ...p.strays] }))
    .filter((w) => w.own.length);
  const protectedPids = ancestorsOfVigie(table);
  const where = await cwds(work.flatMap((w) => w.own.flatMap((s) => chainOf(table, s.pid, protectedPids))));
  for (const w of work) w.found = await branches(table, w.own.map((s) => s.pid), w.p.dir, where);
  const memory = await footprints([...new Set(work.flatMap((w) => w.found.flatMap((branch) => [...branch])))]);
  for (const { p, own, found } of work) {
    const all = new Set();
    own.forEach((s, i) => {
      if (s.state !== "starting") s.uptime = table.get(s.pid)?.uptime ?? null;
      s.usage = sum(table, memory, found[i]);
      for (const pid of found[i]) all.add(pid);
    });
    // Une branche peut en contenir une autre (deux ports d'un même processus) : chaque processus ne compte qu'une fois.
    p.usage = sum(table, memory, all);
  }
  return projects;
}

function sum(table, memory, pids) {
  const usage = { cpu: 0, memory: 0, processes: 0 };
  for (const pid of pids) {
    const p = table.get(pid);
    if (!p) continue;
    usage.cpu += p.cpu;
    usage.memory += memory.get(pid) ?? p.rss;
    usage.processes += 1;
  }
  usage.cpu = Math.round(usage.cpu * 10) / 10;
  return usage;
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
  const targets = new Set((await branches(table, starts, project.dir)).flatMap((branch) => [...branch]));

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
