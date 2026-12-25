// What a snippet calls as `h`: the app's own controls, by the names a person sees.

/** Commands that send, install, delete or leave the test folders: read these on the card and answer them by hand. */
const BY_HAND =
  /push|\brm\b|sudo|curl|wget|\bgh\b|\baz\b|(npm|pnpm|yarn) (i|ci|install|add)\b|osascript|open |--hard|clean -/;

const marks = (s) => [
  s.coordinator ? "COORDINATOR" : s.startedBy && `by ${s.startedBy}`,
  s.state,
  s.done && (s.doneByClaude ? "done (Claude)" : "done (you)"),
  s.stoppedAt && "STOPPED",
  s.asked && `asks: ${s.asked.question}`,
  s.error,
];
const work = (s) => [
  `turns ${s.turns ?? 0}`,
  s.branch?.name,
  s.workLeft && `${s.workLeft.commits} commits, ${s.workLeft.files} files left`,
  s.wouldConflict?.length && `CONFLICT ${JSON.stringify(s.wouldConflict)}`,
];

export function helpers({ page, list, text, sleep, pid, work: folder }) {
  const button = (name) => page.getByRole("button", { name });
  const h = {};

  h.st = async () =>
    (await list())
      .map((s) => [s.id, s.link, s.task, ...marks(s), ...work(s)].filter(Boolean).join(" | "))
      .join("\n");

  h.home = async (message, { mode = "auto", model = "haiku", coordinate = false } = {}) => {
    await button(/^New session/).click();
    const home = page.getByRole("region", { name: "New session" });
    await home.getByRole("textbox", { name: "Message Claude" }).fill(message);
    await home.getByLabel("Mode", { exact: true }).selectOption(mode);
    await home.getByLabel("Model").selectOption(model);
    if (coordinate) {
      await home.getByRole("button", { name: /^Where it runs/ }).click();
      await page.getByRole("menuitem", { name: /^Coordinate/ }).click();
    }
    await home.getByRole("button", { name: /^Send/ }).click();
    await home.waitFor({ state: "detached", timeout: 20_000 });
  };

  h.open = async (id) => {
    const session = (await list()).find((s) => s.id === String(id));
    if (!session) throw new Error(`No session ${id}.`);
    await page
      .locator(".kd-sidebar button")
      .filter({ hasText: session.task })
      .first()
      .click();
    await sleep(500);
  };

  h.press = async (name) => {
    await button(name).last().click();
    await sleep(500);
  };

  h.tab = async (name) => {
    await h.co(false);
    const named = new RegExp(`^${name}`);
    await page.getByRole("tab", { name: named }).or(button(named)).first().click();
    await sleep(1500);
    return await text();
  };

  /** Opens the coordinator, on its conversation unless told not to. */
  h.co = async (conversation = true) => {
    await button(/^Coordinator ·/)
      .first()
      .click();
    await sleep(500);
    if (conversation) await h.tab("Conversation");
  };

  h.say = async (message) => {
    await page
      .getByRole("textbox", { name: /Message|Reply/ })
      .last()
      .fill(message);
    await page.keyboard.press("Enter");
    await sleep(500);
  };

  /** Opens a session and waits until its turn has ended: the list doesn't say that, but the Stop button does. */
  h.idle = async (id, ms = 45_000) => {
    await h.open(id);
    const stop = page.locator("main").getByRole("button", { name: /^Stop/ }).first();
    // A turn starts a moment after the message or the answered card, so give it time to show.
    const until = Date.now() + 8000;
    while (Date.now() < until && !(await stop.isVisible())) await sleep(200);
    await stop.waitFor({ state: "hidden", timeout: ms });
    if (/Claude is waiting for you/.test(await text())) throw new Error(`Session ${id} waits on a card: see h.needs().`);
    return await h.st();
  };

  h.needs = async () => {
    await button(/^Needs you/)
      .first()
      .click();
    await sleep(700);
    return await text();
  };

  /** Answers the first cards in Needs you with `name` while `fits` says yes to what they show; returns what it answered. */
  async function answer(name, fits, most) {
    const answered = [];
    await h.needs();
    for (let i = 0; i < most; i += 1) {
      // An answer can be undone for some seconds, and the next card shows only after that.
      for (let wait = 0; i > 0 && wait < 30 && !(await button(name).count()); wait += 1) await sleep(300);
      if (!(await button(name).count())) break;
      const card = (await text()).split(/\nJ\n/)[0];
      if (!fits(card)) return [...answered, `LEFT FOR YOU: ${card.slice(-400)}`].join("\n");
      answered.push(card.split("?\n")[1]?.split("\n\n")[0] ?? card.slice(-200));
      await button(name).last().click();
      await sleep(900);
    }
    return answered.join("\n") || "nothing to answer";
  }

  h.trust = (most = 5) => answer(/^Trust and load/, (card) => card.includes(`settings?\n${folder}/`), most);
  h.allow = (most = 10) => answer(/^Allow/, (card) => /Approve /.test(card) && !BY_HAND.test(card), most);

  /** After the answer has gone back, or send.mjs would report a broken connection. */
  h.crash = () => {
    setTimeout(() => process.kill(pid, "SIGKILL"), 100);
    return `killing ${pid}`;
  };
  return h;
}
