const assert=require('node:assert/strict');
const {analyze,coverage,descriptive,elapsed,interval,windows,intersection,regression}=require('../web/investigacion.js');
const H=3600000, P=30000, day=24*H;
const start=Date.parse('2026-12-03T16:13:00-05:00');
const record=(i,origin='SIM_AUTO')=>{
  const hours=i*P/H;
  const temp=23+2*Math.sin(2*Math.PI*hours/24);
  return {fecha_peru:new Date(start+i*P).toISOString(),pH:4+.15*temp,Temperatura:temp,
    ORP:750-3*hours,Turbidez:7-.06*hours,pH_origen:'REAL',Temperatura_origen:'REAL',
    ORP_origen:origin,Turbidez_origen:origin};
};
const rows=Array.from({length:8640},(_,i)=>record(i));
const cycle=analyze(rows,start,start+day,P,[],true);
assert.equal(cycle.matrix.vd.find(r=>r.id==='IVD5').result,4);
assert.equal(cycle.recorded.complete,true);
assert.equal(cycle.recorded.count,2880);
assert(Math.abs(cycle.matrix.vd.find(r=>r.id==='IVD6').result+3)<1e-9);
assert(Math.abs(cycle.matrix.vd.find(r=>r.id==='IVD8').result+.06)<1e-9);
assert.equal(cycle.relation.fits.original.n,2880);
assert(Math.abs(cycle.relation.fits.original.slope-.15)<1e-12);
assert(cycle.phases.some(p=>p.trend==='calentamiento') && cycle.phases.some(p=>p.trend==='enfriamiento'));
assert.equal(cycle.matrix.vi.find(r=>r.id==='IVI5').result,null);
assert.equal(new Set([...cycle.matrix.vd.map(r=>r.id),...cycle.matrix.vi.map(r=>r.id)]).size,16);
assert.equal(interval('cycle',start+30*H,[start,start+72*H])[0],start+day);
assert.equal(interval('shift',start,[start,start+72*H])[0],Date.parse('2026-12-03T12:00:00-05:00'));
assert.deepEqual(interval('now',null,[start,start+72*H],null,start+H),[start,start+H]);
assert.deepEqual(interval('now',null,[start,start+72*H],null,start+73*H),[start,start+72*H]);
const progress=elapsed(rows.slice(0,60),[start,start+72*H],start+72*H,start+H,P);
assert.equal(progress.elapsedMs,H);
assert.equal(progress.records.pct,50);
assert.equal(progress.pct,100/72);
assert(Math.abs(elapsed(rows,[start,start+12*H],start+72*H,start+80*H,P).pct-100/6)<1e-10);
const frequencies=cycle.matrix.vi.filter(r=>r.id==='IVI8');
assert.deepEqual(frequencies.map(r=>r.result),[1/30,.5,2,1/30,1/900]);
assert(cycle.matrix.vi.some(r=>r.id==='IVI2' && r.label.includes('agrupada') && r.result===null));
assert.equal(descriptive(rows,start,start+H,'global').find(s=>s.parameter==='pH').n,120);
assert.equal(coverage([0,40000,80000],0,120000,P).complete,false);
const modes=['SIM','SIM_AUTO','SIM_MANUAL','SIM_TERMO'];
const methods=Array.from({length:480},(_,i)=>record(i,modes[Math.floor(i/120)]));
assert.equal(analyze(methods,start,start+4*H,P).periods.filter(r=>r.parameter==='ORP' && r.rate.value!==null).length,4);
const incomplete=analyze(rows.filter((_,i)=>i>20),start,start+day,P,[],true);
assert.equal(incomplete.matrix.vd.find(r=>r.id==='IVD5').result,null);
assert.equal(incomplete.matrix.vd.find(r=>r.id==='IVD6').result,null);
const manualTemp=rows.slice(0,100).map(r=>({...r,Temperatura_origen:'SIM_MANUAL'}));
assert.equal(analyze(manualTemp,start,start+H,P).relation.fits.original.n,0);
assert.equal(regression([1,2,3],[8,7,6]).r,-1);
const trial=[start,start+72*H], cutoff=start+H+15*60000;
assert.deepEqual(windows('hour',trial,cutoff),[[start,start+H],[start+H,start+2*H]]);
assert.deepEqual(windows('six',trial,cutoff),[[start,start+6*H]]);
assert.deepEqual(intersection(windows('shift',trial,cutoff)[0],trial,cutoff),[start,cutoff]);
assert.equal(intersection([start-2*H,start-H],trial,cutoff),null);
const transition=rows.slice(0,150).map((r,i)=>i<120?{...r,retro:{
  ORP_SIM_TERMO_RETRO:650+i/120,Turbidez_SIM_TERMO_RETRO:5.5-i/120
}}:{...r,ORP_origen:'SIM_TERMO_ESP32',Turbidez_origen:'SIM_TERMO_ESP32'});
const mixed=analyze(transition,start,cutoff,P,[],false,{},'compare',false);
const orp=mixed.matrix.vd.filter(r=>r.id==='IVD2');
assert.deepEqual(orp.map(r=>r.n),[120,120,30]);
assert.equal(orp.find(r=>r.origin.includes('retrospectiva')).inside,100);
assert.equal(mixed.matrix.vd.find(r=>r.id==='IVD5').label,'Amplitud térmica parcial');
const partial=analyze(transition,start+H,cutoff,P,[],false,{},'thermal',false);
assert.equal(partial.matrix.vd.find(r=>r.id==='IVD6').result!==null,true);
assert.match(partial.matrix.vd.find(r=>r.id==='IVD6').state,/Periodo parcial/);
assert.equal(partial.recorded.pct,100);
assert.equal(descriptive(transition,start,cutoff,'global','thermal').filter(r=>r.parameter==='ORP').length,2);
const {tally,rate,within}=require('../web/investigacion.js');
const identities=rows.slice(0,120).map((r,i)=>({...r,channel_id:'3592424',entry_id:i}));
const interventions=[{start:start+P*20,end:start+P*40}];
const protocol={interventions};
const sample=[...identities,identities[5]].reverse();
assert.deepEqual(tally(sample,start,start+H,P,interventions),{
  expected:120,received:121,available:120,eligible:100,occupied:120,eligibleSlots:100,excluded:20,
  duplicatedIds:1,coincident:0,additional:0,missing:0,availability:100,analysisCoverage:100*100/120
});
assert.equal(tally([identities[0],{...identities[0],channel_id:'4000000'}],start,start+H,P,[]).available,2);
const reduced=analyze(sample,start,start+H,P,[],false,{},'historic',true,protocol);
assert.equal(reduced.relation.pairs.length,100);
assert.equal(reduced.matrix.vd.find(r=>r.id==='IVD1').n,100);
assert.equal(reduced.matrix.vd.find(r=>r.id==='IVD5' && r.unit==='°C/h').n,100);
assert.equal(within('Temperatura',25),true);
const ends=(n)=>Array.from({length:2*n},(_,i)=>[start+(i<n?i+20:90+i-n)*P,i]);
assert.equal(rate(ends(7),start,start+H,P,true).value,null);
assert.notEqual(rate(ends(8),start,start+H,P,true).value,null);
console.log('72 horas, ciclos, extremos, cobertura, 16 indicadores, métodos SIM y correlación verificados.');
