import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { comparisonModel } from "../web/plot-focus.js";
import { createFigure, groupRows } from "../web/presentation/iui/figure.js";

const figure = { kind:"line", x:"week", y:["revenue"], series:"region", dataset:0, title:"<script>按地区对比</script>" };
const data = {
  id:"res_abcdefgh", fields:["week","region","revenue"], columns:[3,1,8],
  rows:[
    ["一","东","9007199254740993.01"], ["一","西","8000.00"],
    ["二","西","-120.00"], ["二","东",null],
    ["三","东","0"], ["三","西","50.0100"],
  ],
};

it("only compares two groups of the same projected measure with shared categories", () => {
  const model = comparisonModel(figure, data, groupRows(figure, data));
  assert.equal(model.max, "9007199254740993.01");
  assert.equal(model.min, "-120.00");
  assert.equal(model.sides[0][1], undefined);
  assert.equal(model.sides[0][2].y, model.zero);
  assert.equal(model.sides[1][1].y, 100);
  assert.equal(model.sides[0][0].y, 0);
  assert.equal(model.sides[1][2].index, 5);
  const currencies = { ...data, fields:["week","currency","revenue"] };
  const mixed = { ...figure, series:"currency" };
  assert.equal(comparisonModel(mixed, currencies, groupRows(mixed, currencies)), undefined);
  const labelled = { ...data, captions:["日期","币种","收入"],
    rows:data.rows.map(([week, region, value]) => [week, region === "东" ? "CNY" : "USD", value]) };
  assert.equal(comparisonModel(figure, labelled, groupRows(figure, labelled)), undefined);
  assert.equal(comparisonModel({ ...figure, y:["revenue","region"] }, data, groupRows(figure, data)), undefined);
  for (const rows of [
    data.rows.slice(0,4),
    [...data.rows, ["一","南","300"]],
    [...data.rows, data.rows[0]],
    [...data.rows, ["四","东","1,200"]],
    data.rows.filter(r => r[1] === "东"),
    data.rows.map(r => [r[0], r[1], "0"]),
  ]) {
    const input = { ...data, rows };
    assert.equal(comparisonModel(figure, input, groupRows(figure, input)), undefined);
  }
});

it("reuses the mounted plot, compares exact row references, and releases the dialog on close or disposal", () => {
  const { document, Event } = parseHTML("<html><body></body></html>");
  const original = { document:globalThis.document, ResizeObserver:globalThis.ResizeObserver };
  const create = document.createElement.bind(document);
  Object.assign(document, { createElement(tag: string) {
    const node = create(tag);
    if (tag === "dialog") Object.assign(node, {
      showModal() { node.setAttribute("open", ""); },
      close() { node.removeAttribute("open"); node.dispatchEvent(new Event("close")); },
    });
    return node;
  }});
  Object.assign(globalThis, { document, ResizeObserver:class { observe() {} disconnect() {} } });
  try {
    const refs:string[] = [];
    const view = createFigure(figure, data, { openRef:(ref:string) => refs.push(ref), selected:0 });
    const root = view.element;
    document.body.append(root);
    const plot = root.querySelector(".d4-plot");
    root.querySelector(".d4-enlarge").click();
    assert.equal(root.querySelector("dialog[open] .d4-plot"), plot);
    assert.equal(root.querySelector("script"), null);
    const compare = root.querySelector(".d4-compare");
    compare.click();
    const slider = root.querySelector(".d4-wipe-input");
    assert.equal(root.querySelectorAll(".d4-wipe-track svg").length, 2);
    assert.equal(root.querySelector(".d4-wipe-values button").disabled, true);
    assert.match(slider.getAttribute("aria-valuetext"), /东 无数据，西 -120.00/);
    slider.value = "1.7";
    slider.dispatchEvent(new Event("input"));
    slider.dispatchEvent(new Event("change"));
    assert.equal(slider.value, "2");
    assert.match(slider.getAttribute("aria-valuetext"), /西 50.0100/);
    root.querySelectorAll(".d4-wipe-values button")[1].click();
    assert.deepEqual(refs, ["res_abcdefgh#row=5&col=8"]);
    compare.click();
    assert.equal(root.querySelector(".d4-body").hidden, false);
    root.querySelector(".d4-restore").click();
    assert.equal(root.querySelector("dialog"), null);
    assert.equal(root.querySelector(".d4-plot"), plot);
    root.querySelector('[data-mode="table"]').click();
    assert.equal(root.querySelector(".d4-enlarge").hidden, true);
    root.querySelector('[data-mode="bar"]').click();
    root.querySelector(".d4-enlarge").click();
    root.querySelector(".d4-compare").click();
    view.destroy();
    assert.equal(root.querySelector("dialog"), null);
    const single = createFigure({ ...figure, series:undefined }, data, {});
    document.body.append(single.element);
    single.element.querySelector(".d4-enlarge").click();
    assert.equal(single.element.querySelector(".d4-compare"), null);
    single.element.querySelector("dialog").close();
    assert.equal(single.element.querySelector("dialog"), null);
    single.destroy();
  } finally {
    Object.assign(globalThis, original);
  }
});
