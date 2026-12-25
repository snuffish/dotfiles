// Starts the built app in <work>/app on a test profile, and runs the snippets that send.mjs posts to its socket.
// node start.mjs <work> <name> [folder]
import { appendFileSync, existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { helpers } from "./helpers.mjs";

const [given, name, folder] = process.argv.slice(2);
if (!given || !name) throw new Error("node start.mjs <work> <name> [folder]");
const work = realpathSync(given);
const root = join(work, "app");
if (!existsSync(join(root, "dist"))) throw new Error(`Build the app in ${root} first.`);
const profile = join(work, "profiles", name);
const evidence = join(work, "evidence");
const socket = join(work, `${name}.sock`);
mkdirSync(profile, { recursive: true });
mkdirSync(join(evidence, "shots"), { recursive: true });
rmSync(socket, { force: true });

// What the session that runs this has set would change how the app's own sessions sign in and behave.
const OWN = /^(CLAUDE|ANTHROPIC|GH_|GITHUB_|AI_AGENT|MCP_|npm_|NODE_OPTIONS|ELECTRON_)/i;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !OWN.test(key)));
env.MOONVANE_DISABLE_FEEDBACK_ISSUE = "1";

const { _electron: electron } = createRequire(join(root, "package.json"))("playwright-core");
const app = await electron.launch({
  args: [root, `--user-data-dir=${profile}`, ...(folder ? ["--dir", folder] : [])],
  cwd: root,
  env,
  timeout: 60_000,
});
const pid = app.process().pid;
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
page.setDefaultTimeout(4000);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const keys = {
  app,
  page,
  pid,
  profile,
  work,
  sleep,
  list: () => page.evaluate("new Promise((r) => { const off = moonvane.sessions((l) => { off(); r(l); }); })"),
  text: (selector = "main") => page.locator(selector).first().innerText(),
  /** Has the next folder dialog answer with `path`. */
  pick: (path) =>
    app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
    }, path),
  shot: async (title) => {
    const path = join(evidence, "shots", `${name}-${title}.png`);
    await page.screenshot({ path });
    return path;
  },
  until: async (check, ms = 45_000, every = 300) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) {
      const value = await check();
      if (value) return value;
    }
    throw new Error(`until: nothing within ${ms} ms`);
  },
};
keys.h = helpers(keys);

/** Each change of a session's row, with its time: when something happened is often the finding. */
async function watch() {
  let before = "";
  for (;;) {
    const now = await keys.h.st();
    if (now !== before) {
      appendFileSync(join(evidence, `timeline-${name}.log`), `${new Date().toLocaleTimeString("sv-SE")}\n${now}\n`);
    }
    before = now;
    await sleep(2000);
  }
}

const Snippet = Object.getPrototypeOf(watch).constructor;
async function run(body) {
  const value = await new Snippet(...Object.keys(keys), body)(...Object.values(keys));
  return typeof value === "string" ? value : (JSON.stringify(value, null, 1) ?? "ok");
}

const server = createServer(async (request, response) => {
  const parts = [];
  for await (const part of request) parts.push(part);
  try {
    response.end(await run(Buffer.concat(parts).toString("utf8")));
  } catch (err) {
    response.statusCode = 500;
    response.end(`${err.stack ?? err}`);
  }
});

app.on("close", () => {
  rmSync(socket, { force: true });
  process.exit(0);
});
server.listen(socket, () => process.stdout.write(`ready pid=${pid}\n`));
watch().catch((err) => process.stderr.write(`The timeline stopped: ${err.message}\n`));
