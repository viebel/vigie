import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { PORT, PUBLIC_DIR, findProject, findServer, loadProjects, vigieConfig } from "./lib/config.mjs";
import * as git from "./lib/git.mjs";
import * as vercel from "./lib/vercel.mjs";
import { readLog, serverStates, startServer, stopPort, stopServer } from "./lib/processes.mjs";

/**
 * La Vigie lance et arrête des processus et commite : elle n'écoute que sur la machine,
 * refuse tout autre nom d'hôte (un site qui ferait pointer son domaine sur 127.0.0.1)
 * et n'accepte d'action qu'avec l'en-tête `X-Vigie`, qu'aucun autre site ne peut envoyer
 * sans une autorisation CORS qu'elle ne donne jamais.
 */
const HOSTS = new Set(["localhost", "127.0.0.1", "vigie.localhost"]);
const hostname = (value) => {
  try {
    return new URL(`http://${value}`).hostname;
  } catch {
    return "";
  }
};

const TYPES = { ".webmanifest": "application/manifest+json", ".png": "image/png", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

const routes = [
  ["GET", /^\/api\/config$/, async () => ({ ...vigieConfig(), pid: process.pid })],
  ["POST", /^\/api\/vigie\/restart$/, async () => restartVigie()],
  ["GET", /^\/api\/state$/, async () => ({ projects: await serverStates(loadProjects()) })],
  [
    "GET",
    /^\/api\/git$/,
    async () => {
      const projects = loadProjects();
      const states = await Promise.all(projects.map((p) => git.status(p.dir)));
      return Object.fromEntries(projects.map((p, i) => [p.name, states[i]]));
    },
  ],
  ["GET", /^\/api\/vercel$/, async () => vercel.states(loadProjects())],
  ["GET", /^\/api\/git\/([^/]+)$/, async ([name]) => git.status(project(name).dir)],
  ["GET", /^\/api\/diff\/([^/]+)$/, async ([name], url) => git.diff(project(name).dir, url.searchParams.get("path"))],
  ["GET", /^\/api\/show\/([^/]+)\/([0-9a-f]+)$/, async ([name, hash]) => git.show(project(name).dir, hash)],
  ["GET", /^\/api\/logs\/([^/]+)$/, async ([id]) => ({ text: readLog(server(id).server.id) })],
  ["POST", /^\/api\/server\/([^/]+)\/start$/, async ([id]) => startServer(...pair(id))],
  ["POST", /^\/api\/server\/([^/]+)\/stop$/, async ([id]) => stopServer(...pair(id))],
  [
    "POST",
    /^\/api\/server\/([^/]+)\/restart$/,
    async ([id]) => {
      const [p, s] = pair(id);
      const [state] = await serverStates([p]);
      const current = state.servers.find((x) => x.id === s.id);
      if (current.state === "running" || current.state === "starting") await stopServer(p, s);
      return startServer(p, s);
    },
  ],
  ["POST", /^\/api\/project\/([^/]+)\/stop-port\/(\d+)$/, async ([name, port]) => stopPort(project(name), Number(port))],
  ["POST", /^\/api\/git\/([^/]+)\/commit$/, async ([name], url, body) => git.commit(project(name).dir, body)],
  ["POST", /^\/api\/git\/([^/]+)\/push$/, async ([name]) => git.push(project(name).dir)],
  ["POST", /^\/api\/git\/([^/]+)\/pull$/, async ([name]) => git.pull(project(name).dir)],
  ["POST", /^\/api\/git\/([^/]+)\/fetch$/, async ([name]) => git.fetch(project(name).dir)],
];

/**
 * Sous launchd (KeepAlive), quitter suffit : le service relance la Vigie avec le code à jour.
 * Les serveurs de dev sont détachés et survivent. Hors du service, personne ne la relancerait.
 */
function restartVigie() {
  if (process.env.XPC_SERVICE_NAME !== "local.vigie") {
    throw new Error("Vigie is not running as the local.vigie service: restart it by hand.");
  }
  setTimeout(() => process.exit(0), 200);
  return { ok: true, pid: process.pid };
}

function project(name) {
  const found = findProject(name);
  if (!found) throw Object.assign(new Error(`Unknown project: ${name}`), { status: 404 });
  return found;
}
function server(id) {
  const found = findServer(id);
  if (!found) throw Object.assign(new Error(`Unknown server: ${id}`), { status: 404 });
  return found;
}
const pair = (id) => {
  const { project: p, server: s } = server(id);
  return [p, s];
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1e6) throw Object.assign(new Error("Request too large."), { status: 413 });
  }
  return raw ? JSON.parse(raw) : {};
}

const app = createServer(async (req, res) => {
  try {
    if (!HOSTS.has(hostname(req.headers.host ?? ""))) return send(res, 403, { error: "Host not allowed." });
    const url = new URL(req.url, "http://localhost");

    if (req.method === "POST") {
      const origin = req.headers.origin;
      if (req.headers["x-vigie"] !== "1" || (origin && !HOSTS.has(hostname(origin.replace(/^https?:\/\//, ""))))) {
        return send(res, 403, { error: "Request refused." });
      }
    }

    if (url.pathname.startsWith("/api/")) {
      for (const [method, pattern, handler] of routes) {
        const match = url.pathname.match(pattern);
        if (!match || req.method !== method) continue;
        const params = match.slice(1).map(decodeURIComponent);
        const body = req.method === "POST" ? await readBody(req) : null;
        return send(res, 200, (await handler(params, url, body)) ?? { ok: true });
      }
      return send(res, 404, { error: "Unknown route." });
    }

    if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = resolve(PUBLIC_DIR, "." + path);
    if (!file.startsWith(PUBLIC_DIR + "/")) return send(res, 404, "Not found", "text/plain; charset=utf-8");
    try {
      return send(res, 200, await readFile(file), TYPES[extname(file)] ?? "application/octet-stream");
    } catch {
      return send(res, 404, "Not found", "text/plain; charset=utf-8");
    }
  } catch (error) {
    if (!res.headersSent) send(res, error.status ?? 400, { error: error.message });
  }
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`Vigie : http://localhost:${PORT}  (https://vigie.localhost via Caddy)`);
});
