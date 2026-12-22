import {test,expect} from '@playwright/test';
import {KR_DEFAULTS} from '../../src/model/defaults.js';
import {normalizeInput} from '../../src/state/migration.js';
import {runScenarioBand} from '../../src/model/scenarios.js';
import {runMonteCarlo} from '../../src/model/monteCarlo.js';
import {ASSUMPTIONS} from '../../src/model/assumptions.js';
const base={id:'base',name:'기본 계획',color:'#3b82f6',input:KR_DEFAULTS};
test.beforeEach(async({page})=>{
 await page.addInitScript(({base,version})=>{
  if(!localStorage.getItem('retirement-sim-v5'))localStorage.setItem('retirement-sim-v5',JSON.stringify({scenarios:[base],activeId:'base'}));
  localStorage.setItem('retirement-sim-assumptions-version',version);
 },{base,version:ASSUMPTIONS.version});
});
async function inputPanel(page){const tab=page.getByRole('tab',{name:'입력',exact:true});if(await tab.isVisible())await tab.click();const full=page.getByRole('button',{name:'전체',exact:true});if(await full.isVisible())await full.click();}
async function resultsPanel(page){const tab=page.getByRole('tab',{name:'결과',exact:true});if(await tab.isVisible())await tab.click();}
async function stored(page){return page.evaluate(()=>JSON.parse(localStorage.getItem('retirement-sim-v5')));}
test('old URL preserves settings, query and fragment and boots the built app',async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/retirement_simulator.html?source=legacy#plan');
 await expect(page).toHaveURL(/retirement-simulator\/\?source=legacy#plan/);
 await expect(page.getByRole('heading',{name:'은퇴 현금흐름 시뮬레이터'})).toBeVisible();
 await expect(page.getByText('이 모델의 표본에서', {exact:false})).toBeVisible();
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
 const profile=page.locator('#inputs-panel details').filter({has:page.locator('summary').filter({hasText:/프로필/})}).first();
 if(!(await profile.locator(':scope > summary').isVisible())) throw new Error('프로필 섹션을 찾을 수 없습니다');
 if(!(await profile.evaluate(el=>el.open))) await profile.locator(':scope > summary').click();
 await expect(page.locator('[data-field-key="retireAge"]')).toHaveValue('62');
});
test('money precision and 억원 units round trip without slider-step rounding',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const section=page.locator('#inputs-panel details').filter({has:page.locator('summary').filter({hasText:/자산/})}).first();
 await section.locator(':scope > summary').click();
 const money=page.getByLabel('저축성 자산 (예금·MMF 등)',{exact:true});
 await money.fill('1234.56');await money.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.savingsBalance).toBe(1234.56);
 await page.locator('[data-unit-key="savingsBalance"]').selectOption('10000');
 const savings=page.locator('[data-field-key="savingsBalance"]');await savings.fill('.5');await savings.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.savingsBalance).toBe(5000);
});
test('wizard resumes and selectively merges settings without an automatic comparison',async({page})=>{
 await page.goto('/retirement-simulator/');await page.getByRole('button',{name:'🪄 빠른 설정'}).click();
 let dialog=page.getByRole('dialog');await dialog.getByLabel('희망 퇴직 나이',{exact:true}).fill('63');await dialog.getByLabel('희망 퇴직 나이',{exact:true}).press('Enter');
 await dialog.getByRole('button',{name:'다음',exact:true}).click();
 await dialog.getByRole('button',{name:'빠른 설정 닫기'}).click();await page.reload();
 await page.getByRole('button',{name:'🪄 빠른 설정'}).click();dialog=page.getByRole('dialog');await expect(dialog.getByText(/2\/5 · 가구 상황/)).toBeVisible();
 for(let n=0;n<3;n++)await dialog.getByRole('button',{name:'다음',exact:true}).click();
 await dialog.getByRole('button',{name:'계획에 반영'}).click();await expect(dialog).not.toBeVisible();
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.retireAge).toBe(63);
 expect((await stored(page)).scenarios).toHaveLength(1);
 expect((await stored(page)).scenarios[0].input.investmentReturnRate).toBe(6);
});
test('wizard prevents invalid ages and traps keyboard focus',async({page})=>{
 await page.goto('/retirement-simulator/');await page.getByRole('button',{name:'🪄 빠른 설정'}).click();const dialog=page.getByRole('dialog');
 const age=dialog.getByLabel('희망 퇴직 나이',{exact:true});await age.fill('80');await age.press('Enter');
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
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'JSON 백업 내보내기'}).click();expect((await download).suggestedFilename()).toBe('retirement-scenarios.json');
});
test('diagnosis creates a comparison and stays within the mobile viewport',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const panel=page.getByRole('region',{name:'위험 원인과 조정 범위'});await expect(panel).toBeVisible();
 await panel.getByRole('button',{name:'비교 시나리오 만들기'}).first().click();
 await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(2);
 expect((await stored(page)).scenarios[0].input.retireAge).toBe(60);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});
