import fs from 'node:fs';import {spawnSync} from 'node:child_process';
const source='apps/desktop/src-tauri/target/release/bundle/macos/TONY.app';
const version=JSON.parse(fs.readFileSync('package.json','utf8')).version;
const stage='dist/tony-dmg-stage';const output=`dist/TONY_${version}_aarch64.dmg`;
function run(exe,args){const r=spawnSync(exe,args,{stdio:'inherit'});if(r.status!==0)process.exit(r.status??1);}
run('codesign',['--verify','--deep','--strict',source]);
fs.mkdirSync(stage,{recursive:true});
// Stage only the current generated bundle; do not retain files from older builds.
fs.rmSync(stage+'/TONY.app',{recursive:true,force:true});
run('ditto',[source,stage+'/TONY.app']);
if(!fs.existsSync(stage+'/Applications'))fs.symlinkSync('/Applications',stage+'/Applications');
// No Finder/AppleScript customization or mounted staging volume is needed.
run('hdiutil',['create','-volname','TONY','-srcfolder',stage,'-ov','-format','UDZO',output]);
run('hdiutil',['verify',output]);
