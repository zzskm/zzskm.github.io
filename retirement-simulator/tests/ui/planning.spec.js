import {test,expect} from '@playwright/test';
import {KR_DEFAULTS} from '../../src/model/defaults.js';
import {normalizeInput} from '../../src/state/migration.js';
import {runScenarioBand} from '../../src/model/scenarios.js';
import {runMonteCarlo} from '../../src/model/monteCarlo.js';
import {buildConclusion,statusText} from '../../src/insights/conclusion.js';
import {livingStandard,livingStandardText} from '../../src/insights/livingStandard.js';
import {ASSUMPTIONS} from '../../src/model/assumptions.js';
const base={id:'base',name:'기본 계획',color:'#3b82f6',input:KR_DEFAULTS};
test.beforeEach(async({page})=>{
 await page.addInitScript(({base,version})=>{
  if(!localStorage.getItem('retirement-sim-v5'))localStorage.setItem('retirement-sim-v5',JSON.stringify({scenarios:[base],activeId:'base'}));
  localStorage.setItem('retirement-sim-assumptions-version',version);
 },{base,version:ASSUMPTIONS.version});
});
async function inputPanel(page){const tab=page.getByRole('tab',{name:'입력',exact:true});if(await tab.isVisible())await tab.click();}
const section=(page,name)=>page.locator('#inputs-panel').getByRole('region',{name,exact:true});
async function openMore(page,name){const more=section(page,name).locator(':scope > details');if(!(await more.evaluate(el=>el.open)))await more.locator(':scope > summary').click();return section(page,name);}
async function openWizard(page){await page.getByRole('button',{name:'🪄 빠른 설정'}).click();return page.getByRole('dialog');}
async function backup(page,name){await page.getByRole('button',{name:'더보기',exact:true}).click();await page.getByRole('group',{name:'더보기 메뉴'}).getByRole('button',{name}).click();}
async function resultsPanel(page){const tab=page.getByRole('tab',{name:'결과',exact:true});if(await tab.isVisible())await tab.click();}
async function openDetails(page){await page.locator('[data-result-details] > summary').click();}
// On a phone the work card is one line, and pressing it opens the table.
async function openWork(page){const fold=page.getByRole('region',{name:'퇴직 후 일하기'}).locator('summary');if(await fold.isVisible())await fold.click();}
async function compareWith(page,name){await page.getByRole('button',{name:'+ 비교',exact:true}).click();await page.getByRole('group',{name:'비교 계획 만들기'}).getByRole('button',{name}).click();}
// The plans are tabs on a wide screen, and a list behind one button on a narrow one.
async function planRows(page){const open=page.getByRole('button',{name:/^계획 고르기/});if(await open.isVisible()&&await open.getAttribute('aria-expanded')==='false')await open.click();return page.locator('.scenario-tab');}
async function pickPlan(page,n){await (await planRows(page)).nth(n).getByRole('button').first().click();}
async function stored(page){return page.evaluate(()=>JSON.parse(localStorage.getItem('retirement-sim-v5')));}
test('old URL preserves settings, query and fragment and boots the built app',async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/retirement_simulator.html?source=legacy#plan');
 await expect(page).toHaveURL(/retirement-simulator\/\?source=legacy#plan/);
 await expect(page.getByRole('heading',{name:'은퇴 현금흐름 시뮬레이터'})).toBeVisible();
 await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);
 expect((await stored(page)).scenarios[0].input.investmentBalance).toBe(KR_DEFAULTS.investmentBalance);
 expect(errors).toEqual([]);
});
test('numeric editing preserves blank draft, Escape cancels, Enter commits and refresh keeps it',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const age=page.getByLabel('퇴직 나이',{exact:true});await age.fill('');await expect(age).toHaveValue('');
 expect((await stored(page)).scenarios[0].input.retireAge).toBe(60);
 await age.fill('62');await age.press('Escape');await expect(age).toHaveValue('60');
 await age.fill('62');await age.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.retireAge).toBe(62);
 await page.reload();await inputPanel(page);
 await expect(page.locator('[data-field-key="retireAge"]')).toHaveValue('62');
});
test('money precision and 억원 units round trip without slider-step rounding',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const money=page.getByLabel('예금·현금',{exact:true});
 await money.fill('1234.56');await money.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.savingsBalance).toBe(1234.56);
 await page.locator('[data-unit-key="savingsBalance"]').selectOption('10000');
 const savings=page.locator('[data-field-key="savingsBalance"]');await savings.fill('.5');await savings.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.savingsBalance).toBe(5000);
});
test('wizard resumes and selectively merges settings without an automatic comparison',async({page})=>{
 await page.goto('/retirement-simulator/');await page.getByRole('button',{name:'🪄 빠른 설정'}).click();
 let dialog=page.getByRole('dialog');await dialog.getByLabel('퇴직 나이',{exact:true}).fill('63');await dialog.getByLabel('퇴직 나이',{exact:true}).press('Enter');
 await dialog.getByRole('button',{name:'다음',exact:true}).click();
 await dialog.getByRole('button',{name:'빠른 설정 닫기'}).click();await page.reload();
 await page.getByRole('button',{name:'🪄 빠른 설정'}).click();dialog=page.getByRole('dialog');await expect(dialog.getByText(/2\/3 · 벌고 쓰는 돈/)).toBeVisible();
 await dialog.getByRole('button',{name:'다음',exact:true}).click();
 await dialog.getByRole('button',{name:'계획에 반영'}).click();await expect(dialog).not.toBeVisible();
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.retireAge).toBe(63);
 expect((await stored(page)).scenarios).toHaveLength(1);
 expect((await stored(page)).scenarios[0].input.investmentReturnRate).toBe(6);
});
test('wizard prevents invalid ages and traps keyboard focus',async({page})=>{
 await page.goto('/retirement-simulator/');await page.getByRole('button',{name:'🪄 빠른 설정'}).click();const dialog=page.getByRole('dialog');
 const age=dialog.getByLabel('퇴직 나이',{exact:true});await age.fill('80');await age.press('Enter');
 await expect(dialog.getByRole('button',{name:'다음',exact:true})).toBeDisabled();
 await dialog.getByRole('button',{name:'빠른 설정 닫기'}).focus();await page.keyboard.press('Shift+Tab');
 expect(await page.evaluate(()=>document.activeElement.closest('[role="dialog"]')!==null)).toBe(true);
 await dialog.getByRole('button',{name:'빠른 설정 닫기'}).focus();
 await page.keyboard.press('Escape');
 await expect(dialog).not.toBeVisible();
});
test('JSON import adds a comparison and keeps existing input intact',async({page})=>{
 await page.goto('/retirement-simulator/');
 const imported={scenarios:[{...base,name:'복원 계획',input:{...KR_DEFAULTS,retireAge:64}}]};
 await page.locator('input[type="file"]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(imported))});
 await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(2);
 const plans=(await stored(page)).scenarios;expect(plans[0].input.retireAge).toBe(60);expect(plans[1].input.retireAge).toBe(64);
 const download=page.waitForEvent('download');await backup(page,'백업 파일 내려받기');expect((await download).suggestedFilename()).toBe('retirement-scenarios.json');
});
test('a suggestion creates a comparison and stays within the mobile viewport',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const panel=page.getByRole('region',{name:'조정해 보기'});await expect(panel.locator('[data-adjustment]')).toHaveCount(3);
 const card=panel.locator('[data-adjustment]').first(),promised=(await card.getByText(/→ \d+%/).textContent()).match(/→ (\d+%)/)[1];
 await card.getByRole('button',{name:/비교 만들기$/}).click();
 await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(2);
 expect((await stored(page)).scenarios[0].input.retireAge).toBe(60);
 await expect(page.locator('[data-success-rate]')).toHaveText(promised);   // the new plan has exactly the rate the card promised
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});
test('the shock comparison creates a plan whose primary result applies the shock',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 await compareWith(page,/시장 충격 비교/);
 await expect.poll(async()=>(await stored(page)).scenarios.map(s=>[s.input.stressTest,!!s.input.projectionStress])).toEqual([['severe',false],['mild',true],['severe',true],['2008',true]]);
 await page.getByRole('list',{name:'계획 비교'}).getByRole('button',{name:/시장 충격 중간/}).click();
 expect((await stored(page)).scenarios[0].input.projectionStress).not.toBe(true);
 const input=normalizeInput({...KR_DEFAULTS,projectionStress:true,stressTest:'severe'}),expected=runScenarioBand(input).mid,mc=runMonteCarlo(input);
 await expect(page.locator('[data-headline]')).toContainText(buildConclusion(input,expected,mc.successRate).headline);
 await expect(page.locator('[data-success-rate]')).toHaveText(`${mc.successRate}%`);
 const included=page.getByText(/모든 결과에 시장 충격 중간.*반영했습니다/);await expect(included).toBeVisible();await page.reload();await expect(included).toBeVisible();
});
test('hidden invalid wizard fields do not block other steps or household choices',async({page})=>{
 await page.goto('/retirement-simulator/');const dialog=await openWizard(page),next=dialog.getByRole('button',{name:'다음',exact:true});
 const spouse=dialog.getByRole('switch',{name:'배우자 있음'});if(await spouse.getAttribute('aria-checked')==='false')await spouse.click();
 const age=dialog.getByLabel('배우자 퇴직 나이',{exact:true});await age.fill('');await age.press('Tab');await expect(next).toBeDisabled();await expect(age).toHaveValue('');
 await spouse.click();await expect(next).toBeEnabled();await next.click();
 const salary=dialog.getByLabel('본인 소득',{exact:true});await salary.fill('');await salary.press('Tab');await expect(next).toBeDisabled();
 await dialog.getByRole('button',{name:'이전',exact:true}).click();await expect(next).toBeEnabled();await next.click();await expect(next).toBeEnabled();
 const mode=dialog.getByLabel('본인 국민연금',{exact:true});await mode.selectOption('manual');
 const pension=dialog.getByLabel('본인 예상 국민연금',{exact:true});await pension.fill('');await pension.press('Tab');await expect(next).toBeDisabled();
 await mode.selectOption('auto');await expect(next).toBeEnabled();
});
test('field and section resets restore default provenance',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const age=page.locator('[data-field-key="retireAge"]');await age.fill('63');await age.press('Enter');await expect.poll(async()=>(await stored(page)).scenarios[0].input._sources.retireAge).toBe('user');
 await page.getByRole('button',{name:'퇴직 나이 기본값 복원',exact:true}).click();await expect.poll(async()=>(await stored(page)).scenarios[0].input._sources.retireAge).toBeUndefined();await expect(age).toHaveValue(String(KR_DEFAULTS.retireAge));await expect(age).not.toBeFocused();   // a tap opens no keyboard on a phone
 const assets=await openMore(page,'가진 돈');
 const savings=page.locator('[data-field-key="savingsBalance"]');await savings.fill('1234');await savings.press('Enter');await assets.getByRole('button',{name:'가진 돈 모두 기본값으로',exact:true}).click();
 await expect(savings).toHaveValue(String(KR_DEFAULTS.savingsBalance));await expect.poll(async()=>(await stored(page)).scenarios[0].input._sources.savingsBalance).toBeUndefined();
});
test('repeated imports can be exported and the complete backup restored',async({page})=>{
 await page.goto('/retirement-simulator/');
 const plans=Array.from({length:6},(_,n)=>({...base,id:`import-${n}`,name:`복원 ${n}`})),file={name:'plans.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({scenarios:plans}))};
 await page.locator('input[type="file"]').setInputFiles(file);await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(7);
 await page.locator('input[type="file"]').setInputFiles(file);await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(13);
 const downloaded=page.waitForEvent('download');await backup(page,'백업 파일 내려받기');const download=await downloaded,stream=await download.createReadStream(),chunks=[];
 for await(const chunk of stream)chunks.push(chunk);const buffer=Buffer.concat(chunks);expect(JSON.parse(buffer.toString()).scenarios).toHaveLength(13);
 await page.evaluate(()=>{localStorage.removeItem('retirement-sim-v5');});await page.reload();await page.locator('input[type="file"]').setInputFiles({name:'restored.json',mimeType:'application/json',buffer});
 await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(14);
});
test('branch Pages entry serves compiled modules with JavaScript MIME types',async({page,request})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/published-retirement-simulator/');
 await expect(page.getByRole('heading',{name:'은퇴 현금흐름 시뮬레이터'})).toBeVisible();
 await expect(page.locator('#results-panel')).toContainText(/성공확률 \d+%|\d+%\D{0,4}성공확률/);   // published files may still be the previous build
 const scripts=await page.locator('script[src]').evaluateAll(nodes=>nodes.map(n=>n.src));expect(scripts.length).toBeGreaterThan(0);
 for(const src of scripts){expect(new URL(src).pathname).toMatch(/\/assets\/[^/]+\.js$/);const response=await request.get(src);expect(response.ok()).toBe(true);expect(response.headers()['content-type']).toMatch(/javascript/);}
 expect(errors).toEqual([]);
});


