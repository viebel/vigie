import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

const here = new URL("..", import.meta.url).pathname;

/** Le port de la Vigie elle-même ; Caddy sert vigie.localhost ici. */
export const PORT = Number(process.env.VIGIE_PORT ?? 3999);
export const LOG_DIR = resolve(here, "logs");
export const PUBLIC_DIR = resolve(here, "public");

const expand = (path) => (path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(path));

/**
 * projects.json est relu à chaque appel : on y ajoute un projet sans relancer la Vigie.
 * Il est propre à chaque machine et reste hors du dépôt ; sans lui, on lit projects.example.json.
 * Chaque serveur reçoit un identifiant stable, `projet` ou `projet:nom`.
 */
export function loadProjects() {
  const file = existsSync(resolve(here, "projects.json")) ? "projects.json" : "projects.example.json";
  const raw = JSON.parse(readFileSync(resolve(here, file), "utf8"));
  const root = expand(raw.root ?? "~/prj");
  return raw.projects.map((project) => {
    const dir = project.dir?.startsWith("~/") ? expand(project.dir) : resolve(root, project.dir ?? project.name);
    const servers = (project.servers ?? []).map((server) => ({
      ...server,
      id: server.name ? `${project.name}:${server.name}` : project.name,
      label: server.name ?? null,
    }));
    return { name: project.name, dir, servers };
  });
}

export function findServer(id) {
  for (const project of loadProjects()) {
    const server = project.servers.find((s) => s.id === id);
    if (server) return { project, server };
  }
  return null;
}

export function findProject(name) {
  return loadProjects().find((p) => p.name === name) ?? null;
}