test('shock diagnosis creates a comparison whose primary result applies the shock',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const panel=page.getByRole('region',{name:'위험 원인과 조정 범위'}),shock=panel.getByText('퇴직 초기 시장 충격',{exact:true}).locator('..');
 await shock.getByRole('button',{name:'비교 시나리오 만들기'}).click();
 await expect.poll(async()=>(await stored(page)).scenarios[1]?.input.projectionStress).toBe(true);
 expect((await stored(page)).scenarios[0].input.projectionStress).not.toBe(true);
 const input=normalizeInput({...KR_DEFAULTS,projectionStress:true,stressTest:'severe'}),expected=runScenarioBand(input).mid,mc=runMonteCarlo(input);
 await expect(page.getByText(new RegExp(`선택한 시장 충격을 반영한 경로.*준비율 ${expected.readinessRatio}%`))).toBeVisible();
 await expect(page.getByText(/성공확률 —/).locator('..').getByText(`${mc.successRate}%`,{exact:true})).toBeVisible();
 await expect(page.getByText(/기본 결과·그래프·성공 비율에 시장 충격/)).toBeVisible();await page.reload();await expect(page.getByText(/기본 결과·그래프·성공 비율에 시장 충격/)).toBeVisible();
});
test('hidden invalid wizard fields do not block other steps or household choices',async({page})=>{
 await page.goto('/retirement-simulator/');await page.getByRole('button',{name:'🪄 빠른 설정'}).click();
 const dialog=page.getByRole('dialog'),next=dialog.getByRole('button',{name:'다음',exact:true});await next.click();
 const spouse=dialog.getByRole('switch',{name:'배우자 있음'});if(await spouse.getAttribute('aria-checked')==='false')await spouse.click();
 const age=dialog.getByLabel('배우자 퇴직 나이',{exact:true});await age.fill('');await age.press('Tab');await expect(next).toBeDisabled();await expect(age).toHaveValue('');
 await spouse.click();await expect(next).toBeEnabled();await next.click();
 const salary=dialog.getByLabel('본인 소득 연봉',{exact:true});await salary.fill('');await salary.press('Tab');await expect(next).toBeDisabled();
 await dialog.getByRole('button',{name:'이전',exact:true}).click();await expect(next).toBeEnabled();await next.click();await expect(next).toBeEnabled();
 await dialog.getByLabel('국민연금 예상액',{exact:false}).selectOption('manual');
 const pension=dialog.getByLabel('본인 예상 국민연금 (월)',{exact:true});await pension.fill('');await pension.press('Tab');await expect(next).toBeDisabled();
 await dialog.getByLabel('국민연금 예상액',{exact:false}).selectOption('auto');await expect(next).toBeEnabled();
});
test('field and section resets restore default provenance',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const age=page.locator('[data-field-key="retireAge"]');await age.fill('63');await age.press('Enter');await expect.poll(async()=>(await stored(page)).scenarios[0].input._sources.retireAge).toBe('user');
 await page.getByRole('button',{name:'퇴직 나이 기본값 복원',exact:true}).click();await expect.poll(async()=>(await stored(page)).scenarios[0].input._sources.retireAge).toBeUndefined();await expect(age).toHaveValue(String(KR_DEFAULTS.retireAge));
 const section=page.locator('#inputs-panel details').filter({has:page.locator('summary').filter({hasText:/자산/})}).first();await section.locator(':scope > summary').click();
 const savings=page.locator('[data-field-key="savingsBalance"]');await savings.fill('1234');await savings.press('Enter');await section.getByRole('button',{name:'자산 기본값 복원',exact:true}).click();
 await expect(savings).toHaveValue(String(KR_DEFAULTS.savingsBalance));await expect.poll(async()=>(await stored(page)).scenarios[0].input._sources.savingsBalance).toBeUndefined();
});
test('repeated imports can be exported and the complete backup restored',async({page})=>{
 await page.goto('/retirement-simulator/');
 const plans=Array.from({length:6},(_,n)=>({...base,id:`import-${n}`,name:`복원 ${n}`})),file={name:'plans.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({scenarios:plans}))};
 await page.locator('input[type="file"]').setInputFiles(file);await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(7);
 await page.locator('input[type="file"]').setInputFiles(file);await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(13);
 const downloaded=page.waitForEvent('download');await page.getByRole('button',{name:'JSON 백업 내보내기'}).click();const download=await downloaded,stream=await download.createReadStream(),chunks=[];
 for await(const chunk of stream)chunks.push(chunk);const buffer=Buffer.concat(chunks);expect(JSON.parse(buffer.toString()).scenarios).toHaveLength(13);
 await page.evaluate(()=>{localStorage.removeItem('retirement-sim-v5');});await page.reload();await page.locator('input[type="file"]').setInputFiles({name:'restored.json',mimeType:'application/json',buffer});
 await expect.poll(async()=>(await stored(page)).scenarios.length).toBe(14);
});
test('branch Pages entry serves compiled modules with JavaScript MIME types',async({page,request})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/published-retirement-simulator/');
 await expect(page.getByRole('heading',{name:'은퇴 현금흐름 시뮬레이터'})).toBeVisible();
 await expect(page.getByText('이 모델의 표본에서',{exact:false})).toBeVisible();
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
 await dialog.getByRole('button',{name:'다음',exact:true}).click();
 const spouse=dialog.getByLabel('배우자 현재 나이',{exact:true});await spouse.fill('39');await spouse.press('Enter');
 await expect(dialog.locator('[data-birth-year-for="spouseCurrentAge"]')).toContainText(`${year-39}년생`);
 await expect(dialog.locator('[data-birth-year-for="spouseCurrentAge"]')).toContainText('생일 미반영');
 await dialog.getByRole('button',{name:'빠른 설정 닫기'}).click();
});

