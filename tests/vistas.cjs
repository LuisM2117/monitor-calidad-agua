const assert = require('node:assert/strict');
const {test} = require('node:test');
const {read,save,remove,hiddenViews,setHidden,visibleViews,trialLabel,select,aggregate} = require('../web/vistas.js');
const I = require('../web/investigacion.js');
const t = Date.parse('2026-12-06T16:13:00-05:00');
const min = 60_000;
const channel = '3592424';

test('ocultar y recuperar una vista conserva la selección y sólo afecta al canal elegido',()=>{
  const memory=new Map();
  const storage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
  const e04='trial/E04/R04', e02='trial/E02/R02', period='period/AMP96';
  const catalog=[{key:'channel',kind:'full'},{key:'trial/E01/R01',kind:'trial'},{key:e02,kind:'trial'},
    {key:e04,kind:'trial'},{key:period,kind:'period'}];
  const view=preferred=>visibleViews(catalog,hiddenViews(storage,channel),preferred);
  assert.equal(trialLabel('E04','R04'),'Ensayo 4 (E04 / R04)');
  assert.equal(view().views[view().index].key,e04);
  setHidden(storage,channel,e04,true);
  setHidden(storage,channel,period,true);
  assert.deepEqual(view().views.map(v=>v.key),['channel','trial/E01/R01',e02]);
  assert.equal(view(e04).views[view(e04).index].key,e02);
  assert.equal(hiddenViews(storage,'42752').size,0);
  assert.equal(read(storage).find(p=>p.id==='AMP96').id,'AMP96');
  assert.throws(()=>setHidden(storage,channel,'channel',true),/historial completo/);
  setHidden(storage,channel,e04,false);
  assert(view(e02).views.some(v=>v.key===e04));
  assert.equal(view(e02).views[view(e02).index].key,e02);
  assert.equal(catalog.length,5);
});

test('guardar, editar y eliminar vistas superpuestas no altera los ensayos',()=>{
  const memory=new Map();
  const storage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
  const bounds=[t-4*86400000,t+86400000];
  assert.equal(read(storage)[0].end-read(storage)[0].start,96*3600000);
  const first=save(storage,{id:'a',name:'Antes del cierre',channel,start:t-min,end:t+min},bounds);
  const second=save(storage,{id:'b',name:'Después del cierre',channel,start:t,end:t+3*min},bounds);
  assert.equal(read(storage).length,3);
  assert.throws(()=>save(storage,first,bounds),/ya existe/);
  assert.throws(()=>save(storage,{...first,end:t+2*86400000},bounds,'A'),/historial publicado/);
  const saved=save(storage,{...first,id:'C',name:'Otro recorte'},bounds,'A');
  assert.equal(saved.id,'C');
  remove(storage,channel,second.id);
  assert.deepEqual(read(storage).map(p=>p.id),['AMP96','C']);
  const rows=[{channel_id:channel,entry_id:1,fecha_peru:new Date(t-min).toISOString(),ensayo:'E02'},
    {channel_id:channel,entry_id:2,fecha_peru:new Date(t).toISOString(),ensayo:'E01'},
    {channel_id:channel,entry_id:3,fecha_peru:new Date(t+min).toISOString(),ensayo:'E01'},
    {channel_id:'7654',entry_id:2,fecha_peru:new Date(t).toISOString(),ensayo:'E03'}];
  assert.deepEqual(select(rows,channel,first.start,first.end),rows.slice(0,2));
  assert.deepEqual(select(rows,channel,second.start,second.end),rows.slice(1,3));
  assert.equal(I.tally(select(rows,channel,t,t+3*min),t,t+3*min,min,[]).availability,200/3);
});

