const assert=require('node:assert/strict');
const test=require('node:test');
const {analyze,derive,parameters}=require('../web/atc.js');

const start=Date.parse('2026-12-03T16:13:00-05:00');
const iso=seconds=>new Date(start+seconds*1000).toISOString();
const trial={start:iso(0),end:iso(300),trial:'E02',reservoir:'R02',channel:'3592424',
  entry_ranges:[[1,8]],interventions:[{start:iso(30),end:iso(60)}]};

function row(id,s,extra={}) {
  return {entry_id:id,fecha_peru:iso(s),ensayo:'E02',reservorio:'R02',
    channel_id:'3592424',pH:8,Temperatura:30,pH_origen:'REAL',Temperatura_origen:'REAL',...extra};
}

test('ATC aplica el cociente Kelvin con centro isopotencial y valida los supuestos',()=>{
  assert.equal(derive(8,25,25,7),8);
  assert.equal(derive(7,30,25,7),7);
  assert.equal(derive(8,30,20,6.8),6.8+(8-6.8)*(293.15/303.15));
  assert.equal(parameters(25,0),true);
  assert.equal(parameters(-273.15,7),false);
  assert.equal(parameters(25,NaN),false);
});

test('excluye intervenciones, valores inválidos y filas fuera del corte',()=>{
  const rows=[row(1,0),row(2,30),row(3,60),row(4,90,{Temperatura:null}),
    row(5,120,{pH_origen:'SIM'}),row(6,150),row(7,180,{pH:7.1}),
    row(8,300),row(9,210)];
  const result=analyze(rows,trial,25,7,30000);
  assert.deepEqual(result.pairs.map(p=>p.entry_id),[1,3,6,7]);
  assert.deepEqual(result.pairs.map(p=>p.segmento),[1,2,3,3]);
  assert.deepEqual([result.excluded,result.invalid],[1,2]);
  assert(result.absoluteMean<result.max);
  assert.equal(result.p95,result.max);
  assert.equal(rows[0].pH,8);
  const changed=analyze(rows,trial,20,7,30000);
  assert.equal(changed.pairs[0].entry_id,result.pairs[0].entry_id);
  assert(changed.pairs[0].ph_atc_teorico<result.pairs[0].ph_atc_teorico);
  assert.equal(analyze(rows,{...trial,reservoir:'R04'},25,7,30000).pairs.length,0);
});

test('ATC acepta un periodo transversal, sin unir ensayos ni aplicarles intervenciones ajenas',()=>{
  const e04={ensayo:'E04',reservorio:'R04'};
  const rows=[row(1,0),row(2,30),row(3,30,e04),row(4,60),row(5,90,e04),row(6,120,e04),
    row(7,150,{...e04,channel_id:'5000'})];
  const custom={channel:'3592424',start:start+30_000,end:start+150_000,
    interventions:[{start:start+30_000,end:start+60_000,trial:'E02',reservoir:'R02'}]};
  const result=analyze(rows,custom,25,7,30000);
  assert.deepEqual(result.pairs.map(p=>p.entry_id),[3,4,5,6]);
  assert.deepEqual(result.pairs.map(p=>p.segmento),[1,2,3,3]);
  assert.equal(result.excluded,1);
});
