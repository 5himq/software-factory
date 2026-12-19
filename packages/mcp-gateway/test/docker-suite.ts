// Exercises the generated gateway using the spike's synthetic services and checks.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parse, stringify } from "yaml";
import { PORTS } from "../../../spikes/gateway/src/config.ts";
import { generateGatewayConfig, lintGatewayConfig, PINNED_GATEWAY_IMAGE } from "../src/index.ts";
import { spikeDeployment } from "./fixtures.ts";

const repo = resolve(import.meta.dirname, "../../..");
const spike = join(repo, "spikes/gateway");
const project = `sf-p2-09-${randomBytes(5).toString("hex")}`;
const fixtureImage =
  "oven/bun:1.2.15-alpine@sha256:37b37b8cefbf88956d4cbecbc5b3ac4b3f1a9fb051f745c98a4bc6f5f285aacb";
const services = {
  gateway: "gateway",
  coordinator: "coordinator",
  broker: "broker",
  upstreamAs: "upstream-as",
  tracker: "upstream-tracker",
  wiki: "upstream-wiki",
  misconfigured: "gateway-negative",
} satisfies Record<keyof typeof PORTS, string>;

async function stage(root: string, cwd: string) {
  await mkdir(cwd, { recursive: true });
  await symlink(join(repo, "node_modules"), join(root, "node_modules"));
  for (const path of [
    "src",
    "test",
    "scripts/log-scan.ts",
    "negative-controls",
    "docker-compose.yaml",
    "package.json",
    "run.sh",
    "vitest.config.ts",
  ]) {
    await cp(join(spike, path), join(cwd, path), { recursive: true });
  }
  for (const path of [
    "docker-compose.yaml",
    "negative-controls/docker-compose.yaml",
    "test/support.ts",
    "test/gateway.test.ts",
    "test/perimeter.test.ts",
    "negative-controls/negative.test.ts",
    "scripts/log-scan.ts",
  ]) {
    let source = (await readFile(join(cwd, path), "utf8")).replaceAll("sf-p0-08", project);
    if (path.endsWith("docker-compose.yaml")) {
      source = source
        .replaceAll(/127\.0\.0\.1:\d+:(\d+)/g, "127.0.0.1::$1")
        .replaceAll("../../node_modules:", `\${SF_P2_GATEWAY_REPO}/node_modules:`)
        .replaceAll("../../packages/broker:", `\${SF_P2_GATEWAY_REPO}/packages/broker:`);
    }
    if (path === "docker-compose.yaml") {
      // Put the mock MCP endpoints and gateway on the same loopback interface.
      // Keep the spike's resource IDs and DNS names for the broker and negative controls.
      const compose = parse(source, { merge: true });
      const owner = compose.services["upstream-tracker"];
      owner.networks = { default: { aliases: ["upstream-wiki", "gateway"] } };
      for (const name of ["upstream-wiki", "gateway"]) {
        const service = compose.services[name];
        owner.ports.push(...service.ports);
        delete service.ports;
        service.network_mode = "service:upstream-tracker";
      }
      source = stringify(compose);
    }
    await writeFile(join(cwd, path), source);
  }
  const configFile = join(cwd, "src/config.ts");
  const config = (await readFile(configFile, "utf8")).replaceAll(
    /127\.0\.0\.1:\$\{PORTS\.(\w+)\}/g,
    (_match, key: string) => `127.0.0.1:\${process.env.SF_P2_GATEWAY_PORT_${key} ?? 0}`,
  );
  await writeFile(configFile, config);

  const generated = generateGatewayConfig(spikeDeployment);
  if (!generated.ok || !lintGatewayConfig(generated.value, spikeDeployment).ok) {
    throw new Error("could not generate the spike's gateway config");
  }
  await mkdir(join(cwd, "gateway"));
  await writeFile(join(cwd, "gateway/config.yaml"), generated.value);
}

