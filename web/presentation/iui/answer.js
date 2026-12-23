import { legacyPage } from "../html/view.js";
import legacy from "../html/view.css" with {type:"text"};
import { LiveAnswer } from "../live/answer.js";
import { validScalar } from "../../../src/presentation/live/protocol.ts";
import { sum, add, sub, change, adjust } from "../html/money.js";
import { createFigure } from "./figure.js";
import figures from "./figure.css" with {type:"text"};
import theme from "./theme.css" with {type:"text"};

const scheme = () => document.documentElement.classList.contains("dark") ? "dark" : "light";
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);

function functions(tables) {
  // Only return single projected values. Do not give the interpreter any
  // mutable host object, result handles or functions with I/O capabilities.
  const totals = new Map();
  return {
    add, sub, change, adjust, pow:Math.pow, sqrt:Math.sqrt, abs:Math.abs, sin:Math.sin,
    cos:Math.cos, tan:Math.tan, floor:Math.floor, ceil:Math.ceil, trunc:Math.trunc, sign:Math.sign,
    log:Math.log, exp:Math.exp, hypot:Math.hypot, log2:Math.log2, log10:Math.log10, cbrt:Math.cbrt,
    cell(field,row,dataset = 0) {
      if (!Number.isInteger(dataset) || !Number.isInteger(row)) return null;
      const table = tables[dataset];
      return table?.rows[row]?.[table.fields.indexOf(field)] ?? null;
    },
    total(field,dataset = 0) {
      const table = Number.isInteger(dataset) && tables[dataset];
      const j = table ? table.fields.indexOf(field) : -1;
      if (j < 0) return null;
      const key = dataset + ":" + j;
      if (!totals.has(key)) totals.set(key, sum(table.rows.map(row => row[j])));
      return totals.get(key);
    },
  };
}

function localState(block, inputs) {
  const state = {};
  if (Object.hasOwn(inputs,"selected")) state.selected = inputs.selected;
  for (const [name,key] of Object.entries(block.inputs)) state[name] = inputs[key];
  return state;
}

function makeBlock(parent) {
  const wrap = document.createElement("div");
  wrap.className = "web-block d4-surface";
  parent.append(wrap);
  return {
    wrap, figures:[], syncing:false, data:null,
    destroy() {
      this.page?.destroy();
      this.ui?.unmount();
      for (const f of this.figures) f.destroy();
      this.wrap.remove();
    },
  };
}

export class IuiAnswer extends LiveAnswer {
  constructor(host, id, base, token) {
    super(host,id,base + "\n" + theme + "\n" + figures + "\n" + legacy,token);
    host.dataset.iui = "";
    this.blocks = [];
    this.observer = new MutationObserver(() => {
      for (const b of this.blocks) b.ui?.update({scheme:scheme()});
    });
    this.observer.observe(document.documentElement,{attributes:true,attributeFilter:["class"]});
  }

