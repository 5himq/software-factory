import { type CredentialStore, PRESET_PERMISSIONS } from "@agentrail/github-app";
import { startFakeGitHub, visitAsOwner } from "@agentrail/github-app/testing";
import { expect, it } from "vitest";
import { githubApp } from "../src/github-app.ts";

async function create(...flags: string[]) {
  const fake = await startFakeGitHub();
  try {
    const errors: string[] = [];
    const code = await githubApp(["create", "--no-wait", ...flags], {
      host: fake.host,
      store: { put: async () => ({ ok: true, value: undefined }) } as unknown as CredentialStore,
      openBrowser: async (url) => {
        await visitAsOwner(url);
      },
      out: () => {},
      err: (line) => errors.push(line),
    });
    return { code, errors, manifest: fake.apps[0]?.manifest };
  } finally {
    await fake.close();
  }
}

it("asks for actions: write only with --actions-write", async () => {
  const plain = await create("--preset", "1b");
  expect(plain).toMatchObject({ code: 0, errors: [] });
  expect(plain.manifest?.default_permissions).toEqual(PRESET_PERMISSIONS["1b"]);

  const url = "https://factory.example.com/hooks/github";
  const opted = await create("--actions-write", "--preset", "1b", "--webhook-url", url);
  expect(opted).toMatchObject({ code: 0, errors: [] });
  expect(opted.manifest?.default_permissions).toEqual({
    ...PRESET_PERMISSIONS["1b"],
    actions: "write",
  });
  expect(opted.manifest?.default_events).toContain("workflow_run");
});
