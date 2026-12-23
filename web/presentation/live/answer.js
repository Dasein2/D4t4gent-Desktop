import { render, html } from "lit";
import { paintTree } from "./elements.js";
import { LEGACY_RESULT_LIMIT, WEB_RESULT_LIMIT } from "../../../src/presentation/live/protocol.ts";
import css from "./answer.css" with { type: "text" };

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const part = (tag, name) => {
  const el = document.createElement(tag);
  el.className = name;
  return el;
};

// Workers live only while a view is active. Even a wedged guest cannot block chat or a second view.
class Guest {
  async run(input) {
    clearTimeout(this.timer);
    const cold = !this.worker;
    const worker = this.worker ??= new Worker("/presentation/interactive-worker.js");
    try {
      return await new Promise((resolve, reject) => {
        this.cancel = () => reject(Error("Worker unavailable"));
        worker.onerror = this.cancel;
        worker.onmessageerror = this.cancel;
        worker.onmessage = ({data}) => data?.failed ? this.cancel() : resolve(data);
        this.timer = setTimeout(this.cancel, cold ? 3500 : 600);
        worker.postMessage(input);
      });
    } catch (error) {
      this.stop();
      throw error;
    } finally {
      clearTimeout(this.timer);
      this.cancel = undefined;
      this.timer = setTimeout(() => this.stop(), 15000);
    }
  }
  stop() {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = undefined;
    this.cancel?.();
  }
}

export class LiveAnswer {
  constructor(host, id, styles, token) {
    this.host = host;
    this.id = id;
    this.token = token;
    this.guest = new Guest();
    this.queue = [];
    this.header = part("div","iu-head");
    this.body = part("div","iu-content");
    this.warning = part("div","iu-warning");
    this.warning.setAttribute("role","status");
    this.footer = part("div","scope bar iu-footer");
    const style = document.createElement("style");
    style.textContent = styles + "\n" + css;
    host.dataset.live = "";
    host.replaceChildren(style,this.header,this.body,this.warning,this.footer);
  }

  update(snapshot, model, actions) {
    const { live, tables } = model;
    const binding = tables[0];
    const bindings = live.binding ? [live.binding,...(live.additional ?? [])] : [];
    if (live.version !== 1 || !live.states || typeof live.program !== "string" || !Array.isArray(tables)
        || tables.length !== bindings.length || tables.length > (live.web ? WEB_RESULT_LIMIT : LEGACY_RESULT_LIMIT)
        || bindings.some((b,i)=>b.id !== tables[i]?.id || !same(b.fields,tables[i]?.fields))) throw Error("Invalid program");
    this.actions = actions;
    this.current = { live, binding, tables };
    this.published = snapshot.status === "published";
    this.revision = snapshot.revision;
    this.confirmed = { ...live.states, ...snapshot.view?.inputs };
    this.readonly = Boolean(actions.readOnly);
    this.updateBar(snapshot);
    this.queue = this.queue.filter(job=>job.event || job.reset);
    return this.enqueue(this.current);
  }

  updateBar(snapshot) {
    const {binding} = this.current;
    const limited = snapshot.review?.status === "limited" && snapshot.review.limitations?.join(" · ");
    this.header.toggleAttribute("data-pending", !this.published);
    this.limits = limited ? snapshot.review.limitations : [];
    this.header.textContent = [
      this.published ? binding ? "交互探索" : "交互演示" : "生成中，可先试一试",
      binding ? "基于已保存结果" : "使用示例参数",
      binding?.summary && "已核对并排除末行合计",
      this.readonly && "历史版本只读",
    ].filter(Boolean).join(" · ");
    if (binding && limited) {
      const details = part("details","iu-caveats");
      const summary = part("summary","");
      summary.textContent = "数据限制（" + this.limits.length + "）";
      details.append(summary);
      for (const line of this.limits) {
        const note = part("p","");
        note.textContent = line;
        details.append(note);
      }
      this.header.append(details);
    }
    this.footer.replaceChildren();
    const button = (label, fn, name="") => {
      const el = part("button",name);
      el.type = "button";
      el.textContent = label;
      el.onclick = fn;
      this.footer.append(el);
      return el;
    };
    if (this.actions.openResult) this.current.tables.forEach((source, i) =>
      button(this.current.tables.length === 1 ? "原始结果 ↗" : "原始结果 " + (i+1) + " ↗",()=>this.actions.openResult(source.id),"iu-open"));
    this.status = part("span","iu-note");
    this.status.setAttribute("role","status");
    this.footer.append(this.status);
    if (this.readonly) return;
    if (Object.keys(this.current.live.states).length) {
      button("重置",()=>this.enqueue({...this.current, reset:true}));
    }
    if (this.published && this.actions.followUp) {
      const ask = button("追问此视图",async()=>{
        ask.disabled = true;
        try {
          if (!await this.flush()) return;
          this.actions.followUp(this.selection());
        } finally { ask.disabled = false; }
      });
    }
  }