test('median reference discloses household units, source dates and illustrative allocation',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const reference=page.locator('#inputs-panel details').filter({has:page.getByText('중위 수준 참고 기본값 · 출처와 예시 가정',{exact:true})});
 await reference.locator(':scope > summary').click();
 await expect(reference).toContainText('2024년 세전 연 5,800만원');
 await expect(reference).toContainText('23,860만원');
 await expect(reference).toContainText('각 개인·자산 항목의 중위값은 아닙니다');
 await expect(reference.getByRole('link',{name:/보통사람 금융생활 보고서 2024/})).toHaveAttribute('href',/notice_20240417\.pdf/);
});

test('quick editor uses one monthly net income field and an explicit child cost preview',async({page})=>{
 await page.goto('/retirement-simulator/');
 const tab=page.getByRole('tab',{name:'입력',exact:true});if(await tab.isVisible())await tab.click();
 const quick=page.getByRole('button',{name:'간편',exact:true});await expect(quick).toHaveAttribute('aria-pressed','true');
 const income=page.getByLabel('본인 세후 월급',{exact:true});
 await income.fill('600');await income.press('Enter');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.selfCurrentSalary).toBe(7200);
 const working=page.getByLabel('근로기 월 생활비',{exact:true});await working.fill('270');await working.press('Enter');
 await page.getByRole('button',{name:'근로기 생활비와 같게 설정'}).click();
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.bridgeLivingCost).toBe(270);
 await expect(page.getByText('자녀비 자동 추가',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'전체',exact:true}).click();
 const salarySection=page.locator('#inputs-panel details').filter({has:page.locator('summary').filter({hasText:/소득/})}).first();
 if(!(await salarySection.evaluate(el=>el.open)))await salarySection.locator(':scope > summary').click();
 await expect(page.getByLabel('본인 소득 연봉',{exact:true})).toBeVisible();
 await expect(page.getByLabel('본인 소득 월급',{exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'월급 입력'}).first().click();
 await expect(page.getByLabel('본인 소득 월급',{exact:true})).toBeVisible();
 await expect(page.getByLabel('본인 소득 연봉',{exact:true})).toHaveCount(0);
 await page.reload();await inputPanel(page);
 await expect(page.getByRole('button',{name:'전체',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.selfCurrentSalary).toBe(7200);
});

test('wizard household starter is only applied on final confirmation',async({page})=>{
 await page.goto('/retirement-simulator/');
 await page.getByRole('button',{name:'🪄 빠른 설정'}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByLabel('가구 예시 프리셋').selectOption('two-children');
 await expect(dialog.getByLabel('희망 퇴직 나이',{exact:true})).toHaveValue('60');
 expect((await stored(page)).scenarios[0].input.children).toHaveLength(1);
 for(let n=0;n<4;n++)await dialog.getByRole('button',{name:'다음',exact:true}).click();
 await expect(dialog).toContainText('전체 설정을 현재 계획에 적용합니다');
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
  await page.reload();await expect(page.getByText('이 모델의 표본에서',{exact:false})).toBeVisible();await expect(notice).toHaveCount(0);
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
 await expect(page.getByLabel('주택 평가액',{exact:true})).toHaveValue(String(KR_DEFAULTS.housePrice));
 await expect(page.getByLabel('대출 잔액',{exact:true})).toHaveValue(String(KR_DEFAULTS.mortgageBalance));
});

test('an already retired plan shows current assets and no advice about the retirement age',async({page})=>{
 await page.addInitScript(input=>localStorage.setItem('retirement-sim-v5',JSON.stringify({scenarios:[{id:'base',name:'은퇴한 계획',color:'#3b82f6',input}],activeId:'base'})),{...KR_DEFAULTS,currentAge:62,retireAge:58,children:[],spouseEnabled:false});
 await page.goto('/retirement-simulator/');
 await expect(page.getByText('현재 금융자산',{exact:true}).first()).toBeVisible();
 await expect(page.getByText('퇴직 시 금융자산',{exact:true})).toHaveCount(0);
 await expect(page.getByText('지금부터 시장 충격',{exact:true})).toBeVisible();
 await expect(page.getByText('퇴직 연령 탐색',{exact:true})).toHaveCount(0);
 await expect(page.getByText('생활비 비교',{exact:false}).first()).toBeVisible();
 await expect(page.getByText('은퇴 시점 비교',{exact:false})).toHaveCount(0);
 await inputPanel(page);
 await expect(page.locator('[data-field-key="retireAge"]')).toHaveValue('58'); // a changed field has a mark in its label
 await expect(page.getByText('이미 은퇴한 계획으로 계산합니다.',{exact:false}).first()).toBeVisible();
});

test('toggles keep a 44px target around a normally shaped track',async({page})=>{
 await page.goto('/retirement-simulator/');await page.getByRole('button',{name:'🪄 빠른 설정'}).click();
 const dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'다음',exact:true}).click();
 const toggle=dialog.getByRole('switch',{name:'배우자 있음'});await expect(toggle).toBeVisible();
 const hit=await toggle.boundingBox(),track=await toggle.locator('[data-toggle-track]').boundingBox();
 expect(hit.width).toBeGreaterThanOrEqual(44);expect(hit.height).toBeGreaterThanOrEqual(44);
 expect([track.width,track.height]).toEqual([40,24]);
 const before=await toggle.getAttribute('aria-checked');await toggle.click();
 await expect(toggle).toHaveAttribute('aria-checked',before==='true'?'false':'true');
});
test('the loan area stays at zero after the loan ends',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 const chart=page.getByRole('img',{name:'자산 구성 변화 차트'});await chart.scrollIntoViewIfNeeded();
 const line=chart.locator('path.recharts-area-curve[stroke="#dc2626"]');await expect(line).toHaveCount(1);
 // Animation draws the curve progressively, so read the finished path.
 await expect.poll(async()=>{
  const zero=await chart.locator('.recharts-yAxis .recharts-cartesian-axis-tick').evaluateAll(ticks=>{const t=ticks.find(x=>x.textContent.trim()==='0'||x.textContent.trim()==='0만');return t?Number(t.querySelector('line').getAttribute('y1')):null;});
  const ys=(await line.getAttribute('d')).match(/-?\d+(?:\.\d+)?/g).map(Number).filter((_,i)=>i%2===1);
  return zero!==null&&Math.min(...ys)>=zero-0.5;
 }).toBe(true);
});
test('the comparison tab badge shows readiness in percentage points',async({page})=>{
 await page.goto('/retirement-simulator/');await resultsPanel(page);
 await page.getByRole('button',{name:'+ 비교'}).click();
 await expect(page.locator('[data-readiness-delta]').first()).toHaveText(/^[+−-]?\d+%p$/);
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
 await expect(page.getByText('이 모델의 표본에서',{exact:false})).toBeVisible();await expect(notice).toHaveCount(0);
});
test('a new visitor gets no comparison and does not load the old model',async({browser})=>{
 const context=await browser.newContext(),page=await context.newPage(),loaded=[];page.on('request',r=>loaded.push(r.url()));
 await page.goto('http://127.0.0.1:4173/retirement-simulator/');
 await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByRole('region',{name:'계산 방식 변경 안내'})).toHaveCount(0);
 expect(loaded.some(url=>/upgradeWorker/.test(url))).toBe(false);await context.close();
});
test('home choices are exclusive and the home pension explains its amount or its refusal',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 await page.getByRole('button',{name:'고급',exact:true}).click();
 const section=page.locator('#inputs-panel details').filter({has:page.locator('summary').filter({hasText:/노후 집 활용/})}).first();
 await section.locator(':scope > summary').click();
 const group=section.getByRole('group',{name:'노후 집 활용'});
 await group.getByRole('button',{name:'주택연금',exact:true}).click();
 await expect(section.getByRole('status')).toContainText(/월 \d+만원/);
 await expect.poll(async()=>(await stored(page)).scenarios[0].input.homePensionEnabled).toBe(true);
 const age=section.locator('[data-field-key="homePensionAge"]');await age.fill('55');await age.press('Enter');
 await expect(section.getByRole('status')).toContainText('55세가 되어야');
 await group.getByRole('button',{name:'집 축소',exact:true}).click();
 await expect.poll(async()=>{const i=(await stored(page)).scenarios[0].input;return [i.homePensionEnabled,i.downsizeEnabled];}).toEqual([false,true]);
});
test('the late-life cut shows the resulting amount next to the living cost',async({page})=>{
 await page.goto('/retirement-simulator/');await inputPanel(page);
 const section=page.locator('#inputs-panel details').filter({has:page.locator('summary').filter({hasText:/생활비/})}).first();await section.locator(':scope > summary').click();
 const cut=section.locator('[data-field-key="lateLifeSpendingCut"]');await cut.fill('20');await cut.press('Enter');
 await expect(section.getByText('75세부터 월 160만원',{exact:false})).toBeVisible();
 const care=section.getByRole('switch',{name:'간병비 반영'});await expect(section.locator('[data-field-key="careYears"]')).toBeVisible();
 await care.click();await expect(section.locator('[data-field-key="careYears"]')).toHaveCount(0);
});
