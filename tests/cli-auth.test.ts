import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AuthLoginError,
  defaultIdentityPath,
  runAuthLogin,
} from "../src/cli/auth.js";
import { isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-auth-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const USER = {
  id: "usr_1",
  email: "owner@example.com",
  kind: "personal" as const,
  display_name: "Owner",
};
const ORG = {
  id: "org_1",
  slug: "owner",
  kind: "personal" as const,
  display_name: "Owner",
};

const HUB_ENV = {
  MODEL_HUB_URL: "http://127.0.0.1:8791",
  MODEL_HUB_TOKEN: "project-secret",
};

interface FetchSeen {
  urls: string[];
  authorization: string[];
}

function tokenFetch(seen: FetchSeen): typeof fetch {
  const impl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url;
    seen.urls.push(url);
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    if (authorization !== null) seen.authorization.push(authorization);
    if (!url.endsWith("/pub/v1/auth/token")) {
      throw new Error(`unexpected fetch: ${url}`);
    }
    return new Response(
      JSON.stringify({
        access_token: "access-secret",
        refresh_token: "refresh-secret",
        expires_in: 900,
        user: USER,
        org: ORG,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  return impl as unknown as typeof fetch;
}

/**
 * Simulate the browser: read the authorize URL, then hit the loopback
 * callback with the code and state a real consent screen would return.
 */
async function consent(
  authorizeUrl: string,
  opts: { state?: string; code?: string; error?: string } = {},
): Promise<number> {
  const authorize = new URL(authorizeUrl);
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  const redirect = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  if (opts.error !== undefined) redirect.searchParams.set("error", opts.error);
  redirect.searchParams.set(
    "state",
    opts.state ?? authorize.searchParams.get("state") ?? "",
  );
  if (opts.error === undefined) {
    redirect.searchParams.set("code", opts.code ?? "code-1");
  }
  const res = await fetch(redirect.toString());
  return res.status;
}

describe("runAuthLogin", () => {
  it("completes the loopback flow and stores a 0600 identity", async () => {
    const home = tempDir();
    const seen: FetchSeen = { urls: [], authorization: [] };
    let resolveConsent: (status: number) => void = () => {};
    const consentDone = new Promise<number>((resolve) => {
      resolveConsent = resolve;
    });
    const result = await runAuthLogin({
      env: isolatedEnv(home, HUB_ENV),
      home,
      fetchImpl: tokenFetch(seen),
      openBrowser: async (url) => {
        resolveConsent(await consent(url));
      },
      timeoutMs: 2000,
    });

    expect(await consentDone).toBe(200);
    expect(result.user.email).toBe(USER.email);
    expect(result.org.slug).toBe(ORG.slug);
    expect(seen.urls).toHaveLength(1);
    expect(seen.authorization).toEqual(["Bearer project-secret"]);
    expect(JSON.stringify(result)).not.toContain("access-secret");

    const path = defaultIdentityPath(home);
    expect(path).toBe(join(home, ".auriga", "identity.json"));
    expect(existsSync(path)).toBe(true);
    const stored = JSON.parse(readFileSync(path, "utf8")) as {
      accessToken: string;
      refreshToken: string;
      expiresAt: string;
      user: { email: string };
    };
    expect(stored.accessToken).toBe("access-secret");
    expect(stored.refreshToken).toBe("refresh-secret");
    expect(stored.expiresAt > new Date().toISOString()).toBe(true);
    expect(stored.user.email).toBe(USER.email);
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
  });

  it("rejects a callback whose state does not match and writes nothing", async () => {
    const home = tempDir();
    await expect(
      runAuthLogin({
        env: isolatedEnv(home, HUB_ENV),
        home,
        fetchImpl: tokenFetch({ urls: [], authorization: [] }),
        openBrowser: async (url) => {
          await consent(url, { state: "wrong-state" });
        },
        timeoutMs: 2000,
      }),
    ).rejects.toMatchObject({ code: "state_mismatch" });
    expect(existsSync(defaultIdentityPath(home))).toBe(false);
  });

  it("rejects a denied authorization and writes nothing", async () => {
    const home = tempDir();
    await expect(
      runAuthLogin({
        env: isolatedEnv(home, HUB_ENV),
        home,
        fetchImpl: tokenFetch({ urls: [], authorization: [] }),
        openBrowser: async (url) => {
          await consent(url, { error: "access_denied" });
        },
        timeoutMs: 2000,
      }),
    ).rejects.toMatchObject({ code: "login_denied" });
    expect(existsSync(defaultIdentityPath(home))).toBe(false);
  });

  it("refuses when no hub model source is configured", async () => {
    const home = tempDir();
    await expect(
      runAuthLogin({ env: isolatedEnv(home), home }),
    ).rejects.toMatchObject({ code: "hub_required", exitCode: 2 });
    await expect(
      runAuthLogin({ env: isolatedEnv(home), home }),
    ).rejects.toBeInstanceOf(AuthLoginError);
  });

  it("times out when the callback never arrives", async () => {
    const home = tempDir();
    await expect(
      runAuthLogin({
        env: isolatedEnv(home, HUB_ENV),
        home,
        openBrowser: async () => {},
        timeoutMs: 150,
      }),
    ).rejects.toMatchObject({ code: "login_timeout" });
    expect(existsSync(defaultIdentityPath(home))).toBe(false);
  });

  it("routes `auriga auth login` through the CLI and requires a hub config", async () => {
    const home = tempDir();
    const res = await runCli(["auth", "login"], isolatedEnv(home), tempDir());
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("MODEL_HUB_URL");

    const help = await runCli(["--help"], isolatedEnv(home), tempDir());
    expect(help.stdout).toContain("auriga auth login");
  });
});