test('current ages show birth years in the editor and wizard while retirement ages do not',async({page})=>{
 const year=new Date().getFullYear();
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const self=page.locator('[data-birth-year-for="currentAge"]');
 await expect(self).toContainText(`${year-40}년생`);
 const age=page.getByLabel('현재 나이',{exact:true});await age.fill('41');
 await expect(self).toContainText(`${year-41}년생`);await age.press('Escape');
 await expect(self).toContainText(`${year-40}년생`);
 await age.fill('42');await age.press('Enter');await page.reload();await inputPanel(page);
 await expect(page.locator('[data-birth-year-for="currentAge"]')).toContainText(`${year-42}년생`);
 await expect(page.locator('[data-birth-year-for="retireAge"]')).toHaveCount(0);
 await page.getByRole('button',{name:'🪄 빠른 설정'}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.locator('[data-birth-year-for="currentAge"]')).toContainText(`${year-42}년생`);
 const spouse=dialog.getByLabel('배우자 현재 나이',{exact:true});await spouse.fill('39');await spouse.press('Enter');
 await expect(dialog.locator('[data-birth-year-for="spouseCurrentAge"]')).toContainText(`${year-39}년생`);
 await expect(dialog.locator('[data-birth-year-for="spouseCurrentAge"]')).toContainText('생일 미반영');
 await dialog.getByRole('button',{name:'빠른 설정 닫기'}).click();
});

test('median reference discloses household units, source dates and illustrative allocation',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 await page.locator('#inputs-panel').getByRole('button',{name:'출처 보기'}).click();
 const reference=page.getByRole('dialog').locator('details').filter({has:page.getByText('중위 수준 참고 기본값 · 출처와 예시 가정',{exact:true})});
 await reference.locator(':scope > summary').click();
 await expect(reference).toContainText('2024년 세전 연 5,800만원');
 await expect(reference).toContainText('23,860만원');
 await expect(reference).toContainText('각 개인·자산 항목의 중위값은 아닙니다');
 await expect(reference.getByRole('link',{name:/보통사람 금융생활 보고서 2024/})).toHaveAttribute('href',/notice_20240417\.pdf/);
});

test('one salary field takes gross or net, yearly or monthly, and the living cost is checked against it',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const income=section(page,'버는 돈'),mode=income.getByLabel('본인 소득 입력 방식',{exact:true});
 await expect(income.getByLabel('본인 소득',{exact:true})).toHaveValue('3600');
 await mode.selectOption('net-monthly');await expect(income.getByText('통장에 들어오는 금액입니다.')).toBeVisible();
 const monthly=income.getByLabel('본인 소득',{exact:true});await monthly.fill('600');await monthly.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.selfCurrentSalary).toBe(7200);
 await page.reload();await inputPanel(page);await expect(income.getByLabel('본인 소득',{exact:true})).toHaveValue('600');
 const living=section(page,'쓰는 돈').getByLabel('지금 월 생활비',{exact:true}),budget=page.locator('#inputs-panel [data-monthly-budget]');
 await living.fill('270');await living.press('Enter');await expect(budget).toContainText('생활비 270만원 + 자녀 80만원 + 집·대출 105만원');await expect(budget).toContainText('모두 모은다고 봅니다');
 await living.fill('900');await living.press('Enter');await expect(budget).toContainText('모아 둔 돈을 꺼내 씁니다');
});

test('the input screen starts with a field, keeps rare settings folded and has no mode switches',async({page},info)=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const panel=page.locator('#inputs-panel');
 for(const name of ['간편','전체','기본','고급'])await expect(panel.getByRole('button',{name,exact:true})).toHaveCount(0);
 const top=await panel.evaluate(el=>el.querySelector('input').getBoundingClientRect().top-el.getBoundingClientRect().top);expect(top).toBeLessThan(200);
 await expect(panel.getByRole('region')).toHaveCount(6);
 await expect(page.getByLabel('투자 수익률',{exact:true})).toBeHidden();await expect(panel.getByRole('button',{name:/기본값 복원$/})).toHaveCount(0);
 if(info.project.name==='mobile')expect(await page.evaluate(()=>document.documentElement.scrollHeight/innerHeight)).toBeLessThan(4);
 for(const name of ['나와 가족','버는 돈','쓰는 돈','가진 돈','집과 대출','물가와 시장 충격'])await openMore(page,name);
 await expect(page.getByLabel('투자 수익률',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>{const box=document.querySelector('[data-inputs-box]');return document.documentElement.scrollWidth>innerWidth+1||box.scrollWidth>box.clientWidth+1;})).toBe(false);
});

test('settings that were dropped stay hidden unless a plan already uses another value',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);await openMore(page,'가진 돈');await openMore(page,'물가와 시장 충격');
 await expect(page.locator('[data-field-key="monthlyAddSaving"],[data-field-key="scenarioBandSpread"]')).toHaveCount(0);
 await page.evaluate(()=>{const d=JSON.parse(localStorage.getItem('retirement-sim-v5'));Object.assign(d.scenarios[0].input,{monthlyAddSaving:90,scenarioBandSpread:3});d.scenarios[0].id='other';d.activeId='other';sessionStorage.setItem('next',JSON.stringify(d));});
 await page.addInitScript(()=>{const next=sessionStorage.getItem('next');if(next){localStorage.setItem('retirement-sim-v5',next);sessionStorage.removeItem('next');}});
 await page.reload();await inputPanel(page);await openMore(page,'가진 돈');await openMore(page,'물가와 시장 충격');
 await expect(page.locator('[data-field-key="monthlyAddSaving"]')).toHaveValue('90');await expect(page.locator('[data-field-key="scenarioBandSpread"]')).toHaveValue('3');
});

test('a plan that ends too early opens the folded setting that has to change',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);const life=page.locator('[data-field-key="selfLifeExpectancy"]');await expect(life).toBeHidden();
 await openMore(page,'나와 가족');await life.fill('70');await life.press('Enter');await section(page,'나와 가족').locator(':scope > details > summary').click();await expect(life).toBeHidden();
 const retire=page.locator('[data-field-key="retireAge"]');await retire.fill('72');await retire.press('Enter');
 await expect(life).toBeVisible();await expect(section(page,'나와 가족').getByRole('alert')).toContainText('계획 수명');
});

test('a wrong value left in a field is told next to the result, with the value it was made with',async({page})=>{
 await page.goto('/retirement-simulator/');const rate=page.locator('[data-success-rate]'),check=page.getByRole('list',{name:'확인할 입력'});await expect(rate).toHaveText(/^\d+%$/);const before=await rate.textContent();
 await inputPanel(page);const retire=page.locator('[data-field-key="retireAge"]'),pay=page.getByLabel('본인 소득',{exact:true});
 await retire.fill('999');await retire.press('Enter');await pay.fill('많이');await pay.press('Enter');await resultsPanel(page);
 await expect(check.getByRole('listitem')).toHaveText([/‘퇴직 나이’ 칸의 값이 잘못됐습니다\. 아래 결과는 60세일 때입니다/,/‘본인 소득’ 칸의 값이 잘못됐습니다\. 아래 결과는 3,600만원일 때입니다/]);await expect(rate).toHaveText(before);
 await check.getByRole('button',{name:'본인 소득 고치기'}).click();await expect(pay).toBeFocused();await expect(pay).toHaveValue('많이');await pay.press('Escape');   // back to the amount before
 await resultsPanel(page);await expect(check.getByRole('listitem')).toHaveCount(1);
 await check.getByRole('button',{name:'퇴직 나이 고치기'}).click();await expect(retire).toBeFocused();await retire.fill('61');await retire.press('Enter');
 await resultsPanel(page);await expect(check).toHaveCount(0);await expect.poll(async()=>(await stored(page)).scenarios[0].input.retireAge).toBe(61);
 // The text goes with the plan it was typed in.
 await inputPanel(page);await retire.fill('');await retire.press('Enter');await compareWith(page,/^퇴직 \d+세 계획$/);await expect(page.locator('[data-headline]')).toBeVisible();await expect(check).toHaveCount(0);
});
test('a retirement age that has passed is told at the field and in the conclusion',async({page})=>{
 await page.goto('/retirement-simulator/');const box=page.getByRole('region',{name:'결론'});await expect(box).not.toContainText('은퇴한 계획');await inputPanel(page);
 const family=section(page,'나와 가족'),retire=page.locator('[data-field-key="retireAge"]');await expect(family.getByRole('status')).toHaveCount(0);
 await retire.fill('30');await retire.press('Enter');await expect(family.getByRole('status')).toContainText('퇴직 나이(30세)가 지나 이미 은퇴한 계획으로 계산합니다.');
 await resultsPanel(page);await expect(box).toContainText('30세에 이미 은퇴한 계획입니다.');
});
test('the quick setup lets an age beyond the planned lifespan be mended where it is typed',async({page})=>{
 await page.goto('/retirement-simulator/');const dialog=await openWizard(page),next=dialog.getByRole('button',{name:'다음',exact:true}),life=dialog.getByLabel('계획 수명',{exact:true}),spouse=dialog.getByLabel('배우자 계획 수명',{exact:true});
 const type=async(field,value)=>{await field.fill(value);await field.press('Enter');};await expect(life).toHaveCount(0);await expect(spouse).toHaveCount(0);
 await type(dialog.getByLabel('현재 나이',{exact:true}),'95');await expect(next).toBeDisabled();await expect(dialog.getByRole('alert')).toContainText('현재 나이(95세)보다 많아야 합니다');await expect(life).toBeInViewport({ratio:1});
 await type(life,'100');await expect(next).toBeEnabled();await expect(life).toHaveValue('100');await expect(dialog.getByRole('alert')).toHaveCount(0);
 await type(dialog.getByLabel('배우자 현재 나이',{exact:true}),'91');await expect(next).toBeDisabled();await type(spouse,'99');await next.click();await next.click();await dialog.getByRole('button',{name:'계획에 반영'}).click();
 await expect.poll(async()=>{const {currentAge,selfLifeExpectancy,spouseCurrentAge,spouseLifeExpectancy}=(await stored(page)).scenarios[0].input;return [currentAge,selfLifeExpectancy,spouseCurrentAge,spouseLifeExpectancy];}).toEqual([95,100,91,99]);
 await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);
});
test('numbers that contradict each other give no result and lead to the field to change',async({page})=>{
 await seed(page,{retireAge:75,selfLifeExpectancy:70},{});
 const box=page.getByRole('region',{name:'결론'}),life=page.locator('[data-field-key="selfLifeExpectancy"]'),panel=page.locator('#results-panel');
 await expect(box.locator('[data-headline]')).toContainText('입력을 먼저 고쳐 주세요');await expect(box).toContainText('퇴직 나이(75세)보다 많아야 합니다');
 for(const name of ['조정해 보기','자산 그래프','연령대별 월 수입·지출'])await expect(panel.getByRole('region',{name})).toHaveCount(0);
 await expect(panel.locator('[data-success-rate],.bg-emerald-50')).toHaveCount(0);await expect((await planRows(page)).locator('[data-plan-status]')).toHaveText(['입력 확인',/\d+%$/]);
 await expect(page.getByRole('list',{name:'계획 비교'}).getByRole('listitem').first()).toContainText('입력을 고쳐야 결과가 나옵니다');
 await box.getByRole('button',{name:'계획 수명 고치기'}).click();await expect(life).toBeFocused();await expect(life).toBeInViewport({ratio:1});
 const bar=page.locator('[data-bottom-bar]');if(await bar.count())await expect(bar.getByRole('button',{name:'입력을 먼저 고쳐 주세요'})).toBeVisible();
 await life.fill('90');await life.press('Enter');await resultsPanel(page);await expect(box.locator('[data-success-rate]')).toHaveText(/^\d+%$/);
});
test('a loan nobody repays is never shown as fine and leads to the payment',async({page})=>{
 await seed(page,{retireAge:65,monthlyMortgagePayment:0},{retireAge:65});
 const box=page.getByRole('region',{name:'결론'}),check=page.getByRole('list',{name:'확인할 입력'}),pay=page.locator('[data-field-key="monthlyMortgagePayment"]');
 await expect(box.locator('[data-success-rate]')).toHaveText(/^(9\d|100)%$/);await expect(box).not.toHaveClass(/emerald/);await expect(check).toContainText('실제보다 좋게');await expect(page.getByRole('region',{name:'조정해 보기'})).toContainText('입력을 고치면 조정안도 달라집니다.');
 await expect(page.getByRole('list',{name:'계획 비교'}).getByRole('listitem').first()).toContainText('입력 확인 필요');
 await check.getByRole('button',{name:'매달 갚는 돈 고치기'}).click();await expect(pay).toBeFocused();await expect(section(page,'집과 대출').getByRole('alert')).toContainText('0원');
 await pay.fill('80');await pay.press('Enter');await resultsPanel(page);await expect(check).toHaveCount(0);await expect(box).toHaveClass(/bg-emerald-50/);
});

test('the setup asks for the living cost before retirement and shows what the answers lead to',async({page})=>{
 await page.goto('/retirement-simulator/');const dialog=await openWizard(page),next=dialog.getByRole('button',{name:'다음',exact:true});
 await expect(dialog.getByText('1/3 · 나와 가족')).toBeVisible();await next.click();
 const living=dialog.getByLabel('지금 월 생활비',{exact:true});await living.fill('330');await living.press('Enter');await next.click();
 await expect(next).toHaveCount(0);await expect(dialog.locator('[data-wizard-result]')).toContainText(/세부터 부족|세 부족/);
 await dialog.getByRole('button',{name:'계획에 반영'}).click();
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.workingLivingCost).toBe(330);
});

