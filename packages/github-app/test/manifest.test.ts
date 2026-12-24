import { describe, expect, it } from "vitest";
import {
  buildManifest,
  enterpriseServer,
  GITHUB_COM,
  MAX_APP_NAME_LENGTH,
  manifestFormUrl,
  PRESET_EVENTS,
  PRESET_PERMISSIONS,
} from "../src/index.ts";

const redirectUrl = "http://127.0.0.1:4321/callback";

function build(options: Partial<Parameters<typeof buildManifest>[0]> = {}) {
  const result = buildManifest({ redirectUrl, ...options });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("buildManifest", () => {
  it("defaults to a private, polling app with the 1a permissions", () => {
    const manifest = build();
    expect(manifest.public).toBe(false);
    expect(manifest.redirect_url).toBe(redirectUrl);
    expect(manifest.hook_attributes.active).toBe(false);
    expect(manifest.hook_attributes.url).toBe(manifest.url);
    expect(manifest.default_events).toEqual([]);
    expect(manifest.default_permissions).toEqual({
      checks: "write",
      pull_requests: "read",
      contents: "read",
      metadata: "read",
      issues: "read",
      statuses: "read",
    });
    expect(manifest.request_oauth_on_install).toBe(false);
  });

  it("gives every app a unique suffixed name within GitHub's length limit", () => {
    const a = build().name;
    const b = build().name;
    expect(a).toMatch(/^agentrail-factory-[0-9a-f]{8}$/);
    expect(a).not.toBe(b);
    expect(a.length).toBeLessThanOrEqual(MAX_APP_NAME_LENGTH);
    expect(build({ namePrefix: "acme-bot" }).name).toMatch(/^acme-bot-[0-9a-f]{8}$/);
    expect(build({ name: "my-factory" }).name).toBe("my-factory");
  });

  it("widens pull requests, contents and issues to write in the 1b preset", () => {
    const manifest = build({ preset: "1b" });
    expect(manifest.default_permissions).toEqual(PRESET_PERMISSIONS["1b"]);
    expect(manifest.default_permissions.pull_requests).toBe("write");
    expect(manifest.default_permissions.contents).toBe("write");
    // The run status comment and intake's rejection reply are issue comments.
    expect(manifest.default_permissions.issues).toBe("write");
  });

  it("subscribes to events only when a webhook URL is given", () => {
    const hooked = build({ webhook: { url: "https://factory.example.com/hooks/github" } });
    expect(hooked.hook_attributes).toEqual({
      url: "https://factory.example.com/hooks/github",
      active: true,
    });
    expect(hooked.default_events).toEqual(PRESET_EVENTS["1a"]);
    const custom = build({
      preset: "1b",
      webhook: { url: "https://x.example.com/h", events: ["issues"] },
    });
    expect(custom.default_events).toEqual(["issues"]);
  });

  it("adds actions: write and workflow_run only when asked, and leaves the presets alone", () => {
    const url = "https://factory.example.com/hooks/github";
    for (const preset of ["1a", "1b"] as const) {
      expect(PRESET_PERMISSIONS[preset]).not.toHaveProperty("actions");
      expect(PRESET_EVENTS[preset]).not.toContain("workflow_run");
      const polling = build({ preset, actionsWrite: true });
      expect(polling.default_permissions).toEqual({
        ...PRESET_PERMISSIONS[preset],
        actions: "write",
      });
      expect(polling.default_events).toEqual([]);
      const hooked = build({ preset, actionsWrite: true, webhook: { url } });
      expect(hooked.default_events).toEqual([...PRESET_EVENTS[preset], "workflow_run"]);
      const chosen = build({ preset, actionsWrite: true, webhook: { url, events: ["status"] } });
      expect(chosen.default_events).toEqual(["status"]);
      expect(build({ preset, webhook: { url } }).default_permissions).toEqual(
        PRESET_PERMISSIONS[preset],
      );
    }
  });

  it("takes a custom permission set and always adds metadata read", () => {
    const manifest = build({ permissions: { checks: "write" } });
    expect(manifest.default_permissions).toEqual({ checks: "write", metadata: "read" });
  });

  it("rejects bad options", () => {
    const cases = [
      { name: "x".repeat(MAX_APP_NAME_LENGTH + 1) },
      { name: " padded" },
      { name: "" },
      { homepageUrl: "ftp://example.com" },
      { redirectUrl: "not a url" },
      { webhook: { url: "http://example.com/hook" } },
      { webhook: { url: "https://example.com/hook", events: ["Bad Event"] } },
      { permissions: { checks: "admin" as "write" } },
      { permissions: { "../x": "read" as const } },
    ];
    for (const options of cases) {
      const result = buildManifest({ redirectUrl, ...options });
      expect(result.ok, JSON.stringify(options)).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("invalid_options");
    }
  });
});

describe("manifestFormUrl", () => {
  it("uses the personal and organization URLs, with state as a query parameter", () => {
    expect(manifestFormUrl({ kind: "user" }, "s1")).toBe(
      "https://github.com/settings/apps/new?state=s1",
    );
    expect(manifestFormUrl({ kind: "organization", org: "acme-co" }, "s2", GITHUB_COM)).toBe(
      "https://github.com/organizations/acme-co/settings/apps/new?state=s2",
    );
  });

  it("targets a GitHub Enterprise Server host", () => {
    const host = enterpriseServer("ghe.example.com");
    expect(host.apiBaseUrl).toBe("https://ghe.example.com/api/v3");
    expect(manifestFormUrl({ kind: "user" }, "s", host)).toBe(
      "https://ghe.example.com/settings/apps/new?state=s",
    );
  });
});
