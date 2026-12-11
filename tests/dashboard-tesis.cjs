const assert=require('node:assert/strict');
const test=require('node:test');
const evidence=require('../evidencia_investigacion.json');
const {analyze,tally,overview,interpretFit,within,compareTrial}=require('../web/investigacion.js');

const step=30000, hour=3600000, start=Date.parse('2026-12-09T23:00:00-05:00');
const row=(ms,id,other={})=>({
  channel_id:'3592424',entry_id:id,fecha_peru:new Date(start+ms).toISOString(),
  pH:7.1,Temperatura:25,pH_origen:'REAL',Temperatura_origen:'REAL',
  ORP:null,Turbidez:null,ORP_origen:'INVALIDO',Turbidez_origen:'INVALIDO',...other
});

test('referencias inclusivas y última lectura del canal frente a la historia',()=>{
  for(const [key,value] of [['pH',6.5],['pH',8.5],['ORP',650],['Turbidez',5],['Temperatura',25]])
    assert(within(key,value));
  for(const [key,value] of [['pH',6.4999],['pH',8.5001],['ORP',649.999],['Turbidez',5.0001],['Temperatura',25.0001]])
    assert(!within(key,value));
  const values=overview([row(0,1,{pH:6.4,ORP:650,ORP_origen:'SIM_AUTO'}),
    row(step,2,{pH:7.1555,model:{ORP:647.123456,origen:'SIM_MODELO_PYTHON'}}),
    row(step*2,3,{pH:null})]);
  assert.equal(values.find(r=>r.key==='pH').latest.value,7.1555);
  assert.equal(values.find(r=>r.key==='pH').latest.date,new Date(start+step).toISOString());
  assert.equal(values.find(r=>r.key==='pH').history[0].outside,50);
  const orp=values.find(r=>r.key==='ORP');
  assert.equal(orp.latest.value,647.123456);
  assert.deepEqual(orp.history.map(r=>[r.origin,r.inside]),[['SIM_AUTO',100],['SIM_MODELO_PYTHON',0]]);
  assert.deepEqual(values.find(r=>r.key==='Turbidez').history,[]);
});

test('corte del ensayo 4 y oportunidades adicionales o duplicadas',()=>{
  const data=Array.from({length:3657},(_,i)=>row(6000+i*step,i+1));
  const cut=start+3656*step+7000;
  const nominal=tally(data,start,cut,step,[]);
  assert.equal(Math.floor((cut-start)/step),3656);
  assert.equal(nominal.expected,3657);
  assert.equal(nominal.occupied,3657);
  assert.equal(nominal.availability,100);
  assert.equal(nominal.additional,0);
  const exclusion=[{start:start+step,end:start+step*2}];
  const mixed=[row(0,1),row(6000,2),row(step,3),row(step,4),row(step,4),row(step*2,5,{pH:null,Temperatura:null}),row(step*3,6)];
  const revised=tally(mixed,start,start+step*3,step,exclusion);
  assert.equal(revised.received,6);
  assert.equal(revised.duplicatedIds,1);
  assert.equal(revised.coincident,1);
  assert.equal(revised.additional,2);
  assert.equal(revised.eligibleSlots,1);
  assert.equal(revised.eligible,2);
  assert.equal(revised.analysisCoverage,100/3);
  assert.equal(tally(data,start+step-5000,start+step+5000,step,[],start).expected,2);
});

test('nomenclatura, evidencia de banco invariable y IVI8 separado',()=>{
  const withModel={model:{ORP:680,Turbidez:5,origen:'SIM_MODELO_PYTHON'}};
  const samples=[row(0,1,withModel),row(step,2,withModel),row(3*step,3,withModel)];
  const first=analyze(samples,start,start+hour,step,evidence,false,{},'python');
  const second=analyze(samples,start+step,start+hour,step,evidence,false,{},'python');
  assert.deepEqual(new Set(first.matrix.vd.map(r=>r.id)),new Set(Array.from({length:8},(_,i)=>'IVD'+(i+1))));
  assert(first.matrix.vd.some(r=>r.origin==='Simulado · modelo Python' && r.result===680));
  assert.deepEqual(first.matrix.vi.filter(r=>r.id!=='IVI8'),second.matrix.vi.filter(r=>r.id!=='IVI8'));
  assert.equal(first.matrix.vi.find(r=>r.id==='IVI1').result,.11047);
  assert.equal(first.matrix.vi.find(r=>r.trial_source==='E02 recuperado').result,.033293);
  assert.equal(first.matrix.vi.find(r=>r.label.includes('periodo seleccionado')).result,2/90);
  assert.equal(second.matrix.vi.find(r=>r.label.includes('periodo seleccionado')).result,1/60);
});

test('correlación descriptiva, límites, ausencia y comparación de periodos',()=>{
  const fit=interpretFit({r:.391,r2:.153,slope:.004,n:3657});
  assert.deepEqual([fit.direction,fit.intensity,fit.slope,fit.n],['positiva','débil',.004,3657]);
  assert(Math.abs(fit.explained-15.3)<1e-12);
  for(const [r,intensity] of [[0,'muy débil'],[.2,'débil'],[-.4,'moderada'],[.6,'fuerte'],[-.8,'muy fuerte'],[1,'muy fuerte']])
    assert.equal(interpretFit({r}).intensity,intensity);
  assert.equal(interpretFit({n:2,note:'insuficiente'}).direction,null);
  const samples=[row(0,1,{pH:7.2,Temperatura:25}),row(step,2,{pH:7.1,Temperatura:26}),
    row(2*step,3,{pH:7,Temperatura:27}),row(3*step,4,{pH:6,Temperatura:28})];
  const compared=compareTrial(samples,start,start+3*step,step);
  assert.equal(compared.effective,2*step);
  assert.equal(compared.params[0].inside,100);
  assert(Math.abs(compared.params[0].net+.2)<1e-12);
  assert.equal(compared.params[1].amplitude,2);
  assert.equal(compared.fit.n,3);
  assert(Math.abs(compared.fit.r+1)<1e-12);
});