test('wizard household starter is only applied on final confirmation',async({page})=>{
 await page.goto('/retirement-simulator/');
 await page.getByRole('button',{name:'🪄 빠른 설정'}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByLabel('비슷한 가구의 예시로 시작 (선택)').selectOption('two-children');
 await expect(dialog.getByLabel('퇴직 나이',{exact:true})).toHaveValue('60');
 expect((await stored(page)).scenarios[0].input.children).toHaveLength(1);
 await expect(dialog).toContainText('모든 값이 이 예시로 바뀝니다');
 for(let n=0;n<2;n++)await dialog.getByRole('button',{name:'다음',exact:true}).click();
 await dialog.getByRole('button',{name:'계획에 반영'}).click();
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.children.length).toBe(2);
 const after=(await stored(page)).scenarios[0].input;
 expect(after.selfSalaryBasis).toBe('gross');
 expect(after.mortgagePriority).toBe('surplus');
});

test('a plan saved in 2026 moves its ages once in later years and asks for new balances',async({page})=>{
 await page.addInitScript(input=>{
  const {asOfYear,...unstamped}=input;
  if(!localStorage.getItem('seeded')){localStorage.setItem('seeded','1');localStorage.setItem('retirement-sim-v5',JSON.stringify({scenarios:[{id:'base',name:'기본 계획',color:'#3b82f6',input:unstamped}],activeId:'base'}));}
 },KR_DEFAULTS);
 const notice=page.getByText('나이를 올해 기준으로 바꿨습니다. 잔액과 소득도 올해 값으로 고쳐 주세요.',{exact:false});
 for(const [year,self,spouse] of [[2027,41,39],[2029,43,41]]){
  await page.clock.setFixedTime(new Date(year,0,2,12));
  await page.goto('/retirement-simulator/');await expect(notice).toBeVisible();
  const input=(await stored(page)).scenarios[0].input;
  expect(input).toMatchObject({asOfYear:year,currentAge:self,spouseCurrentAge:spouse,retireAge:KR_DEFAULTS.retireAge,selfLifeExpectancy:KR_DEFAULTS.selfLifeExpectancy});
  await page.reload();await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);await expect(notice).toHaveCount(0);
  expect((await stored(page)).scenarios[0].input.currentAge).toBe(self);
  await inputPanel(page);await expect(page.locator('[data-birth-year-for="currentAge"]')).toContainText('1986년생');
 }
});

test('switching the housing type and back keeps the home price and loan',async({page})=>{
 await page.goto('/retirement-simulator/');
 const tab=page.getByRole('tab',{name:'입력',exact:true});if(await tab.isVisible())await tab.click();
 const mode=page.getByLabel('주거 형태',{exact:true});
 await mode.selectOption('jeonse');await expect(page.getByLabel('보증금',{exact:true})).toBeVisible();
 await mode.selectOption('own');
 await expect(page.getByLabel('집값 (시세)',{exact:true})).toHaveValue(String(KR_DEFAULTS.housePrice));
 await expect(page.getByLabel('대출 잔액',{exact:true})).toHaveValue(String(KR_DEFAULTS.mortgageBalance));
});

test('an already retired plan shows current assets and no advice about the retirement age',async({page})=>{
 await page.addInitScript(input=>localStorage.setItem('retirement-sim-v5',JSON.stringify({scenarios:[{id:'base',name:'은퇴한 계획',color:'#3b82f6',input}],activeId:'base'})),{...KR_DEFAULTS,currentAge:62,retireAge:58,children:[],spouseEnabled:false});
 await page.goto('/retirement-simulator/');
 await expect(page.locator('[data-headline]')).toContainText('지금부터 매달');
 await openDetails(page);await expect(page.getByText('현재 금융자산',{exact:true})).toBeVisible();
 await expect(page.getByText('퇴직 시 금융자산',{exact:true})).toHaveCount(0);
 await expect(page.locator('[data-result-details]').getByText(/^지금부터 시장 충격/)).toBeVisible();
 await expect(page.getByText('퇴직 나이',{exact:true}).and(page.locator('#results-panel *'))).toHaveCount(0);
 await expect(page.locator('[data-adjustment]').getByText(/퇴직 \d년/)).toHaveCount(0);
 await page.getByRole('button',{name:'+ 비교',exact:true}).click();
 await expect(page.getByText('노후 생활비 비교',{exact:false}).first()).toBeVisible();
 await expect(page.getByText('퇴직 나이 비교',{exact:false})).toHaveCount(0);
 await expect(page.getByRole('button',{name:/^퇴직 \d+세 계획$/})).toHaveCount(0);await page.keyboard.press('Escape');
 await inputPanel(page);
 await expect(page.locator('[data-field-key="retireAge"]')).toHaveValue('58'); // a changed field has a mark in its label
 await expect((await openMore(page,'물가와 시장 충격')).getByRole('combobox',{name:'지금부터 시장 충격'})).toBeVisible();
 await expect(page.getByText('이미 은퇴한 계획으로 계산합니다.',{exact:false}).first()).toBeVisible();
});

test('toggles keep a 44px target around a normally shaped track',async({page})=>{
 await page.goto('/retirement-simulator/');await page.getByRole('button',{name:'🪄 빠른 설정'}).click();
 const dialog=page.getByRole('dialog');
 const toggle=dialog.getByRole('switch',{name:'배우자 있음'});await expect(toggle).toBeVisible();
 const hit=await toggle.boundingBox(),track=await toggle.locator('[data-toggle-track]').boundingBox();
 expect(hit.width).toBeGreaterThanOrEqual(44);expect(hit.height).toBeGreaterThanOrEqual(44);
 expect([track.width,track.height]).toEqual([40,24]);
 const before=await toggle.getAttribute('aria-checked');await toggle.click();
 await expect(toggle).toHaveAttribute('aria-checked',before==='true'?'false':'true');
});
test('the loan area stays at zero after the loan ends',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 await openDetails(page);const chart=page.getByRole('img',{name:'자산 구성 변화 차트'});await chart.scrollIntoViewIfNeeded();
 const line=chart.locator('path.recharts-area-curve[stroke="#dc2626"]');await expect(line).toHaveCount(1);
 // Animation draws the curve progressively, so read the finished path.
 await expect.poll(async()=>{
  const zero=await chart.locator('.recharts-yAxis .recharts-cartesian-axis-tick').evaluateAll(ticks=>{const t=ticks.find(x=>x.textContent.trim()==='0');return t?Number(t.querySelector('line').getAttribute('y1')):null;});
  const ys=(await line.getAttribute('d')).match(/-?\d+(?:\.\d+)?/g).map(Number).filter((_,i)=>i%2===1);
  return zero!==null&&Math.min(...ys)>=zero-0.5;
 }).toBe(true);
});
test('the headline says what the colour says: at risk, little room, likely to last',async({page})=>{
 await seed(page,{},{retireAge:62},{retireAge:65});
 const box=page.getByRole('region',{name:'결론'}),headline=box.locator('[data-headline]');
 for(const [n,words,colour] of [[0,'돈이 모자랄 위험이 큽니다',/bg-red-50/],[1,'여유가 적습니다',/bg-amber-50/],[2,'버틸 가능성이 높습니다',/bg-emerald-50/]]){
  await pickPlan(page,n);
  await expect(headline).toContainText(words);await expect(box).toHaveClass(colour);
 }
});
test('the conclusion gives three facts, and says no age twice',async({page})=>{
 const patch={retireAge:55,downsizeEnabled:true,homePensionEnabled:false,downsizeAge:65},i=normalizeInput({...KR_DEFAULTS,...patch}),r=runScenarioBand(i).mid;
 await seed(page,patch);const box=page.getByRole('region',{name:'결론'}),facts=box.locator('[data-fact]');
 await expect(facts).toHaveCount(3);for(const [n,text] of [/^성공확률.*\d+% · 위험/s,/^수익률이 일정하면.*최대 .+원 부족.*없어집니다/s,/^노후 생활 수준.*가장 빠듯한 55세에 월 \d+만원/s].entries())await expect(facts.nth(n)).toHaveText(text);
 // Only the first short age, the example household, the move to a rented home and the tightest year. It was six ages before.
 const ages=(await box.innerText()).match(/\d+세/g);expect(ages).toEqual([r.depletionAge,i.currentAge,r.downsizeEvents.find(e=>e.toRent).age,livingStandard(i,r).age].map(n=>`${n}세`));expect(new Set(ages).size).toBe(4);
});
test('every compared plan shows its own success rate, living standard and shortage, without opening it',async({page})=>{
 await seed(page,{},{retireAge:63},{retireAge:55},{retirementLivingCost:100,bridgeLivingCost:100,savingsBalance:50000});
 const cards=page.getByRole('list',{name:'계획 비교'}).getByRole('listitem'),plans=(await stored(page)).scenarios.map(({input})=>{
  const i=normalizeInput(input),r=runScenarioBand(i).mid;return {rate:runMonteCarlo(i).successRate,living:livingStandard(i,r),short:r.depletionAge&&statusText(r)};
 });
 expect(new Set(plans.map(p=>p.rate)).size).toBeGreaterThan(2);expect(plans[2].short).toBeTruthy();expect(plans[3].living.level).toBe('below');
 await expect((await planRows(page)).locator('[data-plan-status]')).toHaveText(plans.map(p=>new RegExp(`${p.rate}%$`)));
 for(const [n,p] of plans.entries()){
  await expect(cards.nth(n)).toContainText(`성공확률 ${p.rate}%`);await expect(cards.nth(n)).toContainText(livingStandardText(p.living).short);await expect(cards.nth(n)).toContainText(p.short||/세에 .+ 남음/);
 }
 await cards.nth(1).getByRole('button').click();await expect(page.locator('[data-success-rate]')).toHaveText(`${plans[1].rate}%`);
 await expect((await planRows(page)).locator('[data-plan-status]')).toHaveText(plans.map(p=>new RegExp(`${p.rate}%$`)));
});
test('a single plan has no comparison, and no score besides the success rate',async({page})=>{
 await page.goto('/retirement-simulator/');await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);
 await expect(page.locator('[data-plan-status]')).toHaveCount(0);await expect(page.getByRole('list',{name:'계획 비교'})).toHaveCount(0);await expect(page.locator('#results-panel')).not.toContainText('준비율');
});
test('the first result fits its size goals and keeps comparison buttons in two places',async({page},info)=>{
 await page.goto('/retirement-simulator/');await expect(page.locator('[data-adjustment]')).toHaveCount(3);await expect(page.locator('[data-rework]')).toHaveCount(2);
 const order=await page.locator('#results-panel > section, #results-panel > details').evaluateAll(els=>els.map(e=>e.getAttribute('aria-label')??'자세히'));
 expect(order).toEqual(['결론','조정해 보기','자산 그래프','퇴직 후 일하기','연령대별 월 수입·지출','자세히']);
 const names=await page.getByRole('button').evaluateAll(els=>els.filter(e=>e.getClientRects().length).map(e=>(e.getAttribute('aria-label')??e.textContent).trim()));
 expect(names.filter(n=>/비교/.test(n)).length).toBeLessThanOrEqual(5);
 const screen=await page.evaluate(()=>innerWidth<640?844:900),screens=await page.evaluate(()=>document.documentElement.scrollHeight)/screen,mobile=info.project.name==='mobile';
 // Fonts differ between machines, so allow a tenth more than the goals: under three screens on a phone, a little over two on a wide screen.
 if(info.project.name!=='tablet')expect(screens).toBeLessThanOrEqual((mobile?2.9:2.3)*1.1);
 // The chart shows what the conclusion says, so it starts soon after it: it used to be on the third screen of a phone.
 expect((await page.getByRole('region',{name:'자산 그래프'}).boundingBox()).y/screen).toBeLessThanOrEqual((mobile?1.15:.85)*1.1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});
test('the age table shows income, spending and their difference for each stretch',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const table=page.getByRole('region',{name:'연령대별 월 수입·지출'}).getByRole('table'),number=text=>Number(text.replace('−','-').replace(/[+,]/g,''));
 await expect(table.locator('[data-age-band]')).toHaveCount(5);
 for(const row of await table.locator('[data-age-band] > tr:first-child').all()){
  const [income,expense,net]=(await row.getByRole('cell').allTextContents()).map(number);expect(income-expense).toBe(net);
 }
 await expect(table.locator('[data-age-band="60"]')).toContainText('60세 퇴직');
 const box=await table.boundingBox();expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize().width);
});
test('a row of the age table opens to the items its numbers are made of',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const table=page.getByRole('region',{name:'연령대별 월 수입·지출'}).getByRole('table'),rows=table.locator('[data-age-band]'),items=table.locator('[data-band-items]');
 await expect(rows).toHaveCount(5);await expect(items).toHaveCount(0);
 await rows.nth(1).getByRole('cell').first().click();await expect(items).toHaveCount(1);await expect(rows.nth(1).getByRole('button')).toHaveAttribute('aria-expanded','true');   // anywhere on the row
 await rows.nth(1).getByRole('button').focus();await page.keyboard.press('Enter');await expect(items).toHaveCount(0);
 for(const row of await rows.all()){
  await row.getByRole('button').press('Enter');
  const [income,expense]=(await row.locator('tr').first().getByRole('cell').allTextContents()).map(t=>Number(t.replace(/,/g,''))),sum=text=>(text.replace(/,/g,'').match(/\d+/g)??[]).reduce((a,n)=>a+Number(n),0);
  expect((await row.locator('dd').allTextContents()).map(sum)).toEqual([income,expense]);
 }
 await expect(rows.nth(0).locator('dd')).toHaveText([/^근로 \d+/,/^생활 \d+ · 주거·대출 \d+ · 의료·건보 \d+ · 자녀 \d+$/]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});