  selection() {
    const {binding,live} = this.current;
    return {revision:this.revision,title:this.body.querySelector("h3")?.textContent?.slice(0,80),
      interactive:{inputs:this.confirmed,controls:live.controls,
        rowLabel:binding?.rows[this.confirmed.selected]?.[0]}};
  }

  enqueue(job) {
    if (this.disposed) return;
    const last = this.queue.at(-1);
    if (job.merge && last?.merge && last.live === job.live && last.event.id === job.event.id) this.queue.pop();
    if (this.queue.length < 32 || !job.event) this.queue.push(job);
    if (!this.running) this.running = this.drain().finally(()=>{ this.running = undefined; });
    return this.running;
  }

  async drain() {
    while (this.queue.length && !this.disposed) {
      const job = this.queue.shift();
      const {live, binding, tables, event, reset} = job;
      const stored = { ...live.states };
      if (!reset) {
        // A partial response can gain controls. Carry only matching state across revisions of this binding.
        const previous = this.rendered && same(this.rendered.live.binding,live.binding) && same(this.rendered.live.additional,live.additional) ? this.inputs : this.confirmed;
        for (const [key,value] of Object.entries(previous)) {
          if (typeof stored[key] === typeof value) stored[key] = value;
        }
      }
      try {
        const {tree,state} = await this.guest.run({live,tables,stored,event});
        if (this.disposed) return;
        if (event || reset) this.touched = true;
        this.inputs = state;
        this.rendered = job;
        if (this.current.live !== live) {
          if (!this.queue.includes(this.current)) this.queue.push(this.current);
          continue;
        }
        // A newer absolute input is already on the DOM control. Painting the old
        // value would move the thumb back and lose a keyboard step during streaming.
        if (this.queue.some(next=>next.merge && next.live===live)) continue;
        const dispatch = (id,value,merge) => {
          if (!this.readonly) this.enqueue({live,binding,tables,event:{id,value},merge});
        };
        render(paintTree(tree,{dispatch,binding,tables,readonly:this.readonly,openRef:this.actions.openRef ?? (()=>{}),
          limits:this.limits}), this.body);
        if (!this.body.textContent.trim() && !this.body.querySelector("svg,input,button,d4-live-table")) throw Error("Empty view");
        this.warning.textContent = "";
        this.failed = false;
        this.schedule();
      } catch {
        if (this.disposed || this.current.live !== live) continue;
        if (!this.published && this.rendered) continue;
        this.failed = true;
        this.warning.textContent = this.published ? "交互计算未完成，可重置或查看原始内容。" : "正在补全交互内容…";
        if (!event || !this.rendered) {
          render(html`<span class="iu-note">请参考正文。</span>`, this.body);
        }
      }
    }
  }

  get dirty() {
    return this.touched && this.published && this.actions.interact && !same(this.inputs,this.confirmed);
  }
  schedule() {
    clearTimeout(this.timer);
    if (this.dirty) {
      this.status.textContent = "待保存";
      this.timer = setTimeout(()=>this.flush(),380);
    } else this.status.textContent = "";
  }
  confirm(snapshot) {
    this.revision = snapshot.revision;
    this.confirmed = { ...this.current.live.states, ...snapshot.view?.inputs };
    this.host.surfaceState.revision = this.revision;
  }

  async flush() {
    while (!this.disposed) {
      clearTimeout(this.timer);
      if (this.running) { await this.running; continue; }
      if (this.saving) { if (!await this.saving) return false; continue; }
      if (this.failed) return false;
      if (!this.dirty) return true;
      this.saving = this.save().finally(()=>{ this.saving = undefined; });
      if (!await this.saving) return false;
    }
    return false;
  }

  async save() {
    const revision = this.revision;
    this.status.textContent = "保存中…";
    try {
      const next = await this.actions.interact({surface_id:this.id, revision, idempotency_key:this.token(),
        action:"state", values:this.inputs});
      if (this.disposed) return false;
      await this.actions.apply(next);
      if (this.disposed || this.revision <= revision) throw Error("Missing receipt");
      this.status.textContent = "已保存";
      this.warning.textContent = "";
      return true;
    } catch (error) {
      if (this.disposed) return false;
      this.status.textContent = "";
      this.warning.textContent = "当前选择尚未保存，请重试或刷新后再操作。";
      if (error?.status === 409 && !this.actions.canvasStyle) {
        try {
          this.rendered = undefined;
          this.touched = false;
          await this.actions.apply(await this.actions.fetch());
          this.warning.textContent = "此视图已在别处更新，已载入最新选择。";
        } catch { /* Keep the unsaved notice. */ }
      }
      return false;
    }
  }

  dispose() {
    this.disposed = true;
    this.queue = [];
    clearTimeout(this.timer);
    this.guest.stop();
  }
}
