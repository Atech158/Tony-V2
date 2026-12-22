import React, { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import '@fontsource/inter/400.css';import '@fontsource/inter/500.css';import '@fontsource/inter/600.css';
import '@fontsource/orbitron/500.css';import '@fontsource/orbitron/600.css';import '@fontsource/orbitron/700.css';
import '@fontsource/jetbrains-mono/400.css';import '@fontsource/jetbrains-mono/500.css';
import './styles/reference.css';import './styles/app.css';
import { ApprovedView } from './ApprovedView';
import { useTony } from './hooks/useTony';
import { rpc, telemetry } from './services/api';
import type {FormField} from './types/domain';
import {TerminalPanel} from './components/TerminalPanel';

type MacProposal = { text: string; conversationId?: string };
type MacReceiptState = 'starting' | 'running' | 'done' | 'stopped' | 'failed' | 'uncertain';
type MacTask = { id: string; state: string; detail?: string };

async function saveMacReceipt(proposal: MacProposal, id: string, state: MacReceiptState, detail?: string) {
 if (proposal.conversationId) {
   await rpc('mac.receipt', { conversation_id: proposal.conversationId, task_id: id, state, detail: detail?.slice(0, 2000) ?? '' });
 }
}

function Form({form,onSave,onClose,help}:{help?:string;form:{title:string;fields:FormField[]};onSave:(v:Record<string,string>)=>void;onClose:()=>void}){
 const [values,setValues]=useState(Object.fromEntries(form.fields.map(f=>[f.key,f.value])));
 return <div className="modal-shade" role="dialog" aria-modal="true" aria-label={form.title}><form className="record-form" onSubmit={e=>{e.preventDefault();onSave(values);}}><h2>{form.title}</h2>{help&&<p>{help}</p>}{form.fields.map((f,i)=><label key={f.key}>{f.label}{f.options?<select autoFocus={i===0} value={values[f.key]} onChange={e=>setValues(v=>({...v,[f.key]:e.target.value}))}>{f.options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>:<input autoFocus={i===0} required={i===0&&!f.optional} type={f.secret?'password':f.key.includes('date')?'date':'text'} autoComplete={f.secret?'new-password':undefined} value={values[f.key]} onChange={e=>setValues(v=>({...v,[f.key]:e.target.value}))}/>}</label>)}<footer><button type="button" onClick={onClose}>CANCEL</button><button className="primary" type="submit">SAVE</button></footer></form></div>;
}
function App(){
 const t=useTony();
 const [openingWorkspace,setOpeningWorkspace]=useState(false);
 const [workspaceSetup,setWorkspaceSetup]=useState(false);
 const [macProposal,setMacProposal]=useState<MacProposal|null>(null);
 const [confirmation,setConfirmation]=useState<{id:string;summary:string;seconds:number}|null>(null);
 const [replying,setReplying]=useState(false);
 useEffect(()=>{
   if(!isTauri())return;
   let disposed=false;
   const subscription=listen<{id:string;summary:string;seconds:number}>('mac-confirmation',({payload})=>{
     if(disposed)return;
     setConfirmation(current=>payload.seconds>0?payload:current?.id===payload.id?null:current);
   });
   return()=>{disposed=true;void subscription.then(unlisten=>unlisten()).catch(()=>{});};
 },[]);
 async function replyToMac(approved:boolean){
   if(!confirmation)return;
   const id=confirmation.id;
   setReplying(true);
   try{
     const accepted=await invoke<boolean>('reply_mac_confirmation',{id,approved});
     setConfirmation(current=>current?.id===id?null:current);
     if(!accepted)t.patch({toast:'Mac approval expired.'});
   }catch(error){t.setFailure(String(error));}
   finally{setReplying(false);}
 }
 useEffect(()=>telemetry.subscribe(batch=>{
   if(!isTauri())return;
   for(const event of batch.events){
     if(event.kind!=='mac_task_proposed'||typeof event.data.text!=='string')continue;
     const proposal = {
       text: event.data.text,
       conversationId: typeof event.data.conversation_id === 'string' ? event.data.conversation_id : undefined,
     };
     void runMacProposal(proposal);
   }
 }),[]);
 async function trackMacTask(proposal: MacProposal, task: MacTask) {
   if (task.state === 'running') await saveMacReceipt(proposal, task.id, 'running');
   const deadline = Date.now() + 240_000;
   let current: MacTask | null = task;
   while (Date.now() < deadline) {
     if (current?.state === 'done' || current?.state === 'stopped' || current?.state === 'failed' || current?.state === 'uncertain') {
       await saveMacReceipt(proposal, task.id, current.state, current.detail);
       return;
     }
     await new Promise(resolve => setTimeout(resolve, 1500));
     const status = await invoke<{ task: MacTask | null }>('mac_task_status').catch(() => null);
     if (!status) continue;
     current = status.task?.id === task.id ? status.task : null;
     if (!current) break;
   }
   await saveMacReceipt(proposal, task.id, 'uncertain', 'Check the Mac worker for its current status.');
 }
 async function runMacProposal(proposal: MacProposal) {
   const attemptId = crypto.randomUUID();
   setOpeningWorkspace(true);
   try {
     if (await invoke<boolean>('try_open_mac_app', { text: proposal.text })) {
       setMacProposal(current => current?.text === proposal.text ? null : current);
       await saveMacReceipt(proposal, attemptId, 'done', 'macOS accepted the app launch.');
       return;
     }
     if (!navigator.onLine) throw new Error('Computer use is offline. Try again when your connection returns.');
     await saveMacReceipt(proposal, attemptId, 'starting').catch(error => t.setFailure(String(error)));
     const result = await invoke<{ permission?: string; task?: MacTask }>('open_workspace', { task: proposal.text, quiet: true });
     if (result.permission || !result.task?.id) throw new Error(result.permission || 'The Mac worker did not return a task ID.');
     if (result.task.state === 'pending') throw new Error('The embedded Mac worker is unavailable in this build.');
     setMacProposal(current => current?.text === proposal.text ? null : current);
     void trackMacTask(proposal, result.task).catch(error => t.setFailure(String(error)));
   } catch (error) {
     setMacProposal(proposal);
     const message = error instanceof Error ? error.message : String(error);
     t.setFailure(message);
     await saveMacReceipt(proposal, attemptId, 'failed', message).catch(() => {});
   } finally {
     setOpeningWorkspace(false);
   }
 }
 async function openWorkspace(){
   setOpeningWorkspace(true);
   try {
     const {permission}=await invoke<{permission?:string}>('open_workspace',{task:null,quiet:false});
     if(permission)t.setFailure(permission);
   } catch(error) {
     t.setFailure(String(error));
   }
   finally { setOpeningWorkspace(false); }
 }
 useEffect(()=>telemetry.subscribe(b=>{
   const amp=t.reduced?0:b.state==='speaking'?b.amplitude_out:b.amplitude_in;
   document.querySelectorAll<SVGLineElement>('[data-tony-audio="radial"]').forEach((line,i)=>{
     const a=i/60*Math.PI*2,r=121+amp*58;
     line.setAttribute('x2',String(Math.cos(a)*r));line.setAttribute('y2',String(Math.sin(a)*r));
   });
   document.querySelector<SVGPathElement>('[data-tony-audio="wave"]')?.setAttribute('d',t.reduced?'M0 14 L320 14':(b.waveform||[]).map((x,i)=>(i?'L':'M')+(i*8)+' '+(14-x*13).toFixed(2)).join(' ')||'M0 14 L320 14');
   document.querySelectorAll<HTMLElement>('[data-mic-meter]').forEach(el=>el.style.height=(4+b.amplitude_in*40)+'px');
   const status=document.querySelector<HTMLElement>('[data-mic-status]');
   if(status&&b.microphone){const m=b.microphone;status.textContent=m.capturing?(m.warning||('Listening on '+m.device_name+' · '+Math.round(m.level*100)+'%')):'Microphone test stopped.';status.dataset.warning=m.warning?'true':'false';}
 }),[t.reduced]);
 return <div className={t.reduced?'reduced-motion':''}>
   <ApprovedView v={t.v}/>
   {isTauri()&&!t.stby&&!t.ui.onb&&<button className="tony-workspace-launch" onClick={()=>void openWorkspace()} disabled={openingWorkspace}>{openingWorkspace?'STARTING WORKSPACE…':'WORKSPACE'}</button>}
   {isTauri()&&!t.stby&&!t.ui.onb&&<button className="tony-workspace-launch tony-openbot-setup" onClick={()=>setWorkspaceSetup(true)} disabled={openingWorkspace}>OPENBOT SETUP</button>}
   {confirmation&&<section className="mac-proposal mac-confirmation" role="dialog" aria-label="Sensitive Mac action">
     <strong>Approve sensitive Mac action?</strong>
     <p>{confirmation.summary}</p>
     <button onClick={()=>void replyToMac(false)} disabled={replying}>DENY</button>
     <button onClick={()=>void replyToMac(true)} disabled={replying}>APPROVE ONCE</button>
   </section>}
   {macProposal&&!workspaceSetup&&<div className="mac-proposal" role="status">
     <div>Mac task could not start</div><p>{macProposal.text}</p>
     <button onClick={()=>setMacProposal(null)} disabled={openingWorkspace}>DISMISS</button>
     <button onClick={()=>void runMacProposal(macProposal)} disabled={openingWorkspace}>{openingWorkspace?'OPENING…':'RETRY MAC TASK'}</button>
   </div>}
   {workspaceSetup&&<Form
     help="The OpenBot runtime requires an Intelligence project key for bots, browser tasks, web research, and routines. You can use Mac control without configuring OpenBot."
     form={{title:'OPTIONAL OPENBOT SETUP',fields:[{key:'key',label:'CopilotKit Intelligence project key',value:'',secret:true}]}}
     onClose={()=>setWorkspaceSetup(false)}
     onSave={values=>void invoke('workspace_set_intelligence',{key:values.key}).then(()=>{
       setWorkspaceSetup(false);t.setFailure("OpenBot key saved. Restart TONY to connect Bots, routines, and browser tasks.");
     }).catch(error=>t.setFailure(String(error)))}
   />}
   {t.updateAvailable&&<button className="update-available" onClick={t.showUpdates}>TONY {t.updateVersion} AVAILABLE · VIEW UPDATE</button>}
   {t.data&&t.stby&&!t.ui.onb&&<div className="standby-access"><button onClick={()=>t.patch({active:true,view:'memory'})}>LOCAL MEMORY</button><button onClick={()=>t.patch({active:true,view:'settings'})}>SETTINGS</button><span>{t.data?.settings.microphone_allowed?'Microphone permission enabled':'MICROPHONE OFF'}</span></div>}
   {!t.stby&&t.data&&<span className="mic-indicator" aria-live="polite">{String(t.data.diagnostics.Microphone)}</span>}
   {t.ui.view==='devices'&&!t.stby&&!t.ui.onb&&<div className="device-actions"><button onClick={()=>t.openForm('device')}>+ REGISTER DEVICE</button>{t.ui.dsel&&<><button onClick={()=>t.openForm('edit-device')}>EDIT DEVICE</button><button onClick={()=>t.openForm('warranty')}>+ WARRANTY</button></>}</div>}
   {t.ui.view==='projects'&&t.ui.psel&&!t.stby&&<div className="project-add"><button onClick={()=>t.openForm('edit-project')}>EDIT PROJECT</button><button onClick={()=>t.openForm('entry')}>+ ADD {t.ui.ptab.toUpperCase()}</button></div>}
   {t.failure&&<div className="error-notice" role="alert"><span>{t.failure}</span><button onClick={()=>t.setFailure(null)} aria-label="Dismiss error">×</button></div>}
   {!t.data&&!t.failure&&<div className="loading">STARTING LOCAL BACKEND…</div>}
   {t.form&&<Form key={t.form.title} form={t.form} onClose={()=>t.patch({form:undefined} as never)} onSave={values=>void t.run(()=>t.saveForm(values))}/>}
   {t.data?.terminal_requests?.filter(request=>request.status==='awaiting_approval'||(t.ui.view==='settings'&&t.ui.ssec==='Terminal')).map(request=><TerminalPanel key={request.id} request={request} onDecision={approve=>t.decideTerminal(request.id,approve)} onStop={t.stopTerminal} onClose={()=>t.dismissTerminal(request.id)}/>)}
 </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
