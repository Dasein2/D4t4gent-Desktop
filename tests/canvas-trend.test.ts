import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { runInNewContext } from "node:vm";
import { harness, reviewedSales, salesUI } from "./support-phase6.js";

class Element {
  children: Element[] = [];
  dataset = {};
  value = "";
  disabled = false;
  isConnected = true;
  open = false;
  scrollTop = 0;
  label = "";
  onclick!: (event?: { currentTarget: Element }) => Promise<void>;
  onchange!: () => Promise<void>;
  constructor(readonly tag: string, public textContent = "") {}
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  setAttribute(name: string, value: string) { if (name === "aria-label") this.label = value; }
  addEventListener() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  querySelectorAll(tags: string): Element[] {
    return this.children.flatMap(c => [...(tags.split(",").includes(c.tag) ? [c] : []), ...c.querySelectorAll(tags)]);
  }
  button(label: string) { return this.querySelectorAll("button").find(b => b.textContent === label)!; }
}

function canvasUI(handlers: object) {
  const body = new Element("body"), entry = new Element("button");
  const init = runInNewContext(readFileSync(new URL("../web/canvases.js", import.meta.url), "utf8")
    .replaceAll("export function", "function") + "\ninitCanvases", {
    document: { body, getElementById: () => entry, createElement: (tag: string) => new Element(tag) },
    Option: class extends Element { constructor(text: string, value: string) { super("option", text); this.value = String(value); } },
  });
  const controller = init(handlers);
  controller.enable();
  return { controller, body, entry };
}

it("uses a single authorized read per program edit and advances the canvas independently",async()=>{
  const h=await harness((turn,ids)=>reviewedSales(turn,ids,salesUI.replace("bars","linechart")),{intelligentUI:true,canvases:true});
  try {
    const {task}=await h.run("画一张折线图");
    assert.equal(task.status,"succeeded",JSON.stringify(task.error));
    const {id}=await h.service.canvases.add(h.session.id,h.owner,{title:"交互视图",task_id:task.id});
    const results=h.service.results;
    const read=results.iterateRows.bind(results);
    let reads=0;
    results.iterateRows = (...args)=>{reads++;return read(...args);};
    const change=await h.service.canvases.change(h.session.id,h.owner,id,{action:"interact",revision:1,
      input:{surface_id:id,revision:1,idempotency_key:"canvas-input-01",action:"state",values:{selected:1}}});
    assert.equal(reads,1);
    assert.equal(change?.snapshot?.mode,"state");
    assert.equal(change?.snapshot?.revision,2);
    assert.deepEqual(change?.snapshot?.messages,[]);
    assert.equal((await h.service.readPresentation(task.id,h.owner)).revision,1);
    assert.equal((await h.service.canvases.read(h.session.id,h.owner,id)).snapshot.view.inputs?.selected,1);
  } finally {await h.close();}
});

it("waits for pending view changes before saving a canvas and abandons a failed or detached view", async () => {
  const state = { sessionId: "session" };
  let calls = 0;
  const { controller } = canvasUI({ state, api: async () => { calls++; return { items: [] }; } });
  const bar = new Element("div");
  const holder = { isConnected: true, querySelector: (selector: string) => selector === ".scope.bar" ? bar : null };
  let ready!: (ok: boolean) => void;
  controller.attach(holder, { status: "succeeded", id: "task" }, () => new Promise<boolean>(resolve => { ready = resolve; }));
  const save = bar.button("保存到画布");
  const click = () => save.onclick({ currentTarget: save });
  const failed = click();
  assert.equal(save.disabled, true);
  ready(false);
  await failed;
  assert.equal(calls, 0);
  const success = click();
  assert.equal(calls, 0);
  ready(true);
  await success;
  assert.equal(calls, 1);
  const detached = click();
  holder.isConnected = false;
  ready(true);
  await detached;
  assert.equal(calls, 1);
});
