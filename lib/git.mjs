import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

async function git(dir, args, { timeout = 30000, maxBuffer = 16 * 1024 * 1024 } = {}) {
  return run("git", ["-C", dir, ...args], { env: ENV, timeout, maxBuffer });
}

/** Sortie complète d'une commande qui modifie le dépôt, réussie ou non. */
async function action(dir, args, timeout = 120000) {
  try {
    const { stdout, stderr } = await git(dir, args, { timeout });
    return { ok: true, output: (stdout + stderr).trim() };
  } catch (error) {
    return { ok: false, output: ((error.stdout ?? "") + (error.stderr ?? "") || error.message).trim() };
  }
}

/** Coupe `str` après `n` champs séparés par une espace ; le reste est le chemin, espaces comprises. */
function fields(str, n) {
  const parts = [];
  let rest = str;
  for (let i = 0; i < n; i++) {
    const at = rest.indexOf(" ");
    parts.push(rest.slice(0, at));
    rest = rest.slice(at + 1);
  }
  parts.push(rest);
  return parts;
}

const KIND = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", T: "type changed", U: "conflict" };

export async function status(dir) {
  if (!existsSync(resolve(dir, ".git"))) return { error: "Not a git repository." };
  try {
    const [{ stdout }, log, stash] = await Promise.all([
      git(dir, ["status", "--porcelain=v2", "--branch", "-z"]),
      git(dir, ["log", "-30", "--format=%h%x1f%s%x1f%ct%x1f%an%x1e"]).catch(() => ({ stdout: "" })),
      git(dir, ["stash", "list", "--format=%gd"]).catch(() => ({ stdout: "" })),
    ]);
    const result = { branch: null, upstream: null, ahead: 0, behind: 0, files: [], log: [], stashes: 0 };
    const records = stdout.split("\0");
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (!record) continue;
      if (record.startsWith("# branch.head ")) result.branch = record.slice(14);
      else if (record.startsWith("# branch.upstream ")) result.upstream = record.slice(18);
      else if (record.startsWith("# branch.ab ")) {
        const [, a, b] = record.match(/\+(\d+) -(\d+)/) ?? [];
        result.ahead = Number(a);
        result.behind = Number(b);
      } else if (record[0] === "1") {
        const f = fields(record, 8);
        result.files.push(entry(f[1], f[8]));
      } else if (record[0] === "2") {
        const f = fields(record, 9);
        result.files.push({ ...entry(f[1], f[9]), orig: records[++i] });
      } else if (record[0] === "u") {
        const f = fields(record, 10);
        result.files.push({ ...entry("UU", f[10]), kind: "conflict" });
      } else if (record[0] === "?") {
        result.files.push({ path: record.slice(2), x: "?", y: "?", kind: "new", staged: false });
      }
    }
    result.log = log.stdout
      .split("\x1e")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [hash, subject, time, author] = line.split("\x1f");
        return { hash, subject, time: Number(time), author };
      });
    result.stashes = stash.stdout.split("\n").filter(Boolean).length;
    return result;
  } catch (error) {
    return { error: (error.stderr || error.message).trim() };
  }
}

function entry(xy, path) {
  const x = xy[0] === "." ? " " : xy[0];
  const y = xy[1] === "." ? " " : xy[1];
  const letter = x !== " " ? x : y;
  return { path, x, y, kind: KIND[letter] ?? letter, staged: x !== " " };
}

/** Les chemins demandés doivent figurer dans l'état courant : rien d'autre ne part dans un commit. */
async function checkPaths(dir, paths) {
  if (!Array.isArray(paths) || !paths.length) throw new Error("No file selected.");
  const current = await status(dir);
  if (current.error) throw new Error(current.error);
  const known = new Map(current.files.map((f) => [f.path, f]));
  const out = new Set();
  for (const path of paths) {
    const file = known.get(path);
    if (!file) throw new Error(`“${path}” has no changes.`);
    out.add(file.path);
    if (file.orig) out.add(file.orig);
  }
  return { list: [...out], current };
}

export async function commit(dir, { message, paths }) {
  if (!message?.trim()) throw new Error("The commit message is empty.");
  const { list } = await checkPaths(dir, paths);
  const added = await action(dir, ["add", "-A", "--", ...list]);
  if (!added.ok) return added;
  // `--` limite le commit à ces chemins, quoi qu'il y ait d'autre dans l'index.
  return action(dir, ["commit", "-m", message.trim(), "--", ...list]);
}

export async function push(dir) {
  const current = await status(dir);
  if (current.error) throw new Error(current.error);
  return current.upstream ? action(dir, ["push"]) : action(dir, ["push", "-u", "origin", "HEAD"]);
}

export const pull = (dir) => action(dir, ["pull", "--ff-only"]);
export const fetch = (dir) => action(dir, ["fetch", "--prune"]);

const MAX_DIFF = 400 * 1024;

export async function diff(dir, path) {
  const { current } = await checkPaths(dir, [path]);
  const file = current.files.find((f) => f.path === path);
  if (file.kind === "new") {
    const full = resolve(dir, path);
    if (statSync(full).isDirectory()) {
      const { stdout } = await git(dir, ["ls-files", "-o", "--exclude-standard", "--", path]);
      return { kind: "directory", text: stdout };
    }
    const buffer = readFileSync(full);
    if (buffer.subarray(0, 8000).includes(0)) return { kind: "binary", text: `Binary file, ${buffer.length} bytes.` };
    const text = buffer.subarray(0, MAX_DIFF).toString("utf8");
    return { kind: "new", text: text.split("\n").map((line) => "+" + line).join("\n") };
  }
  const hasHead = await git(dir, ["rev-parse", "--verify", "-q", "HEAD"]).then(() => true, () => false);
  const base = hasHead ? ["diff", "HEAD", "--no-color", "-M"] : ["diff", "--cached", "--no-color"];
  const paths = file.orig ? [file.orig, file.path] : [file.path];
  const { stdout } = await git(dir, [...base, "--", ...paths], { maxBuffer: 64 * 1024 * 1024 });
  return { kind: "diff", text: stdout.length > MAX_DIFF ? stdout.slice(0, MAX_DIFF) + "\n… (truncated)" : stdout };
}

export async function show(dir, hash) {
  if (!/^[0-9a-f]{4,40}$/.test(hash)) throw new Error("Invalid commit hash.");
  const { stdout } = await git(dir, ["show", "--stat", "--no-color", "--format=%H%n%an, %cd%n%n%B", "--date=format:%d/%m/%Y %H:%M", hash]);
  return { text: stdout };
}
