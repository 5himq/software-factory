import { describe, expect, it } from "vitest";
import { forgeIntakeRefusal } from "../src/up-agents-config.ts";

describe("the intake sources a forge refuses", () => {
  it("refuses schedules and push sources with the types named", () => {
    // Work intake — schedules included — is wired through the GitHub connection a forge
    // replaces, so a configured source is refused at startup, not silently skipped.
    expect(forgeIntakeRefusal([{ type: "schedule.cron" }], "gitlab")).toMatchInlineSnapshot(
      `"--forge gitlab has no push intake or schedules yet: remove the schedule.cron source(s) from .factory/"`,
    );
    expect(forgeIntakeRefusal([{ type: "sentry.webhook" }], "gitlab")).toContain("sentry.webhook");
    expect(forgeIntakeRefusal([{ type: "pagerduty.webhook" }], "forgejo")).toContain(
      "pagerduty.webhook",
    );
    expect(forgeIntakeRefusal([{ type: "linear.prompt" }], "forgejo")).toContain("linear.prompt");
    expect(
      forgeIntakeRefusal(
        [{ type: "schedule.cron" }, { type: "sentry.webhook" }, { type: "schedule.cron" }],
        "gitlab",
      ),
    ).toContain("schedule.cron, sentry.webhook");
  });

  it("accepts a configuration with no push sources or schedules", () => {
    expect(forgeIntakeRefusal([], "gitlab")).toBeUndefined();
    // github.* sources are filtered out before the refusal (loadAgentsConfig); the ones a
    // forge can run name no push source or schedule.
    expect(forgeIntakeRefusal([{ type: "github.issues" }], "gitlab")).toBeUndefined();
  });
});