test('agrupa cada procedencia por separado con extremos, límites PET y huecos',()=>{
  const start=Date.parse('2026-12-07T00:02:00-05:00'), end=start+20*min;
  const records=[[0,9,'REAL'],[min/2,1,'REAL'],[min,3,'REAL'],[min,100,'SIM'],
    [8*min,5,'REAL'],[20*min,999,'REAL']].map(([delta,value,origin],i)=>
    ({t:start+delta,value,origin,row:{entry_id:i},intervention:i===0?'Prueba':''}));
  const bins=aggregate(records,start,end,5,'banda',min);
  const [first,last,sim]=bins;
  assert.deepEqual([first.start,first.end,first.n,first.value,first.min,first.max,first.interventions],
    [start,start+3*min,3,13/3,1,9,1]);
  assert.deepEqual([last.start,last.gap,sim.n,sim.value],[start+8*min,true,1,100]);
  assert.equal(aggregate(records,start,end,5,'mediana',min)[0].value,3);
  assert.equal(aggregate(records,start,end,5,'maximo',min)[0].value,9);
  assert.equal(aggregate(records,start,end,5,'minimo',min)[0].value,1);
  assert.equal(aggregate(records,start,end,1440,'media',min)[0].bucket,start-2*min);
  assert.equal(aggregate(records,start,end,0,'media',min).length,0);
  assert.equal(records[0].value,9);
});

test('el HTML ofrece recargar si el arranque no llega o los datos fallan',()=>{
  const {readFileSync}=require('node:fs');
  const {runInNewContext}=require('node:vm');
  const html=readFileSync(require('node:path').join(__dirname,'../web/index.html'),'utf8');
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const boot=()=>{
    const window=new EventTarget(),document=new EventTarget();
    const message={hidden:false,textContent:'Cargando mediciones…'},button={hidden:true};
    document.getElementById=id=>id==='message'?message:button;
    let next;
    const location={href:'https://example.com/?canal=3592424',replace:url=>{next=url;}};
    runInNewContext(script,{window,document,URL,Date,location});
    return {window,document,message,button,retry:()=>{button.onclick();return next;}};
  };
  const missing=boot();
  missing.document.dispatchEvent(new Event('DOMContentLoaded'));
  assert.match(missing.message.textContent,/no pudo iniciarse/);
  assert.equal(missing.button.hidden,false);
  assert.equal(missing.retry().searchParams.get('canal'),'3592424');
  assert(missing.retry().searchParams.has('ui'));
  const ready=boot();
  ready.window.dispatchEvent(new Event('dashboard:started'));
  ready.document.dispatchEvent(new Event('DOMContentLoaded'));
  assert.equal(ready.button.hidden,true);
  ready.window.dispatchEvent(new CustomEvent('dashboard:failed',{detail:'No se pudieron cargar las mediciones.'}));
  assert.match(ready.message.textContent,/mediciones/);
  assert.equal(ready.button.hidden,false);
});

test('la vista térmica mantiene procedencias separadas y no usa potenciómetros como sustituto',()=>{
  assert.equal(I.includesOrigin('ORP','SIM','thermal'),false);
  assert.equal(I.includesOrigin('Turbidez','SIM_MANUAL','thermal'),false);
  assert.equal(I.includesOrigin('ORP','SIM_TERMO','thermal'),false);
  assert.equal(I.includesOrigin('ORP','SIM_TERMO_RETRO','retro'),true);
  assert.equal(I.includesOrigin('ORP','SIM_TERMO_ESP32','retro'),false);
  assert.equal(I.includesOrigin('ORP','SIM_TERMO_RETRO_EXT','thermal'),true);
  assert.equal(I.includesOrigin('Temperatura','REAL','thermal'),true);
  assert.equal(I.includesOrigin('pH','SIM','thermal'),false);
  const row={channel_id:channel,entry_id:1,fecha_peru:new Date(t).toISOString(),
    ORP:820,ORP_origen:'SIM_MANUAL',pH:7,pH_origen:'REAL',Temperatura:24,Temperatura_origen:'REAL'};
  const vd=I.analyze([row],t,t+min,min,[],false,{},'thermal').matrix.vd;
  assert.equal(vd.find(x=>x.id==='IVD2').result,null);
  assert.equal(vd.find(x=>x.id==='IVD1').result,7);
  assert.equal(row.ORP,820);
});
