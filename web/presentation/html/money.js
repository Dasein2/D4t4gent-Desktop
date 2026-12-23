const decimal = input => {
  const s = String(input);
  if (s.length > 96 || !/^-?\d+(\.\d{1,18})?$/.test(s)) throw Error("Expected decimal");
  const [int, frac=""] = s.split(".");
  return BigInt(int+frac.padEnd(18,"0"));
};
const format = n => {
  const prefix = n < 0n ? "-" : "";
  const s = (n<0n?-n:n).toString().padStart(19,"0");
  return prefix+s.slice(0,-18)+(s.slice(-18).replace(/0+$/,"") ? "."+s.slice(-18).replace(/0+$/,"") : "");
};
const sum = values => format(values.reduce((s,v)=>s+decimal(v),0n));
const add = (a,b) => format(decimal(a)+decimal(b));
const sub = (a,b) => format(decimal(a)-decimal(b));
const change = (base, percent) => {
  const v = decimal(base)*decimal(percent), scale=100n*10n**18n;
  return format((v+(v<0n?-scale:scale)/2n)/scale);
};
const adjust = (base, percent) => add(base,change(base,percent));

export { sum, add, sub, change, adjust };
