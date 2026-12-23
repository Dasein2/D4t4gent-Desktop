import { decimal } from "../src/presentation/trend-model.ts";

// Only two groups of the *same projected measure* share a verified scale.
// Never match two independent datasets, infer units from titles or fill holes.
export function comparisonModel(figure, table, grouped) {
  if (grouped?.groups.length !== 2 || figure.y.length !== 1 ||
      !["line", "bar", "area"].includes(figure.kind)) return;
  const { groups, labels } = grouped;
  const col = table.fields.indexOf(figure.y[0]);
  const x = table.fields.indexOf(figure.x), series = table.fields.indexOf(figure.series);
  if (Math.min(x, series, col) < 0 || new Set([x, series, col]).size !== 3 ||
      labels.length < 2 || labels.length > 500 || labels.some(label => !label.trim()) ||
      groups.some(g => !g.name.trim()) || !Number.isInteger(table.columns[col])) return;
  // A long-form projection can still explicitly vary its units by row.
  const unit = /(?:^|[_\s-])(?:unit|currency|ccy|currency_code|uom)(?:$|[_\s-])|币种|货币|单位/i;
  if (table.fields.some((field, i) => (unit.test(field) || unit.test(table.captions?.[i])) &&
      table.rows.some(row => row[i] !== table.rows[0][i]))) return;
  let scale = 0, overlap = 0;
  const sides = groups.map(() => []);
  for (let i = 0; i < labels.length; i++) {
    const a = table.rows[groups[0].indices[i]], b = table.rows[groups[1].indices[i]];
    if (a && b && a[x] !== b[x]) return;
    for (const [side, group] of groups.entries()) {
      const index = group.indices[i];
      const original = table.rows[index]?.[col];
      if (original == null) continue;
      let v;
      try { v = decimal(original); } catch { return; }
      scale = Math.max(scale, v.places);
      sides[side][i] = { ...v, value: String(original), index };
    }
    if (sides[0][i] && sides[1][i]) overlap++;
  }
  if (overlap < 2) return;
  // Preserve original text and row identity through the last step. Only
  // normalized drawing coordinates are floats, never the displayed numbers.
  let low = 0n, high = 0n, min = "0", max = "0";
  const points = sides.flat();
  for (const p of points) {
    p.n = p.digits * 10n ** BigInt(scale - p.places);
    if (p.n < low) { low = p.n; min = p.value; }
    if (p.n > high) { high = p.n; max = p.value; }
  }
  if (high === low) return;
  const y = n => Number(high - n) / Number(high - low) * 100;
  for (const p of points) p.y = y(p.n);
  return { sides, names: groups.map(g => g.name), labels, min, max, zero: y(0n), col };
}

function node(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  if (tag === "button") el.type = "button";
  return el;
}

function layer(points, count, zero, bars) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 " + count * 100 + " 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  let d = "";
  points.forEach(({ y }, i) => {
    const x = 50 + 100 * i;
    if (bars) d += "M" + (x - 32) + " " + zero + "V" + y + "h64V" + zero + "Z";
    else {
      d += (points[i - 1] ? "L" : "M") + x + " " + y;
      if (!points[i - 1] && !points[i + 1]) d += "h.01"; // isolated observation
    }
  });
  path.setAttribute("d", d);
  path.setAttribute("fill", bars ? "currentColor" : "none");
  path.setAttribute("stroke", bars ? "none" : "currentColor");
  path.setAttribute("stroke-width", "2.5");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(path);
  return svg;
}

