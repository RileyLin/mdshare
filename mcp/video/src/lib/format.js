// Number formatting shared by the CLI (scene building) and the browser (count-up display).
export function formatValue(v, fmt = {}) {
  const decimals = Number.isInteger(fmt.decimals) ? fmt.decimals : 0;
  const n = Number(v);
  let s = Math.abs(n).toFixed(decimals);
  if (fmt.group !== false) { const [i, d] = s.split('.'); s = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : ''); }
  return `${n < 0 ? '-' : ''}${fmt.prefix || ''}${s}${fmt.suffix || ''}`;
}
