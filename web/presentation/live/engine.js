import { Intrinsics, QuickJS } from "quickjs-wasi";
import { liveState, liveTags } from "../../../src/presentation/live/protocol.ts";

// Only the Web Worker imports this module in production. No host callbacks or module loader.
// Recreate the bounded heap on each render. Nothing survives other than validated inputs.
export async function runGuest(wasm, template, { live, table, tables = table ? [table] : [], stored, event }) {
  // Do not expose metadata, unprojected columns or result IDs to guest code.
  const datasets = tables.map(({fields, rows}) => ({fields, rows}));
  const input = { datasets, stored, event };
  const source = template.replace(/__INPUT__|__PROGRAM__/g, token =>
    token === "__INPUT__" ? JSON.stringify(JSON.stringify(input)) : live.program);
  let deadline = performance.now() + 300;
  const vm = await QuickJS.create({
    wasm, memoryLimit: 12 * 1024 * 1024,
    // QuickJS needs EVAL to load scripts. It runs entirely inside Wasm, never via native browser eval.
    intrinsics: Intrinsics.EVAL | Intrinsics.JSON | Intrinsics.MAP_SET | Intrinsics.REGEXP,
    interruptHandler: () => performance.now() > deadline,
  });
  let result;
  try {
    deadline = performance.now() + 90;
    result = vm.evalCode(source, "answer.js");
    if (result.typeof !== "string") throw Error("Invalid response");
    const raw = result.toString();
    if (raw.length > 128 * 1024) throw Error("Excess output");
    const { tree, state } = JSON.parse(raw);
    const values = liveState(live.states, state, datasets[0]?.rows.length);
    if (!values) throw Error("Invalid inputs");
    let count = 0;
    const validate = (node, depth) => {
      if (++count > 1000 || depth > 24) throw Error("Excess tree");
      if (typeof node === "string" || typeof node === "number") return;
      if (!liveTags.has(node?.tag) || !node.props || typeof node.props !== "object" || Array.isArray(node.props)
          || !Array.isArray(node.children)) throw Error("Invalid tree");
      if (["cell", "source", "table", "bars", "chart", "linechart"].includes(node.tag)) {
        const index = node.props.dataset ?? 0;
        if (!Number.isInteger(index) || index < 0 || index >= Math.max(1, datasets.length)) throw Error("Invalid dataset");
        if (node.tag === "cell" || node.tag === "source") {
          const {row, field} = node.props;
          if (!Number.isInteger(row) || !datasets[index]?.rows[row] || !datasets[index].fields.includes(field))
            throw Error("Invalid source cell");
        }
      }
      for (const child of node.children) validate(child, depth + 1);
    };
    validate(tree, 0);
    if (count < 2) throw Error("Empty interface");
    return { tree, state: values };
  } finally {
    result?.dispose();
    vm.dispose();
  }
}