test('on a phone the work card answers in one line and opens to its table',async({page})=>{
 await page.goto('/retirement-simulator/');const card=page.getByRole('region',{name:'퇴직 후 일하기'}),own=card.locator('[data-rework="60"]');await expect(card.locator('[data-rework]')).toHaveCount(2);
 if(page.viewportSize().width>=640){await expect(card.locator('summary')).toHaveCount(0);await expect(own).toBeVisible();return;}
 await expect(own).toBeHidden();const answer=await card.getByRole('status').textContent();
 await card.locator('summary').click();await expect(own).toBeVisible();
 const amounts=(await own.getByRole('button').allTextContents()).map(t=>t.match(/월 약 (\d+)만원/)[1]);
 expect(answer).toBe(`65세까지 월 약 ${amounts[0]}~${amounts.at(-1)}만원을 벌면 성공확률이 70~90%로 오릅니다.`);
});
test('words and methods are explained in one window, with a list of its parts at the top',async({page})=>{
 let arrive;await page.route(/analysisWorker/,async route=>{await new Promise(done=>{arrive=done;});await route.continue();});
 await page.goto('/retirement-simulator/');await resultsPanel(page);await expect(page.locator('footer details')).toHaveCount(0);
 const link=page.locator('footer').getByRole('button',{name:'용어와 계산 방식, 넣지 않은 것 보기'});await link.click();
 const dialog=page.getByRole('dialog');for(const text of ['돈을 꺼내는 순서','계획의 끝','오늘 돈','연금 받기 전'])await expect(dialog).toContainText(text);
 const parts=dialog.getByRole('navigation',{name:'가정 목차'}).getByRole('button'),titles=dialog.locator('section > h3');await expect(parts).toHaveCount(await titles.count());
 for(const n of [2,5]){await parts.nth(n).click();await expect(titles.nth(n)).toBeFocused();await expect(titles.nth(n)).toBeInViewport();}
 arrive();await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);await expect(page.locator('[data-adjustment]')).toHaveCount(3);await expect(titles.nth(5)).toBeFocused();await expect(titles.nth(5)).toBeInViewport();   // results that arrive behind the window leave it alone
 for(const key of ['Tab','Shift+Tab']){await titles.nth(5).focus();await page.keyboard.press(key);expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);}   // nothing to press after the last title
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(link).toBeFocused();
});
test('the details hold a cash flow chart with at most seven groups and names for them',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);await expect(page.getByRole('img',{name:'월 현금흐름 차트'})).toHaveCount(0);
 await openDetails(page);const legend=page.getByRole('list',{name:'월 현금흐름 색 안내'}).getByRole('listitem');
 await expect(legend).toHaveText(['수입 (+)근로연금','지출 (−)생활주거·대출의료·건보자녀','차이(수입−지출)']);
 await expect(page.getByRole('list',{name:'자산 구성 색 안내'}).getByRole('listitem')).toHaveText(['금융자산예금·현금투자·퇴직연금','부동산주택','빚대출 (−)']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});
test('money running out is marked below zero in the asset chart, and only then',async({page})=>{
 await seed(page,{retireAge:55},{retirementLivingCost:100,bridgeLivingCost:100,spouseEnabled:false,careEnabled:false,scenarioBandSpread:0,savingsBalance:90000});
 const graph=page.getByRole('region',{name:'자산 그래프'});
 await expect(graph.getByText('0 아래 = 돈이 모자람')).toBeVisible();await expect(graph.locator('.asset-short path').first()).toHaveAttribute('stroke','url(#short-p0)');
 const area=graph.locator('.recharts-reference-area-rect[fill="#dc2626"]');await expect(area).toHaveCount(1);expect((await area.boundingBox()).height).toBeGreaterThan(10);
 await pickPlan(page,1);await expect(graph.locator('.asset-short')).toHaveCount(0);
});
test('every line of the asset chart has a name in view, and no name is covered',async({page})=>{
 await seed(page,{retireAge:55,downsizeEnabled:true,downsizeAge:65,homePensionEnabled:false});const graph=page.getByRole('region',{name:'자산 그래프'}),flags=graph.locator('[data-flag]');
 await expect(flags.filter({hasText:'월세로'})).toHaveCount(1);const names=await flags.locator('text').allTextContents();
 for(const name of ['퇴직','국민연금','집 줄이기','월세로','간병'])expect(names).toContain(name);
 expect(names.includes('자녀1 독립')).toBe(page.viewportSize().width>=640);   // too narrow for these on a phone, where the table has them
 const box=el=>{const b=el.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,name:el.textContent};};
 const texts=await flags.locator('text').evaluateAll((els,f)=>els.map(new Function('return '+f)()),box.toString()),lines=await flags.locator('line').evaluateAll((els,f)=>els.map(new Function('return '+f)()),box.toString()),card=await graph.boundingBox();
 expect(lines.length).toBe(new Set(await flags.evaluateAll(els=>els.map(e=>e.dataset.flag))).size);
 for(const t of texts){
  expect(t.right).toBeLessThanOrEqual(card.x+card.width);
  for(const o of texts)if(o!==t)expect(t.right<=o.left||o.right<=t.left||t.bottom<=o.top+3||o.bottom<=t.top+3,`${t.name} / ${o.name}`).toBe(true);
  for(const l of lines)expect(l.left<=t.left||l.left>=t.right||l.top>=t.bottom-3,`a line crosses ${t.name}`).toBe(true);
 }
 // The age on the chart is the age in the conclusion.
 const age=(await page.getByRole('region',{name:'결론'}).getByRole('heading').first().textContent()).match(/(\d+)세부터/)[1];await expect(graph.getByText(`${age}세부터 부족`)).toBeVisible();
 await expect(graph.getByRole('img',{name:'자산 흐름 차트'})).toHaveAccessibleDescription(/55세 퇴직 [\d.,]+.*\d+세 집 팔고 월세로 이사.*92세 −/);
});
test('the asset chart says how long a gap lasts, and its text is about the open plan alone',async({page})=>{
 const gap={currentAge:55,retireAge:60,spouseEnabled:false,children:[],hasMortgage:false,mortgageBalance:0,savingsBalance:4000,investmentBalance:6000,bridgeLivingCost:300,retirementLivingCost:120,selfNpInputMode:'manual',selfNpManualMonthly:250};
 await seed(page,gap,{});const status=statusText(runScenarioBand(normalizeInput({...KR_DEFAULTS,...gap})).mid);expect(status).toMatch(/^\d+~\d+세 부족$/);
 const graph=page.getByRole('region',{name:'자산 그래프'});await expect(graph.locator('svg').getByText(status,{exact:true})).toBeVisible();await expect(graph).not.toContainText('세부터 부족');
 await expect(page.locator('#asset-chart-text')).toHaveText(/금융자산: 55세 /);   // the other plan starts at 40
});
test('the asset chart explains only the lines it draws, and each can be seen',async({page})=>{
 await seed(page,{},{retireAge:63});const graph=page.getByRole('region',{name:'자산 그래프'}),key=graph.getByRole('list',{name:'자산 그래프 선 안내'}).getByRole('listitem');
 await expect(key).toHaveText(['계획 0','계획 1','집 포함 순자산',/^옅은 띠 수익률 ±2%p/,'0 아래 = 돈이 모자람',/^시장 충격/]);await expect(graph.locator('.recharts-legend-wrapper')).toHaveCount(0);
 // Net worth used to be drawn at 1.96:1.
 const contrast=await graph.locator('.asset-worth path').first().evaluate(el=>{const s=getComputedStyle(el),[r,g,b]=s.stroke.match(/\d+/g).map(v=>{const c=v/255*s.strokeOpacity+1-s.strokeOpacity;return c<=.03928?c/12.92:((c+.055)/1.055)**2.4;});return 1.05/(.2126*r+.7152*g+.0722*b+.05);});expect(contrast).toBeGreaterThanOrEqual(3);
 await graph.getByRole('checkbox',{name:/^시장 충격/}).check();await expect(graph.locator('path.recharts-line-curve[stroke-dasharray="8 3 2 3"]')).toHaveCount(1);
 await pickPlan(page,1);const plans=await planRows(page);await plans.nth(0).getByRole('button',{name:/삭제$/}).click();await expect(key.first()).toHaveText('금융자산');
});
test('on the narrowest phones the values stay on the right and a change stays on one line',async({page})=>{
 await seed(page,{housingMode:'jeonse',deposit:20000,hasMortgage:false,mortgageBalance:0,monthlyMortgagePayment:0});
 for(const width of [390,360,320]){
  await page.setViewportSize({width,height:720});await resultsPanel(page);await expect(page.locator('[data-adjustment]').first()).toBeVisible();
  const off=await page.locator('[data-fact]').evaluateAll(els=>els.map(f=>Math.round(f.getBoundingClientRect().right-f.children[1].getBoundingClientRect().right)));expect(off,`${width}`).toEqual([0,0,0]);
  const heights=await page.locator('[data-adjustment] dd').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().height));expect(heights.length).toBeGreaterThan(0);expect(Math.max(...heights),`${width}`).toBeLessThan(30);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
 }
});
test('plans beyond the four colours, as after an import, still have a line of their own',async({page})=>{
 await seed(page,{},{retireAge:63},{retireAge:65},{retireAge:58},{retireAge:57},{retireAge:67});const graph=page.getByRole('region',{name:'자산 그래프'}),key=graph.getByRole('list',{name:'자산 그래프 선 안내'}).getByRole('listitem');
 const look=lines=>lines.evaluateAll(els=>els.map(e=>[e.getAttribute('stroke'),e.getAttribute('stroke-dasharray')??'solid'].join(' ')));
 for(const n of [0,4]){await pickPlan(page,n);await expect(graph).toBeVisible();const names=await look(key.locator('line')),drawn=await look(graph.locator('path.recharts-line-curve'));expect(names.slice(0,6)).toHaveLength(6);expect(new Set(names).size).toBe(names.length);for(const name of names)expect(drawn).toContain(name);}
});
test('a plan without a home or a deposit, or with work already over, gets no key for them',async({page})=>{
 await seed(page,{housingMode:'monthly_rent',deposit:0,monthlyRent:60,currentAge:67,retireAge:60,spouseCurrentAge:65});const graph=page.getByRole('region',{name:'자산 그래프'});
 await expect(graph.getByRole('list',{name:'자산 그래프 선 안내'}).getByRole('listitem').first()).toHaveText('금융자산');for(const text of ['순자산','일하는 동안','퇴직'])await expect(graph.getByText(text,{exact:false})).toHaveCount(0);
});
test('pressing the asset chart tells the age, the money and what happens then',async({page})=>{
 await page.goto('/retirement-simulator/');await expect(page.locator('#results-panel')).not.toContainText(/계산하는 중|계산 중/);   // a press while the first results are still being worked out can get lost on a slow machine
 const graph=page.getByRole('region',{name:'자산 그래프'}),chart=graph.getByRole('img',{name:'자산 흐름 차트'}),tip=graph.locator('.recharts-tooltip-wrapper');
 await chart.evaluate(el=>el.scrollIntoView({block:'center'}));const flag=graph.locator('[data-flag="60"] line'),line=await flag.boundingBox(),y=line.y+line.height*.6;
 if(page.viewportSize().width<640)await page.touchscreen.tap(line.x,y);else await page.mouse.move(line.x,y);   // no mouse before the tap: the browser would take the pointer back to it
 await expect.poll(async()=>({shown:await tip.isVisible(),moved:Math.round((await flag.boundingBox()).y-line.y),under:await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.closest('[role=img]')?.getAttribute('aria-label')??'something else',[line.x,y])})).toEqual({shown:true,moved:0,under:'자산 흐름 차트'});await expect(tip).toContainText(/60세 퇴직.*금융자산.*[\d.]+억원.*집 포함 순자산/);const box=await tip.boundingBox();expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize().width);
});
test('a plan that lasts by living below the least people need is not shown as fine',async({page})=>{
 await seed(page,{retirementLivingCost:100,bridgeLivingCost:100,savingsBalance:50000},{retirementLivingCost:260,bridgeLivingCost:260,savingsBalance:200000});
 const box=page.getByRole('region',{name:'결론'}),level=box.locator('[data-living-standard]');
 await expect(box.locator('[data-success-rate]')).toHaveText(/^(9\d|100)%$/);
 await expect(level).toHaveAttribute('data-living-standard','below');await expect(level).toContainText(/부부 최소 217만원보다 \d+만원 적습니다/);
 await expect(box.locator('[data-headline]')).toContainText('생활비가 최소 생활비보다 적습니다');await expect(box).toHaveClass(/bg-amber-50/);await expect(box.locator('[data-fact="chance"]')).toContainText(/\d+% · 높은 편/);await expect(level).toContainText('최소 생활비보다 적음');
 const step=page.locator('[data-adjustment]').first(),changes=page.getByRole('region',{name:'조정해 보기'});await expect(changes).toContainText('최소 생활비까지 늘려도 되는지 확인해 보세요.');await expect(changes).not.toContainText('여유가 있어');await expect(step).toContainText('최소 생활비까지 늘리기');await expect(step).toContainText(/노후 생활 수준\s*최소와 적정 사이/);await expect(step).toContainText(/성공확률\s*\d+% → \d+%/);
 await step.getByRole('button').click();await expect.poll(async()=>(await stored(page)).scenarios.at(-1).name).toMatch(/^노후 생활비 월 \d+만원$/);await expect(level).toHaveAttribute('data-living-standard','between');await notice(page).getByRole('button',{name:'원래 계획으로'}).click();await expect(level).toHaveAttribute('data-living-standard','below');
 await pickPlan(page,1);
 await expect(level).toHaveAttribute('data-living-standard','comfortable');await expect(box).toHaveClass(/bg-emerald-50/);
});
test('the comparison menu closes with Escape, stops at four plans and can undo a group',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const plus=page.getByRole('button',{name:'+ 비교',exact:true}),menu=page.getByRole('group',{name:'비교 계획 만들기'});
 await plus.click();await expect(menu).toBeInViewport({ratio:1});await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);await expect(plus).toBeFocused();
 await compareWith(page,'퇴직 65세 계획');await expect.poll(async()=>(await stored(page)).scenarios.map(s=>s.input.retireAge)).toEqual([60,65]);
 await compareWith(page,/시장 충격 비교/);await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(4);
 await plus.click();await expect(menu).toContainText('4개까지 비교할 수 있습니다');await expect(menu.getByRole('button',{name:'지금 계획 복사해서 고치기'})).toBeDisabled();
 await expect(page.locator('[data-adjustment]').getByRole('button')).toHaveCount(0);
 await menu.getByRole('button',{name:'묶음 비교 지우기'}).click();await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(2);
});