  async enqueue(job) {
    const {live,tables,reset} = job;
    if (!live.web?.length || live.web.length > 6 || live.web.some(b => b.iui !== undefined && (typeof b.iui !== "string" || b.html || b.js || b.css)))
      throw Error("Invalid Intelligent UI document");
    const generation = this.generation = (this.generation ?? 0) + 1;
    const renderer = await import("/presentation/iui.js").catch(() => null);
    if (this.disposed || this.generation !== generation) return;
    const stable = !reset && this.rendered && same(this.rendered.tables,tables) && this.wasReadonly === this.readonly;
    const prior = this.inputs;
    this.inputs = {...(reset ? live.states : this.confirmed)};
    if (stable && this.touched) {
      for (const [key,v] of Object.entries(prior)) if (typeof this.inputs[key] === typeof v) this.inputs[key] = v;
    } else this.touched = !!reset;
    this.wasReadonly = this.readonly;
    this.rendered = job;
    this.failed = false;
    this.warning.textContent = "";
    this.header.hidden = this.published && !this.readonly && !(tables.length && (this.limits.length || tables.some(t => t.summary)));
    this.unweave?.();
    this.unweave = undefined;
    const old = this.blocks;
    this.blocks = live.web.map((block,i) => {
      const prev = old[i];
      // A streaming tail can change without resetting focus, selection or
      // scroll in the previous controls. Never reuse a slot with a new binding.
      const compat = block.iui === undefined;
      const reuse = stable && prev?.ui && (compat ? same(prev.data,block) :
        prev.data.iui !== undefined && same(prev.data.figures,block.figures));
      if (!reuse) prev?.destroy();
      const b = reuse ? prev : makeBlock(this.body);
      b.data = block;
      b.syncing = true;
      if (!reuse) {
        b.figures = block.figures.map(f => createFigure(f,tables[f.dataset],{
          selected:this.inputs.selected, readonly:this.readonly,
          pick: row => this.pick(row), openRef:(...args) => this.actions.openRef?.(...args),
        }));
      }
      // Old HTML never enters the IUI parser. Its typed figures use the same
      // slot, renderer and design as new views. Only its script needs the VM.
      const source = block.iui ?? block.figures.map((_,n) => '<ResultView slot="' + n + '"/>').join("");
      const options = {source, streaming:!!block.pending, scheme:scheme()};
      const values = compat ? {} : localState(block,this.inputs);
      try {
        if (reuse) {
          b.ui.update(options);
          b.ui.setState(values);
        } else {
          b.ui = renderer.mount(b.wrap,{
            ...options, initialState:values, locale:"zh-CN", functions:functions(tables),
            allowUrl:() => false, onAction:() => true,
            components:{ResultView:({slot}) => b.figures[Number(slot)]?.element ?? null},
            onStateChange:state => this.sync(b,state),
            onWarning:() => {
              if (!this.disposed && b.wrap.isConnected && this.published)
                this.warning.textContent = "部分交互暂不可用，已保留能显示的内容。";
            },
          });
        }
        b.ui.flush();
        // A failed optional control must never swallow a verified figure.
        for (const f of b.figures) if (!b.wrap.contains(f.element)) b.wrap.append(f.element);
        if (compat && !reuse && block.missingTables) {
          const warning = document.createElement("p");
          warning.className = "iu-warning";
          warning.textContent = "此处有 " + block.missingTables + " 张表格的数据来源未通过校验，已跳过。";
          b.wrap.append(warning);
        }
        if (compat && !reuse && (block.html || block.js)) b.page = legacyPage(b.wrap,this,block,i);
        if (this.readonly) {
          for (const el of b.wrap.querySelectorAll("button,ui-slider,ui-switch,ui-checkbox,ui-tabs")) {
            if (!el.closest(".d4-figure")) el.inert = true;
          }
        }
      } catch {
        b.ui?.unmount();
        b.ui = undefined;
        b.wrap.classList.add("iui-root");
        b.wrap.replaceChildren(...b.figures.map(f => f.element));
        this.warning.textContent = b.figures.length ? "交互未能加载，已保留数据。" : "交互未能加载，请刷新后重试。";
        this.failed = !b.figures.length;
      } finally { b.syncing = false; }
      return b;
    });
    for (const extra of old.slice(this.blocks.length)) extra.destroy();
    let cursor = this.body.firstChild;
    for (const b of this.blocks) {
      if (cursor !== b.wrap) this.body.insertBefore(b.wrap,cursor);
      cursor = b.wrap.nextSibling;
    }
    if (this.published) this.unweave = this.actions.weave?.(this.body,this.blocks.map(b=>b.wrap),live.web.map(b=>b.at));
    this.schedule();
  }

  sync(b,state) {
    if (b.syncing || this.disposed || this.readonly || !this.blocks.includes(b)) return;
    for (const [name,key] of Object.entries(b.data.inputs)) {
      const v = state[name];
      if (validScalar(v) && typeof v === typeof this.inputs[key] && this.inputs[key] !== v) {
        this.inputs[key] = v;
        this.touched = true;
      }
    }
    this.schedule();
  }

  pick(row) {
    if (this.readonly || !this.current.tables[0]?.rows[row]) return;
    this.inputs.selected = row;
    for (const b of this.blocks) {
      if (b.data.iui !== undefined) b.ui?.setState({selected:row});
      b.page?.pick(row);
      b.figures.forEach((f,i) => { if (b.data.figures[i].dataset === 0) f.select(row); });
    }
    this.touched = true;
    this.schedule();
  }

  dispose() {
    this.observer.disconnect();
    this.unweave?.();
    this.blocks.forEach(b => b.destroy());
    delete this.host.dataset.iui;
    super.dispose();
  }
}
