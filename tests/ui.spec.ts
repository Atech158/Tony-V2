import {test,expect} from '@playwright/test';
test.describe.serial('real local backend workflows',()=>{
 test('onboarding, offline memory CRUD, search and destructive confirmation',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const initial=await (await page.request.post('/rpc',{data:{action:'snapshot'}})).json();
  await page.goto('/');
  if(!initial.data.settings.initialized){
   await expect(page.getByText('WELCOME TO TONY',{exact:true})).toBeVisible();
   await page.getByRole('button',{name:'CONTINUE',exact:true}).click();
   await page.getByPlaceholder('Preferred name').fill('Test user');
   for(let i=0;i<6;i++){await page.getByRole('button',{name:'CONTINUE',exact:true}).click();await expect(page.getByText('STEP '+(i+3)+' OF 8',{exact:true})).toBeVisible();}
   await page.getByRole('button',{name:'INITIALIZE',exact:true}).click();
  }
  await page.getByRole('button',{name:'Memory',exact:true}).click();
  await page.getByRole('button',{name:'+ NEW MEMORY',exact:true}).click();
  await page.getByPlaceholder('Title',{exact:true}).fill('End-to-end preference');
  await page.getByPlaceholder('What should Tony remember?').fill('Exact durable value 7301');
  await page.getByRole('button',{name:'SAVE',exact:true}).click();
  await page.getByRole('button',{name:/End-to-end preference/}).click();
  await expect(page.getByText('Exact durable value 7301',{exact:true}).first()).toBeVisible();
  await page.getByRole('button',{name:'EDIT',exact:true}).click();
  await page.locator('textarea').fill('Updated durable value 7302');
  await page.getByRole('button',{name:'SAVE NEW VERSION',exact:true}).click();
  await expect(page.getByText('Updated durable value 7302',{exact:true}).first()).toBeVisible();
  await page.reload();
  await page.getByRole('button',{name:'Memory',exact:true}).click();
  await page.getByPlaceholder('Search all memory').fill('7302');
  await page.getByRole('button',{name:/End-to-end preference/}).click();
  await page.getByRole('button',{name:'DELETE',exact:true}).click();
  await page.getByRole('button',{name:'CANCEL',exact:true}).click();
  await expect(page.getByText('Updated durable value 7302',{exact:true}).first()).toBeVisible();
  await page.getByRole('button',{name:'DELETE',exact:true}).click();
  await page.getByRole('button',{name:'DELETE',exact:true}).last().click();
  await expect(page.getByText('No memories match',{exact:true})).toBeVisible();
  expect(errors).toEqual([]);
 });
 test('project and device creation, settings persistence, diagnostics and all navigation',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'Memory',exact:true}).click();
  await page.getByRole('button',{name:'Projects',exact:true}).click();
  await page.getByRole('button',{name:'+ NEW PROJECT',exact:true}).click();
  await page.getByLabel('Project name',{exact:true}).fill('E2E Project');await page.getByLabel('Description',{exact:true}).fill('Persisted project');await page.getByRole('button',{name:'SAVE',exact:true}).click();
  await page.getByRole('button',{name:/E2E Project/}).click();
  await page.getByRole('button',{name:'Requirements',exact:true}).click();await page.getByRole('button',{name:'+ ADD REQUIREMENTS',exact:true}).click();
  await page.getByLabel('Title',{exact:true}).fill('Must persist');await page.getByLabel('Content',{exact:true}).fill('After restart');await page.getByRole('button',{name:'SAVE',exact:true}).click();
  await expect(page.getByText('Must persist',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Devices & assets',exact:true}).click();await page.getByRole('button',{name:'+ REGISTER DEVICE',exact:true}).click();
  await page.getByLabel('name',{exact:true}).fill('E2E Refrigerator');await page.getByLabel('model number',{exact:true}).fill('EXACT/000-A');await page.getByRole('button',{name:'SAVE',exact:true}).click();
  await page.getByRole('button',{name:/E2E Refrigerator/}).click();await expect(page.getByText('EXACT/000-A',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'+ WARRANTY',exact:true}).click();await page.getByLabel('coverage',{exact:true}).fill('Compressor');await page.getByLabel('start date',{exact:true}).fill('2026-12-05');await page.getByLabel('duration months',{exact:true}).fill('120');await page.getByRole('button',{name:'SAVE',exact:true}).click();
  await expect(page.getByText('2026-12-05 to 2036-12-05',{exact:true})).toBeVisible();
  for(const name of ['Text mode','Central context','History','Diagnostics','Settings','Core']){await page.getByRole('button',{name,exact:true}).click();}
  await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('button',{name:'Appearance',exact:true}).click();
  await page.getByText('Reduced motion',{exact:true}).locator('..').locator('..').getByRole('button').click();
  await expect.poll(async()=>{const result=await (await page.request.post('/rpc',{data:{action:'snapshot'}})).json();return result.data.settings.reduced_motion;}).toBe(true);
  await page.reload();await page.getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:'Appearance',exact:true}).click();
  const persisted=await (await page.request.post('/rpc',{data:{action:'snapshot'}})).json();expect(persisted.data.settings.reduced_motion).toBe(true);
  await page.screenshot({path:'docs/screenshots/implemented-settings-1440x900.png'});
 });
});
