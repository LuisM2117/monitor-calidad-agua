'use strict';
const fields = [
  {name:'pH', unit:'pH', color:'#00796c'},
  {name:'ORP', unit:'mV', color:'#aa6321'},
  {name:'Turbidez', unit:'NTU', color:'#536ab4'},
  {name:'Temperatura', unit:'°C', color:'#a64359'}
];
const $ = id => document.getElementById(id);
const fmt = n => n == null ? '—' : n.toLocaleString('es-PE', {maximumFractionDigits:5});
const wall = iso => iso.slice(0,19);
const dateLabel = iso => iso ? wall(iso).replace('T',' ') : '—';
const lima = ms => new Date(ms - 5*3600000).toISOString().slice(0,19);
const time = local => Date.parse(local + '-05:00');
const connectIntervals = () => $('continuity').value === 'connected';
const simulated = origin => origin?.startsWith('SIM');
const originLabel = origin => ({SIM_AUTO:'SIM automática',SIM_MANUAL:'SIM manual',SIM_TERMO:'SIM térmica anterior',
  SIM_TERMO_ESP32:'SIM_TERMO · ESP32'}[origin] || origin);
let data, rows = [], groups = [], page = 0, active = 'resumen', range, detailField;
let retroById = new Map();
let evidence = [];
let bounds, pendingData, checking=false, version;
let currentChannel = {path:'datos',available:true};
const plots = new Map();

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(label, run) {
  const node = el('button',label);
  node.type = 'button';
  node.onclick = run;
  return node;
}
function badge(origin) {
  return el('span',originLabel(origin),'tag '+(simulated(origin)?'sim':origin==='REAL'?'':'other'));
}
function match(row) {
  const group = groups[Number($('group').value)];
  return row.ensayo===group.ensayo && row.reservorio===group.reservorio;
}
function valid(row, field) {
  return Number.isFinite(row[field.name]) && row[field.name+'_origen'] !== 'INVALIDO';
}
function facts(id, values) {
  $(id).replaceChildren(...values.map(([label,value]) => {
    const box=el('div'); box.append(el('small',label),el('strong',value)); return box;
  }));
}
function table(id, headers, body) {
  const tbl=el('table'), head=tbl.createTHead().insertRow(), tbody=tbl.createTBody();
  headers.forEach(h => head.append(el('th',h)));
  body.forEach(row => {
    const tr=tbody.insertRow();
    row.forEach(value => tr.insertCell().textContent=value);
  });
  $(id).replaceChildren(tbl);
}
function downloadCSV(list, columns, filename) {
  const escape=v => {
    const value=String(v??'');
    return '"'+(typeof v==='string' && /^[\t\r\n =+@-]*[=+@-]/.test(value)?"'":'')+value.replaceAll('"','""')+'"';
  };
  const lines=[columns,...list.map(row => columns.map(k => row[k]))];
  const blob=new Blob(['\uFEFF',lines.map(line => line.map(escape).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const link=el('a'); link.href=URL.createObjectURL(blob); link.download=filename; link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function exportChart(id, field) {
  const {list,retroKey}=plots.get(id);
  const bounds=$(id).layout.xaxis.range;
  const visible=list.filter(r=>{
    const x=Date.parse(wall(r.fecha_peru)+'Z');
    const asUTC=v=>typeof v==='number'?v:Date.parse(v.replace(' ','T')+'Z');
    return !bounds || (x>=asUTC(bounds[0]) && x<=asUTC(bounds[1]));
  });
  const columns=['channel_id','entry_id','fecha_peru','ensayo','reservorio',field.name,field.name+'_origen'];
  if (retroKey && visible.some(r=>retroById.has(r.entry_id))) {
    columns.push(retroKey,'intervalo_omitido_s','pH_en_revision');
    downloadCSV(visible.map(r=>({...r,...retroById.get(r.entry_id)})),columns,field.name+'.csv');
  } else downloadCSV(visible,columns,field.name+'.csv');
}
function draw(id, field, list, bounds, connected=false, view) {
  const key=field.name+'_origen';
  const readings=new Map(), gapX=[], gapY=[];
  let previous, missing=false;
  for (const r of list) {
    if(!valid(r,field)) { missing=true; continue; }
    const stamp=Date.parse(r.fecha_peru), date=wall(r.fecha_peru), origin=r[key], value=r[field.name];
    if(!readings.has(origin)) readings.set(origin,{x:[],y:[]});
    const {x,y}=readings.get(origin);
    if(previous) {
      const sameOrigin=previous.origin===origin;
      const gap=missing || r.termico_intervalo_omitido && origin==='SIM_TERMO_ESP32' || stamp-previous.stamp>1500*data.intervalo_nominal_s;
      if(x.length && (gap || !sameOrigin)) { x.push(null); y.push(null); }
      if(connected && gap && sameOrigin) {
        gapX.push(previous.date,date,null);
        gapY.push(previous.value,value,null);
      }
    }
    x.push(date); y.push(value);
    previous={stamp,date,origin,value};
    missing=false;
  }
  const traces=[...readings].map(([origin,points])=>({...points,type:'scatter',mode:'lines+markers',
    connectgaps:false,name:originLabel(origin),
    line:{color:field.color,width:1.7,dash:'solid'},marker:{size:3,symbol:simulated(origin)?'diamond':'circle'},
    hovertemplate:'%{x|%d/%m/%Y %H:%M:%S} · Perú<br>%{y} '+field.unit+'<extra>'+origin+'</extra>'}));
  if(gapX.length) traces.push({x:gapX,y:gapY,type:'scatter',mode:'lines',connectgaps:false,
    name:'Sin datos',hoverinfo:'skip',line:{color:'#6b7280',width:1,dash:'dash'}});
  const reference={ORP:650,Turbidez:5}[field.name];
  const retroKey=reference ? field.name+'_SIM_TERMO_RETRO' : null;
  if (retroKey && retroById.size) {
    const x=[], y=[];
    for (const r of list) {
      const p=retroById.get(r.entry_id);
      if (!p) continue;
      if (p.intervalo_omitido_s) { x.push(null); y.push(null); }
      x.push(wall(p.fecha_peru)); y.push(p[retroKey]);
    }
    if (y.some(Number.isFinite)) traces.push({x,y,type:'scatter',mode:'lines',connectgaps:false,
      name:'SIM_TERMO · retrospectiva',line:{color:'#174e58',width:2,dash:'dash'},
      hovertemplate:'%{x|%d/%m/%Y %H:%M:%S} · Perú<br>%{y:.2f} '+field.unit+'<extra>SIM_TERMO retrospectiva</extra>'});
  }
  const layout={margin:{l:58,r:18,t:18,b:55},paper_bgcolor:'#fff',plot_bgcolor:'#fff',
    font:{family:'Segoe UI, sans-serif',color:'#284852'},showlegend:true,legend:{orientation:'h',y:1.15},
    dragmode:view?.dragmode??'zoom',xaxis:{type:'date',title:{text:'Hora de Perú'},
      range:view?.xaxis.range??bounds,autorange:view?.xaxis.autorange,gridcolor:'#e2ecec',nticks:5},
    yaxis:{title:{text:field.unit},range:view?.yaxis.range,autorange:view?.yaxis.autorange,gridcolor:'#dce9e9',zeroline:false},
    annotations:traces.length?[]:[{text:'Sin lecturas válidas en el intervalo',xref:'paper',yref:'paper',x:.5,y:.5,showarrow:false}]};
  if (reference && (readings.has('SIM_TERMO_ESP32') || traces.some(t=>t.name==='SIM_TERMO · retrospectiva')))
    layout.shapes=[{type:'line',xref:'paper',x0:0,x1:1,y0:reference,y1:reference,line:{color:'#7a6678',width:1,dash:'dot'}}];
  plots.set(id,{list,retroKey});
  return Plotly.react($(id),traces,layout,{responsive:true,scrollZoom:true,displaylogo:false,
    modeBarButtonsToRemove:['select2d','lasso2d'],toImageButtonOptions:{filename:field.name,format:'png'}})
    .then(graph=>{ if(graph.getClientRects().length) return Plotly.Plots.resize(graph); });
}
function selected() {
  return rows.filter(r=>{const t=Date.parse(r.fecha_peru); return t>=range[0] && t<range[1];});
}
function updateRange(a,b) {
  range=[a,b]; $('from').value=lima(a); $('to').value=lima(b);
  if(active==='graficas') renderCharts();
}
function renderCharts(preserveView=false) {
  const list=selected(), bounds=range.map(lima);
  const connected=connectIntervals();
  $('gap-note').hidden=!connected;
  $('range-status').textContent=list.length+' mensajes en el intervalo · Zoom con arrastre o rueda. Para desplazar, selecciona la mano de la gráfica.';
  fields.forEach((field,i)=>{
    const id='plot-'+i;
    draw(id,field,list,bounds,connected,preserveView?$(id).layout:undefined);
  });
}
function renderOverview() {
  const last=rows.at(-1);
  $('cards').replaceChildren(...fields.map(field=>{
    const card=el('article',undefined,'card'), head=el('header'), value=el('div',undefined,'reading');
    card.style.setProperty('--tone',field.color);
    head.append(el('h3',field.name),badge(last[field.name+'_origen']));
    value.append(document.createTextNode(valid(last,field)?fmt(last[field.name]):'—'),el('small',' '+field.unit));
    const state=valid(last,field)?(Investigacion.within(field.name,last[field.name])?'Dentro de referencia':'Fuera de referencia'):'Sin lectura válida';
    card.append(head,value,el('small',state),el('small','Último mensaje · '+wall(last.fecha_peru).slice(11))); return card;
  }));
  draw('overview-plot',fields[0],rows,undefined);
  const q=data.calidad.find(match);
  facts('facts',[['Mensajes del grupo',fmt(rows.length)],['Última transmisión · Perú',dateLabel(last.fecha_peru)],['Intervalos largos',fmt(q.intervalos_mayores_1_5x)]]);
}
const researchFmt = (value,digits=2) => typeof value==='number'
  ? value.toLocaleString('es-PE',{maximumFractionDigits:digits}) : value ?? '—';
const researchStamp = t=>Number.isFinite(t)?lima(t).replace('T',' '):'—';
const researchPct = p=>p==null?'—':researchFmt(p,1)+' %';
const researchHours = ms=>ms==null?'—':researchFmt(ms/3600000,1)+' h';
const fitNames={original:'Pares reales',horario:'Promedios horarios',variaciones:'Variaciones de horas consecutivas',
  calentamiento:'Calentamiento',enfriamiento:'Enfriamiento'};
let researchTab='vd', researchState;

function researchCard(title,summary,factsList=[],more=[]) {
  const card=el('article',undefined,'research-item');
  card.append(el('h3',title));
  if(summary) card.append(el('p',summary,'reading'));
  const metrics=entries=>{
    const list=el('dl');
    for(const [label,value] of entries) list.append(el('dt',label),el('dd',value));
    return list;
  };
  if(factsList.length) card.append(metrics(factsList));
  if(more.length){
    const details=el('details',undefined,'research-method');
    details.append(el('summary','Detalles'),metrics(more));
    card.append(details);
  }
  return card;
}

function showResearchCards(id,cards,message='Sin datos para este intervalo.'){
  $(id).replaceChildren();
  if (!cards.length) $(id).append(el('p',message));
  else {
    const content=document.createDocumentFragment();
    for (const card of cards) content.append(card);
    $(id).append(content);
  }
}

function thermalCycles(state) {
  if (state.cycles) return state.cycles;
  const {trialBounds,start,end,step,result,kind}=state;
  const cycles=state.cycles=[];
  if (trialBounds) {
    const day=86400000;
    const first=Math.max(0,Math.ceil((start-trialBounds[0])/day));
    const last=Math.min(end,trialBounds[1]);
    for (let a=trialBounds[0]+first*day;a+day<=last;a+=day) {
      const cycle=kind==='cycle'&&a===start?result:Investigacion.analyze(rows,a,a+day,step,[],true);
      const thermal=cycle.periods.find(p=>p.parameter==='Temperatura'&&p.origin.startsWith('REAL'));
      const value=cycle.matrix.vd.find(r=>r.id==='I5'&&r.result!==null)?.result ?? null;
      cycles.push({start:a,end:a+day,value,min:thermal?.min?.[0],max:thermal?.max?.[0],
        coverage:thermal?.coverage.pct??0,state:value===null?'Incompleto':'Completo'});
    }
  }
  return cycles;
}

function renderResearchPanel() {
  if (!researchState) {
    const id={vd:'research-vd',vi:'research-vi',relation:'research-relation',stats:'stats'}[researchTab];
    showResearchCards(id,[]);
    return;
  }
  const {result,step,start,end}=researchState;
  if (researchTab==='stats') {
    const descriptions=Investigacion.descriptive(rows,start,end,$('bucket').value);
    showResearchCards('stats',descriptions.map(s=>researchCard(s.parameter,researchFmt(s.mean)+' '+s.unit,
      [['Procedencia',s.origin],['Lecturas',s.n],['Desviación estándar',researchFmt(s.sd)],
       ...(s.period===null?[]:[['Periodo (Perú)',researchStamp(s.period)]])],
      [['Mínimo',researchFmt(s.min[1])],['Hora del mínimo',researchStamp(s.min[0])],
       ['Máximo',researchFmt(s.max[1])],['Hora del máximo',researchStamp(s.max[0])]])));
    return;
  }
  if (researchTab==='relation') {
    const name=$('research-fit').value, f=result.relation.fits[name];
    showResearchCards('research-relation',[researchCard(fitNames[name],null,
      [['Pares',f.n],['Pearson r',researchFmt(f.r,3)],['Pendiente (pH/°C)',researchFmt(f.slope,3)],['R²',researchFmt(f.r2,3)],
       ['Evaluación',f.note || (result.relation.coverage.complete?'Cobertura completa':'Cobertura parcial de los pares')]])]);
    if (researchState.plotted) {
      for (const id of ['research-aligned','research-scatter']) if ($(id).layout) Plotly.Plots.resize($(id));
    } else {
      plotRelation(result.relation,step);
      researchState.plotted=true;
    }
    return;
  }
  const dimension=$('research-dimension-'+researchTab).value;
  const items=result.matrix[researchTab].filter(r=>r.dimension===dimension);
  showResearchCards('research-'+researchTab,items.map(r=>researchCard(r.id+' · '+r.label,
    r.result==null?'—':researchFmt(r.result,r.unit==='Hz'?5:r.unit.endsWith('/h')?3:2)+' '+r.unit,
    [['Procedencia',r.origin],['Estado',r.state]],[['Método',r.method]])));
  if (researchTab!=='vd') return;
  $('research-reference').hidden=dimension!=='D1';
  $('research-d2-section').hidden=dimension!=='D2';
  if (dimension!=='D2') return;
  showResearchCards('research-d2',result.periods.map(s=>researchCard(s.parameter+' · '+s.unit,null,
    [['Procedencia',s.origin],['Registros',s.n],['Cobertura',researchPct(s.coverage.pct)],
     ['Estado',s.coverage.complete?'Completo':'Incompleto'],['Amplitud',researchFmt(s.amplitude)],['Cambio neto',researchFmt(s.net)]],
    [['Inicio (Perú)',researchStamp(s.start)],['Fin exclusivo',researchStamp(s.end)],['Media',researchFmt(s.mean)],
     ['Mínimo',researchFmt(s.min?.[1])],['Hora mínima',researchStamp(s.min?.[0])],['Máximo',researchFmt(s.max?.[1])],
     ['Hora máxima',researchStamp(s.max?.[0])],['Desviación estándar',researchFmt(s.sd)],['Cambio entre medias',researchFmt(s.rate.delta)],
     ['Tasa 5 min /h',researchFmt(s.rate.value,3)],['Pendiente /h',researchFmt(s.slope,3)],
     ['n inicio / fin',s.rate.n1+' / '+s.rate.n2],['Cobertura de extremos',researchPct(s.rate.c1)+' / '+researchPct(s.rate.c2)],
     ['Tiempos medios (Perú)',researchStamp(s.rate.t1)+' / '+researchStamp(s.rate.t2)]])));
  showResearchCards('research-cycles',thermalCycles(researchState).map(c=>researchCard(
    'Ciclo del '+researchStamp(c.start),c.value==null?'—':researchFmt(c.value)+' °C',
    [['Fin exclusivo (Perú)',researchStamp(c.end)],['Cobertura',researchPct(c.coverage)],['Estado',c.state]],
    [['Hora mínima (Perú)',researchStamp(c.min)],['Hora máxima (Perú)',researchStamp(c.max)]])),
    'Sin ciclos de 24 h contenidos en el intervalo del ensayo.');
  showResearchCards('research-thermal',result.phases.map(p=>researchCard(p.trend,researchFmt(p.rate,3)+' °C/h',
    [['Inicio (Perú)',researchStamp(p.start)],['Fin',researchStamp(p.end)]],
    [['T inicial',researchFmt(p.first)+' °C'],['T final',researchFmt(p.last)+' °C']])),'Sin tramos térmicos identificados.');
}

function exportResearch(state) {
  const {result,group,start,end}=state;
  const stamp=researchStamp;
  const pair={canal:data.canal,ensayo:group.ensayo,reservorio:group.reservorio,inicio:stamp(start),fin:stamp(end)};
  const exportRows=[
    ...Object.entries(result.matrix).flatMap(([variable,items])=>items.map(r=>({...pair,variable,...r}))),
    ...result.periods.map(s=>({...pair,variable:'D2',label:s.parameter,origin:s.origin,unit:s.unit,
      n:s.n,cobertura:s.coverage.pct,estado:s.coverage.complete?'completo':'incompleto',inicio:stamp(s.start),fin:stamp(s.end),
      promedio:s.mean,minimo:s.min?.[1],maximo:s.max?.[1],hora_minimo:stamp(s.min?.[0]),hora_maximo:stamp(s.max?.[0]),
      desviacion:s.sd,amplitud:s.amplitude,cambio_neto:s.net,tasa_5min:s.rate.value,pendiente:s.slope,
      n_inicio:s.rate.n1,n_fin:s.rate.n2,cobertura_inicio:s.rate.c1,cobertura_fin:s.rate.c2})),
    ...thermalCycles(state).map(c=>({...pair,variable:'D2',id:'I5',label:'Ciclo térmico',unit:'°C',
      inicio:stamp(c.start),fin:stamp(c.end),amplitud:c.value,hora_minimo:stamp(c.min),hora_maximo:stamp(c.max),
      cobertura:c.coverage,estado:c.state})),
    ...result.phases.map(p=>({...pair,variable:'D2',id:'I5',label:p.trend,unit:'°C/h',origin:'REAL',
      inicio:stamp(p.start),fin:stamp(p.end),temperatura_inicial:p.first,temperatura_final:p.last,result:p.rate})),
    ...Object.entries(result.relation.fits).map(([name,f])=>({...pair,variable:'Complementario',label:fitNames[name],
      n:f.n,pearson:f.r,pendiente:f.slope,r2:f.r2,state:f.note})),
    ...Investigacion.descriptive(rows,start,end,$('bucket').value).map(s=>({...pair,variable:'Descriptivos',
      label:s.parameter,origin:s.origin,unit:s.unit,agrupacion:$('bucket').value,inicio_periodo:stamp(s.period),
      n:s.n,promedio:s.mean,minimo:s.min[1],maximo:s.max[1],hora_minimo:stamp(s.min[0]),hora_maximo:stamp(s.max[0]),desviacion:s.sd})),
  ];
  downloadCSV(exportRows,[...new Set(exportRows.flatMap(Object.keys))],'indicadores-'+group.ensayo+'.csv');
}

function renderResearch() {
  const group=groups[Number($('group').value)];
  const trial=data.ensayos_configurados?.find(t=>t.trial===group.ensayo && t.reservoir===group.reservorio);
  const trialBounds=trial ? [Date.parse(trial.start),Date.parse(trial.end)] : null;
  const kindSelect=$('research-kind');
  kindSelect.querySelector('[value="now"]').disabled=!trialBounds;
  if (!trialBounds && kindSelect.value==='now') kindSelect.value='trial';
  const kind=kindSelect.value;
  $('research-anchor-label').hidden=kind==='trial'||kind==='now';
  $('research-end-label').hidden=kind!=='custom';
  const now=Date.now();
  const anchor=time($('research-anchor').value);
  const custom=[anchor,time($('research-end').value)];
  const selected=Investigacion.interval(kind,anchor,trialBounds || (kind==='trial'?bounds:null),custom,now);
  const period=$('research-period');
  const step=data.intervalo_nominal_s*1000;
  const progress=Investigacion.elapsed(rows,trialBounds,Date.parse(trial?.plannedEnd || (trial?.kind==='history'?trial.end:'')),now,step);
  $('research-progress').hidden=$('research-progress-note').hidden=!progress;
  if (progress) facts('research-progress',[
    ['Avance del ensayo',researchHours(progress.elapsedMs)+(progress.plannedMs==null?'':' / '+researchHours(progress.plannedMs)+' · '+researchPct(progress.pct))],
    ['Cobertura efectiva del tiempo transcurrido',progress.elapsedMs?researchPct(progress.records.pct):'—'],
  ]);
  if (!selected || !Number.isFinite(selected[0]) || !(selected[0]<selected[1])) {
    researchState=undefined;
    period.textContent='Selecciona un intervalo válido. Los ciclos requieren un inicio de ensayo registrado.';
    $('research-csv').disabled=$('research-data').disabled=true;
    $('research-d2-section').hidden=true;
    for (const id of ['research-aligned','research-scatter']) if ($(id).data) Plotly.purge($(id));
    renderResearchPanel();
    return;
  }
  $('research-csv').disabled=$('research-data').disabled=false;
  const [start,end]=selected;
  const sourceEvidence=evidence.filter(e=>(!e.channel || e.channel===data.canal) &&
    (!e.trial || e.trial===group.ensayo));
  const result=Investigacion.analyze(rows,start,end,step,sourceEvidence,kind==='cycle',data.indicadores_investigacion?.nominales_s);
  const shift=['Madrugada','Mañana','Tarde','Noche'][Math.floor(Number(lima(start).slice(11,13))/6)];
  period.textContent=(kind==='shift'?shift+' · ':'')+researchStamp(start)+' a '+researchStamp(end)+' (fin exclusivo, Perú) · '+
    result.recorded.count+' marcas · '+researchPct(result.recorded.pct)+' de cobertura del intervalo · '+
    (result.recorded.complete?'completo':'incompleto')+
    (kind==='now'&&now<trialBounds[1]?' · provisional':'')+(kind==='trial'&&!trial?' · periodo publicado':'');
  researchState={result,group,trialBounds,start,end,step,kind};
  $('research-csv').onclick=()=>exportResearch(researchState);
  $('research-data').onclick=()=>downloadCSV(rows.filter(r=>Date.parse(r.fecha_peru)>=start && Date.parse(r.fecha_peru)<end),
    ['channel_id','entry_id','fecha_peru','ensayo','reservorio',...fields.flatMap(f=>[f.name,f.name+'_origen'])],'mediciones-intervalo.csv');
  renderResearchPanel();
}

function selectResearchTab(tab) {
  researchTab=tab.dataset.researchTab;
  for (const item of document.querySelectorAll('[data-research-tab]')) {
    const selected=item===tab;
    item.setAttribute('aria-selected',String(selected));
    item.tabIndex=selected?0:-1;
    $(item.getAttribute('aria-controls')).hidden=!selected;
  }
  if (data) renderResearchPanel();
}

function plotRelation(relation,step) {
  const x=[], ph=[], temp=[];
  let previous;
  for (const point of relation.pairs) {
    if (previous!==undefined && point.time-previous>1.5*step) { x.push(null); ph.push(null); temp.push(null); }
    x.push(lima(point.time)); ph.push(point.ph); temp.push(point.temp);
    previous=point.time;
  }
  const plot={responsive:true,displaylogo:false};
  Plotly.react($('research-aligned'),[
    {x,y:ph,name:'pH REAL',type:'scattergl',mode:'lines',connectgaps:false},
    {x,y:temp,name:'Temperatura REAL',type:'scattergl',mode:'lines',yaxis:'y2',connectgaps:false},
  ],{margin:{l:48,r:46,b:46,t:30},xaxis:{title:'Hora de Perú'},yaxis:{title:'pH'},
      yaxis2:{overlaying:'y',side:'right',title:'°C'},legend:{orientation:'h'}},plot);
  const scatter=[{x:relation.pairs.map(p=>p.temp),y:relation.pairs.map(p=>p.ph),name:'Pares REAL',
    type:'scattergl',mode:'markers',marker:{size:4,opacity:.55}}];
  if (relation.hourly.length) scatter.push({
    x:relation.hourly.map(p=>p.temp), y:relation.hourly.map(p=>p.ph), name:'Promedios horarios',
    type:'scatter',mode:'markers',marker:{size:7,symbol:'diamond'},
  });
  const fit=relation.fits.original;
  if (fit.slope!=null) {
    const extent=relation.pairs.reduce(([a,b],p)=>[Math.min(a,p.temp),Math.max(b,p.temp)],[Infinity,-Infinity]);
    scatter.push({x:extent,y:extent.map(t=>t*fit.slope+fit.intercept),name:'Regresión',type:'scatter',mode:'lines'});
  }
  Plotly.react($('research-scatter'),scatter,{margin:{l:48,r:20,b:46,t:30},
    xaxis:{title:'Temperatura (°C)'},yaxis:{title:'pH'},legend:{orientation:'h'}},plot);
}
function renderHistory() {
  const end=rows.length-page*50, list=rows.slice(Math.max(0,end-50),end).reverse();
  table('records',['ID','Fecha y hora · Perú',...fields.map(f=>f.name+' ('+f.unit+')')],list.map(r=>[r.entry_id,dateLabel(r.fecha_peru),...fields.map(f=>fmt(r[f.name])+' · '+r[f.name+'_origen'])]));
  $('page').textContent=(page+1)+' / '+Math.ceil(rows.length/50);
  $('prev').disabled=page===0; $('next').disabled=end<=50;
}
function renderSystem() {
  const q=data.calidad.find(match);
  facts('system',[['Intervalo nominal',data.intervalo_nominal_s+' s'],['Mensajes recibidos',fmt(q.mensajes)],['Pérdidas estimadas',fmt(q.perdidos_estimados)],['Cobertura estimada',fmt(q.cobertura_tramo_observado_pct_aprox)+' %'],['Mayor separación',fmt(q.mayor_separacion_s)+' s'],['Último mensaje · Perú',dateLabel(q.ultimo_registro)],['Último análisis exitoso · Perú',dateLabel(data.generado_peru)]]);
}
function openTab(name) {
  active=name;
  document.querySelectorAll('[data-tab]').forEach(b=>{
    const shown=b.dataset.tab===name;
    $(b.dataset.tab).hidden=!shown;
    if(shown){ b.setAttribute('aria-current','page'); $('title').textContent=b.textContent; }
    else b.removeAttribute('aria-current');
  });
  if(pendingData && (name==='resumen' || name==='estado')){ applyData(pendingData); return; }
  if(data) ({resumen:renderOverview,graficas:renderCharts,indicadores:renderResearch,historial:renderHistory,estado:renderSystem})[name]();
}
function applyData(payload) {
  const oldGroup=groups[Number($('group').value)];
  pendingData=null;
  data=payload;
  retroById=new Map((payload.sim_termo_retro || []).map(r=>[r.entry_id,r]));
  updateDownloads();
  groups=data.calidad;
  $('group').replaceChildren();
  groups.forEach((g,i)=>$('group').add(new Option(g.ensayo+' / '+g.reservorio,i)));
  $('group').selectedIndex=Math.max(0,groups.findIndex(g=>g.ensayo===oldGroup?.ensayo && g.reservorio===oldGroup?.reservorio));
  $('group').disabled=false;
  bounds=[Date.parse(data.consulta_inicio),Date.parse(data.consulta_fin_exclusivo)];
  range=bounds.slice(); $('from').value=lima(range[0]); $('to').value=lima(range[1]);
  $('source').textContent=(data.modo==='ARCHIVO_LOCAL'?'ARCHIVO LOCAL':data.modo==='PRUEBA_SINTETICA'?'PRUEBA SINTÉTICA':'THINGSPEAK')+'  /  CANAL '+data.canal;
  document.querySelector('.station').lastChild.textContent=' Canal '+data.canal;
  $('updated').textContent='Análisis exitoso · '+dateLabel(data.generado_peru)+' (Perú)';
  $('period').textContent=dateLabel(data.consulta_inicio)+' — '+dateLabel(data.consulta_fin_exclusivo)+' · Perú';
  $('message').hidden=true; $('group').onchange();
}
function init() {
  $('group').onchange=()=>{
    rows=data.mediciones.filter(match);
    $('research-anchor').value=lima(Date.parse(rows.at(-1).fecha_peru));
    $('research-end').value=lima(bounds[1]);
    page=0;openTab(active);
  };
  document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>openTab(b.dataset.tab));
  $('see-all').onclick=()=>openTab('graficas');
  for (const id of ['bucket','research-dimension-vd','research-dimension-vi','research-fit'])
    $(id).onchange=()=>{ if(data) renderResearchPanel(); };
  for (const [key,label] of Object.entries(fitNames)) $('research-fit').add(new Option(label,key));
  const researchTabs=[...document.querySelectorAll('[data-research-tab]')];
  researchTabs.forEach((tab,index)=>{
    tab.onclick=()=>selectResearchTab(tab);
    tab.onkeydown=event=>{
      const direction={ArrowLeft:-1,ArrowRight:1}[event.key];
      const target=event.key==='Home'?researchTabs[0]:event.key==='End'?researchTabs.at(-1):
        direction?researchTabs[(index+direction+researchTabs.length)%researchTabs.length]:null;
      if(target){ event.preventDefault(); selectResearchTab(target); target.focus(); }
    };
  });
  $('research-filter').onsubmit=event=>{event.preventDefault(); if(data) renderResearch();};
  $('research-kind').onchange=()=>{ if(data) renderResearch(); };
  $('continuity').onchange=()=>{if(data) renderCharts(true);};
  $('prev').onclick=()=>{page--;renderHistory();}; $('next').onclick=()=>{page++;renderHistory();};
  $('history-csv').onclick=()=>downloadCSV(rows,['channel_id','entry_id','fecha_peru','ensayo','reservorio',...fields.flatMap(f=>[f.name,f.name+'_origen'])],'historial.csv');
  $('detail-gap-note').textContent=$('gap-note').textContent;
  fields.forEach((field,i)=>{
    const box=el('article',undefined,'panel'), head=el('div',undefined,'panel-head'), graph=el('div',undefined,'plot');
    graph.id='plot-'+i;
    head.append(el('h2',field.name+' · '+field.unit),button('Ampliar',()=>{
      const connected=connectIntervals();
      $('detail-gap-note').hidden=!connected;
      detailField=field; $('detail-title').textContent=field.name+' · '+field.unit; $('detail').showModal();
      draw('detail-plot',field,selected(),$(graph.id).layout.xaxis.range,connected);
    }));
    box.append(head,graph,button('CSV del intervalo visible',()=>exportChart(graph.id,field))); $('charts').append(box);
  });
  $('close').onclick=()=>$('detail').close();
  $('detail-csv').onclick=()=>exportChart('detail-plot',detailField);
  for(const [label,hours] of [['30 min',.5],['1 h',1],['6 h',6],['24 h',24],['7 días',168],['Todo',null]]){
    $('quick').append(button(label,()=>updateRange(hours?Math.max(bounds[0],bounds[1]-hours*3600000):bounds[0],bounds[1])));
  }
  $('filter').onsubmit=e=>{
    e.preventDefault();
    const a=time($('from').value), b=time($('to').value);
    if(!(a<b && a>=bounds[0] && b<=bounds[1])){ $('range-status').textContent='Selecciona un intervalo dentro de las fechas de la consulta, con inicio anterior al fin.'; return; }
    updateRange(a,b);
  };
  for(const [file,label] of [['informe.html','Informe HTML'],['datos_limpios.csv','Mediciones CSV'],['resumen_dashboard.json','Análisis JSON'],['calidad_transmision.csv','Continuidad CSV'],['sim_termo_retro.csv','SIM_TERMO retrospectiva CSV']]){
    const a=el('a',label); a.dataset.file=file; $('files').append(a);
  }
  updateDownloads();
}

function updateDownloads() {
  for(const link of $('files').children) {
    link.href=currentChannel.path+'/'+link.dataset.file;
    if (link.dataset.file==='sim_termo_retro.csv') link.hidden=!retroById.size;
  }
}

async function loadChannels() {
  try {
    const response = await fetch('canales.json',{cache:'no-cache'});
    if(!response.ok) return;
    const manifest = await response.json();
    const channels = manifest.channels.filter(channel=>
      /^[1-9][0-9]{0,9}$/.test(channel.id) &&
      (channel.path==='datos' || channel.path==='datos/canales/'+channel.id));
    if(manifest.control){
      const control = new URL(manifest.control);
      if(control.protocol==='https:' && !control.username && !control.password){
        $('manage-trials').href = new URL('/admin',control).href;
        $('manage-trials').hidden = false;
      }
    }
    if(!channels.length) return;
    const requested = new URLSearchParams(location.search).get('canal');
    const selected = channels.find(channel=>channel.id===requested && channel.available) ||
      channels.find(channel=>channel.available);
    if(!selected) return;
    for(const channel of channels){
      const option = new Option('Canal '+channel.id+(channel.available?'':' · sin mediciones'),channel.id);
      option.disabled = !channel.available;
      $('channel').add(option);
    }
    $('channel').value = selected.id;
    $('channel-label').hidden = false;
    currentChannel = selected;
    updateDownloads();
    $('channel').onchange=()=>{
      const next = channels.find(channel=>channel.id===$('channel').value && channel.available);
      if(!next || next === currentChannel) return;
      const url = new URL(location.href);
      url.searchParams.set('canal',next.id);
      location.assign(url);
    };
  } catch {
    // Las publicaciones anteriores al catálogo siguen usando la ruta principal.
  }
}

async function checkPublication() {
  if(checking || document.hidden) return;
  checking=true;
  try {
    const path=currentChannel.path+'/resumen_dashboard.json'+(data?'?v='+Math.floor(Date.now()/60000):'');
    const marker=response=>response.headers.get('etag') || response.headers.get('last-modified');
    if(version && data){
      const head=await fetch(path,{method:'HEAD',cache:'no-cache'});
      if(head.ok && marker(head)===version){
        if(!pendingData) $('message').hidden=true;
        return;
      }
    }
    const response=await fetch(path,{cache:'no-cache'});
    if(!response.ok) throw Error();
    const next=await response.json();
    if(currentChannel.id && String(next.canal)!==currentChannel.id) throw Error();
    if(!next.registros || !next.calidad?.length || !next.mediciones?.length) throw Error();
    version=marker(response);
    if(data && Date.parse(next.generado_peru)<=Date.parse(data.generado_peru)) return;
    if(!data || active==='resumen' || active==='estado'){
      applyData(next);
    } else {
      pendingData=next;
      $('message').replaceChildren('Nueva publicación · '+dateLabel(next.generado_peru)+' (Perú) ',
        button('Ver datos actualizados',()=>{ if($('detail').open) $('detail').close(); applyData(pendingData); }));
      $('message').hidden=false;
    }
  } catch {
    $('message').hidden=false;
    $('message').textContent=data?'Se muestra el último análisis disponible. Se volverá a comprobar la publicación.':'No se pudo abrir el análisis. Comprueba la conexión con el sitio.';
    if(pendingData) $('message').append(button('Ver datos actualizados',()=>{if($('detail').open) $('detail').close(); applyData(pendingData);}));
  } finally { checking=false; }
}
init();
loadChannels().then(()=>{
  checkPublication();
  setInterval(checkPublication,60000);
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) checkPublication(); });
});
fetch('evidencia.json',{cache:'no-cache'}).then(response=>response.ok?response.json():[]).then(items=>{
  if (Array.isArray(items)) evidence=items;
  if (data && active==='indicadores') renderResearch();
}).catch(()=>{});
