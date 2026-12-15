import {
  type HarnessDriver,
  type HarnessKind,
  type IsolatedLayout,
  isolatedLayout,
  type SessionSpec,
} from "@agentrail/harness";
import type { Sandbox } from "@agentrail/sandbox";
import type { Result } from "@agentrail/workflow";
import { fail, messageOf, ok, type Step } from "./errors.ts";
import type { Attempt } from "./executor-attempt.ts";
import type { HarnessFactory } from "./executor-types.ts";
import { REPO_DIR } from "./git.ts";
import { permissionPolicy } from "./permissions.ts";
import { restoreState } from "./resume-state.ts";
import { type FetchedSkill, renderSkills } from "./skills.ts";

/**
 * Scrub the strings rendered from a typed request, keeping its object fields and arrays.
 * Only work-item parameters have client-defined keys, which are rendered as data too.
 */
export function redactPromptStrings<T>(
  value: T,
  redact: (text: string) => string,
  params?: Readonly<Record<string, unknown>>,
): T {
  function walk(item: unknown, redactKeys: boolean): unknown {
    if (typeof item === "string") return redact(item);
    if (Array.isArray(item)) return item.map((entry) => walk(entry, redactKeys));
    if (item === null || typeof item !== "object") return item;
    const freeForm = redactKeys || item === params;
    return Object.fromEntries(
      Object.entries(item).map(([key, entry]) => [
        freeForm ? redact(key) : key,
        walk(entry, freeForm),
      ]),
    );
  }
  return walk(value, false) as T;
}

const RUN_DIR = "run";

export async function configureHarness(
  this: Attempt,
  sandbox: Sandbox,
  kind: HarnessKind,
  skills: readonly FetchedSkill[],
): Promise<Step<IsolatedLayout>> {
  const layout = isolatedLayout(kind, {
    runDir: `${this.root}/${RUN_DIR}`,
    cwd: `${this.root}/${REPO_DIR}`,
    ...(this.mcpServers ? { mcpServers: this.mcpServers } : {}),
    permissions: permissionPolicy(this.request.agent.meta, this.request.permissions),
  });
  this.configDir = this.relative(layout.configDir);
  try {
    for (const file of layout.files) {
      if (this.guard.leaks(file.content)) {
        return fail(
          "secret_in_files",
          `${file.path} would carry a credential into the sandbox`,
          false,
        );
      }
      await sandbox.files.write(this.relative(file.path), new TextEncoder().encode(file.content));
    }
    for (const dir of [layout.configDir, layout.skillsDir]) {
      await sandbox.files.write(`${this.relative(dir)}/.keep`, new Uint8Array());
    }
    for (const { files } of skills) {
      if (files.some((f) => this.guard.leaks(new TextDecoder().decode(f.content)))) {
        return fail("secret_in_files", "a skill would carry a credential into the sandbox", false);
      }
    }
    await renderSkills(sandbox, this.relative(layout.skillsDir), skills);
  } catch (error) {
    return fail("sandbox_failed", `can't write the harness config: ${messageOf(error)}`, true);
  }
  return ok(layout);
}

export function relative(this: Attempt, path: string): string {
  return path.startsWith(`${this.root}/`) ? path.slice(this.root.length + 1) : path;
}

export async function buildDriver(
  this: Attempt,
  factory: HarnessFactory,
  sandbox: Sandbox,
): Promise<Step<HarnessDriver>> {
  let built: Result<HarnessDriver>;
  try {
    built = await this.wait("harness_timeout", "build harness driver", () =>
      factory({
        sandbox,
        root: this.root,
        harness: this.request.harness,
        signal: this.halt.signal,
      }),
    );
  } catch (error) {
    return fail(
      "harness_failed",
      `can't build the ${this.request.harness} driver: ${messageOf(error)}`,
      true,
    );
  }
  if (!built.ok) return fail(built.error.code, built.error.message, true);
  return ok(built.value);
}

export async function startSession(
  this: Attempt,
  driver: HarnessDriver,
  spec: SessionSpec,
): Promise<Step<{ resumed: boolean }>> {
  const bundle = this.request.resume;
  if (bundle) {
    const resumed = await this.wait("harness_timeout", "resume harness session", () =>
      this.provision(
        () => driver.resume(bundle, spec),
        (result) => result.ok && result.value.close(),
      ),
    );
    if (resumed.ok) {
      this.session = resumed.value;
      this.baseUsage = {
        inputTokens: bundle.usage.inputTokens,
        outputTokens: bundle.usage.outputTokens,
        costUsd: bundle.cost.usd ?? 0,
      };
      const exported = resumed.value.exportSession();
      if (exported.ok && this.sandbox) {
        const restored = await restoreState(
          this.forWork(this.sandbox),
          this.configDir,
          bundle,
          exported.value.stateFiles,
          this.blobs,
        );
        if (!restored.ok) return restored;
      }
      return ok({ resumed: true });
    }
    // Another harness or driver now: start fresh with the whole prompt, which has the answer.
    if (resumed.error.code !== "resume_mismatch") {
      return fail(resumed.error.code, resumed.error.message, resumed.error.retryable);
    }
  }
  const started = await this.wait("harness_timeout", "start harness session", () =>
    this.provision(
      () => driver.start(spec),
      (result) => result.ok && result.value.close(),
    ),
  );
  if (!started.ok) return fail(started.error.code, started.error.message, started.error.retryable);
  this.session = started.value;
  return ok({ resumed: false });
}

export function minDefined(...values: (number | undefined)[]): number | undefined {
  const defined = values.filter((v): v is number => v !== undefined);
  return defined.length > 0 ? Math.min(...defined) : undefined;
}
