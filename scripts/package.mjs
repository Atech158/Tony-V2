import {spawnSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';
const preflight=spawnSync(process.execPath,['scripts/check-desktop-python.mjs'],{stdio:'inherit'});
if(preflight.status!==0)process.exit(preflight.status??1);
// Release keys enter only the child build environment. Never print them or put
// them in argv/config files; CI can supply its encrypted repository secret.
if(!process.env.TAURI_SIGNING_PRIVATE_KEY){
 const key=spawnSync('.venv/bin/python',['scripts/update-signing-key.py','--read-private'],{encoding:'utf8'});
 if(key.status!==0||!key.stdout.trim())throw new Error('Update signing key unavailable. Run scripts/update-signing-key.py first.');
 process.env.TAURI_SIGNING_PRIVATE_KEY=key.stdout.trim();
 process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD='';
}
function run(exe,args,cwd){const r=spawnSync(exe,args,{cwd,stdio:'inherit',env:{...process.env,PYINSTALLER_CONFIG_DIR:'/private/tmp/tony-pyinstaller-cache'}});if(r.status!==0)process.exit(r.status??1);}
fs.mkdirSync('apps/desktop/src-tauri/binaries',{recursive:true});
const signingIdentity=process.env.APPLE_SIGNING_IDENTITY||'-';
const workspace='apps/desktop/src-tauri/binaries/tony-workspace';
fs.rmSync(workspace,{recursive:true,force:true});
fs.mkdirSync(path.join(workspace,'scripts'),{recursive:true});
for(const directory of ['src','public'])fs.cpSync(directory,path.join(workspace,directory),{recursive:true});
for(const file of ['launch.js','openbot.jarvis.yml','openbot-bridge.cjs'])fs.copyFileSync(path.join('scripts',file),path.join(workspace,'scripts',file));
fs.copyFileSync('package.json',path.join(workspace,'package.json'));
fs.copyFileSync(process.execPath,path.join(workspace,'node'));
fs.chmodSync(path.join(workspace,'node'),0o755);
run('codesign',['--force','--sign',signingIdentity,path.join(workspace,'node')]);
run('node',['scripts/prepare-skydive.mjs']);

run('.venv/bin/python',['scripts/prepare-wake-model.py']);
run('.venv/bin/python',['scripts/prepare-audio-library.py']);
// Remove only the previous generated single-file artifact before changing layout.
if(fs.existsSync('apps/desktop/src-tauri/binaries/tony-backend')&&fs.statSync('apps/desktop/src-tauri/binaries/tony-backend').isFile())fs.unlinkSync('apps/desktop/src-tauri/binaries/tony-backend');
run('.venv/bin/python',['-m','PyInstaller','--noconfirm','--onedir','--name','tony-backend','--osx-entitlements-file','apps/desktop/src-tauri/Entitlements.plist','--paths','backend','--paths','.jarvis/build/open-skydive/src','--collect-all','openskydive','--collect-all','_sounddevice_data','--collect-all','vosk','--add-data','backend/models:models','--collect-submodules','keyring.backends','--hidden-import','keyring.backends.macOS','--collect-binaries','onnxruntime','--distpath','apps/desktop/src-tauri/binaries','backend/entry.py']);
for(const p of ['apps/desktop/src-tauri/target/release/binaries/tony-backend','apps/desktop/src-tauri/target/release/bundle/macos/TONY.app/Contents/Resources/binaries/tony-backend']){if(fs.existsSync(p)&&fs.statSync(p).isFile())fs.unlinkSync(p);}
run('../../../node_modules/.bin/tauri',['build','--bundles','app','--config',JSON.stringify({bundle:{macOS:{signingIdentity}}})], 'apps/desktop/src-tauri');

// Refuse delivery if nested code or bundle resource sealing is invalid.
run('codesign',['--verify','--deep','--strict','apps/desktop/src-tauri/target/release/bundle/macos/TONY.app']);

// A valid signature alone does not prove that the application has its Dock icon.
const appBundle='apps/desktop/src-tauri/target/release/bundle/macos/TONY.app';
const iconEntry=spawnSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIconFile',appBundle+'/Contents/Info.plist'],{encoding:'utf8'});
if(iconEntry.status!==0)throw new Error('Packaged application has no CFBundleIconFile');
const iconName=iconEntry.stdout.trim();
if(!iconName||iconName.includes('/')||iconName.includes('..'))throw new Error('Invalid application icon resource');
const bundledIcon=appBundle+'/Contents/Resources/'+iconName+(iconName.endsWith('.icns')?'':'.icns');
if(!fs.readFileSync(bundledIcon).equals(fs.readFileSync('apps/desktop/src-tauri/icons/icon.icns')))throw new Error('Packaged application icon does not match the Tony logo');
console.log('Packaged Dock icon reference and resource verified.');
