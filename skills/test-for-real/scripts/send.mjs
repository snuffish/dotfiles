// Runs a snippet in the app that start.mjs started, and prints what it returns. Waits for an app that is starting.
// node send.mjs <work> <name> '<snippet>'
import { existsSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";

const [work, name, snippet] = process.argv.slice(2);
if (!work || !name || !snippet) throw new Error("node send.mjs <work> <name> '<snippet>'");
const socketPath = join(work, `${name}.sock`);
for (let i = 0; i < 120 && !existsSync(socketPath); i += 1) await new Promise((done) => setTimeout(done, 500));

const call = request({ socketPath, method: "POST", path: "/" }, async (response) => {
  for await (const part of response) process.stdout.write(part);
  process.stdout.write("\n");
  process.exitCode = response.statusCode === 200 ? 0 : 1;
});
call.end(snippet);
