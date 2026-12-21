// Explicit publishing entry point used by the manually triggered release workflow.
import fs from 'node:fs';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
if(!process.argv.includes('--publish'))throw new Error('Publishing requires --publish');
const repo=process.env.GITHUB_REPOSITORY||'Atech158/Tony-V2';
if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw new Error('Invalid GitHub repository');
const version=JSON.parse(fs.readFileSync('package.json','utf8')).version,tag='v'+version;
const archive=`TONY_${version}_aarch64.app.tar.gz`,dmg=`TONY_${version}_aarch64.dmg`;
for(const name of [archive,archive+'.sig',dmg,'latest.json'])if(!fs.existsSync('dist/'+name))throw new Error('Missing release file: '+name);
function gh(args){const result=spawnSync('gh',args,{encoding:'utf8'});if(result.status!==0)throw new Error('GitHub release command failed: '+result.stderr);return result.stdout;}
const metadata=JSON.parse(gh(['api',`repos/${repo}`]));
const existing=spawnSync('gh',['release','view',tag,'--repo',repo,'--json','isDraft'],{encoding:'utf8'});
if(existing.status===0){if(!JSON.parse(existing.stdout).isDraft)throw new Error('Refusing to overwrite an already published release');}
else gh(['release','create',tag,'--repo',repo,'--draft','--title',`Tony ${version}`,'--notes-file',`docs/RELEASE_NOTES_${version}.md`]);
// Draft releases may not resolve through the tags endpoint until publication.
function readRelease(){
 const releases=JSON.parse(gh(['api',`repos/${repo}/releases`,'--paginate','--slurp'])).flat();
 const release=releases.find(release=>release.tag_name===tag);
 if(!release||!release.draft)throw new Error('Expected an unpublished draft release');
 return release;
}
const staged=readRelease();
for(const name of [archive,archive+'.sig',dmg]){
 const bytes=fs.readFileSync('dist/'+name),digest='sha256:'+createHash('sha256').update(bytes).digest('hex');
 const existing=staged.assets.find(asset=>asset.name===name);
 if(existing?.digest===digest&&existing.size===bytes.length)continue;
 gh(['release','upload',tag,'--repo',repo,'--clobber','dist/'+name]);
}
if(metadata.private){
 const release=readRelease();
 const asset=release.assets.find(asset=>asset.name===archive);
 if(!asset)throw new Error('Uploaded private release archive was not found');
 const manifest=JSON.parse(fs.readFileSync('dist/latest.json','utf8'));
 manifest.platforms['darwin-aarch64'].url=asset.url;
 fs.writeFileSync('dist/latest.json',JSON.stringify(manifest,null,2)+'\n');
}
gh(['release','upload',tag,'--repo',repo,'--clobber','dist/latest.json']);
gh(['release','edit',tag,'--repo',repo,'--draft=false','--latest']);
console.log(`Published signed release: https://github.com/${repo}/releases/tag/${tag}`);
