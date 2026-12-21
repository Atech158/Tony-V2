import {test,expect} from '@playwright/test';
// Controlled capture telemetry verifies UI wiring without recording microphone
// audio or opening Gemini. Storage/setup calls still use the real local backend.
test('microphone device selection and telemetry meter; built-in wake test controls',async({page})=>{
 let capturing=false;let wakeTesting=false;
 const micStatus=()=>({capturing,device_name:'MacBook Pro Microphone',device_id:1,callbacks:capturing?4:0,level:capturing?.65:0,silent_for_seconds:0,virtual_input:false,warning:null,error:null});
 await page.route('**/rpc',async route=>{
  const body=route.request().postDataJSON();
  if(body.action==='audio.devices')return route.fulfill({json:{ok:true,data:[{id:0,name:'BlackHole 2ch',input:2,output:2,default_input:true,virtual_input:true},{id:1,name:'MacBook Pro Microphone',input:1,output:0,default_input:false,virtual_input:false}]}});
  if(body.action==='audio.mic_test'){capturing=!capturing;return route.fulfill({json:{ok:true,data:micStatus()}});}
  if(body.action==='wake.test'){wakeTesting=true;return route.fulfill({json:{ok:true,data:{status:'Listening locally for Hey Tony',testing:true}}});}
  if(body.action==='wake.stop'){wakeTesting=false;return route.fulfill({json:{ok:true,data:{status:'Stopped'}}});}
  if(body.action==='events'){
    const response=await route.fetch();const result=await response.json();result.data.microphone=micStatus();result.data.amplitude_in=capturing?.65:0;result.data.wake_testing=wakeTesting;result.data.wake_status=wakeTesting?'Listening locally for Hey Tony':'Stopped';
    return route.fulfill({json:result});
  }
  return route.continue();
 });
 await page.goto('/');await page.getByText('WELCOME TO TONY',{exact:true}).waitFor();
 await page.getByRole('button',{name:'CONTINUE',exact:true}).click();
 await page.getByPlaceholder('Preferred name').fill('Audio test user');
 await page.getByRole('button',{name:'CONTINUE',exact:true}).click();
 await expect(page.getByText('STEP 3 OF 8',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'SKIP',exact:true}).click();
 const select=page.getByLabel('Microphone',{exact:true});await expect(select).toBeVisible();
 await expect(select.locator('option').first()).toContainText('BlackHole');
 await select.selectOption('1');
 await expect.poll(async()=>{const r=await(await page.request.post('/rpc',{data:{action:'snapshot'}})).json();return r.data.settings.microphone;}).toBe(1);
 await page.getByRole('button',{name:'START MICROPHONE TEST',exact:true}).click();
 await expect(page.getByRole('button',{name:'STOP TEST',exact:true})).toBeVisible();
 await expect(page.locator('[data-mic-meter]')).toHaveCount(16);
 await expect.poll(()=>page.locator('[data-mic-meter]').first().evaluate(e=>e.style.height)).toBe('30px');
 await expect(page.locator('[data-mic-status]')).toContainText('MacBook Pro Microphone');
 await page.screenshot({path:'docs/screenshots/microphone-setup-fixed-controlled-telemetry.png'});
 await page.getByRole('button',{name:'STOP TEST',exact:true}).click();
 await expect.poll(()=>page.locator('[data-mic-meter]').first().evaluate(e=>e.style.height)).toBe('4px');
 await page.getByRole('button',{name:'CONTINUE',exact:true}).click();await expect(page.getByText('STEP 5 OF 8',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'SKIP',exact:true}).click();
 await page.getByRole('button',{name:'TEST “HEY, TONY”',exact:true}).click();
 await expect(page.getByText('Listening locally for Hey Tony',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'STOP WAKE TEST',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'STOP WAKE TEST',exact:true}).click();
 await expect(page.getByRole('button',{name:'TEST “HEY, TONY”',exact:true})).toBeVisible();
 await expect(page.getByText(/Errno 2/)).toHaveCount(0);
 await expect(page.getByText(/Offline Hey Tony detection is included/)).toBeVisible();
 await expect(page.getByRole('checkbox',{name:'Listen for Hey Tony in standby'})).not.toBeChecked();
 await page.screenshot({path:'docs/screenshots/wake-setup-builtin.png'});
});