const notice=page=>page.locator('[data-notice]'),undo=page=>notice(page).getByRole('button',{name:'되돌리기',exact:true});
test('a removed plan comes back whole, at its old place and in view',async({page})=>{
 await seed(page,{},{retireAge:63,savingsBalance:4321},{retireAge:65});await pickPlan(page,1);
 await expect.poll(async()=>(await stored(page)).activeId).toBe('p1');const before=await stored(page);
 for(const bring of [()=>undo(page).click(),()=>page.keyboard.press('Control+z')]){
  await (await planRows(page)).getByRole('button',{name:'계획 1 삭제'}).click();await expect(page.locator('[data-plan-current]')).toBeFocused();await expect.poll(async()=>(await stored(page)).scenarios.map(s=>s.id)).toEqual(['p0','p2']);
  await expect(notice(page)).toContainText('‘계획 1’ 계획을 지웠습니다.');await expect(notice(page)).toBeInViewport({ratio:1});
  await bring();await expect.poll(async()=>await stored(page)).toEqual(before);await expect(undo(page)).toHaveCount(0);
 }
});
test('starting over can be undone with its name, until the plan is changed again',async({page})=>{
 await seed(page,{retireAge:63,savingsBalance:4321});await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('retirement-sim-v5'));s.scenarios[0].name='퇴직 63세';localStorage.setItem('retirement-sim-v5',JSON.stringify(s));});await page.reload();await inputPanel(page);
 const before=await stored(page),reset=page.getByRole('button',{name:'이 계획을 처음 값으로 되돌리기'}),retire=page.locator('[data-field-key="retireAge"]'),values=async()=>{const {name,input}=(await stored(page)).scenarios[0];return [name,input.retireAge,input.savingsBalance];};
 await retire.fill('999');await retire.press('Enter');await expect(retire).toHaveValue('999');   // a wrong value left in the field goes too
 await reset.click();await expect.poll(values).toEqual(['퇴직 60세',60,KR_DEFAULTS.savingsBalance]);await expect(retire).toHaveValue('60');await expect(notice(page)).toBeInViewport({ratio:1});
 await undo(page).click();await expect.poll(async()=>await stored(page)).toEqual(before);await expect(retire).toHaveValue('63');
 await reset.click();await expect(undo(page)).toBeVisible();await retire.fill('61');await retire.press('Enter');await expect.poll(values).toEqual(['퇴직 61세',61,KR_DEFAULTS.savingsBalance]);await expect(undo(page)).toHaveCount(0);
});
test('a plan set back, or filled by the quick setup, does not take the name of another plan',async({page})=>{
 await page.goto('/retirement-simulator/');await compareWith(page,'퇴직 65세 계획');await pickPlan(page,0);await compareWith(page,'퇴직 55세 계획');
 const names=async()=>(await stored(page)).scenarios.map(s=>s.name),reset=async()=>{await inputPanel(page);await page.getByRole('button',{name:'이 계획을 처음 값으로 되돌리기'}).click();};
 await reset();await expect.poll(names).toEqual(['기본 계획','퇴직 65세','퇴직 60세']);
 await pickPlan(page,1);await reset();await expect.poll(names).toEqual(['기본 계획','퇴직 60세 (2)','퇴직 60세']);
 await undo(page).click();await expect.poll(names).toEqual(['기본 계획','퇴직 65세','퇴직 60세']);
 const dialog=await openWizard(page),retire=dialog.getByLabel('퇴직 나이',{exact:true});await retire.fill('60');await retire.press('Enter');
 for(const name of ['다음','다음','계획에 반영'])await dialog.getByRole('button',{name,exact:true}).click();
 await expect.poll(names).toEqual(['기본 계획','퇴직 60세 (2)','퇴직 60세']);
});
test('a group that replaces another says so and can be undone, and values set by the quick setup too',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);const names=async()=>(await stored(page)).scenarios.map(s=>s.name);
 await compareWith(page,/퇴직 나이 비교/);await expect.poll(names).toEqual(['기본 계획','퇴직 57세','퇴직 63세','퇴직 65세']);await expect(notice(page)).toContainText('계획 3개를 만들었습니다.');
 await compareWith(page,/^노후 생활비 비교/);await expect.poll(names).toHaveLength(3);await expect(notice(page)).toContainText('앞서 만든 묶음 비교 3개는 지웠습니다.');
 await undo(page).click();await expect.poll(names).toEqual(['기본 계획','퇴직 57세','퇴직 63세','퇴직 65세']);
 await page.reload();await compareWith(page,'묶음 비교 지우기');await expect.poll(names).toEqual(['기본 계획']);await undo(page).click();await expect.poll(names).toHaveLength(4);
 const dialog=await openWizard(page),retire=dialog.getByLabel('퇴직 나이',{exact:true});await retire.fill('66');await retire.press('Enter');
 for(let n=0;n<2;n++)await dialog.getByRole('button',{name:'다음',exact:true}).click();await dialog.getByRole('button',{name:'계획에 반영'}).click();
 const age=async()=>(await stored(page)).scenarios[0].input.retireAge;await expect.poll(age).toBe(66);await undo(page).click();await expect.poll(age).toBe(60);
});

const file=(name,text)=>({name,mimeType:'application/json',buffer:Buffer.from(text)});
test('importing and exporting say what happened in plain Korean, wherever the page is, and an import can be undone',async({page})=>{
 await seed(page,{retireAge:62});const picker=page.locator('input[type="file"]'),before=await stored(page);
 for(const place of [async()=>{await resultsPanel(page);await page.evaluate(()=>scrollTo(0,1200));},async()=>{await inputPanel(page);await page.evaluate(()=>scrollTo(0,600));}]){
  await place();
  for(const [text,why] of [['hello','백업 파일이 아니거나 깨진 파일입니다.'],[JSON.stringify({scenarios:[{...base,input:{...KR_DEFAULTS,currentAge:900}}]}),'‘기본 계획’에 있는 ‘현재 나이’ 값(900)이 범위(25~100세)를 벗어났습니다.']]){
   await picker.setInputFiles(file('x.json',text));await expect(page.getByRole('alert').filter({hasText:'백업 파일을 가져오지 못했습니다.'})).toContainText(why);
   await expect(notice(page)).toHaveAttribute('data-notice','error');await expect(notice(page)).toBeInViewport({ratio:1});
  }
 }
 expect(await stored(page)).toEqual(before);
 const plan={...base,name:'계획 0'};   // the same name again, and a plan whose input is not finished
 await picker.setInputFiles(file('y.json',JSON.stringify({scenarios:[plan,{...plan,input:{...KR_DEFAULTS,retireAge:75,selfLifeExpectancy:70}}]})));
 await expect(notice(page)).toHaveAttribute('data-notice','info');await expect(notice(page)).toContainText('계획 2개를 가져왔습니다. 있던 계획은 그대로입니다.');await expect(notice(page)).toBeInViewport({ratio:1});
 await expect.poll(async()=>(await stored(page)).scenarios.map(s=>s.name)).toEqual(['계획 0','계획 0 (2)','계획 0 (3)']);await expect(page.getByRole('region',{name:'결론'})).toBeInViewport();
 await undo(page).click();await expect.poll(async()=>await stored(page)).toEqual(before);
 const download=page.waitForEvent('download');await backup(page,'백업 파일 내려받기');await download;await expect(notice(page)).toContainText('계획 1개를 백업 파일로 내려받았습니다. 파일 이름은 retirement-scenarios.json입니다.');
});
test('a new plan is announced where it can be compared, and leads back to where it was made',async({page})=>{
 await page.goto('/retirement-simulator/');await expect(page.locator('[data-rework]')).toHaveCount(2);await openWork(page);
 const work=page.locator('[data-rework]').first().getByRole('button').first(),label=await work.getAttribute('aria-label');
 await work.scrollIntoViewIfNeeded();const top=await page.evaluate(()=>scrollY);await work.click();
 const {name}=await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(2).then(async()=>(await stored(page)).scenarios[1]);
 await expect(notice(page)).toContainText(`‘${name}’ 계획을 만들어 열었습니다.`);await expect(notice(page)).toBeInViewport({ratio:1});
 expect(await page.evaluate(()=>scrollY)).toBe(0);await expect(page.locator('[data-headline]')).toBeFocused();await expect(page.getByRole('list',{name:'계획 비교'})).toBeInViewport();
 await notice(page).getByRole('button',{name:'원래 계획으로'}).click();await expect(notice(page)).toHaveCount(0);await expect.poll(async()=>(await stored(page)).activeId).toBe('base');
 expect(Math.abs(await page.evaluate(()=>scrollY)-top)).toBeLessThan(2+await page.locator('section[aria-label="계획 비교하기"]').evaluate(e=>e.offsetHeight+16));await expect(page.getByRole('button',{name:label,exact:true})).toBeFocused();
 await compareWith(page,'지금 계획 복사해서 고치기');await expect(notice(page)).toContainText('‘기본 계획 복사’ 계획을 만들어 열었습니다. 값을 고치면 이 계획만 바뀝니다.');await expect(page.locator('[data-field-key="currentAge"]')).toBeInViewport();
 await pickPlan(page,0);await expect(notice(page)).toHaveCount(0);
});

