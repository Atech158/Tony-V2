import {defineConfig} from '@playwright/test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const slow=process.env.TONY_SLOW_TESTS==='1';
const database=mkdtempSync(join(tmpdir(),'tony-e2e-'));
export default defineConfig({testDir:'tests',timeout:slow?180000:30000,expect:{timeout:slow?30000:5000},workers:1,use:{channel:'chromium',baseURL:'http://127.0.0.1:1420',viewport:{width:1440,height:900},reducedMotion:'reduce'},reporter:'list',webServer:{command:'node scripts/dev.mjs',url:'http://127.0.0.1:1420',reuseExistingServer:false,timeout:slow?120000:30000,env:{TONY_DATA_DIR:database}}});
