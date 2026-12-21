// Stage a signed update manifest locally. This never uploads or publishes.
import fs from 'node:fs';import path from 'node:path';
const version=JSON.parse(fs.readFileSync('package.json','utf8')).version;
const repo=process.env.GITHUB_REPOSITORY||'Atech158/Tony-V2';
if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw new Error('Invalid GitHub repository');
const bundle='apps/desktop/src-tauri/target/release/bundle/macos';
const archive=fs.readdirSync(bundle).find(name=>name.endsWith('.app.tar.gz'));
if(!archive)throw new Error('Build the signed updater archive first');
const source=path.join(bundle,archive),signature=fs.readFileSync(source+'.sig','utf8').trim();
if(!signature)throw new Error('Updater signature missing');
fs.mkdirSync('dist',{recursive:true});
const name=`TONY_${version}_aarch64.app.tar.gz`;
fs.copyFileSync(source,'dist/'+name);fs.copyFileSync(source+'.sig','dist/'+name+'.sig');
const notesPath=`docs/RELEASE_NOTES_${version}.md`;
const manifest={version,notes:fs.existsSync(notesPath)?fs.readFileSync(notesPath,'utf8'):`Tony ${version}`,pub_date:new Date().toISOString(),platforms:{'darwin-aarch64':{signature,url:`https://github.com/${repo}/releases/download/v${version}/${name}`}}};
fs.writeFileSync('dist/latest.json',JSON.stringify(manifest,null,2)+'\n');
console.log(`Signed update staged for ${repo}: ${name} and latest.json. Nothing published.`);
