// Writes a commit message with a model from Magpie's gateway: one chat completion, no tools.

import { appHome, exec, home, readTextFile } from "herdr";
import { mkdir, unlink, writeFile } from "fs/promises";

// The gateway's address, from the file Magpie writes while it runs.
async function gateway() {
  const file = `${home()}/.config/magpie/gateway.json`;
  const text = await readTextFile(file).catch(() => null);
  if (text === null) return { error: "Magpie is not running: open Magpie, then run Git: Refresh." };
  let info;
  try { info = JSON.parse(text); } catch {}
  const addr = typeof info?.addr === "string" ? info.addr.trim() : "";
  if (!addr) return { error: "Magpie's gateway.json has no address. Open Magpie again, then run Git: Refresh." };
  return { url: `http://${addr}` };
}

function modelLabel(model) {
  for (const key of ["magpie_label", "display_name", "name"]) {
    if (typeof model?.[key] === "string" && model[key].trim()) return model[key].trim();
  }
  return model.id;
}

// Every model Magpie's gateway offers, as [[id, title]].
export async function listModels() {
  const gw = await gateway();
  if (gw.error) return gw;
  const r = await exec("curl", ["-sS", "--max-time", "10", `${gw.url}/v1/models`], { cwd: home(), timeout: 15000 });
  if (r.code !== 0) return { error: `Could not list Magpie models: ${r.stderr.trim().slice(0, 200) || "Magpie is not answering"}` };
  let list;
  try { list = JSON.parse(r.stdout)?.data; } catch {}
  if (!Array.isArray(list)) return { error: "Could not list Magpie models: unexpected response" };
  const models = list
    .filter((model) => model && typeof model.id === "string" && model.id)
    .map((model) => [model.id, modelLabel(model)]);
  if (!models.length) return { error: "Magpie has no model to choose from." };
  return { models };
}

function contentOf(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => typeof part === "string" ? part : typeof part?.text === "string" ? part.text : "").join("");
  }
  return null;
}

function errorOf(data) {
  const error = data?.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") return typeof error.message === "string" ? error.message : typeof error.code === "string" ? error.code : null;
  return null;
}

export const magpie = {
  tool: "magpie",
  name: "Magpie",
  listModels,
  async run(who, text, timeout) {
    const gw = await gateway();
    if (gw.error) return gw;
    const dir = `${appHome()}/data/git-panel`;
    const request = `${dir}/request-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
    await mkdir(dir, { recursive: true });
    await writeFile(request, JSON.stringify({
      model: who.model,
      messages: [{ role: "user", content: text }],
      stream: false,
    }));
    try {
      const seconds = Math.max(1, Math.ceil(timeout / 1000));
      const r = await exec("curl", [
        "-sS", "--max-time", String(seconds),
        "-H", "Content-Type: application/json",
        "--data-binary", `@${request}`,
        `${gw.url}/v1/chat/completions`,
      ], { cwd: home(), timeout: timeout + 5000 });
      if (r.code !== 0) return r;
      let data;
      try { data = JSON.parse(r.stdout); } catch {}
      const content = contentOf(data);
      if (typeof content === "string") return { code: 0, stdout: content, stderr: "" };
      const failure = errorOf(data) ?? r.stdout.slice(0, 200) ?? "unexpected response";
      return { code: 1, stdout: "", stderr: failure };
    } finally {
      await unlink(request).catch(() => {});
    }
  },
};
