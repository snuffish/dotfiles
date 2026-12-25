// Makes two throwaway repositories, each with a bare origin beside it, so a push never leaves the computer.
// node repos.mjs <folder> [clean]: with clean, their settings switch off the user's own hooks and instructions.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const at = process.argv[2];
if (!at) throw new Error("node repos.mjs <folder> [clean]");
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { stdio: "pipe" });
function repo(name, files) {
  const dir = join(at, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test Person");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  if (process.argv[3] === "clean") {
    mkdirSync(join(dir, ".claude"), { recursive: true });
    const settings = { disableAllHooks: true, claudeMdExcludes: [join(homedir(), ".claude*/**")] };
    writeFileSync(join(dir, ".claude/settings.json"), JSON.stringify(settings, null, 2));
  }
  git(dir, "add", "-f", ".");
  git(dir, "commit", "-q", "-m", "First version");
  const origin = join(at, `${name}-origin.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "-u", "origin", "main");
}
const pkg = (name) =>
  `${JSON.stringify({ name, version: "1.0.0", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;

repo("shop-web", {
  "package.json": pkg("shop-web"),
  "README.md": "# shop-web\n\nReports for the shop. Run the tests with `npm test`.\n",
  "src/format.js": `/** Shared by every report: how money and dates look. */
export function money(cents) {
  return \`$\${cents / 100}\`;
}

export function day(date) {
  return date.toISOString().slice(0, 10);
}
`,
  "src/orders.js": `export const orders = [
  { id: 1, customer: "Ada", total: 1250, placed: new Date("2026-01-05") },
  { id: 2, customer: "Bo", total: 990, placed: new Date("2026-01-09") },
  { id: 3, customer: "Cy", total: 100000, placed: new Date("2026-02-01") },
];
`,
  "src/report.js": `import { day, money } from "./format.js";

/** The orders list as text, one line per order. */
export function report(orders) {
  return orders.map((o) => \`\${o.id} \${o.customer} \${day(o.placed)} \${money(o.total)}\`).join("\\n");
}
`,
  "src/filter.js": `/** Orders placed from \`from\` to \`to\`. */
export function between(orders, from, to) {
  return orders.filter((o) => o.placed >= from && o.placed < to);
}
`,
  "test/format.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { day, money } from "../src/format.js";

test("money shows dollars", () => assert.equal(money(1250), "$12.5"));
test("day is the date alone", () => assert.equal(day(new Date("2026-01-05")), "2026-01-05"));
`,
  "test/report.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { between } from "../src/filter.js";
import { orders } from "../src/orders.js";
import { report } from "../src/report.js";

test("one line per order", () => assert.equal(report(orders).split("\\n").length, 3));
test("between leaves out later orders", () =>
  assert.equal(between(orders, new Date("2026-01-01"), new Date("2026-02-01")).length, 2));
`,
});
repo("shop-api", {
  "package.json": pkg("shop-api"),
  "README.md": "# shop-api\n\nThe API shop-web calls. Run the tests with `npm test`.\n",
  "src/handler.js": `const orders = [
  { id: 1, customer: "Ada", total: 1250 },
  { id: 2, customer: "Bo", total: 990 },
];

export function handle(path) {
  if (path === "/orders") return { status: 200, body: orders };
  return { status: 404, body: { error: "not found" } };
}
`,
  "test/handler.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/handler.js";

test("lists orders", () => assert.equal(handle("/orders").body.length, 2));
test("404 for the rest", () => assert.equal(handle("/x").status, 404));
`,
});
