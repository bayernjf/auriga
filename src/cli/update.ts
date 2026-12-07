import { spawnSync } from "node:child_process";
import { sep } from "node:path";

export interface UpdateOptions {
  currentVersion: string;
  packageRoot: string;
  npmBin?: string;
  /** Test seam; defaults to `spawnSync`. */
  spawn?: typeof spawnSync;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  env?: NodeJS.ProcessEnv;
}

/**
 * A global npm install lives under `.../node_modules/@bayjf/auriga`; a source
 * checkout or a linked tarball does not. An update command must not run
 * `npm install -g` against a checkout the user is editing.
 */
export function isNpmInstall(packageRoot: string): boolean {
  return packageRoot.split(sep).includes("node_modules");
}

/** Returns the process exit code; 0 also covers a deliberate safe skip. */
export function runUpdateCommand(options: UpdateOptions): number {
  const out = options.stdout ?? ((text: string) => process.stdout.write(text));
  const err = options.stderr ?? ((text: string) => process.stderr.write(text));
  const npm = options.npmBin ?? options.env?.AURIGA_UPDATE_NPM ?? "npm";
  const spawn = options.spawn ?? spawnSync;
  const env = options.env ?? process.env;

  if (!isNpmInstall(options.packageRoot)) {
    out("auriga is running from a source checkout; update it with git pull && npm install && npm run build.\n");
    return 0;
  }

  const view = spawn(npm, ["view", "@bayjf/auriga", "version", "--json"], {
    encoding: "utf8",
    env,
  });
  if (view.status !== 0) {
    err(`[update] could not query npm: ${(view.stderr || view.stdout || "").trim()}\n`);
    return 1;
  }
  let latest: string;
  try {
    const parsed = JSON.parse(String(view.stdout ?? "").trim()) as unknown;
    if (typeof parsed !== "string" || parsed.trim() === "") throw new Error("empty version");
    latest = parsed.trim();
  } catch {
    err("[update] npm returned an unreadable version\n");
    return 1;
  }

  if (latest === options.currentVersion) {
    out(`auriga ${options.currentVersion} is up to date.\n`);
    return 0;
  }

  if (env.AURIGA_UPDATE_DRY_RUN === "1") {
    out(`would run: ${npm} install -g @bayjf/auriga@${latest}\n`);
    return 0;
  }

  out(`updating auriga ${options.currentVersion} → ${latest}\n`);
  const install = spawn(npm, ["install", "-g", `@bayjf/auriga@${latest}`], {
    stdio: "inherit",
    env,
  });
  if (install.status !== 0) {
    err(`[update] npm install failed with exit ${install.status ?? "unknown"}\n`);
    return install.status ?? 1;
  }
  out(`auriga updated to ${latest}.\n`);
  return 0;
}
