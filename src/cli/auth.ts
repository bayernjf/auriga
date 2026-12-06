import { createServer, type Server } from "node:http";
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  createPkcePair,
  createSsoClient,
  UserAuthError,
  type IdentityOrg,
  type IdentityUser,
  type TokenSet,
} from "@model-hub/model-kit/auth";
import { resolveModel } from "../model/config.js";

/**
 * `auriga auth login` — browser-based login against model-hub.
 *
 * The protocol lives in the kit; this module owns the product-side half:
 * a loopback listener for the authorization code, PKCE, state, opening the
 * browser, and a 0600 identity file. Tokens never reach stdout or logs.
 *
 * The hub registers `http://127.0.0.1:<port>/callback` for auriga, so the
 * listener binds an ephemeral port on the loopback interface (RFC 8252).
 */

/** OAuth client id: the project slug model-hub knows auriga by. */
export const AURIGA_CLIENT_ID = "auriga";
/** Identity file under `~/.auriga/`. */
export const IDENTITY_FILE = "identity.json";

const CALLBACK_PATH = "/callback";
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export class AuthLoginError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly exitCode: number = 1,
  ) {
    super(message);
    this.name = "AuthLoginError";
  }
}

export interface StoredIdentity {
  version: 1;
  issuer: "model-hub";
  hubUrl: string;
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  user: IdentityUser;
  org: IdentityOrg;
  savedAt: string;
}

export interface AuthLoginOptions {
  env?: Record<string, string | undefined>;
  home?: string;
  modelConfig?: string;
  /** Browser opener; injected so tests never launch a real browser. */
  openBrowser?: (url: string) => Promise<void>;
  /** Token endpoint fetch; injected so tests never hit a real hub. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  /** Called with the authorize URL before the browser opens. */
  onAuthorizeUrl?: (url: string) => void;
}

export interface AuthLoginResult {
  identityPath: string;
  user: IdentityUser;
  org: IdentityOrg;
  expiresAt: string;
}

/** Default identity location: `~/.auriga/identity.json`. */
export function defaultIdentityPath(home: string = homedir()): string {
  return join(home, ".auriga", IDENTITY_FILE);
}

interface HubCredentials {
  hubUrl: string;
  projectToken: string;
}

/**
 * The hub URL and project token already drive the model catalog, so login
 * reuses that source rather than introducing a second hub configuration.
 */
function resolveHubCredentials(opts: AuthLoginOptions): HubCredentials {
  const resolved = resolveModel({
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.modelConfig !== undefined ? { explicitPath: opts.modelConfig } : {}),
    ...(opts.home !== undefined ? { home: opts.home } : {}),
  });
  if (resolved.kind !== "hub") {
    throw new AuthLoginError(
      "hub_required",
      "auriga auth login needs MODEL_HUB_URL + MODEL_HUB_TOKEN or a hub model.json",
      2,
    );
  }
  return { hubUrl: resolved.hubUrl, projectToken: resolved.hubToken };
}

function listenOnLoopback(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new AuthLoginError("loopback_failed", "could not bind a loopback callback port"));
        return;
      }
      resolve(address.port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function defaultOpenBrowser(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child =
      process.platform === "darwin"
        ? spawn("open", [url], { stdio: "ignore", detached: true })
        : process.platform === "win32"
          ? spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true })
          : spawn("xdg-open", [url], { stdio: "ignore", detached: true });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function writeIdentity(home: string, identity: StoredIdentity): string {
  const dir = join(home, ".auriga");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A pre-existing directory may have been created with a looser umask.
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best effort: Windows and some file systems do not model POSIX modes.
  }

  const path = join(dir, IDENTITY_FILE);
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Best effort, as above.
    }
    renameSync(tmp, path);
    try {
      chmodSync(path, 0o600);
    } catch {
      // Best effort, as above.
    }
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return path;
}

function toLoginError(err: unknown): Error {
  if (err instanceof AuthLoginError) return err;
  if (err instanceof UserAuthError) return new AuthLoginError(err.code, err.message);
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Run the loopback login flow and persist the token set.
 *
 * The caller owns user-facing output; this function only returns the identity
 * summary. Errors are `AuthLoginError` (config problems use exit code 2).
 */
export async function runAuthLogin(opts: AuthLoginOptions = {}): Promise<AuthLoginResult> {
  const { hubUrl, projectToken } = resolveHubCredentials(opts);
  const pkce = createPkcePair();
  const state = randomBytes(16).toString("base64url");
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = opts.now ?? (() => Date.now());

  let settle: (code: string) => void = () => {};
  let fail: (err: Error) => void = () => {};
  const codePromise = new Promise<string>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  let settled = false;
  const finish = (action: () => void): void => {
    if (settled) return;
    settled = true;
    action();
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== CALLBACK_PATH) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const respond = (status: number, body: string): void => {
      res.writeHead(status, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(body);
    };

    if (url.searchParams.get("error") !== null) {
      respond(400, "Login was denied. You can close this tab.");
      finish(() => fail(new AuthLoginError("login_denied", "login was denied")));
      return;
    }
    if (url.searchParams.get("state") !== state) {
      respond(400, "Invalid state. You can close this tab.");
      finish(() => fail(new AuthLoginError("state_mismatch", "callback state did not match")));
      return;
    }
    const code = url.searchParams.get("code");
    if (code === null || code === "") {
      respond(400, "Missing authorization code. You can close this tab.");
      finish(() => fail(new AuthLoginError("missing_code", "callback did not include a code")));
      return;
    }
    respond(200, "Login complete. You can close this tab and return to the terminal.");
    finish(() => settle(code));
  });

  let timer: NodeJS.Timeout | undefined;
  try {
    const port = await listenOnLoopback(server);
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    const sso = createSsoClient({
      hubUrl,
      projectToken,
      selfSlug: AURIGA_CLIENT_ID,
      redirectUri,
      ...(opts.fetchImpl !== undefined ? { fetch: opts.fetchImpl } : {}),
    });
    const authorizeUrl = sso.authorizeUrl(state, { codeChallenge: pkce.challenge });
    opts.onAuthorizeUrl?.(authorizeUrl);

    timer = setTimeout(() => {
      finish(() =>
        fail(new AuthLoginError("login_timeout", `login timed out after ${timeoutMs}ms`)),
      );
    }, timeoutMs);
    timer.unref();

    const open = opts.openBrowser ?? defaultOpenBrowser;
    void open(authorizeUrl).catch(() => {
      // The URL was printed before opening; a headless or missing browser is
      // not fatal, the user can open it manually.
    });

    const code = await codePromise;
    let tokens: TokenSet;
    try {
      tokens = await sso.exchangeCode(code, pkce.verifier);
    } catch (err) {
      throw toLoginError(err);
    }

    const savedAt = new Date(now()).toISOString();
    const expiresAt = new Date(now() + tokens.expiresIn * 1000).toISOString();
    const identity: StoredIdentity = {
      version: 1,
      issuer: "model-hub",
      hubUrl,
      clientId: AURIGA_CLIENT_ID,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt,
      user: tokens.user,
      org: tokens.org,
      savedAt,
    };
    const identityPath = writeIdentity(opts.home ?? homedir(), identity);
    return { identityPath, user: tokens.user, org: tokens.org, expiresAt };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await closeServer(server);
  }
}
