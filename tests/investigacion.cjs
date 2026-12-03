const assert=require('node:assert/strict');
const {analyze,coverage,interval,regression}=require('../web/investigacion.js');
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
assert.equal(cycle.matrix.vd.find(r=>r.id==='I5').result,4);
assert.equal(cycle.recorded.complete,true);
assert.equal(cycle.recorded.count,2880);
assert(Math.abs(cycle.matrix.vd.find(r=>r.id==='I6').result+3)<1e-9);
assert(Math.abs(cycle.matrix.vd.find(r=>r.id==='I8').result+.06)<1e-9);
assert.equal(cycle.relation.fits.original.n,2880);
assert(Math.abs(cycle.relation.fits.original.slope-.15)<1e-12);
assert(cycle.phases.some(p=>p.trend==='calentamiento') && cycle.phases.some(p=>p.trend==='enfriamiento'));
assert.equal(cycle.matrix.vi.find(r=>r.id==='I5').result,null);
assert.equal(new Set([...cycle.matrix.vd.map(r=>'VD'+r.id),...cycle.matrix.vi.map(r=>'VI'+r.id)]).size,16);
assert.equal(interval('cycle',start+30*H,[start,start+72*H])[0],start+day);
assert.equal(interval('shift',start,[start,start+72*H])[0],Date.parse('2026-12-03T12:00:00-05:00'));
assert.equal(coverage([0,40000,80000],0,120000,P).complete,false);
const modes=['SIM','SIM_AUTO','SIM_MANUAL','SIM_TERMO'];
const methods=Array.from({length:480},(_,i)=>record(i,modes[Math.floor(i/120)]));
assert.equal(analyze(methods,start,start+4*H,P).periods.filter(r=>r.parameter==='ORP' && r.rate.value!==null).length,4);
const incomplete=analyze(rows.filter((_,i)=>i>20),start,start+day,P,[],true);
assert.equal(incomplete.matrix.vd.find(r=>r.id==='I5').result,null);
assert.equal(incomplete.matrix.vd.find(r=>r.id==='I6').result,null);
const manualTemp=rows.slice(0,100).map(r=>({...r,Temperatura_origen:'SIM_MANUAL'}));
assert.equal(analyze(manualTemp,start,start+H,P).relation.fits.original.n,0);
assert.equal(regression([1,2,3],[8,7,6]).r,-1);
console.log('72 horas, ciclos, extremos, cobertura, 16 indicadores, métodos SIM y correlación verificados.');
