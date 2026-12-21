import {useEffect,useRef,useState} from 'react';
import type {TerminalRequest} from '../types/domain';

export function TerminalPanel({request,onDecision,onStop,onClose}:{request:TerminalRequest;onDecision:(approve:boolean)=>Promise<void>;onStop:()=>Promise<void>;onClose:()=>Promise<void>}){
 const [busy,setBusy]=useState(false),[hidden,setHidden]=useState(false);
 const deny=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null);
 const pending=request.status==='awaiting_approval',running=request.status==='running';
 useEffect(()=>{if(pending)deny.current?.focus();},[pending]);
 const decide=async(approve:boolean)=>{if(busy)return;setBusy(true);try{await onDecision(approve);}finally{setBusy(false);}};
 if(hidden&&!pending&&!running)return null;
 const content=<section ref={panel} className="terminal-panel" role={pending?'dialog':'region'} aria-modal={pending?true:undefined} aria-label={pending?'Approve terminal command':'Terminal result'} onKeyDown={e=>{
   if(pending&&e.key==='Escape'){e.preventDefault();void decide(false);}
   if(pending&&e.key==='Tab'){
     const buttons=panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
     if(!buttons?.length){e.preventDefault();return;}
     const first=buttons[0],last=buttons[buttons.length-1];
     if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
     else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
   }
 }}>
   <h2>{pending?'APPROVE TERMINAL COMMAND':running?'TERMINAL RUNNING':'TERMINAL · '+request.status.toUpperCase()}</h2>
   <p>{request.reason}</p>
   <dl><dt>Executable and arguments</dt><dd><pre>{JSON.stringify(request.argv,null,2)}</pre></dd><dt>Working directory</dt><dd>{request.directory}</dd><dt>Sandbox permissions</dt><dd>{request.mode==='write'?'Can change or delete files in the selected folder':'Read-only · filesystem changes blocked'} · {request.network?'Network allowed':'Network blocked'}</dd><dt>Sandbox folder</dt><dd>{request.workspace}</dd></dl>
   {pending?<><p>Review every argument and permission. Approval applies once; execution stops after 30 seconds. Folder boundaries and protected credential files stay enforced. Output returns to Tony and to Gemini during an active conversation.</p><footer><button ref={deny} disabled={busy} onClick={()=>void decide(false)}>DENY</button><button className="primary" disabled={busy} onClick={()=>void decide(true)}>APPROVE AND RUN</button></footer></>:<>
     {request.output&&<pre aria-label="Terminal output">{request.output}</pre>}
     {request.exit_code!==null&&<p>Exit code: {request.exit_code}</p>}
     <footer>{running?<button disabled={busy} onClick={async()=>{setBusy(true);try{await onStop();}finally{setBusy(false);}}}>STOP COMMAND</button>:<button onClick={()=>{setHidden(true);void onClose();}}>CLOSE</button>}</footer>
   </>}
 </section>;
 return pending?<div className="modal-shade terminal-approval">{content}</div>:content;
}
