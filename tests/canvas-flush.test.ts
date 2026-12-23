import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { runInNewContext } from "node:vm";

class Element {
  children: Element[] = [];
  dataset = {};
  value = "";
  open = false;
  onclick!: () => Promise<void>;
  onchange!: () => Promise<void>;
  cancel!: (event: { preventDefault(): void }) => Promise<void>;
  constructor(readonly tag: string, public textContent = "") {}
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  setAttribute() {}
  addEventListener(type: string, fn: Element["cancel"]) { if (type === "cancel") this.cancel = fn; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  querySelectorAll(tags: string): Element[] {
    return this.children.flatMap(c => [...(tags.split(",").includes(c.tag) ? [c] : []), ...c.querySelectorAll(tags)]);
  }
  click(label: string) { return this.querySelectorAll("button").find(b => b.textContent === label)!.onclick(); }
}

// The fake editor waits for a pending worker event, then goes through the real canvas
// interaction and receipt handlers. No timer races, network or database needed.
async function openEditor() {
  const body = new Element("body"), entry = new Element("button");
  const init = runInNewContext(readFileSync(new URL("../web/canvases.js", import.meta.url), "utf8")
    .replaceAll("export function", "function") + "\ninitCanvases", {
    document: { body, getElementById: () => entry, createElement: (tag: string) => new Element(tag) },
    Option: class extends Element { constructor(text: string) { super("option", text); } },
  });
  const state = { sessionId: "session", account: { username: "user" } };
  const events: string[] = [];
  const ready = Promise.withResolvers<boolean>();
  const dataModel = { nodes: [], tables: [], live: { states: { pct: 0 } } };
  const editor = { async flush() { events.push("flush"); return ready.promise; } };
  const versions = [1, 2, 3].map(revision => ({ revision, at: "2026-01-01" }));
  const controller = init({
    state,
    draft(text: string, citation: { label: string }) {
      assert.doesNotMatch(text, /"component"|绑定|inputs|[{}]/);
      events.push(citation.label); return () => events.push("focus");
    },
    api: async (url: string, options: any) => {
      if (url.endsWith("/canvases")) { events.push("list"); return { items: [{ id: "board", title: "画布" }] }; }
      if (options) {
        events.push("write");
        return { id: "board", revision: 3, versions, snapshot: {
          mode: "state", base_revision: 2, revision: 3, view: { inputs: { pct: 15 } },
        } };
      }
      const version = url.endsWith("?version=1") ? 1 : 2;
      events.push("read " + version);
      return { id: "board", title: "画布", style: {}, revision: 2, version, versions: versions.slice(0,2),
        snapshot: { messages: [{ createSurface: { dataModel } }] } };
    },
    render(host: any, id: string, payload: any, actions: any) {
      if (payload.mode === "state") { events.push("receipt"); return; }
      host.surfaceState = { live: { async flush() {
        if (!await editor.flush()) return false;
        const receipt = await actions.interact({ revision: 2, surface_id: id, values: { pct: 15 } });
        await actions.apply(receipt);
        return true;
      } } };
    },
  });
  controller.enable();
  await entry.onclick();
  await body.click("画布");
  events.length = 0;
  return { state, events, ready, editor, controller, dialog: body.querySelectorAll("dialog")[0]! };
}

it("flushes once before closing, pressing Escape, listing boards or switching to history", async () => {
  for (const action of ["关闭", "Esc", "全部画布", "历史版本"]) {
    const { dialog, events, ready } = await openEditor();
    const history = dialog.querySelectorAll("select")[0]!;
    let prevented = false;
    if (action === "历史版本") history.value = "1";
    const pending = action === "历史版本" ? history.onchange()
      : action === "Esc" ? dialog.cancel({ preventDefault() { prevented = true; } }) : dialog.click(action);
    assert.equal(prevented, action === "Esc");
    assert.equal(dialog.open, true);
    assert.deepEqual(events, ["flush"]);
    ready.resolve(true);
    await pending;
    const next = action === "全部画布" ? ["list"] : action === "历史版本" ? ["read 1"] : [];
    assert.deepEqual(events, ["flush", "write", "receipt", ...next]);
    if (next.length) await dialog.click("关闭");
    assert.equal(dialog.open, false);
    assert.equal(events.filter(x => x === "flush").length, 1, "no write for old versions or the board list");
  }
});

it("continues analysis only after the receipt, using the latest inputs even after a retry", async () => {
  const { dialog, events, ready, editor } = await openEditor();
  ready.resolve(false);
  await dialog.click("继续分析");
  assert.equal(dialog.open, true);
  assert.deepEqual(events, ["flush"]);
  editor.flush = async () => true;
  await dialog.click("重试");
  assert.deepEqual(events.slice(0, 3), ["flush", "write", "receipt"]);
  assert.match(events[3]!, /15/);
  assert.equal(events.at(-1), "focus");
  assert.equal(dialog.open, false);
});

it("allows explicit discard after failure, without running the pending continuation", async () => {
  const { dialog, events, ready } = await openEditor();
  const pending = dialog.click("继续分析");
  ready.reject(new Error("offline"));
  await pending;
  assert.equal(dialog.open, true);
  await dialog.click("放弃修改并关闭");
  assert.equal(dialog.open, false);
  assert.deepEqual(events, ["flush"]);
});

it("can stop waiting for an unresponsive worker without queueing duplicate saves", async () => {
  const { dialog, events, ready } = await openEditor();
  const pending = dialog.click("继续分析");
  await dialog.click("关闭");
  await dialog.click("直接关闭");
  assert.equal(dialog.open, false);
  ready.resolve(true);
  await pending;
  assert.deepEqual(events, ["flush"]);
});

it("aborts pending writes and follow-ups on reset, session or account change", async () => {
  for (const change of ["reset", "session", "account"]) {
    const { dialog, events, ready, state, controller } = await openEditor();
    const pending = dialog.click("继续分析");
    if (change === "reset") controller.reset();
    if (change === "session") state.sessionId = "different";
    if (change === "account") state.account.username = "other";
    ready.resolve(true);
    await pending;
    assert.equal(dialog.open, false);
    assert.deepEqual(events, ["flush"]);
  }
});
