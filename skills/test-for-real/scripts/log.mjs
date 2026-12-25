// Prints the last entries of a session's conversation, each on a line with its time.
// node log.mjs <work> <name> <link> [entries] [characters each]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [work, name, link, last = "20", most = "800"] = process.argv.slice(2);
if (!work || !name || !link) throw new Error("node log.mjs <work> <name> <link> [entries] [characters each]");
const { sessions } = JSON.parse(readFileSync(join(work, "profiles", name, "open-sessions.json"), "utf8"));
const id = sessions.find((s) => s.link === link)?.resume;
if (!id) throw new Error(`No open session ${link} with a conversation in ${name}.`);
const projects = join(homedir(), ".claude", "projects");
const file = readdirSync(projects)
  .map((dir) => join(projects, dir, `${id}.jsonl`))
  .find((path) => existsSync(path));
if (!file) throw new Error(`Claude Code has no conversation ${id}.`);

const cut = (text) => (text.length > Number(most) ? `${text.slice(0, Number(most))}… (${text.length})` : text);
const textOf = (content) =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? part.type).join("\n");

function partLine(role, part) {
  if (part.type === "text") return `${role}: ${cut(part.text)}`;
  if (part.type === "tool_use") return `CALL ${part.name} ${cut(JSON.stringify(part.input))}`;
  if (part.type === "tool_result") return `RESULT${part.is_error ? " ERROR" : ""} ${cut(textOf(part.content))}`;
  return `(${part.type})`;
}

const lines = readFileSync(file, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  // Only these two are the conversation. Another kind holds the whole API request, with the user's email in it.
  .filter((entry) => (entry.type === "user" || entry.type === "assistant") && entry.message?.content)
  .flatMap(({ type, timestamp, message }) => {
    const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
    const at = new Date(timestamp).toLocaleTimeString("sv-SE");
    return parts.map((part) => `${at} ${partLine(type.toUpperCase(), part)}`);
  });
process.stdout.write(`${lines.slice(-Number(last)).join("\n")}\n`);
