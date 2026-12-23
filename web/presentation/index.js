import { CreateSurfaceMessageSchema, UpdateDataModelMessageSchema } from "@a2ui/web_core/v1_0";
import { LiveAnswer } from "./live/answer.js";
import { publishedTableLabels } from "./live/table-order.js";
import { IuiAnswer } from "./iui/answer.js";
import styles from "./style.css" with { type: "text" };

const viewType = live => live.web ? IuiAnswer : LiveAnswer;
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");

customElements.define("d4-analysis", class extends HTMLElement {
  disconnectedCallback() { dispose(this); }
});

export async function flushView(host) {
  return host.surfaceState?.live?.flush() ?? false;
}

function dispose(host) {
  host.surfaceState?.live?.dispose();
  delete host.dataset.live;
  host.surfaceState = undefined;
}

// A2UI transports the bound data and program. Only a validated /live update may alter a preview.
export async function mount(host, id, payload, actions) {
  let mounted = host.surfaceState;
  if (mounted && mounted.id !== id) {
    dispose(host);
    mounted = undefined;
  }
  if (mounted && payload) {
    if (mounted.status === "published" && payload.status === "preview") return;
    if (payload.revision <= mounted.revision && payload.status === mounted.status) return;
    if (mounted.live && payload.mode === "state" && payload.base_revision === mounted.revision) {
      mounted.live.confirm(payload);
      return;
    }
    if (mounted.live && payload.mode === "patch" && payload.status === "preview"
        && payload.base_revision === mounted.revision && payload.messages?.length===1) {
      const message = UpdateDataModelMessageSchema.safeParse(payload.messages[0]);
      const op = message.success && message.data.updateDataModel;
      const {live,tables} = mounted.live.current;
      if (op && op.path==="/live" && op.surfaceId===id && op.value?.version === 1
          && viewType(op.value)===viewType(live)
          && JSON.stringify(op.value).length <= (live.web?192*1024:65536) && JSON.stringify(op.value.binding) === JSON.stringify(live.binding)
          && JSON.stringify(op.value.additional) === JSON.stringify(live.additional)) {
        mounted.revision = payload.revision;
        await mounted.live.update(payload,{live:op.value,tables},actions);
        return;
      }
    }
  }
  const snapshot = payload?.mode === "replace" ? payload : await actions.fetch();
  if (!host.isConnected) return;
  mounted = host.surfaceState;
  if (mounted && (mounted.id !== id || (mounted.status === "published" && snapshot.status === "preview")
      || (mounted.status === snapshot.status && snapshot.revision <= mounted.revision))) return;
  const input = snapshot.messages?.[0]?.createSurface;
  if (snapshot.messages?.length !== 1 || input?.surfaceId !== id || input.catalogId !== "d4t4gent:analysis-v1" || input.sendDataModel
    || !Array.isArray(input.components) || !input.components.length || input.components.length > 32
    || JSON.stringify(snapshot).length > 800 * 1024) throw Error("Unknown surface");
  const { dataModel } = CreateSurfaceMessageSchema.parse(snapshot.messages[0]).createSurface;
  if (!dataModel?.live) {
    dispose(host);
    host.textContent = "此历史视图已停用，正文和原始结果仍可查看。";
    return;
  }
  const View = viewType(dataModel.live);
  if(mounted && viewType(mounted.live.current.live)!==View){
    dispose(host);
    mounted=undefined;
  }
  const live = mounted?.live ?? new View(host,id,styles,token);
  host.surfaceState = { id, revision:snapshot.revision, status:snapshot.status, live };
  await live.update(snapshot,dataModel,actions);
  if (snapshot.status === "published" && actions.onResultLabels && host.surfaceState?.live === live && live.current?.live === dataModel.live) {
    const { labels, fieldLabels } = publishedTableLabels(dataModel);
    actions.onResultLabels(labels, fieldLabels);
  }
}
