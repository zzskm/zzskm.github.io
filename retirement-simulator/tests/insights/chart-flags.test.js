import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { CURRENT_YEAR } from '../../src/model/assumptions.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { chartFlags, placeFlags } from '../../src/features/results/chartFlags.js';

const kids=(...ages)=>ages.map((age,n)=>({id:`c${n}`,birthYear:CURRENT_YEAR-age}));
const flags=patch=>{const input=normalizeInput({...KR_DEFAULTS,children:kids(8),...patch}),result=calculateScenario(input);return {input,result,end:result.simEndAge,all:chartFlags(input,result)};};
const names=(patch,minor=false)=>flags(patch).all.filter(f=>minor||!f.minor).map(f=>`${f.age} ${f.name}`);
const downsized={retireAge:55,downsizeEnabled:true,downsizeAge:65};

test('the asset chart names what the plan itself changes',()=>{
 assert.deepEqual(names({}),['60 퇴직','65 국민연금','89 간병']);
 assert.deepEqual(names({},true),['51 자녀1 대학','55 자녀1 독립','60 퇴직','65 국민연금','89 간병']);
 assert.deepEqual(names(downsized),['55 퇴직','65 국민연금','65 집 줄이기',`${flags(downsized).result.downsizeEvents.find(e=>e.toRent).age} 월세로`,'89 간병']);
 assert.deepEqual(names({homePensionEnabled:true,homePensionAge:70}),['60 퇴직','65 국민연금','70 주택연금','89 간병']);
 assert.ok(names({postRetireSideIncome:100,postRetireWorkUntilAge:70},true).includes('70 일 그만두기'));
 // What is over is not on the chart, and the care of a couple is one name at its start.
 assert.deepEqual(names({currentAge:70,retireAge:60,spouseCurrentAge:68,children:[]}),['89 간병']);
 assert.deepEqual(names({spouseCurrentAge:45}).at(-1),'84 간병');
 assert.deepEqual(names({careEnabled:false,currentAge:70,retireAge:60,spouseEnabled:false,children:[]}),[]);
});
test('names stay beside their own line: none overlaps another and no line crosses one, at any width',()=>{
 const size=name=>4+[...name].length*8;   // a lower bound for 13px text
 for(const patch of [{},downsized,{...downsized,children:kids(3,6,9)},{homePensionEnabled:true,homePensionAge:66},{retireAge:64,postRetireSideIncome:100,postRetireWorkUntilAge:68},{retireAge:68},{currentAge:62,retireAge:58}]){
  const {input,end,all}=flags(patch);
  for(const width of [150,180,248,400,640,820,1100]){
   const placed=placeFlags(all,{from:input.currentAge,to:end,width}),x=f=>(f.age-input.currentAge)/(end-input.currentAge)*width,about=`${JSON.stringify(patch)} at ${width}`;
   const major=all.filter(f=>!f.minor),minor=all.filter(f=>f.minor),has=f=>placed.some(p=>p.age===f.age&&p.name===f.name);
   assert.ok(major.every(has),about);assert.ok(minor.every(has)||!minor.some(has),about);
   const span=f=>f.left?[x(f)-size(f.name),x(f)]:[x(f),x(f)+size(f.name)];
   for(const a of placed){
    assert.ok(span(a)[1]<=width+16,`${a.name} leaves the chart: ${about}`);
    for(const b of placed)if(a!==b){
     if(a.row===b.row)assert.ok(span(a)[1]<=span(b)[0]||span(b)[1]<=span(a)[0],`${a.name} and ${b.name} overlap: ${about}`);
     if(a.row>b.row&&a.age!==b.age)assert.ok(x(a)<=span(b)[0]||x(a)>=span(b)[1],`the line of ${a.name} crosses ${b.name}: ${about}`);
    }
   }
  }
 }
 assert.deepEqual(placeFlags(flags({}).all,{from:40,to:92,width:0}),[]);   // before the chart has a size
});
test('a wide chart also names the milestones of the children',()=>{
 const {all}=flags({}),at=width=>placeFlags(all,{from:40,to:92,width}).map(f=>f.name);
 assert.deepEqual(at(820),['자녀1 대학','자녀1 독립','퇴직','국민연금','간병']);assert.deepEqual(at(248),['퇴직','국민연금','간병']);
});
