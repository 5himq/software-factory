// Stands in for `factory daemon` in daemon-supervisor.test.ts: reads its token from standard
// input, serves GET /api/daemon/health on 127.0.0.1 to requests that carry it, and prints the
// ready line. It writes its arguments and environment to the file named by `--report`, so a test
// can look for the token where it must not be.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const args = process.argv.slice(2);
let token = "";
for await (const chunk of process.stdin) token += chunk;
token = token.trim();

const report = args[args.indexOf("--report") + 1];
writeFileSync(report, JSON.stringify({ args, env: process.env, tokenLength: token.length }));

const server = createServer((req, res) => {
  const ok = req.headers.authorization === `Bearer ${token}` && req.url === "/api/daemon/health";
  res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
  res.end(
    JSON.stringify(
      ok ? { ok, version: "0.0.0-fake", pid: process.pid, activeSessions: 2, uptimeMs: 5 } : {},
    ),
  );
});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;
  process.stdout.write(`token is ${token}\n`); // A careless daemon; the log must not keep it.
  process.stdout.write(`${JSON.stringify({ event: "ready", url, port, version: "0.0.0-fake" })}\n`);
});
process.on("SIGTERM", () => process.exit(0));
