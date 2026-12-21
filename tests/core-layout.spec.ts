import {test,expect} from '@playwright/test';

test('core, status and waveform share a center with transcript closed/open; transport recovery clears its notice',async({page})=>{
 await page.request.post('/rpc',{data:{action:'settings',params:{initialized:true,start_standby:false,transcript:false,microphone_allowed:false,wakeword_enabled:false}}});
 let failEvents=false;let failInitialSnapshot=true;
 await page.route('**/rpc',async route=>{
  const body=route.request().postDataJSON();
  if(body.action==='snapshot'&&failInitialSnapshot){failInitialSnapshot=false;return route.fulfill({status:503,json:{ok:false,error:'Temporary initial snapshot outage'}});}
  if(body.action==='events'&&failEvents)return route.fulfill({status:503,json:{ok:false,error:'Temporary test outage'}});
  return route.continue();
 });
 await page.goto('/');
 const orb=page.locator('[data-core-orb]'),status=page.locator('[data-core-status]'),wave=page.locator('[data-core-wave]');
 await expect(page.getByAltText('Tony logo')).toBeVisible();
 const centers=async()=>{
  const boxes=await Promise.all([orb,status,wave].map(x=>x.boundingBox()));
  if(boxes.some(x=>!x))return 999;
  const xs=boxes.map(b=>b!.x+b!.width/2);
  return Math.max(...xs)-Math.min(...xs);
 };
 for(const width of [1440,1100]){
  await page.setViewportSize({width,height:900});
  await expect.poll(centers).toBeLessThan(1);
  await page.getByRole('button',{name:'TRANSCRIPT',exact:true}).click();
  await expect.poll(centers).toBeLessThan(1);
  await page.getByRole('button',{name:'TRANSCRIPT',exact:true}).click();
  await expect.poll(centers).toBeLessThan(1);
 }
 await page.setViewportSize({width:1440,height:900});
 await page.screenshot({path:'docs/screenshots/core-centered-logo-1440x900.png'});
 failEvents=true;
 await expect(page.getByRole('alert')).toContainText('Reconnecting');
 failEvents=false;
 await expect(page.getByRole('alert')).toHaveCount(0);
});
