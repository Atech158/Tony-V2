import type { CSSProperties } from 'react';
// The generated markup has a flat binding contract. Domain and transport data
// are strongly typed before presentation mapping; dynamic records are confined here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Binding = any;
export type Bindings = Record<string, Binding>;
const cache = new Map<string, CSSProperties>();
export function css(value: string): CSSProperties {
  if (!value) return {};
  const found = cache.get(value); if (found) return found;
  const out: Record<string, string> = {};
  for (const pair of value.split(';')) {
    const i=pair.indexOf(':'); if(i<0)continue;
    const key=pair.slice(0,i).trim().replace(/^-webkit-/,'Webkit-').replace(/-([a-z])/g,(_,c:string)=>c.toUpperCase());
    out[key]=pair.slice(i+1).trim();
  }
  if(cache.size>1500)cache.clear();
  cache.set(value,out);return out;
}
