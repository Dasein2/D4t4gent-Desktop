import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { parseHTML } from "linkedom";

const history = await readFile(new URL("../web/chat-history.js", import.meta.url), "utf8");

function setup() {
  const { document, Event } = parseHTML("<html><body><section><div id='chat'>" +
    "<div class='msg user'><span class='body'>Question</span></div>".repeat(30) + "</div></section></body></html>");
  const frames = new Map<number, () => void>();
  let frame = 0;
  const motion = Object.assign(new EventTarget(), { matches: true });
  const ctx = createContext({
    document, setTimeout, clearTimeout,
    matchMedia: (query: string) => query.includes("motion") ? motion : { matches: false },
    MutationObserver: class { observe() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(callback: () => void) { frames.set(++frame, callback); return frame; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  });
  runInContext(history.replace(/^export /gm, "") + "\ninitChatHistory(document.getElementById('chat'));", ctx);
  const rail = document.querySelector(".turn-rail")!;
  const buttons = [...document.querySelectorAll<HTMLButtonElement>(".turn-tick")];
  const flush = () => { for (const [id, callback] of frames) { frames.delete(id); callback(); } };
  flush();
  return {
    frames, flush, motion,
    move(index: number, offset: number, pointerType = "mouse") {
      const button = buttons[index]!;
      Object.defineProperty(button, "getBoundingClientRect", { configurable: true, value: () => ({ top: index * 16, height: 16 }) });
      button.dispatchEvent(Object.assign(new Event("pointerenter"), { pointerType }));
      button.dispatchEvent(Object.assign(new Event("pointermove", { bubbles: true }), { clientY: index * 16 + offset, pointerType }));
    },
    leave() { rail.dispatchEvent(new Event("pointerleave")); },
    key() { rail.dispatchEvent(new Event("keydown")); },
    zooms: () => buttons.map(b => Number(b.style.getPropertyValue("--turn-zoom")) || 1),
  };
}

test("history lens is continuous across ticks, bounded to four neighbours and coalesced per frame", () => {
  const view = setup();
  view.move(2, 4);
  view.move(12, 8);
  assert.equal(view.frames.size, 1);
  view.flush();
  const centered = view.zooms();
  assert.equal(centered[12], 3.2);
  assert.equal(centered[11], centered[13]);
  assert.equal(centered[2], 1);
  view.move(12, 16); view.flush();
  const edge = view.zooms();
  assert.equal(edge[12], edge[13]);
  assert.ok(edge[12]! > 2 && edge[12]! < centered[12]!);
  assert.equal(edge.filter(zoom => zoom > 1).length, 4);
  view.move(13, 0); view.flush();
  assert.deepEqual(view.zooms(), edge);
  view.move(29, 8); view.flush();
  assert.equal(view.zooms()[12], 1);
});

test("history clears pointer feedback on exit, keyboard navigation and motion preference changes", () => {
  const view = setup();
  view.move(4, 8); view.flush(); view.key();
  assert.ok(view.zooms().every(z => z === 1));
  view.move(2, 6); view.leave();
  assert.equal(view.frames.size, 0);
  view.move(3, 8, "touch");
  assert.equal(view.frames.size, 0);
  view.move(3, 8); view.flush();
  view.motion.matches = false;
  view.motion.dispatchEvent(new Event("change"));
  view.move(4, 8); view.flush();
  assert.ok(view.zooms().every(z => z === 1));
});
