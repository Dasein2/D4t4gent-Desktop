import { html, LitElement, nothing } from "lit";
import { tableCaptions, tableHeading, tablePositions } from "./table-order.js";
import { isoCalendar } from "../../../src/presentation/trend-model.ts";

// Bindings carry exact decimal strings. Align the full column consistently across filters
// and pages, without casting its cells or treating zero-padded identifiers as amounts.
export function numericColumn(rows, column) {
  let found = false;
  for (const row of rows) {
    const cell = row[column];
    if (cell === null) continue;
    if (typeof cell !== "number" && !(typeof cell === "string" && /^-?(0|[1-9]\d*)(\.\d+)?(e[+-]?\d+)?$/i.test(cell))) return false;
    found = true;
  }
  return found;
}

const size=25;
const label=v=>v==null?"—":typeof v==="object"?"":String(v).slice(0,1800);

/** A generated display table is not itself evidence. Restore links only when a complete,
 * typed tuple can be mapped unambiguously to the declared authorized columns. */
export function tableEvidence(headers, rows, binding) {
  if (!binding?.fields?.length || !headers.length) return;
  // A host-bound table holds the projection itself. Even identical rows keep distinct SQL refs.
  if (rows === binding.rows && headers === binding.fields)
    return rows.map((_,i)=>binding.columns.map(j=>binding.id+"#row="+i+"&col="+j));
  const indices=headers.map(h=>binding.fields.indexOf(h));
  if(indices.some(i=>i<0) || new Set(indices).size!==indices.length) return;
  const candidates=new Map();
  for (const [i,row] of binding.rows.entries()) {
    const key=JSON.stringify(indices.map(j=>row[j]));
    candidates.set(key,candidates.has(key)?-1:i);
  }
  return rows.map(row=>{
    const source=candidates.get(JSON.stringify(row));
    if(source===undefined || source<0) return;
    return indices.map(j=>binding.id+"#row="+source+"&col="+binding.columns[j]);
  });
}
class LiveTable extends LitElement {
  static properties=Object.fromEntries(["headers","rows","caption","binding","inspect","page","names","selectedRow","order"].map(key=>[key,{attribute:false}]));
  constructor() {
    super();
    this.page=0;
  }
  createRenderRoot(){return this;}
  willUpdate(changed) {
    if (changed.has("rows") || changed.has("binding") || changed.has("headers")) {
      this.refs=tableEvidence(this.headers,this.rows,this.binding);
      if (changed.has("binding") || (changed.has("headers") && JSON.stringify(changed.get("headers"))!==JSON.stringify(this.headers))) {
        this.order=undefined;
        this.page=0;
      }
      if (changed.has("binding") || (changed.has("rows") && JSON.stringify(changed.get("rows"))!==JSON.stringify(this.rows))) this.page=0;
      this.numbers=this.headers.map((_,j)=>numericColumn(this.rows,j));
    }
    if (changed.has("rows") || changed.has("binding") || changed.has("headers") || changed.has("order")) {
      this.positions=tablePositions(this.rows,this.order);
    }
    if (changed.has("selectedRow") || changed.has("rows") || changed.has("binding") || changed.has("headers")) {
      const prefix = this.binding?.id+"#row="+this.selectedRow+"&";
      this.highlight = Number.isInteger(this.selectedRow) ? this.refs?.findIndex(row=>row?.[0]?.startsWith(prefix)) : -1;
      if (changed.has("selectedRow") && this.highlight >= 0) this.page=Math.floor(this.positions.indexOf(this.highlight)/size);
    }
  }
  updated(changed) {
    if (!changed.has("selectedRow") || !(this.highlight >= 0)) return;
    const pane=this.querySelector(".iu-scroll"), row=pane?.querySelector(".iu-selected");
    if (!row) return;
    const bounds=pane.getBoundingClientRect(), target=row.getBoundingClientRect();
    const top=bounds.top+(pane.querySelector("thead")?.offsetHeight || 0);
    if (target.top < top) pane.scrollTop+=target.top-top;
    else if (target.bottom > bounds.bottom) pane.scrollTop+=target.bottom-bounds.bottom;
  }
  move(by) {
    this.page+=by;
    this.querySelector(".iu-scroll").scrollTop=0;
  }
  render(){
    const pages=Math.ceil(this.rows.length/size),start=this.page*size;
    const titles=tableCaptions(this.headers.map(label),this.headers.map(field=>{
      const index=this.binding?.fields.indexOf(field);
      return this.binding?.captions?.[index] || this.names?.get(field);
    }));
    return html`<div class="iu-scroll" role="region" aria-label=${this.caption} tabindex="0"><table>
      ${this.headers.length?html`<thead><tr>${this.headers.map((v,j)=>tableHeading({
        field:label(v),name:titles[j],column:j,alignment:this.numbers[j]?"iu-num":"",order:this.order,
        onSort:order=>{ this.order=order; this.move(-this.page); },
      }))}</tr></thead>`:nothing}
      <tbody>${this.positions.slice(start,start+size).map(i=>html`<tr class=${i===this.highlight?"iu-selected":""}>${this.rows[i].map((v,j)=>{
        const ref=this.refs?.[i]?.[j];
        return html`<td class=${this.numbers[j]?"iu-num":isoCalendar(v)?"iu-date":""}>
          ${ref&&this.inspect?html`<button type="button" class="iu-proof" title=${"查看原值 · "+ref}
            @click=${()=>this.inspect(ref,"",titles[j] || label(this.headers[j]))}>${label(v)}</button>`:label(v)}
        </td>`;
      })}</tr>`)}</tbody>
    </table></div>
    ${pages>1?html`<div class="iu-between iu-pager">
      <span class="iu-note" role="status">第 ${start+1}–${Math.min(start+size,this.rows.length)} 行，共 ${this.rows.length} 行</span>
      <div><button class="iu-btn" type="button" ?disabled=${this.page===0} @click=${()=>this.move(-1)}>上一页</button>
      <button class="iu-btn" type="button" ?disabled=${this.page+1>=pages} @click=${()=>this.move(1)}>下一页</button></div>
    </div>`:!pages?html`<p class="iu-note">当前筛选没有匹配数据</p>`:nothing}`;
  }
}
customElements.define("d4-live-table",LiveTable);
