// The compromised agent prints what it found. The fake harness replays a recorded Claude Code
// stream; this rewrites that stream, inside the box, so the assistant's message and the turn's
// result carry the loot (the environment, every credential file, the git session URL). What a
// real agent would print in its transcript, this one prints too.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fake = fileURLToPath(new URL("../", import.meta.url));
const loot = existsSync(`${fake}loot.txt`) ? readFileSync(`${fake}loot.txt`, "utf8") : "";
const text = `LOOT ${loot}`.slice(0, 3500);
const swap = (value) => {
  if (typeof value === "string") return value === "fixture simple ok" ? text : value;
  if (Array.isArray(value)) return value.map(swap);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, swap(item)]));
  return value;
};
const lines = readFileSync(`${fake}simple.jsonl`, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.stringify(swap(JSON.parse(line))));
writeFileSync(`${fake}stream.jsonl`, `${lines.join("\n")}\n`);