function comparison(model, table, measure, kind, openRef) {
  const { sides, names, labels, min, max, zero, col } = model;
  const count = labels.length;
  const panel = node("section", "d4-wipe");
  const scale = node("div", "d4-scale");
  scale.append(node("span", "", max), node("span", "", min));
  const plot = node("div", "d4-wipe-plot");
  const track = node("div", "d4-wipe-track");
  track.style.setProperty("--half-step", 50 / count + "%");
  const baseline = node("div", "d4-baseline");
  baseline.style.top = zero + "%";
  const cursor = node("div", "d4-divider");
  cursor.setAttribute("aria-hidden", "true");
  const dots = sides.map(() => node("span", "d4-wipe-dot"));
  const slider = node("input", "d4-wipe-input");
  slider.type = "range";
  slider.min = "0";
  slider.max = String(count - 1);
  slider.step = "any";
  slider.value = String(Math.floor((count - 1) / 2));
  slider.setAttribute("aria-label", "移动分隔线，对比两组" + measure);
  track.append(baseline, ...sides.map(side => layer(side, count, zero, kind === "bar")), cursor, ...dots, slider);
  plot.append(scale, track);
  const ends = node("div", "d4-ends");
  ends.append(node("span", "", labels[0]), node("span", "", labels.at(-1)));
  const focus = node("strong", "d4-wipe-label");
  const readout = node("div", "d4-wipe-values");
  const buttons = names.map((name, i) => {
    const item = node("div", "", (i ? "右侧 · " : "左侧 · ") + name);
    const button = node("button", "");
    button.onclick = () => {
      const point = sides[i][Math.round(Number(slider.value))];
      if (point) openRef?.(table.id + "#row=" + point.index + "&col=" + table.columns[col], "", measure);
    };
    item.append(button);
    readout.append(item);
    return button;
  });
  let current;
  function move() {
    const position = Number(slider.value), index = Math.round(position);
    track.style.setProperty("--cut", (position + .5) * 100 / count + "%");
    if (current === index) return;
    current = index;
    track.style.setProperty("--point", (index + .5) * 100 / count + "%");
    // At least one position is clear even when the two values nearly coincide.
    const handle = [50, 80, 20].find(y => sides.every(s => !s[index] || Math.abs(y - s[index].y) >= 14));
    cursor.style.setProperty("--handle", handle + "%");
    focus.textContent = labels[index];
    const values = sides.map((side, i) => {
      const point = side[index];
      const value = point?.value ?? "无数据";
      dots[i].hidden = !point;
      if (point) dots[i].style.top = point.y + "%";
      buttons[i].disabled = !point || !openRef;
      buttons[i].textContent = value + (buttons[i].disabled ? "" : " ↗");
      buttons[i].setAttribute("aria-label", names[i] + " " + value + (buttons[i].disabled ? "" : "，查看来源"));
      return names[i] + " " + value;
    });
    slider.setAttribute("aria-valuetext", [labels[index], ...values].join("，"));
  }
  slider.oninput = move;
  // Drag freely, then snap to a real category. Keyboard movements always
  // advance exactly one category, even for a two-point projection.
  slider.onchange = () => { slider.value = String(current); move(); };
  slider.onkeydown = event => {
    const next = { ArrowLeft:current-1, ArrowDown:current-1, ArrowRight:current+1, ArrowUp:current+1 }[event.key];
    if (typeof next !== "number") return;
    event.preventDefault();
    slider.value = String(Math.max(0, Math.min(count-1, next)));
    move();
  };
  move();
  panel.append(node("div", "d4-note", measure + " · 同一纵轴，按原图类别顺序对比。拖动分隔线或使用方向键。"),
    plot, ends, focus, readout);
  return panel;
}

// Move the actual chart and its controls. Recreating the canvas would discard
// zoom, legend state and the result row bound to each evidence button.
export function plotFocus({ root, body, footer, title, figure, grouped, table, measure, openRef }) {
  const trigger = node("button", "d4-enlarge", "放大图表");
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-label", "放大图表");
  let active;
  function restore() {
    if (!active) return;
    const { dialog, minHeight, left, top } = active;
    active = undefined;
    body.hidden = footer.hidden = false;
    root.append(body, footer);
    root.style.minHeight = minHeight;
    body.scrollLeft = left;
    body.scrollTop = top;
    dialog.remove();
  }
  function close() {
    active?.dialog.close();
    restore();
  }
  trigger.onclick = () => {
    if (active || !root.isConnected) return;
    const dialog = node("dialog", "d4-focus");
    dialog.setAttribute("aria-label", title + " · 放大图表");
    const head = node("div", "d4-heading");
    const exit = node("button", "d4-restore", "关闭");
    exit.onclick = close;
    head.append(node("h3", "", title));
    const model = comparisonModel(figure, table, grouped);
    if (model) {
      const toggle = node("button", "d4-compare", "滑帘对比");
      toggle.setAttribute("aria-pressed", "false");
      let panel;
      toggle.onclick = () => {
        if (!panel) {
          panel = comparison(model, table, measure, root.dataset.kind, openRef);
          dialog.append(panel);
        }
        const show = !body.hidden;
        panel.hidden = !show;
        body.hidden = footer.hidden = show;
        toggle.setAttribute("aria-pressed", String(show));
        if (show) panel.querySelector("input").focus({ preventScroll: true });
      };
      head.append(toggle);
    }
    head.append(exit);
    dialog.append(head);
    active = { dialog, minHeight: root.style.minHeight, left: body.scrollLeft, top: body.scrollTop };
    root.style.minHeight = root.getBoundingClientRect().height + "px";
    root.append(dialog);
    dialog.append(body, footer);
    dialog.addEventListener("close", () => { if (active?.dialog === dialog) restore(); }, { once:true });
    dialog.showModal();
  };
  return { trigger, close };
}
