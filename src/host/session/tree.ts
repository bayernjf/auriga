import type { ChainIssue } from "../../log/hash-chain.js";
import { SessionStore } from "./store.js";
import { verifySessionFile } from "./integrity.js";
import { readForkMeta } from "./fork.js";
import { resolve } from "node:path";

/** Integrity compact summary embedded in a tree node. */
export interface SessionTreeIntegrity {
  ok: boolean;
  lines: number;
  chained: number;
  unchained: number;
  issues: ChainIssue[];
  error?: string;
}

export interface SessionTreeNode {
  sessionId: string;
  /** Parent id from the fork sidecar; absent for original sessions. */
  parentSessionId?: string;
  children: string[];
  cwd: string;
  title: string;
  updatedAt: number;
  forkEventLine?: number;
  forkEventIndex?: number;
  integrity: SessionTreeIntegrity;
  /** True for every node on the path from the root ancestor to the current session. */
  branch: boolean;
  current: boolean;
}

export interface SessionTreeReport {
  version: 1;
  currentSessionId?: string;
  roots: string[];
  sessions: SessionTreeNode[];
}

export interface SessionTreeOptions {
  cwd: string;
  root?: string;
  /** Only sessions whose recorded cwd equals this path. */
  project?: string;
  /** Session to mark as current; defaults to the newest session in scope. */
  currentSessionId?: string;
}

function byNewest(a: SessionTreeNode, b: SessionTreeNode): number {
  return b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId);
}

/**
 * Build the parent-child session forest (AU-89). Parent links come from
 * `<id>.fork.json`; every node carries the same integrity verdict as
 * `sessions verify` so a corrupted branch is visible in the tree.
 */
export function buildSessionTree(options: SessionTreeOptions): SessionTreeReport {
  const store = new SessionStore({ cwd: options.cwd, ...(options.root !== undefined ? { root: options.root } : {}) });
  let summaries = store.listAll();
  if (options.project !== undefined) {
    const project = resolve(options.project);
    summaries = summaries.filter((entry) => entry.cwd === project);
  }

  const nodes = new Map<string, SessionTreeNode>();
  for (const summary of summaries) {
    const path = store.pathAnywhere(summary.sessionId);
    if (path === undefined) continue;
    const meta = readForkMeta(path);
    const verified = verifySessionFile(path);
    const v = verified.verification;
    const integrity: SessionTreeIntegrity = v
      ? { ok: v.ok, lines: v.lines, chained: v.chained, unchained: v.unchained, issues: v.issues }
      : { ok: false, lines: 0, chained: 0, unchained: 0, issues: [], error: verified.error ?? "unreadable" };
    nodes.set(summary.sessionId, {
      sessionId: summary.sessionId,
      ...(meta?.parentSessionId !== undefined ? { parentSessionId: meta.parentSessionId } : {}),
      children: [],
      cwd: summary.cwd,
      title: summary.title,
      updatedAt: summary.updatedAt,
      ...(meta?.forkEventLine !== undefined ? { forkEventLine: meta.forkEventLine } : {}),
      ...(meta?.forkEventIndex !== undefined ? { forkEventIndex: meta.forkEventIndex } : {}),
      integrity,
      branch: false,
      current: false,
    });
  }

  const roots: string[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentSessionId !== undefined ? nodes.get(node.parentSessionId) : undefined;
    if (parent && parent.sessionId !== node.sessionId) parent.children.push(node.sessionId);
    else roots.push(node.sessionId);
  }
  const sortTree = (ids: string[]): void => {
    ids.sort((a, b) => byNewest(nodes.get(a)!, nodes.get(b)!));
    for (const id of ids) sortTree(nodes.get(id)!.children);
  };
  sortTree(roots);

  // A corrupted sidecar could form a cycle; make every unreachable node a root
  // so the tree always renders and terminates.
  const reachable = new Set<string>();
  const markReachable = (ids: string[]): void => {
    for (const id of ids) {
      if (reachable.has(id)) continue;
      reachable.add(id);
      markReachable(nodes.get(id)!.children);
    }
  };
  markReachable(roots);
  for (const id of [...nodes.keys()].sort((a, b) => byNewest(nodes.get(a)!, nodes.get(b)!))) {
    if (!reachable.has(id)) roots.push(id);
  }
  roots.sort((a, b) => byNewest(nodes.get(a)!, nodes.get(b)!));

  const currentId =
    options.currentSessionId !== undefined && nodes.has(options.currentSessionId)
      ? options.currentSessionId
      : [...nodes.values()].sort(byNewest)[0]?.sessionId;
  if (currentId !== undefined) {
    const seen = new Set<string>();
    let cursor: string | undefined = currentId;
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      const node = nodes.get(cursor);
      if (!node) break;
      node.branch = true;
      if (cursor === currentId) node.current = true;
      cursor = node.parentSessionId;
    }
  }

  const ordered = [...nodes.values()].sort(byNewest);
  return {
    version: 1,
    ...(currentId !== undefined ? { currentSessionId: currentId } : {}),
    roots,
    sessions: ordered,
  };
}

/** Render a session forest as an indented tree; `← current` marks the active branch. */
export function formatSessionTree(report: SessionTreeReport): string {
  if (report.sessions.length === 0) return "no sessions\n";
  const nodes = new Map(report.sessions.map((node) => [node.sessionId, node]));
  const lines: string[] = [];
  const visited = new Set<string>();

  const render = (id: string, prefix: string, connector: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = nodes.get(id);
    if (!node) return;
    const marker = node.branch ? "◆" : "●";
    const integrity = !node.integrity.ok
      ? "FAILED"
      : node.integrity.chained === 0 && node.integrity.lines > 0
        ? "legacy"
        : "ok";
    const fork = node.forkEventLine !== undefined ? ` fork@line ${node.forkEventLine}` : "";
    const current = node.current ? " ← current" : "";
    const title = node.title !== "" ? `"${node.title}"` : "(no title)";
    const cwd = node.cwd !== "" ? ` — ${node.cwd}` : "";
    lines.push(`${prefix}${connector}${marker} ${node.sessionId} [${integrity}${fork}] ${title}${cwd}${current}`);
    const childPrefix = prefix + (connector === "" ? "" : connector.startsWith("└") ? "   " : "│  ");
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]!;
      render(child, childPrefix, i === node.children.length - 1 ? "└─ " : "├─ ");
    }
  };

  for (const rootId of report.roots) render(rootId, "", "");
  return `${lines.join("\n")}\n`;
}
