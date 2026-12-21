import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import readline from 'node:readline';
const token=randomBytes(32).toString('hex');
const child=spawn('.venv/bin/python',['-m','tony.server'],{stdio:['pipe','pipe','inherit'],env:{...process.env,PYTHONUNBUFFERED:'1'}});
child.stdin.write(JSON.stringify({token})+'\n');
let vite;
const lines=readline.createInterface({input:child.stdout});
lines.once('line',line=>{
 const {port}=JSON.parse(line);vite=spawn('node',['node_modules/vite/bin/vite.js','--config','apps/desktop/vite.config.ts','--configLoader','runner'],{stdio:'inherit',env:{...process.env,TONY_BACKEND_PORT:String(port),TONY_IPC_TOKEN:token}});
 vite.on('exit',()=>{child.stdin.end();child.kill('SIGTERM');});
});
function stop(){vite?.kill('SIGTERM');child.stdin.end();child.kill('SIGTERM');}
process.on('SIGINT',stop);process.on('SIGTERM',stop);child.on('exit',code=>{vite?.kill('SIGTERM');process.exitCode=code??1;});
