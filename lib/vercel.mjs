import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const API = "https://api.vercel.com";

/**
 * La Vigie lit le jeton du CLI Vercel (`vercel login`), comme le CLI lui-même : aucun réglage de plus.
 * Ce jeton expire au bout d'un jour ; un appel au CLI le renouvelle (`vercel whoami`), puis on relit le fichier.
 * `VERCEL_TOKEN`, s'il est défini dans l'environnement de la Vigie, passe avant.
 */
const CLI_DIRS = [
  process.env.XDG_DATA_HOME && resolve(process.env.XDG_DATA_HOME, "com.vercel.cli"),
  resolve(homedir(), "Library/Application Support/com.vercel.cli"),
  resolve(homedir(), ".local/share/com.vercel.cli"),
].filter(Boolean);

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function credentials() {
  const dir = CLI_DIRS.find((d) => existsSync(resolve(d, "auth.json")));
  const auth = dir ? readJson(resolve(dir, "auth.json")) : null;
  const config = dir ? readJson(resolve(dir, "config.json")) : null;
  const token = process.env.VERCEL_TOKEN || auth?.token;
  return {
    token,
    expired: !process.env.VERCEL_TOKEN && auth?.expiresAt != null && auth.expiresAt * 1000 < Date.now() + 60_000,
    user: auth?.cachedUser?.username ?? null,
    team: config?.currentTeam ?? null,
    slugs: Object.fromEntries(Object.entries(config?.cachedTeamSlugs ?? {}).map(([id, v]) => [id, v.slug])),
  };
}

