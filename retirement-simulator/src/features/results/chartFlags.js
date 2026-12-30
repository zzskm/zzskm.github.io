import { planEvents } from './monthlyFlow.js';

// The vertical lines of the asset chart. Every line carries its name, so a bend in the curve is explained where it happens.
export const chartFlags=(input,result)=>planEvents(input,result).filter(e=>e.flag).map(({age,flag,minor})=>({age,name:flag,minor:!!minor}));

export const FLAG_ROW=15;   // px
const PAD=4,GAP=5;
const textWidth=text=>[...text].reduce((sum,c)=>sum+(/[가-힣]/.test(c)?12.5:c===' '?4:8),0);   // at 13px

// Names sit above the plot to the right of their line, in as few rows as they need, and no line crosses a name.
// The minor ones come only when all of them fit (three rows on a wide chart, two on a narrow one):
// a line without its name says nothing, and the age table has them anyway.
export function placeFlags(flags,{from,to,width,overhang=16}) {
 if(!(width>0)||to<=from)return [];
 const place=(list,most)=>{
  const rows=[],out=[];
  for(const flag of [...list].sort((a,b)=>b.age-a.age)){
   const at=(flag.age-from)/(to-from)*width,size=PAD+textWidth(flag.name),left=at+size>width+overhang,span=left?[at-size,at]:[at,at+size];
   let row=rows.findIndex(taken=>taken.every(([a,b])=>span[1]+GAP<=a||span[0]>=b+GAP));
   if(row<0)row=rows.push([])-1;
   if(row>=most)return null;
   rows[row].push(span);for(let below=0;below<row;below++)rows[below].push([at,at]);   // the line passes these rows
   out.push({...flag,row,left});
  }
  return out.reverse();
 };
 return place(flags,width<500?2:3)??place(flags.filter(f=>!f.minor),Infinity);
}
