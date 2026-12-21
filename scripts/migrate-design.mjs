// Deterministic build-time conversion. Never executes prototype JavaScript.
import fs from 'node:fs';
import { parseFragment } from 'parse5';
const source=fs.readFileSync('Design_Reference/Tony.dc.html','utf8');
let template=source.split('<x-dc>')[1].split('</x-dc>')[0];
template=template.replace('Conversation 12 Nov said “mornings”; conversation 29 Nov said “afternoons”.','{{conflictSummary}}').replace('KEEP MORNINGS','KEEP EXISTING').replace('KEEP AFTERNOONS','KEEP PROPOSED');
template=template.replaceAll('onClick="{{obNext}}"','onClick="{{obNext}}" disabled="{{obBusy}}"');
template=template.replace('SIMULATE WAKE WORD','ACTIVATE TONY').replace('SIMULATE “HEY, TONY”','TEST “HEY, TONY”').replace('SIMULATED</div>','LIVE TRANSCRIPT</div>').replace('EXAMPLE DATA · FICTIONAL','LOCAL DEVICE RECORD').replace('Prototype only. Nothing you type is stored or sent.','Credentials stay in your OS keychain. Connection tests contact Google.').replace('The Gemini Live connection was refused (simulated). Your conversation and memory are intact. Check the credential and network, then retry.','Voice is unavailable. Check the credential, selected model, audio permissions and network. Local memory remains available.');
template=template.replace('<line x1="{{b.x1}}"','<line data-tony-audio="radial" x1="{{b.x1}}"').replace('<path d="{{wave}}"','<path data-tony-audio="wave" d="{{wave}}"');
// Keep the approved meter, but feed every bar from real PCM telemetry.
template=template.replace('<div style="width:6px;height:{{b.h}}px','<div data-mic-meter="{{b.id}}" style="width:6px;height:{{b.h}}px');
template=template.replace('<button onClick="{{testMic}}"', '<label for="microphone-device" style="display:block;font:11px JetBrains Mono;color:#94AFC5;margin-bottom:12px">MICROPHONE<select aria-label="Microphone" id="microphone-device" value="{{selectedMic}}" onChange="{{setMicDevice}}" style="display:block;width:100%;margin-top:6px;background:#0A121E;border:1px solid #1B344A;color:#E1F2FF;padding:9px"><optgroup data-sc-for="{{micDevices}}" as="device"><option value="{{device.id}}">{{device.name}}</option></optgroup></select></label><button onClick="{{testMic}}"');
template=template.replace(/(<sc-if value="{{ob3}}"[\s\S]*?)(<\/div><\/sc-if>)/, '$1<div role="status" aria-live="polite" data-mic-status style="font:11px JetBrains Mono;color:#94AFC5;margin-top:10px">Choose your physical microphone, then start the test.</div>$2');
template=template.replace('<sc-if value="{{ob5}}" hint-placeholder-val="{{false}}"><div style="display:flex;gap:12px;align-items:center">','<sc-if value="{{ob5}}" hint-placeholder-val="{{false}}"><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">').replace('<span style="font:11px JetBrains Mono;color:#35D6A0">{{wakeMsg}}</span>','<span style="flex:0 0 100%;font:11px JetBrains Mono;color:{{wakeCol}}">{{wakeMsg}}</span>');
// HTML parsers leave SVG foreign-content mode at unknown sc-for nodes. Use
// a neutral SVG g element during parsing, then compile it as a React map.
template=template.replace(/<sc-for list="{{bars}}"([^>]*)>/g,'<g data-sc-for="{{bars}}"$1>').replace(/(<line[^>]*><\/line>)<\/sc-for>/g,'$1</g>');
template=template.replace('>TEST “HEY, TONY”</button>','>{{wakeTestLabel}}</button>');
template=template.replace('<span style="flex:0 0 100%;font:11px JetBrains Mono;color:{{wakeCol}}">{{wakeMsg}}</span>','<label style="flex:0 0 100%;font:12px Inter;color:#94AFC5"><input type="checkbox" checked="{{wakeEnabled}}" onChange="{{setWakeEnabled}}"/> Listen for Hey Tony in standby</label><span role="status" style="flex:0 0 100%;font:11px JetBrains Mono;color:{{wakeCol}}">{{wakeMsg}}</span>');
// User-requested alignment correction: core, label, waveform and dock share a center.
template=template.replace('<div style="position:absolute;left:50%;top:{{coreTop}};', '<div data-core-orb style="position:absolute;left:{{coreLeft}};top:{{coreTop}};');
template=template.replace('transition:top 1s cubic-bezier(.2,.8,.2,1),transform 1s', 'transition:left .5s,top 1s cubic-bezier(.2,.8,.2,1),transform 1s');
template=template.replace('<div style="position:absolute;left:64px;right:{{coreRight}};top:', '<div data-core-status style="position:absolute;left:0;right:{{coreRight}};top:');
template=template.replace('left:64px;right:{{coreRight}};bottom:26px', 'left:0;right:{{coreRight}};bottom:26px');
template=template.replace('<svg width="320" height="28"', '<svg data-core-wave width="320" height="28"');
// Keep the approved typography; add the new vector mark to existing wordmarks.
template=template.replace('<div style="font:600 14px Orbitron;letter-spacing:.4em;color:#E1F2FF">TONY</div>', '<div style="display:flex;align-items:center;gap:10px;font:600 14px Orbitron;letter-spacing:.4em;color:#E1F2FF"><img src="{{logoSrc}}" alt="Tony logo" width="30" height="30"/>TONY</div>');
const doc=parseFragment(template);
const root=doc.childNodes.find(n=>n.tagName==='div');
let hoverCSS='',counter=0;
const camel=s=>s.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
const attrMap={'class':'className','for':'htmlFor','tabindex':'tabIndex','viewbox':'viewBox','readonly':'readOnly','maxlength':'maxLength'};
const expr=(s,scope)=>{s=s.trim();return ['true','false','null','undefined'].includes(s)||scope.includes(s.split('.')[0])?s:'v.'+s;};
const binding=(s,scope)=>{
  const exact=s.match(/^\{\{([^}]+)\}\}$/);
  if(exact)return expr(exact[1],scope);
  return '`'+s.replace(/`/g,'\\`').replace(/\$\{/g,'\\${').replace(/\{\{([^}]+)\}\}/g,(_,x)=>'${'+expr(x,scope)+'}')+'`';
};
function render(n,scope=[]){
  if(n.nodeName==='#comment')return '';
  if(n.nodeName==='#text'){
    if(!n.value.trim())return '';
    return '{'+binding(n.value,scope)+'}';
  }
  const a=Object.fromEntries((n.attrs||[]).map(x=>[x.name,x.value]));
  const kids=()=> (n.childNodes||[]).map(c=>render(c,scope)).join('');
  if(n.tagName==='helmet')return '';
  if(n.tagName==='sc-if')return '{'+binding(a.value,scope)+' ? <>'+kids()+'</> : null}';
  if(n.tagName==='sc-for'||a['data-sc-for']){
    if(a['data-sc-for'])a.list=a['data-sc-for'];
    const item=a.as||'item';
    return '{('+binding(a.list,scope)+' ?? []).map(('+item+': Binding, index: number) => <Fragment key={'+item+'.id ?? index}>'+n.childNodes.map(c=>render(c,[...scope,item])).join('')+'</Fragment>)}';
  }
  let tag=n.tagName;
  const svgMap={radialgradient:'radialGradient',lineargradient:'linearGradient',clippath:'clipPath'};
  tag=svgMap[tag]||tag;
  let attrs='';
  for(const [key,val] of Object.entries(a)){
    if(key.startsWith('hint-'))continue;
    if(key==='style-hover'){
      const cl='tony-hover-'+counter++;hoverCSS+='.'+cl+':hover{'+val+'}\n';attrs+=' className="'+cl+'"';continue;
    }
    let name=attrMap[key]||key;
    if(key.startsWith('on'))name='on'+key.slice(2,3).toUpperCase()+key.slice(3).replace('keydown','KeyDown');
    if(key==='onkeydown')name='onKeyDown';
    if(key==='onchange')name='onChange';
    if(key==='onclick')name='onClick';
    if(key.includes('-')&&!key.startsWith('aria-')&&!key.startsWith('data-'))name=camel(key);
    if(['rows','cols','tabindex','maxlength'].includes(key)&&/^\d+$/.test(val)){attrs+=' '+name+'={'+val+'}';continue;}
    if(key==='style')attrs+=' style={css('+binding(val,scope)+')}';
    else attrs+=' '+name+'={'+binding(val,scope)+'}';
  }
  if(['input','br','hr','img','meta','link'].includes(tag))return '<'+tag+attrs+'/>';
  return '<'+tag+attrs+'>'+kids()+'</'+tag+'>';
}
let groups=[],current={name:'Background',nodes:[]};
const rootIndex=doc.childNodes.indexOf(root);
for(const n of [...root.childNodes,...doc.childNodes.slice(rootIndex+1)]){
  if(n.nodeName==='#comment'){
    groups.push(current);current={name:n.data.trim().toLowerCase().replace(/(^|\s)(\w)/g,(_,s,c)=>c.toUpperCase()).replace(/[^\w]/g,''),nodes:[]};
  }else current.nodes.push(n);
}
groups.push(current);groups=groups.filter(g=>g.nodes.some(n=>n.tagName));
// Split view panes into independent named React components.
let final=[];
for(const g of groups){
  if(g.name==='ViewPanes'){
    for(const n of g.nodes.filter(n=>n.tagName)){
      const val=n.attrs.find(a=>a.name==='value')?.value||'';
      const name=(val.match(/vw\.(\w+)/)||[])[1]||'pane';final.push({name:name[0].toUpperCase()+name.slice(1)+'Screen',nodes:[n]});
    }
  }else if(g.name!=='PrototypePanel')final.push(g);
}
const out='apps/desktop/src/screens';fs.mkdirSync(out,{recursive:true});
for(const g of final){
  fs.writeFileSync(out+'/'+g.name+'.tsx',`// Generated from the approved reference by scripts/migrate-design.mjs.\nimport { Fragment } from 'react';\nimport { css, type Bindings, type Binding } from '../styles/bindings';\nexport function ${g.name}({v}:{v:Bindings}) { return <>${g.nodes.map(n=>render(n)).join('')}</>; }\n`);
}
let imports=final.map(g=>`import { ${g.name} } from './screens/${g.name}';`).join('\n');
fs.writeFileSync('apps/desktop/src/ApprovedView.tsx',imports+`\nimport { css, type Bindings } from './styles/bindings';\nexport function ApprovedView({v}:{v:Bindings}){return <div id="tony-root" style={css(${JSON.stringify(root.attrs.find(a=>a.name==='style').value)})}>${final.map(g=>'<'+g.name+' v={v}/>').join('')}</div>;}\n`);
fs.writeFileSync('apps/desktop/src/styles/reference.css',source.match(/<style>([\s\S]*?)<\/style>/)[1]+'\n'+hoverCSS);
console.log('Migrated '+final.length+' view components; reference files unchanged.');