let lastRefresh = 0;
async function refreshToken() {
  if (Date.now() - lastRefresh < 5 * 60_000) return false;
  lastRefresh = Date.now();
  try {
    await run("/bin/zsh", ["-lc", "vercel whoami"], { timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

async function call(path, creds) {
  const response = await fetch(API + path, { headers: { authorization: `Bearer ${creds.token}` }, signal: AbortSignal.timeout(15_000) });
  if (response.status === 401 || response.status === 403) throw Object.assign(new Error("Vercel refused the token."), { auth: true });
  if (!response.ok) throw new Error(`Vercel answered ${response.status}.`);
  return response.json();
}

async function withAuth(work) {
  let creds = credentials();
  if (!creds.token) throw new Error("Not signed in to Vercel: run `vercel login` in a terminal.");
  if (creds.expired && (await refreshToken())) creds = credentials();
  try {
    return await work(creds);
  } catch (error) {
    if (!error.auth || !(await refreshToken())) throw error;
    return work(credentials());
  }
}

async function listProjects(creds, teamId) {
  const projects = [];
  let until = null;
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ limit: "100" });
    if (teamId) query.set("teamId", teamId);
    if (until) query.set("until", String(until));
    const data = await call(`/v10/projects?${query}`, creds);
    projects.push(...data.projects.map((p) => ({ ...p, teamId })));
    until = data.pagination?.next;
    if (!until) break;
  }
  return projects;
}

/** L’adresse d’une équipe dans le tableau de bord : le CLI en garde le nom court, sinon on le demande une fois. */
const slugs = new Map();
async function teamSlug(creds, teamId) {
  if (!teamId) return creds.user;
  if (creds.slugs[teamId]) return creds.slugs[teamId];
  if (!slugs.has(teamId)) slugs.set(teamId, call(`/v2/teams/${teamId}`, creds).then((t) => t.slug, () => null));
  return slugs.get(teamId);
}

/* ——— Le dépôt local ——— */

async function git(dir, args) {
  try {
    const { stdout } = await run("git", ["-C", dir, ...args], { timeout: 10_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** `git@github.com:viebel/tserouf.git`, `https://github.com/viebel/tserouf` → `github.com/viebel/tserouf`. */
function repoKey(url) {
  const m = url.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}
const HOSTS = { github: "github.com", gitlab: "gitlab.com", bitbucket: "bitbucket.org" };
function linkKey(link) {
  if (!link?.type) return null;
  const owner = link.org ?? link.projectNamespace ?? link.owner;
  const repo = link.repo ?? link.projectName ?? link.slug;
  return owner && repo ? `${HOSTS[link.type] ?? link.type}/${owner}/${repo}`.toLowerCase() : null;
}

/** Les remotes du dépôt (clé → nom du remote) et les projets Vercel liés par `vercel link` (.vercel/). */
async function localLinks(dir) {
  const remotes = new Map();
  const out = (await git(dir, ["config", "--get-regexp", "^remote\\..*\\.url$"])) ?? "";
  for (const line of out.split("\n")) {
    const m = line.match(/^remote\.(.+)\.url (.+)$/);
    const key = m && repoKey(m[2]);
    if (key && !remotes.has(key)) remotes.set(key, m[1]);
  }
  const ids = new Set();
  const project = readJson(resolve(dir, ".vercel/project.json"));
  if (project?.projectId) ids.add(project.projectId);
  for (const p of readJson(resolve(dir, ".vercel/repo.json"))?.projects ?? []) ids.add(p.id);
  const orgs = new Set([project?.orgId, ...(readJson(resolve(dir, ".vercel/repo.json"))?.projects ?? []).map((p) => p.orgId)].filter(Boolean));
  return { remotes, ids, orgs };
}

/* ——— L’état d’un projet Vercel ——— */

const sha = (d) => d?.meta?.githubCommitSha ?? d?.meta?.gitlabCommitSha ?? d?.meta?.bitbucketCommitSha ?? null;
const message = (d) => d?.meta?.githubCommitMessage ?? d?.meta?.gitlabCommitMessage ?? d?.meta?.bitbucketCommitMessage ?? null;
const IN_PROGRESS = new Set(["QUEUED", "INITIALIZING", "BUILDING"]);

function deployment(d, slug, project) {
  if (!d) return null;
  return {
    id: d.id,
    state: d.readyState,
    sha: sha(d),
    message: message(d)?.split("\n")[0] ?? null,
    created: Math.round(d.createdAt / 1000),
    ready: d.readyAt ? Math.round(d.readyAt / 1000) : null,
    url: slug ? `https://vercel.com/${slug}/${project}/${d.id.replace(/^dpl_/, "")}` : `https://${d.url}`,
  };
}

/**
 * Où en est le code poussé : on cherche, parmi les derniers déploiements de production,
 * celui du commit où se trouve la branche de production sur le remote (`origin/main`, tel que git le connaît).
 * - live : ce déploiement est prêt et c'est lui qui sert la production ;
 * - building, failed, canceled : son état ;
 * - ready : prêt, mais la production en sert un autre (retour arrière, promotion manuelle) ;
 * - behind : aucun déploiement pour ce commit, la production en sert un plus ancien ;
 * - unknown : pas de branche de production sur le remote, ou projet déployé sans git (`vercel deploy`).
 */
async function projectState(p, dir, remote, slug) {
  const branch = p.link?.productionBranch ?? null;
  const prod = p.targets?.production ?? null;
  const recent = [...(p.latestDeployments ?? []), prod].filter(Boolean).filter((d, i, all) => all.findIndex((x) => x.id === d.id) === i);
  const production = recent.filter((d) => d.target === "production").sort((a, b) => b.createdAt - a.createdAt);
  const pushed = remote && branch ? await git(dir, ["rev-parse", "--verify", "-q", `refs/remotes/${remote}/${branch}^{commit}`]) : null;

  let status = "unknown";
  let current = null;
  let behind = null;
  if (pushed) {
    current = production.find((d) => sha(d) === pushed) ?? null;
    if (!current) {
      status = "behind";
      const live = sha(prod);
      if (live) behind = Number(await git(dir, ["rev-list", "--count", `${live}..${pushed}`])) || null;
    } else if (IN_PROGRESS.has(current.readyState)) status = "building";
    else if (current.readyState === "ERROR") status = "failed";
    else if (current.readyState === "CANCELED") status = "canceled";
    else if (current.readyState === "READY") status = current.id === prod?.id ? "live" : "ready";
  } else {
    // Sans commit à comparer, on dit seulement ce que fait le dernier déploiement de production.
    current = production[0] ?? null;
    if (IN_PROGRESS.has(current?.readyState)) status = "building";
    else if (current?.readyState === "ERROR") status = "failed";
    else if (current?.readyState === "READY" && current.id === prod?.id) status = "live";
  }
  // Un déploiement plus récent que celui qu'on suit (un commit que git ne connaît pas encore, un redeploy) se signale aussi.
  const newer = production.find((d) => IN_PROGRESS.has(d.readyState) && d.id !== current?.id && d.createdAt > (current?.createdAt ?? 0));

  const aliases = p.targets?.production?.alias ?? p.alias?.map((a) => a.domain) ?? [];
  const domain = aliases.find((a) => !a.endsWith(".vercel.app")) ?? aliases[0] ?? null;
  return {
    id: p.id,
    name: p.name,
    branch,
    git: Boolean(p.link?.type),
    pushed: pushed?.slice(0, 7) ?? null,
    status,
    behind,
    domain,
    dashboard: slug ? `https://vercel.com/${slug}/${p.name}` : null,
    deployment: deployment(current, slug, p.name),
    production: deployment(prod, slug, p.name),
    newer: deployment(newer, slug, p.name),
  };
}

/* ——— Ce que lit la page ——— */

let cache = null;

/** Un appel à Vercel suffit pour tous les projets : la liste porte leurs derniers déploiements. Gardé 4 s. */
export function states(projects) {
  if (cache && Date.now() - cache.at < 4000) return cache.promise;
  const promise = compute(projects).catch((error) => ({ error: error.message, projects: {} }));
  cache = { at: Date.now(), promise };
  return promise;
}

async function compute(projects) {
  const locals = await Promise.all(projects.map((p) => localLinks(p.dir)));
  return withAuth(async (creds) => {
    const teams = new Set([creds.team, ...locals.flatMap((l) => [...l.orgs])].filter(Boolean));
    const scopes = teams.size ? [...teams] : [null];
    const all = (await Promise.all(scopes.map((t) => listProjects(creds, t)))).flat();
    const result = {};
    await Promise.all(
      projects.map(async (project, i) => {
        const { remotes, ids } = locals[i];
        const linked = all.filter((p) => ids.has(p.id) || remotes.has(linkKey(p.link)));
        if (!linked.length) return;
        result[project.name] = await Promise.all(
          linked
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(async (p) => projectState(p, project.dir, remotes.get(linkKey(p.link)) ?? "origin", await teamSlug(creds, p.teamId))),
        );
      }),
    );
    return { user: creds.user, projects: result };
  });
}
