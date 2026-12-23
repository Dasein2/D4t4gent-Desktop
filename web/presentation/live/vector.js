import { html, svg, nothing } from "lit";

// Only direct geometry. Never allow styles, hrefs, external paints, animations or foreignObject.
function paint(input, fallback="currentColor") {
  if (typeof input !== "string") return fallback;
  if (/^(?:none|currentColor|transparent|#[\da-f]{3}(?:[\da-f]{3})?|blue|red|green|orange|black|white)$/i.test(input)) return input;
  if (["accent","muted","ok","warn","err","text","border","panel"].includes(input)) return "var(--"+input+")";
  return fallback;
}
const scalar = (n, fallback=0) => {
  if ((typeof n!=="string" && typeof n!=="number") || !Number.isFinite(+n)) return fallback;
  return Math.min(10000,Math.max(-10000,+n));
};
function path(value) {
  return typeof value==="string" && value.length<=4096 && /^[MLQAHTCVSZmlqahtcvszeE\d., +-]+$/.test(value) ? value : "";
}
function transform(value) {
  if (typeof value !== "string" || value.length > 200) return nothing;
  const ops = value.trim().split(/(?<=\))\s*/);
  return ops.length <= 6 && ops.every(op => /^(?:translate|rotate|scale)\(\s*[-.0-9eE+, ]+\)$/.test(op)
    && op.slice(op.indexOf("(")+1,-1).trim().split(/[, ]+/).every(n=>Math.abs(Number(n))<=10000)) ? value : nothing;
}

function shape({tag,props:p,children},dispatch) {
  if (!p) return nothing;
  const x=scalar(p.x), y=scalar(p.y), cx=scalar(p.cx), cy=scalar(p.cy);
  const color=paint(p.fill,tag==="polyline"||tag==="path"||tag==="line"?"none":"currentColor");
  const stroke=paint(p.stroke,tag==="line" || tag==="polyline" ? "currentColor" : "none");
  let mark;
  switch(tag) {
    case "g": mark=children.map(child=>shape(child,dispatch));break;
    case "line": mark=svg`<line x1=${scalar(p.x1)} y1=${scalar(p.y1)} x2=${scalar(p.x2)} y2=${scalar(p.y2)}/>`;break;
    case "rect": mark=svg`<rect x=${x} y=${y} width=${Math.max(0,scalar(p.width))} height=${Math.max(0,scalar(p.height))} rx=${Math.max(0,scalar(p.rx))}/>`;break;
    case "circle": mark=svg`<circle cx=${cx} cy=${cy} r=${Math.max(0,scalar(p.r))}/>`;break;
    case "ellipse": mark=svg`<ellipse cx=${cx} cy=${cy} rx=${Math.max(0,scalar(p.rx))} ry=${Math.max(0,scalar(p.ry))}/>`;break;
    case "path": mark=svg`<path d=${path(p.d)}/>`;break;
    case "polygon": mark=svg`<polygon points=${path(p.points)}/>`;break;
    case "polyline": mark=svg`<polyline points=${path(p.points)}/>`;break;
    case "text": mark=svg`<text x=${x} y=${y} fill=${color} font-size=${Math.max(8,Math.min(60,scalar(p.fontSize,14)))}
      text-anchor=${p.textAnchor==="middle"?"middle":p.textAnchor==="end"?"end":"start"}>${children.filter(c=>typeof c!=="object").join("").slice(0,100)}</text>`;break;
    default:return nothing;
  }
  const active = dispatch && !p.disabled && (typeof p.onClick === "string" && p.onClick.length <= 2048 || Number.isInteger(p.onClick));
  const label = typeof (p.label ?? p.title) === "string" ? (p.label ?? p.title).slice(0,240) : "";
  const activate = e => {
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    dispatch(p.onClick, true);
  };
  return svg`<g transform=${transform(p.transform)} role=${active ? "button" : nothing} tabindex=${active ? 0 : nothing}
    aria-label=${label || (active ? "选择图形" : nothing)} aria-pressed=${active && typeof p.selected==="boolean" ? String(p.selected) : nothing}
    @click=${active ? activate : nothing} @keydown=${active ? activate : nothing} opacity=${Math.max(0,Math.min(1,scalar(p.opacity,1)))} stroke=${stroke} fill=${color}
    stroke-width=${Math.max(0,Math.min(24,scalar(p.strokeWidth??p["stroke-width"],1)))}>${label ? svg`<title>${label}</title>` : nothing}${mark}</g>`;
}
export function draw({props,children},dispatch) {
  const box = typeof props.viewBox==="string" ? props.viewBox.trim().split(/[ ,]+/).map(x=>scalar(x)) : [];
  const viewBox = box.length===4 && box[2]>0 && box[3]>0 ? box.join(" ") : "0 0 480 240";
  return html`<svg viewBox=${viewBox} role="group" aria-label=${typeof props.label==="string"?props.label:"交互图解"} class="iu-vector">${children.map(child=>shape(child,dispatch))}</svg>`;
}
