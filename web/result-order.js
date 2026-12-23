// One order for paged previews and saved rows. Never coerce a BIGINT or DECIMAL to Number.
const textOrder = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "variant" });
const decimal = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,9}))?$/;

function key(value) {
  if (value == null) return null;
  if (typeof value === "object") {
    if (value.__type === "text" && typeof value.preview === "string") return value.preview;
    if (value.__type === "bytes" && typeof value.base64Preview === "string") return value.base64Preview;
    return JSON.stringify(value);
  }
  const text = String(value);
  const match = decimal.exec(text);
  if (!match || !(match[2] || match[3])) return text;
  // Store the significant digits and decimal point separately, including for scientific notation.
  const raw = match[2] + (match[3] || "");
  const start = raw.search(/[1-9]/);
  if (start < 0) return { sign: 0, point: 0, digits: "" };
  let end = raw.length;
  while (raw[end - 1] === "0") end--;
  return {
    sign: match[1] === "-" ? -1 : 1,
    point: match[2].length - start + Number(match[4] || 0),
    digits: raw.slice(start, end),
  };
}

function compareKeys(a, b) {
  if (a === b) return 0;
  if (a === null || b === null) return a === null ? -1 : 1;
  // Keep numbers and text in separate groups so mixed columns have a transitive order.
  if (typeof a === "string") return typeof b === "string" ? textOrder.compare(a, b) : 1;
  if (typeof b === "string") return -1;
  if (a.sign !== b.sign) return a.sign - b.sign;
  return a.sign * (a.point - b.point || (a.digits < b.digits ? -1 : a.digits > b.digits ? 1 : 0));
}

export function compareCells(a, b) {
  if (a === b) return 0;
  return compareKeys(key(a), key(b));
}

// Parse a large saved column once. Stable ties keep the original row number in both directions.
export function orderedIndices(values, direction) {
  const keys = values.map(key);
  const sign = direction === "asc" ? 1 : -1;
  const indices = new Uint32Array(keys.length);
  for (let i = 0; i < indices.length; i++) indices[i] = i;
  return indices.sort((a, b) => sign * compareKeys(keys[a], keys[b]));
}