async function runSuite() {
  if (process.env.MCP_GATEWAY_SUITE !== "1") {
    console.log("Set MCP_GATEWAY_SUITE=1 to run the local Docker suite.");
    return;
  }
  const node = spawnSync("node", ["--version"], { encoding: "utf8", timeout: 5_000 });
  if (node.status !== 0 || !node.stdout.startsWith("v24.")) throw new Error("Node 24 is required");

  const root = await mkdtemp(join(await realpath(tmpdir()), "sf-p2-09-"));
  const cwd = join(root, "spikes/gateway");
  const env = {
    ...process.env,
    SF_UID: String(process.getuid?.() ?? 1000),
    SF_GID: String(process.getgid?.() ?? 1000),
    SF_P2_GATEWAY_REPO: repo,
  };
  const base = ["compose", "-p", project, "-f", "docker-compose.yaml"];
  const overlay = [...base, "-f", "negative-controls/docker-compose.yaml"];
  let activeStack: string[] | undefined;

  // Do not print subprocess output. A failed assertion or daemon error may contain test keys.
  function run(label: string, command: string, args: string[], extraEnv = {}): string {
    const child = spawnSync(command, args, {
      cwd,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (child.status !== 0)
      throw new Error(`${label} failed (${child.status ?? child.signal ?? "could not start"})`);
    return child.stdout.trim();
  }

  async function checkStack(stack: string[], negative: boolean) {
    const ports: Record<string, string> = {};
    for (const [key, service] of Object.entries(services)) {
      if (key === "misconfigured" && !negative) continue;
      const port = PORTS[key as keyof typeof PORTS];
      const address = run(`discover ${service} port`, "docker", [
        ...stack,
        "port",
        key === "wiki" || key === "gateway" ? services.tracker : service,
        String(port),
      ]);
      const bound = /^127\.0\.0\.1:([1-9]\d*)$/.exec(address);
      if (bound?.[1] === undefined) throw new Error(`${service} was not bound to loopback`);
      ports[`SF_P2_GATEWAY_PORT_${key}`] = bound[1];
    }
    // The spike's HOST.misconfigured reads SF_NEGATIVE_GATEWAY_PORT, not the rewrite above.
    // Port 0 keeps the default phase's "nothing answers" probe off any real listener.
    ports.SF_NEGATIVE_GATEWAY_PORT = ports.SF_P2_GATEWAY_PORT_misconfigured ?? "0";
    const path = negative ? "/no-rules/mcp" : "/mcp";
    const port = negative
      ? ports.SF_P2_GATEWAY_PORT_misconfigured
      : ports.SF_P2_GATEWAY_PORT_gateway;
    const endpoint = `http://127.0.0.1:${port}${path}`;
    for (let tries = 0; ; tries += 1) {
      const response = await fetch(endpoint, {
        method: "POST",
        signal: AbortSignal.timeout(1_000),
      }).catch(() => undefined);
      if (response?.status === 401) break;
      if (tries === 59) throw new Error("gateway did not reach JWT readiness");
      await setTimeout(500);
    }

    // Structured parity and mutations cover the generated file. The spike's text
    // assertions assume handwritten YAML and fixed host ports.
    const checks =
      "^(?!.*(?:names the same issuers|has one port, one listener|starts no negative control|uses its own port, audience)).*$";
    const config = negative ? "negative-controls/vitest.config.ts" : "vitest.config.ts";
    run(
      "spike checks on Node 24",
      "node",
      [join(repo, "node_modules/vitest/vitest.mjs"), "run", "--config", config, "-t", checks],
      ports,
    );
    run(
      "spike checks on Bun",
      "bun",
      ["test", negative ? "./negative-controls" : "./test", "--timeout", "30000", "-t", checks],
      ports,
    );
    run("spike log scan", "bun", ["scripts/log-scan.ts"], ports);
    console.log(
      `${negative ? "Negative-control" : "Generated gateway"} checks passed on Node 24 and Bun.`,
    );
  }

  try {
    await stage(root, cwd);
    run("generate synthetic keys", "bun", ["src/setup.ts"]);
    run("generate synthetic negative-control keys", "bun", ["negative-controls/setup.ts"]);
    run("validate default Docker Compose config", "docker", [...base, "config", "--quiet"]);
    run("validate overlay Docker Compose config", "docker", [...overlay, "config", "--quiet"]);
    for (const [name, image] of [
      ["ADR-0006 gateway", PINNED_GATEWAY_IMAGE],
      ["spike Bun fixture", fixtureImage],
    ]) {
      run(`require locally cached ${name} image`, "docker", ["image", "inspect", image as string]);
    }
    activeStack = base;
    run("start synthetic stack", "docker", [...base, "up", "-d", "--pull", "never", "--wait"]);
    await checkStack(base, false);
    activeStack = overlay;
    run("start separate negative control", "docker", [
      ...overlay,
      "up",
      "-d",
      "--pull",
      "never",
      "--wait",
    ]);
    await checkStack(overlay, true);
  } finally {
    try {
      if (activeStack)
        run("remove synthetic stack", "docker", [...activeStack, "down", "-v", "--remove-orphans"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}

await runSuite().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "MCP gateway suite failed");
  process.exitCode = 1;
});
