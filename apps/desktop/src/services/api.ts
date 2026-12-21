import { invoke, isTauri } from '@tauri-apps/api/core';
import type { EventBatch } from '../types/domain';
export async function rpc<T=unknown>(action:string,params:Record<string,unknown>={},requestId?:string):Promise<T>{
  const request={action,params,request_id:requestId??null};
  const result = isTauri() ? await invoke<{ok:boolean;data:T;error?:string}>('rpc',{request}) : await fetch('/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)}).then(r=>r.json());
  if(!result.ok)throw new Error(result.error||'Backend request failed.');
  return result.data;
}
export async function tool<T>(name:string,args:Record<string,unknown>,confirmed=false):Promise<T>{
  const r=await rpc<{ok:boolean;data:T;error?:string}>('tool',{name,arguments:args,confirmed},crypto.randomUUID());
  if(!r.ok)throw new Error(r.error||'Tool failed.');return r.data;
}
const listeners=new Set<(batch:EventBatch)=>void>();
export const telemetry={subscribe:(f:(batch:EventBatch)=>void)=>{listeners.add(f);return()=>{listeners.delete(f);};},publish:(b:EventBatch)=>listeners.forEach(f=>f(b))};
export function download(name:string,data:unknown){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export async function ensureMicrophoneAccess():Promise<void>{
  if(!isTauri())return; // Native PortAudio permissions are managed by the desktop shell.
  const status=await invoke<string>('microphone_permission',{request:true});
  if(status==='denied'||status==='restricted')throw new Error('macOS has blocked Tony’s microphone. Open System Settings → Privacy & Security → Microphone and allow TONY, then retry.');
}
export async function importWakeBundle():Promise<{message:string}>{
  const input=document.createElement('input');input.type='file';input.multiple=true;input.accept='.json,.onnx';
  return new Promise((resolve,reject)=>{
    input.oncancel=()=>reject(new Error('Model import cancelled. No files changed.'));
    input.onchange=()=>{void (async()=>{
      const files=Array.from(input.files||[]),manifestFile=files.find(f=>f.name==='manifest.json');
      if(!manifestFile)throw new Error('Choose manifest.json and its three ONNX files together.');
      if(manifestFile.size>64000)throw new Error('Manifest is too large.');
      const manifest=JSON.parse(await manifestFile.text());
      const names=['melspectrogram','embedding','classifier'].map(k=>manifest[k]);
      if(manifest.phrase!=='Hey Tony'||names.some(n=>typeof n!=='string'))throw new Error('A custom Hey Tony bundle is required.');
      const models=files.filter(f=>f!==manifestFile);
      if(models.length!==3||new Set(models.map(f=>f.name)).size!==3||names.some(n=>!models.some(f=>f.name===n)))throw new Error('Choose exactly the three ONNX files named by manifest.json.');
      if(models.some(f=>f.size>12_000_000)||models.reduce((n,f)=>n+f.size,0)>14_000_000)throw new Error('Model bundle exceeds the supported size (14 MB).');
      const encoded:Record<string,string>={};
      for(const f of models)encoded[f.name]=await new Promise<string>((res,rej)=>{const reader=new FileReader();reader.onerror=()=>rej(new Error('Unable to read model file.'));reader.onload=()=>res(String(reader.result).split(',')[1]);reader.readAsDataURL(f);});
      return rpc<{message:string}>('wake.install',{manifest,files:encoded});
    })().then(resolve,reject);};input.click();
  });
}