test('people with plans from the older model see the change once, new people never do',async({page})=>{
 // Added after beforeEach, so it runs last and makes the visit look like one from the previous version.
 await page.addInitScript(()=>{if(!sessionStorage.getItem('older')){sessionStorage.setItem('older','1');localStorage.setItem('retirement-sim-assumptions-version','kr-v6-2026-10');}else localStorage.setItem('retirement-sim-assumptions-version',sessionStorage.getItem('seen')??'kr-v6-2026-10');});
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const notice=page.getByRole('region',{name:'계산 방식 변경 안내'});await expect(notice).toBeVisible();
 const card=notice.locator('[data-upgrade-plan="base"]');
 await expect(card.getByText(/처음 부족해지는 나이/)).toBeVisible();await expect(card.getByText(/성공확률/)).toContainText('%');
 await card.getByText(/바뀐 이유 \d+가지/).click();await expect(card.getByText('75세 이후 평균 월 생활비')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
 await notice.getByRole('button',{name:'확인했습니다'}).click();await expect(notice).toHaveCount(0);
 const seen=await page.evaluate(()=>localStorage.getItem('retirement-sim-assumptions-version'));expect(seen).toBe(ASSUMPTIONS.version);
 await page.evaluate(v=>sessionStorage.setItem('seen',v),seen);await page.reload();await resultsPanel(page);
 await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);await expect(notice).toHaveCount(0);
});
test('a new visitor gets no comparison and does not load the old model',async({browser,baseURL})=>{
 const context=await browser.newContext(),page=await context.newPage(),loaded=[];page.on('request',r=>loaded.push(r.url()));
 await page.goto(`${baseURL}/retirement-simulator/`);
 await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByRole('region',{name:'계산 방식 변경 안내'})).toHaveCount(0);
 expect(loaded.some(url=>/upgradeWorker/.test(url))).toBe(false);await context.close();
});
test('a new visitor is told the result is an example household, then which values are still examples',async({browser,baseURL})=>{
 const context=await browser.newContext({viewport:test.info().project.use.viewport}),page=await context.newPage();await page.goto(`${baseURL}/retirement-simulator/`);
 const dialog=page.getByRole('dialog'),box=page.getByRole('region',{name:'결론'}),headline=box.locator('[data-headline]'),note=box.locator('[data-example]');
 await dialog.getByRole('button',{name:'빠른 설정 닫기'}).click();
 await expect(headline).toContainText('예시 가구는 92세 전에 돈이 모자랄 위험이 큽니다');await expect(note).toContainText('40세 부부, 자녀 1명의 예시 값입니다');
 await inputPanel(page);for(const [name,shown] of [['버는 돈',true],['가진 돈',true],['나와 가족',false]])await expect(section(page,name).getByText('예시 값',{exact:true})).toHaveCount(shown?1:0);await resultsPanel(page);
 await note.getByRole('button',{name:'내 값 넣기'}).click();await expect(dialog).toBeVisible();
 const next=dialog.getByRole('button',{name:'다음',exact:true});await next.click();
 for(const [name,value] of [['본인 소득','5000'],['지금 월 생활비','250']]){const field=dialog.getByLabel(name,{exact:true});await field.fill(value);await field.press('Enter');}
 await next.click();await dialog.getByRole('button',{name:'계획에 반영'}).click();
 await expect(headline).not.toContainText('예시 가구');await expect(note).toContainText('아직 예시 값: 가진 돈 · 집과 대출');
 await note.getByRole('button',{name:'내 값 넣기'}).click();await expect(page.getByLabel('예금·현금',{exact:true})).toBeFocused();
 await resultsPanel(page);const before=(await stored(page)).scenarios[0].input;await note.getByRole('button',{name:'맞는 값이에요'}).click();await expect(note).toHaveCount(0);
 await page.reload();await expect(box.locator('[data-success-rate]')).toHaveText(/^\d+%$/);await expect(note).toHaveCount(0);
 const {_sources,...values}=(await stored(page)).scenarios[0].input,{_sources:marks,...old}=before;expect(values).toEqual(old);await context.close();
});
test('home choices are exclusive and the home pension explains its amount or its refusal',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const home=await openMore(page,'집과 대출');
 const group=home.getByRole('group',{name:'노후 집 활용'});
 await group.getByRole('button',{name:'주택연금',exact:true}).click();
 await expect(home.getByRole('status')).toContainText(/월 \d+만원/);
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.homePensionEnabled).toBe(true);
 const age=home.locator('[data-field-key="homePensionAge"]');await age.fill('55');await age.press('Enter');
 await expect(home.getByRole('status')).toContainText('55세가 되어야');
 await group.getByRole('button',{name:'집 축소',exact:true}).click();
 await expect.poll(async()=>{const i=(await stored(page)).scenarios[0].input;return [i.homePensionEnabled,i.downsizeEnabled];}).toEqual([false,true]);
});
test('downsizing shows the moving cost, the loan it repays and what is left',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const home=await openMore(page,'집과 대출');await expect(home.locator('[data-field-key="downsizeCostRate"]')).toHaveCount(0);
 await home.getByRole('group',{name:'노후 집 활용'}).getByRole('button',{name:'집 축소',exact:true}).click();
 const cost=home.getByLabel('이사 비용 (파는 집값 대비)',{exact:true}),status=home.getByRole('status');
 await expect(cost).toHaveValue('2');await expect(status).toContainText(/보증금 2,500만원, 월세 70만원인 집으로 옮/);await expect(home.getByRole('switch',{name:/월세로 옮기기/})).toHaveCount(0);
 await expect(status).toContainText('이사 비용으로 600만원을 씁니다. 예금에 1.1억원을 넣습니다.');
 const loan=home.locator('[data-field-key="mortgageBalance"]'),pay=home.locator('[data-field-key="monthlyMortgagePayment"]');
 await loan.fill('25000');await loan.press('Enter');await pay.fill('100');await pay.press('Enter');
 await expect(status).toContainText(/남은 대출을 갚는 데 [\d,.]+(만|억)원/);
 await cost.fill('0');await cost.press('Enter');await expect(status).toContainText('이사 비용으로 0만원');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.downsizeCostRate).toBe(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await resultsPanel(page);await expect(page.getByRole('region',{name:'연령대별 월 수입·지출'}).getByText(/집 줄이고 대출 (다|일부) 갚음/)).toBeVisible();
 await openDetails(page);await expect(page.getByText(/집을 줄이면서 차액으로 대출/)).toBeVisible();
});
test('editing a balance makes it this month, and only the months left are added',async({page})=>{
 const year=new Date().getFullYear();await page.clock.setFixedTime(new Date(year,11,10,12));
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const note=page.locator('#inputs-panel [data-balance-month]'),month=async()=>(await stored(page)).scenarios[0].input.balanceMonth;
 await expect(note).toContainText('올해 1월 금액으로 봅니다. 올해 1년 치');
 const age=page.getByLabel('현재 나이',{exact:true});await age.fill('41');await age.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.currentAge).toBe(41);expect(await month()).toBe(1);
 const savings=page.getByLabel('예금·현금',{exact:true});await savings.fill('4100');await savings.press('Enter');
 await expect.poll(month).toBe(12);await expect(note).toContainText('올해는 남은 1개월 치만');await expect(note.getByRole('button')).toHaveCount(0);
 const input=(await stored(page)).scenarios[0].input;await resultsPanel(page);
 await expect(page.locator('[data-success-rate]')).toHaveText(`${runMonteCarlo(input).successRate}%`);
});
test('unchanged balances can be confirmed for this month, and a reset plan starts in it',async({page})=>{
 const year=new Date().getFullYear();await page.clock.setFixedTime(new Date(year,6,10,12));
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const note=page.locator('#inputs-panel [data-balance-month]');
 await note.getByRole('button',{name:'7월 금액으로 바꾸기'}).click();await expect(note).toContainText('올해는 남은 6개월 치만');
 await page.getByRole('button',{name:'이 계획을 처음 값으로 되돌리기'}).click();
 await expect.poll(async()=>{const i=(await stored(page)).scenarios[0].input;return [i.balanceMonth,i.savingsBalance];}).toEqual([7,KR_DEFAULTS.savingsBalance]);
});
test('a new plan and a household example start in this month',async({browser,baseURL})=>{
 const context=await browser.newContext(),page=await context.newPage();await page.clock.setFixedTime(new Date(new Date().getFullYear(),6,10,12));
 await page.goto(`${baseURL}/retirement-simulator/`);const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.balanceMonth).toBe(7);
 await dialog.getByLabel('비슷한 가구의 예시로 시작 (선택)').selectOption('couple');
 for(let n=0;n<2;n++)await dialog.getByRole('button',{name:'다음',exact:true}).click();
 await expect(dialog.locator('[data-balance-month="7"]')).toBeVisible();
 await dialog.getByRole('button',{name:'계획에 반영'}).click();
 await expect.poll(async()=>{const i=(await stored(page)).scenarios[0].input;return [i.balanceMonth,i.housingMode];}).toEqual([7,'jeonse']);
 await context.close();
});
test('the late-life cut shows the resulting amount next to the living cost',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const spending=await openMore(page,'쓰는 돈');
 const cut=spending.locator('[data-field-key="lateLifeSpendingCut"]');await cut.fill('20');await cut.press('Enter');
 await expect(spending.getByText('75세부터 월 160만원',{exact:false})).toBeVisible();
 const care=spending.getByRole('switch',{name:'간병비 반영'});await expect(spending.locator('[data-field-key="careYears"]')).toBeVisible();
 await care.click();await expect(spending.locator('[data-field-key="careYears"]')).toHaveCount(0);
});
test('explanations open by pressing the question mark, without any hover text',async({page})=>{
 await page.goto('/retirement-simulator/');await expect(page.locator('[data-adjustment]').first()).toBeVisible();
 const help=page.getByRole('button',{name:'성공확률 설명',exact:true});
 // Even with the button at the very bottom of the free area, the text opens fully in view.
 await help.evaluate(el=>window.scrollBy(0,el.getBoundingClientRect().bottom-innerHeight+80));await help.click();
 const note=page.getByRole('note');await expect(note).toContainText('한 해도 돈이 모자라지 않은 비율');
 const box=await note.boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize().width);
 const bar=page.locator('[data-bottom-bar]'),limit=await bar.count()?(await bar.boundingBox()).y:page.viewportSize().height;
 await expect.poll(async()=>{const b=await note.boundingBox();return b.y+b.height<=limit;}).toBe(true);
 await page.keyboard.press('Escape');await expect(note).toHaveCount(0);await expect(help).toBeFocused();
 // It goes away when the keyboard moves on, so it never covers the next place, and it stays inside a window that is turned.
 await page.keyboard.press('Enter');await expect(note).toBeVisible();await page.keyboard.press('Tab');await expect(note).toHaveCount(0);
 await page.setViewportSize({width:768,height:1024});await page.getByRole('button',{name:'옅은 띠 설명',exact:true}).click();await expect(note).toBeVisible();
 await page.setViewportSize({width:1024,height:768});await expect(note).toBeVisible();await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBe(0);
 expect(await page.locator('[title]').count()).toBe(0);
});
test('no text is smaller than 13px and plan names are dark, with the colour only as a dot',async({page})=>{
 await page.goto('/retirement-simulator/');await compareWith(page,'지금 계획 복사해서 고치기');await resultsPanel(page);await openDetails(page);
 const tiny=()=>page.evaluate(()=>{const out=[],walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);for(let n;n=walk.nextNode();){const e=n.parentElement;if(n.textContent.trim()&&e.checkVisibility()&&!e.closest('script,style,option')&&parseFloat(getComputedStyle(e).fontSize)<13)out.push(n.textContent.trim());}return out;});
 expect(await tiny()).toEqual([]);await page.locator('footer').getByRole('button').click();await expect(page.getByRole('dialog')).toBeVisible();expect(await tiny()).toEqual([]);await page.keyboard.press('Escape');
 const names=(await planRows(page)).locator('button:first-of-type');await expect(names).toHaveCount(2);
 const tab=await page.locator('.scenario-tab').nth(1).boundingBox();expect(tab.x+tab.width).toBeLessThanOrEqual(page.viewportSize().width);   // the new plan is active and in view
 for(const n of [0,1])await expect(names.nth(n)).toHaveCSS('color','rgb(15, 23, 42)');
 const dots=await names.locator('span[aria-hidden]').evaluateAll(a=>a.map(e=>getComputedStyle(e).backgroundColor));expect(new Set(dots).size).toBe(2);
});
test('two presses of a key reach the result, and moving on with Tab never goes behind a fixed bar',async({page})=>{
 await seed(page,{retireAge:63,_sources:{retireAge:'user'}});await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);await inputPanel(page);
 // Headings go down one level at a time, and the inputs have a heading of their own.
 const levels=await page.getByRole('heading').evaluateAll(els=>els.map(e=>Number(e.tagName[1])));expect(levels[0]).toBe(1);for(let n=1;n<levels.length;n++)expect(levels[n]-levels[n-1]).toBeLessThanOrEqual(1);
 await expect(page.getByRole('heading',{level:2,name:'입력'})).toHaveCount(1);
 // Leaves the names of the places that were covered while pressing the key: it was 10 to 14 of them.
 const covered=async(from,key)=>{
  await page.locator(from).focus();const out=[];
  for(let n=0;n<40;n++){await page.keyboard.press(key);const at=await page.evaluate(()=>{const e=document.activeElement;if(!e.closest('main'))return null;const box=e.getBoundingClientRect(),header=document.querySelector('header').getBoundingClientRect().bottom,bar=document.querySelector('[data-bottom-bar]')?.getBoundingClientRect().top??innerHeight;return {name:e.getAttribute('aria-label')??(e.textContent.trim()||e.dataset.fieldKey),bad:box.top<header-1||box.bottom>bar+1};});if(!at)break;if(at.bad)out.push(at.name);}
  return out;
 };
 expect(await covered('[data-field-key="currentAge"]','Tab')).toEqual([]);expect(await covered('[data-field-key="monthlyMortgagePayment"]','Shift+Tab')).toEqual([]);
 await page.evaluate(()=>scrollTo(0,0));const skip=page.getByRole('link',{name:'결과로 건너뛰기'});await skip.focus();await expect(skip).toBeInViewport({ratio:1});await page.keyboard.press('Enter');
 await expect(page.locator('[data-headline]')).toBeFocused();await expect(page.locator('[data-headline]')).toBeInViewport({ratio:1});expect(new URL(page.url()).hash).toBe('');
 expect(await covered('[data-headline]','Tab')).toEqual([]);expect(await covered('footer button','Shift+Tab')).toEqual([]);
 await page.reload();await page.keyboard.press('Tab');await expect(skip).toBeFocused();   // the first thing on the page
});
test('fields and switches have edges that can be seen, are 44px high and say nothing until something is wrong',async({page})=>{
 await seed(page,{retireAge:63,careEnabled:false,_sources:{retireAge:'user',currentAge:'user'}});await inputPanel(page);const panel=page.locator('#inputs-panel');
 for(const name of ['나와 가족','버는 돈','쓰는 돈','가진 돈','집과 대출','물가와 시장 충격'])await openMore(page,name);
 for(const fold of await panel.getByText('슬라이더',{exact:true}).all())await fold.click();
 await expect(panel.getByRole('switch',{checked:false}).first()).toBeVisible();await expect(panel.locator('input[type="range"]')).toHaveCount(2);
 const {weak,low}=await panel.evaluate(root=>{
  const light=c=>{const [r,g,b]=c.match(/[\d.]+/g).slice(0,3).map(v=>v/255).map(v=>v<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b;},ratio=c=>1.05/(light(c)+.05),shown=e=>e.checkVisibility(),name=e=>e.getAttribute('aria-label')??(e.textContent.trim()||e.dataset.fieldKey);
  const edges=[...root.querySelectorAll('input[type="text"],select')].map(e=>[name(e),getComputedStyle(e).borderTopColor]).concat([...root.querySelectorAll('[aria-checked="false"] [data-toggle-track]')].map(e=>[name(e.parentElement),getComputedStyle(e).backgroundColor]));
  return {weak:edges.filter(([,c])=>ratio(c)<3).map(([n])=>n),low:[...root.querySelectorAll('button:not(.in-text),summary,select,input')].filter(e=>shown(e)&&e.getBoundingClientRect().height<43.5).map(name)};
 });
 expect(weak).toEqual([]);expect(low).toEqual([]);
 const sliders=await panel.locator('input[type="range"]').evaluateAll(els=>els.map(e=>[e.getBoundingClientRect().top,e.getBoundingClientRect().width/e.closest('.numeric-field').getBoundingClientRect().width]));
 expect(sliders[0][0]).toBeCloseTo(sliders[1][0],0);for(const [,share] of sliders)expect(share).toBeGreaterThan(.95);   // two fields side by side keep their lines level
 // A hint is read with its field. Only a mistake speaks up by itself.
 await expect(panel.locator('[aria-live]')).toHaveCount(0);const age=page.locator('[data-field-key="retireAge"]');await expect(panel.getByRole('alert')).toHaveCount(0);await age.fill('999');await age.press('Enter');await expect(panel.getByRole('alert')).toHaveCount(1);
});
test('a key that removes its own button leaves the focus where the work was',async({page})=>{
 await page.goto('/retirement-simulator/');await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);
 const headline=page.locator('[data-headline]'),dialog=page.getByRole('dialog'),press=async button=>{await button.focus();await page.keyboard.press('Enter');};
 // The window itself takes the focus, so its name and step are read and no button looks chosen.
 await press(page.locator('[data-example]').getByRole('button',{name:'내 값 넣기'}));await expect(dialog).toBeFocused();await expect(dialog).toHaveAccessibleName(/빠른 설정 1\/3/);
 const pay=()=>dialog.getByLabel('본인 소득',{exact:true});await press(dialog.getByRole('button',{name:'다음'}));await expect(dialog).toBeFocused();await expect(dialog).toHaveAccessibleName(/2\/3/);await pay().fill('5000');await pay().press('Enter');
 await press(dialog.getByRole('button',{name:'다음'}));await expect(dialog).toHaveAccessibleName(/3\/3/);await press(dialog.getByRole('button',{name:'계획에 반영'}));
 await expect(dialog).toHaveCount(0);await expect(headline).toBeFocused();await expect(headline).toBeInViewport({ratio:1});   // the button that opened it is gone
 await press(page.locator('[data-example]').getByRole('button',{name:'맞는 값이에요'}));await expect(page.locator('[data-example]')).toHaveCount(0);await expect(headline).toBeFocused();
 await inputPanel(page);const age=page.locator('[data-field-key="retireAge"]');await age.fill('63');await age.press('Enter');await press(page.getByRole('button',{name:'퇴직 나이 기본값 복원',exact:true}));
 await expect(age).toHaveValue(String(KR_DEFAULTS.retireAge));await expect(age).toBeFocused();
 const reset=page.getByRole('button',{name:'이 계획을 처음 값으로 되돌리기'});await press(reset);
 await press(undo(page));await expect(notice(page)).toContainText('되돌렸습니다');await expect(reset).toBeFocused();
 await press(notice(page).getByRole('button',{name:'알림 닫기'}));await expect(notice(page)).toHaveCount(0);await expect(reset).toBeFocused();
 // When the place it came from is folded away by then, the name of the plan takes the focus.
 const money=await openMore(page,'가진 돈');await press(money.getByRole('button',{name:'가진 돈 모두 기본값으로'}));await expect(notice(page)).toContainText('모두 기본값으로 바꿨습니다');await press(money.locator('summary').first());
 await press(notice(page).getByRole('button',{name:'알림 닫기'}));await expect(notice(page)).toHaveCount(0);await expect(page.locator('[data-plan-current]')).toBeFocused();
});
test('checking a longer life leaves the focus at the result and the older of the two as entered',async({page})=>{
 await seed(page,{currentAge:80,retireAge:60,selfLifeExpectancy:87,spouseCurrentAge:91,spouseRetireAge:60,spouseLifeExpectancy:95});
 const rate=page.locator('[data-success-rate]'),check=page.getByRole('button',{name:'90세로 확인'}),lives=async()=>{const {selfLifeExpectancy:self,spouseLifeExpectancy:spouse}=(await stored(page)).scenarios[0].input;return [self,spouse];};
 await expect(rate).toHaveText(/^\d+%$/);await check.focus();await page.keyboard.press('Enter');await expect(check).toBeFocused();   // it stays with the last result until the new one is there
 await expect(check).toHaveCount(0);await expect(page.locator('[data-headline]')).toBeFocused();await expect(rate).toHaveText(/^\d+%$/);expect(await lives()).toEqual([90,95]);   // 90 for both left no result: one is 91
 await inputPanel(page);const age=page.locator('[data-field-key="currentAge"]');await age.fill('86');await age.press('Enter');
 const quick=(await openMore(page,'나와 가족')).getByRole('group',{name:'계획 수명 빠른 선택'}).getByRole('button');await expect(quick).toHaveText(['90세','95세']);await expect(quick.first()).toHaveAttribute('aria-pressed','true');   // no age that has passed
 await quick.last().click();await expect.poll(lives).toEqual([95,95]);await quick.first().click();await expect.poll(lives).toEqual([90,95]);await expect(page.locator('#results-panel')).not.toContainText('입력을 먼저 고쳐 주세요');
});
test('sentences are 14px or larger, and a wide screen gives the inputs a third',async({page},info)=>{
 await page.goto('/retirement-simulator/');await expect(page.locator('[data-adjustment]')).toHaveCount(3);
 // 13px is left for sources, the key of a chart and the small second lines of a table. It was 77% of the inputs and 67% of the results.
 const small=sel=>page.evaluate(sel=>{let small=0,all=0;const walk=document.createTreeWalker(document.querySelector(sel),NodeFilter.SHOW_TEXT);for(let n;n=walk.nextNode();){const e=n.parentElement,c=n.textContent.trim().length;if(!c||!e.checkVisibility()||e.closest('script,style,option,.sr-only'))continue;all+=c;if(parseFloat(getComputedStyle(e).fontSize)<14)small+=c;}return small/all;},sel);
 expect(await small('#results-panel')).toBeLessThanOrEqual(.45);
 for(const sel of ['[data-headline]','[data-chance-scope]','[data-fact] > p:last-child','[data-adjustment] p'])for(const size of await page.locator(sel).evaluateAll(els=>els.map(e=>parseFloat(getComputedStyle(e).fontSize))))expect(size,sel).toBeGreaterThanOrEqual(14);
 await inputPanel(page);expect(await small('#inputs-panel')).toBeLessThanOrEqual(.1);
 for(const name of ['나와 가족','버는 돈','쓰는 돈','가진 돈','집과 대출','물가와 시장 충격'])await openMore(page,name);
 expect(await small('#inputs-panel')).toBeLessThanOrEqual(.1);
 if(info.project.name==='desktop')expect((await page.locator('[data-inputs-box]').boundingBox()).width).toBeGreaterThanOrEqual(380);   // 297 before
});
test('on a low screen, turned or zoomed in, the fixed bars leave the page free',async({page})=>{
 for(const [width,height] of [[720,450],[844,390],[320,256]]){   // 1440 at 200%, a phone on its side, 1280 at 400%
  await page.setViewportSize({width,height});await page.goto('/retirement-simulator/');await expect(page.locator('[data-success-rate]')).toHaveText(/^\d+%$/);
  const bar=page.locator('[data-bottom-bar]');
  for(const view of ['결과','입력']){
   await bar.getByRole('tab',{name:view,exact:true}).click();await page.evaluate(()=>scrollTo(0,300));
   const header=await page.locator('header').boundingBox(),fixed=Math.max(0,header.y+header.height)+(await bar.boundingBox()).height;expect(fixed/height,`${width}×${height} ${view}`).toBeLessThanOrEqual(.2);   // it was 37 to 75%
   for(const tab of await bar.getByRole('tab').all())expect((await tab.boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
  const text=bar.getByText(/^성공확률/);await expect(text).toBeVisible();expect((await text.boundingBox()).y).toBeGreaterThanOrEqual((await bar.boundingBox()).y);
  const card=await page.locator('[data-inputs-box]').evaluate(el=>[el.clientHeight,el.scrollHeight]);expect(card[0]).toBeGreaterThanOrEqual(card[1]-1);   // nothing hangs out of the card
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
 await page.setViewportSize({width:1280,height:450});await page.goto('/retirement-simulator/');await page.evaluate(()=>scrollTo(0,300));
 const box=await page.locator('[data-inputs-box]').boundingBox();expect(box.y).toBeLessThanOrEqual(20);expect(box.y+box.height).toBeLessThanOrEqual(450);
});
test('on a narrow screen a plan is renamed in the header, without leaving its result',async({page})=>{
 test.skip(page.viewportSize().width>=1024);   // there the box with the name is always in view
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const name=page.getByLabel('계획 이름',{exact:true}),current=page.locator('[data-plan-current]'),low=()=>page.locator('header').evaluate(el=>el.offsetHeight),height=await low();
 const start=async()=>{await page.getByRole('button',{name:'더보기',exact:true}).click();await page.getByRole('group',{name:'더보기 메뉴'}).getByRole('button',{name:'계획 이름 바꾸기'}).click();await expect(name).toBeFocused();};
 await start();expect(await low()).toBe(height);await page.keyboard.type('우리 집');await page.keyboard.press('Enter');   // the old name is selected, so typing replaces it
 await expect(current).toHaveText('우리 집');await expect(current).toBeFocused();await expect(page.locator('[data-headline]')).toBeInViewport();await expect.poll(async()=>(await stored(page)).scenarios[0].name).toBe('우리 집');
 await start();await page.keyboard.type('다른 이름');await page.keyboard.press('Escape');await expect(current).toHaveText('우리 집');await expect(current).toBeFocused();
 await start();await page.keyboard.type('나중 집');await page.locator('[data-headline]').click();await expect(current).toHaveText('나중 집');   // so does leaving the field
});
test('narrow screens keep a low header and switch views from the bottom',async({page})=>{
 test.skip(page.viewportSize().width>=1024);
 await page.goto('/retirement-simulator/');
 expect((await page.locator('header').boundingBox()).height).toBeLessThanOrEqual(100);
 const bar=page.locator('[data-bottom-bar]'),results=bar.getByRole('tab',{name:'결과',exact:true}),inputs=bar.getByRole('tab',{name:'입력',exact:true});
 const box=await bar.boundingBox();expect(Math.round(box.y+box.height)).toBe(page.viewportSize().height);
 await results.focus();await page.keyboard.press('ArrowRight');await expect(inputs).toBeFocused();await expect(inputs).toHaveAttribute('aria-selected','true');
 await expect(page.locator('#inputs-panel')).toBeVisible();await expect(bar).toContainText(/성공확률 \d+% · (높은 편|경계|위험)/);
 // The bar never covers the last control.
 await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
 const last=await page.getByRole('button',{name:'이 계획을 처음 값으로 되돌리기'}).boundingBox();expect(last.y+last.height).toBeLessThanOrEqual((await bar.boundingBox()).y);
});
test('the line under the inputs says the chance and only what is wrong',async({page})=>{
 test.skip(page.viewportSize().width>=1024);
 await seed(page,{},{retireAge:53},{retirementLivingCost:100,bridgeLivingCost:100,savingsBalance:50000});await inputPanel(page);const line=page.locator('[data-bottom-bar] p');
 await expect(line).toHaveText(/^성공확률 \d+% · 위험$/);
 await pickPlan(page,1);await expect(line).toHaveText(/^성공확률 \d+% · 위험 · \d+세부터 부족$/);
 await pickPlan(page,2);await expect(line).toHaveText(/^성공확률 \d+% · 높은 편 · 최소 생활비보다 적음$/);
 expect((await line.boundingBox()).height).toBeLessThan(30);   // one line, also on a phone
});
test('every plan can be seen and opened without moving anything sideways',async({page})=>{
 await seed(page,{},{retireAge:63},{retireAge:65},{bridgeLivingCost:230,retirementLivingCost:230});const long='아주 긴 이름을 붙인 계획도 다른 계획을 화면 밖으로 밀어내지 않는다';
 await page.evaluate(name=>{const s=JSON.parse(localStorage.getItem('retirement-sim-v5'));s.scenarios.forEach((p,n)=>{p.name=`${n} ${name}`;});localStorage.setItem('retirement-sim-v5',JSON.stringify(s));},long);await page.reload();
 const current=page.locator('[data-plan-current]'),narrow=page.viewportSize().width<1024;if(!narrow)await page.setViewportSize({width:1024,height:800});
 await expect(current).toHaveText(narrow?/^계획 고르기: 0 .+성공확률 \d+%계획 4개 ▾$/:/^0 /);
 const rows=await planRows(page),{width}=page.viewportSize();await expect(rows).toHaveCount(4);
 for(const n of [0,1,2,3]){const box=await rows.nth(n).boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width);await expect(rows.nth(n)).toBeInViewport({ratio:1});await expect(rows.nth(n).locator('[data-plan-status]')).toHaveText(/\d+%$/);}
 expect(await page.evaluate(()=>[...document.querySelectorAll('header, header *')].filter(e=>/auto|scroll/.test(getComputedStyle(e).overflowX)&&e.scrollWidth>e.clientWidth).length)).toBe(0);
 for(const b of await rows.getByRole('button').all())expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
 if(narrow){await page.keyboard.press('Escape');await expect(rows).toHaveCount(0);await expect(current).toBeFocused();}
 await pickPlan(page,3);await expect.poll(async()=>(await stored(page)).activeId).toBe('p3');await expect(current).toHaveText(/3 /);
 // Down to one plan: nothing left to choose from, only its name.
 for(const n of [3,2,1])await (await planRows(page)).getByRole('button',{name:`${n} ${long} 삭제`}).click();
 await expect(current).toHaveText(`0 ${long}`);await expect(page.getByRole('button',{name:/^계획 고르기|삭제$/})).toHaveCount(0);
});
test('phones find the assumptions in the more menu',async({page})=>{
 await page.goto('/retirement-simulator/');
 if(page.viewportSize().width<640){await page.getByRole('button',{name:'더보기',exact:true}).click();await page.getByRole('group',{name:'더보기 메뉴'}).getByRole('button',{name:'ⓘ 가정'}).click();}
 else await page.locator('header').getByRole('button',{name:'ⓘ 가정'}).click();
 const dialog=page.getByRole('dialog');await expect(dialog.getByRole('heading',{name:/모델 가정/})).toBeVisible();
 expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});

async function seed(page,...patches){
 await page.addInitScript(inputs=>{if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');localStorage.setItem('retirement-sim-v5',JSON.stringify({scenarios:inputs.map((input,n)=>({id:`p${n}`,name:`계획 ${n}`,color:['#2563eb','#ea580c','#059669','#86198f'][n],input})),activeId:'p0'}));}},patches.map(patch=>({...KR_DEFAULTS,...patch})));
 await page.goto('/retirement-simulator/');
}
// 화면이 그려질 때마다 결과의 상태를 적어 둔다. 잠깐 비거나 움직인 것도 놓치지 않는다
async function watch(page){
 await page.evaluate(()=>{
  window.frames=[];const $=s=>document.querySelector(s),busy=name=>$(`section[aria-label="${name}"]`).getAttribute('aria-busy')==='true';
  const tick=()=>{window.frames.push({plan:$('[data-plan-current]')?.textContent??'',rate:$('[data-success-rate]')?.textContent??null,head:$('[data-headline]')?.textContent??'',green:$('section[aria-label="결론"]').classList.contains('bg-emerald-50'),busy:busy('결론'),marked:!!$('section[aria-label="결론"] [data-recalculating]'),
   cards:document.querySelectorAll('[data-adjustment]').length,cardsBusy:busy('조정해 보기'),pressable:document.querySelectorAll('[data-adjustment] button:not(:disabled),[data-rework] button:not(:disabled)').length,
   workBusy:busy('퇴직 후 일하기'),chart:Math.round($('section[aria-label="자산 그래프"]').getBoundingClientRect().top+scrollY)});window.watching=requestAnimationFrame(tick);};
  tick();
 });
 return async()=>{await expect(page.locator('#results-panel [aria-busy="true"]')).toHaveCount(0);return page.evaluate(()=>{cancelAnimationFrame(window.watching);return window.frames;});};
}
const moved=frames=>Math.max(...frames.map(f=>f.chart))-Math.min(...frames.map(f=>f.chart));
test('changing a value keeps the last result in place, marked as being recalculated, until the new one is ready',async({page})=>{
 await seed(page,{selfLifeExpectancy:85,spouseLifeExpectancy:85});await expect(page.locator('[data-rework]')).toHaveCount(2);
 const rate=page.locator('[data-success-rate]'),old=await rate.textContent(),now=`${runMonteCarlo(normalizeInput(KR_DEFAULTS)).successRate}%`;expect(now).not.toBe(old);
 const done=await watch(page);await page.getByRole('button',{name:'90세로 확인'}).click();await expect(rate).toHaveText(now);const frames=await done();
 const waiting=frames.filter(f=>f.busy);expect(waiting.length).toBeGreaterThan(3);expect(waiting.every(f=>f.marked&&f.rate===old)).toBe(true);   // no empty box, and no old number without the mark
 expect(frames.filter(f=>!f.busy).every(f=>!f.marked)).toBe(true);
 expect(frames.every(f=>f.cards===3)).toBe(true);expect(frames.filter(f=>f.cardsBusy&&f.workBusy).every(f=>f.pressable===0)).toBe(true);   // old suggestions stay but cannot be used
 expect(moved(frames)).toBeLessThanOrEqual(100);   // it was 215px on a wide screen and 900px on a phone, four times per change
});
test('the last result keeps the marks of its own input, so it never looks good or mine for a moment',async({page})=>{
 await seed(page,{monthlyMortgagePayment:0,savingsBalance:6000},{});const rate=page.locator('[data-success-rate]'),head=page.locator('[data-headline]');
 const type=async(key,value)=>{await inputPanel(page);const field=page.locator(`[data-field-key="${key}"]`);await field.fill(value);const done=await watch(page);await field.press('Enter');const frames=await done(),waiting=frames.filter(f=>f.busy);expect(waiting.length).toBeGreaterThan(3);return waiting;};
 // A loan that nobody repays gives a rate that is too good, so it is not green, also not while the repaired value is counted.
 await expect(rate).toHaveText(/^(9\d|100)%$/);const before=await rate.textContent();
 const repaired=await type('monthlyMortgagePayment','80');expect(repaired.every(f=>f.rate===before&&!f.green)).toBe(true);await expect(rate).not.toHaveText(before);
 // The example stays an example until the first own number has its own result.
 await resultsPanel(page);await pickPlan(page,1);await expect(head).toContainText('예시 가구는');await expect(rate).toHaveText(/^\d+%$/);
 const mine=await type('currentAge','42');expect(mine.every(f=>f.head.includes('예시 가구는'))).toBe(true);await expect(head).not.toContainText('예시 가구는');
});
test('opening another plan shows its own numbers at once and never those of the plan before it',async({page})=>{
 await seed(page,{},{retireAge:65});await expect(page.locator('[data-rework]')).toHaveCount(2);await expect((await planRows(page)).locator('[data-plan-status]')).toHaveText([/%$/,/%$/]);
 const rates=[{},{retireAge:65}].map(p=>`${runMonteCarlo(normalizeInput({...KR_DEFAULTS,...p})).successRate}%`);expect(rates[0]).not.toBe(rates[1]);
 const done=await watch(page);await pickPlan(page,1);await expect(page.locator('[data-adjustment]')).toHaveCount(3);const frames=await done();
 const second=frames.filter(f=>f.plan.includes('계획 1'));expect(second.length).toBeGreaterThan(3);
 expect(second.every(f=>f.rate===rates[1]&&!f.busy)).toBe(true);expect(second.filter(f=>f.cardsBusy).every(f=>f.cards===0)).toBe(true);
 expect(moved(frames.filter(f=>f.cardsBusy||f.workBusy||f.plan.includes('계획 0')))).toBeLessThanOrEqual(100);
});
test('an amount in the work card makes a plan with exactly the rate it shows',async({page})=>{
 await seed(page,{postRetireWorkUntilAge:70});
 const card=page.getByRole('region',{name:'퇴직 후 일하기'}),early=card.locator('[data-rework="55"]');
 await expect(card.locator('[data-rework]')).toHaveCount(2);await openWork(page);await expect(early).toContainText('배우자는 계획대로 일한다고 봅니다');
 await expect(early.getByRole('columnheader')).toHaveText(['목표','65세까지 일하면','70세까지 일하면']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
 for(const b of await card.getByRole('button').all())expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
 const pick=early.getByRole('row',{name:/^80%/}).getByRole('button',{name:/70세까지/}),name=await pick.getAttribute('aria-label');
 const [,income,rate]=name.match(/^월 약 (\d+)만원, 70세까지 벌어 성공확률 (\d+)%인 계획 만들기$/);
 await pick.focus();await page.keyboard.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(2);
 const plans=(await stored(page)).scenarios;expect(plans[0].input.retireAge).toBe(60);
 expect(plans[1].name).toBe(`55세 퇴직 · 70세까지 월 ${income}만원`);
 expect(plans[1].input).toMatchObject({retireAge:55,spouseRetireAge:KR_DEFAULTS.spouseRetireAge,postRetireSideIncome:Number(income),postRetireWorkUntilAge:70});
 await expect(page.locator('[data-success-rate]')).toHaveText(`${rate}%`);
});
test('the work card is calculated last, follows the newest input and is finished when a plan is opened again',async({page})=>{
 await seed(page,{retireAge:58},{retireAge:57});
 const card=page.getByRole('region',{name:'퇴직 후 일하기'}),tab=n=>({click:()=>pickPlan(page,n)});
 await expect(page.locator('[data-adjustment]')).toHaveCount(3);await expect(card.getByRole('status')).toContainText('계산하는 중');await openWork(page);
 await tab(1).click();await expect(card.locator('[data-rework="57"]')).toBeVisible();await expect(card.locator('[data-rework="58"]')).toHaveCount(0);
 await tab(0).click();await expect(page.locator('[data-adjustment]')).toHaveCount(3);
 await expect(card.locator('[data-rework="58"]')).toBeVisible();await expect(card.locator('[data-rework="57"]')).toHaveCount(0);
});
test('the work card disappears once the age to stop working has passed',async({page})=>{
 await seed(page,{currentAge:66,retireAge:60});await expect(page.locator('[data-adjustment]').first()).toBeVisible();
 await expect(page.getByRole('region',{name:'퇴직 후 일하기'})).toHaveCount(0);
});
test('work after a late retirement can be entered, and clearing the age follows the pension again',async({page})=>{
 await seed(page,{retireAge:68});await inputPanel(page);const income=await openMore(page,'버는 돈');
 const amount=income.getByLabel('퇴직 후 일해서 버는 월 소득',{exact:true}),until=income.getByLabel('몇 세까지 일할지',{exact:true});
 await expect(until).toHaveValue('65');await expect(income).toContainText('68세보다 늦어야');
 await amount.fill('150');await amount.press('Enter');await until.fill('72');await until.press('Enter');
 await expect(income).toContainText('72세가 되기 전까지 번다고 봅니다');await expect(income).toContainText('약 519만원 이상이면 연금이 깎일 수 있지만');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.postRetireWorkUntilAge).toBe(72);
 await resultsPanel(page);await expect(page.locator('[data-age-band="72"]')).toContainText('72세 퇴직 후 일 그만두기');await expect(page.locator('[data-age-band="68"]')).toContainText('일하면서 연금');
 await inputPanel(page);await income.getByRole('button',{name:'몇 세까지 일할지 기본값 복원',exact:true}).click();
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.postRetireWorkUntilAge).toBe(null);await expect(until).toHaveValue('65');
});
test('a plan made from the work card is renamed when its values change, and a name typed in stays',async({page})=>{
 await seed(page,{});
 await expect(page.locator('[data-rework]')).toHaveCount(2);await openWork(page);
 await page.getByRole('region',{name:'퇴직 후 일하기'}).locator('[data-rework="60"]').getByRole('button',{name:/65세까지/}).last().click();
 const tab=page.locator('[data-plan-current]'),name=async()=>(await stored(page)).scenarios[1]?.name;
 await expect.poll(name).toMatch(/^65세까지 월 \d+만원$/);
 await inputPanel(page);const income=await openMore(page,'버는 돈');
 const amount=income.getByLabel('퇴직 후 일해서 버는 월 소득',{exact:true}),until=income.getByLabel('몇 세까지 일할지',{exact:true}),retire=page.getByLabel('퇴직 나이',{exact:true});
 await amount.fill('150');await amount.press('Enter');await until.fill('70');await until.press('Enter');
 await expect.poll(name).toBe('70세까지 월 150만원');await expect(tab).toContainText('70세까지 월 150만원');
 await retire.fill('55');await retire.press('Enter');await expect.poll(name).toBe('55세 퇴직 · 70세까지 월 150만원');
 await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('retirement-sim-v5'));s.scenarios[1].name='내 계획';localStorage.setItem('retirement-sim-v5',JSON.stringify(s));});
 await page.reload();await inputPanel(page);await openMore(page,'버는 돈');await amount.fill('200');await amount.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[1].input.postRetireSideIncome).toBe(200);expect(await name()).toBe('내 계획');
});
test('the success rate says what it leaves out',async({page})=>{
 await seed(page,{},{homePensionEnabled:true});const scope=page.locator('[data-chance-scope]');
 await expect(scope).toHaveText('투자 수익률만 해마다 바꿔 보고 끝까지 버틴 비율입니다. 집은 쓰지 않았습니다.');
 await page.getByRole('button',{name:'성공확률 설명',exact:true}).click();await expect(page.getByRole('note')).toContainText('수명, 물가, 소득, 간병은 넣은 값대로 고정했습니다.');await page.keyboard.press('Escape');
 await pickPlan(page,1);await expect(scope).toBeVisible();await expect(scope).not.toContainText('집은');
});
