import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
export default defineConfig({root:path.resolve(import.meta.dirname),plugins:[react()],server:{host:'127.0.0.1',port:1420,strictPort:true,proxy:process.env.TONY_BACKEND_PORT?{'/rpc':{target:'http://127.0.0.1:'+process.env.TONY_BACKEND_PORT,headers:{Authorization:'Bearer '+process.env.TONY_IPC_TOKEN}}}:undefined},build:{outDir:'dist',emptyOutDir:true},clearScreen:false});
