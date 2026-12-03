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
const originLabel = origin => ({SIM_AUTO:'SIM automática',SIM_MANUAL:'SIM manual',SIM_TERMO:'SIM térmica/pH'}[origin] || origin);
let data, rows = [], groups = [], page = 0, active = 'resumen', range, detailField;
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
  const {list}=plots.get(id);
  const bounds=$(id).layout.xaxis.range;
  const visible=list.filter(r=>{
    const x=Date.parse(wall(r.fecha_peru)+'Z');
    const asUTC=v=>typeof v==='number'?v:Date.parse(v.replace(' ','T')+'Z');
    return !bounds || (x>=asUTC(bounds[0]) && x<=asUTC(bounds[1]));
  });
  downloadCSV(visible,['channel_id','entry_id','fecha_peru','ensayo','reservorio',field.name,field.name+'_origen'],field.name+'.csv');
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
      const gap=missing || stamp-previous.stamp>1500*data.intervalo_nominal_s;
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
  const layout={margin:{l:58,r:18,t:18,b:55},paper_bgcolor:'#fff',plot_bgcolor:'#fff',
    font:{family:'Segoe UI, sans-serif',color:'#284852'},showlegend:true,legend:{orientation:'h',y:1.15},
    dragmode:view?.dragmode??'zoom',xaxis:{type:'date',title:{text:'Hora de Perú'},
      range:view?.xaxis.range??bounds,autorange:view?.xaxis.autorange,gridcolor:'#e2ecec',nticks:5},
    yaxis:{title:{text:field.unit},range:view?.yaxis.range,autorange:view?.yaxis.autorange,gridcolor:'#dce9e9',zeroline:false},
    annotations:traces.length?[]:[{text:'Sin lecturas válidas en el intervalo',xref:'paper',yref:'paper',x:.5,y:.5,showarrow:false}]};
  plots.set(id,{list});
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
function renderStats() {
  const bucket=$('bucket').value;
  const headers=['Variable','Origen','Unidad','n','Media','Mínimo','Fecha y hora del mínimo','Máximo','Fecha y hora del máximo','Desv. est.'];
  if(bucket!=='global') headers.unshift('Inicio · Perú');
  const body=data[bucket].filter(match).map(r=>{
    const line=[r.variable,r.origen,r.unidad,r.n,fmt(r.media),fmt(r.min),dateLabel(r.fecha_min),fmt(r.max),dateLabel(r.fecha_max),fmt(r.desv_est)];
    if(bucket!=='global') line.unshift(dateLabel(r.periodo_inicio_peru)); return line;
  });
  table('stats',headers,body);
}

function renderResearch() {
  renderStats();
  const group=groups[Number($('group').value)];
  const trial=data.ensayos_configurados?.find(t=>t.trial===group.ensayo && t.reservoir===group.reservorio);
  const trialBounds=trial ? [Date.parse(trial.start),Date.parse(trial.end)] : null;
  const kind=$('research-kind').value;
  const anchor=time($('research-anchor').value);
  const custom=[anchor,time($('research-end').value)];
  const selected=Investigacion.interval(kind,anchor,trialBounds || (kind==='trial'?bounds:null),custom);
  const period=$('research-period');
  if (!selected || !Number.isFinite(selected[0]) || !(selected[0]<selected[1])) {
    period.textContent='Selecciona un intervalo válido. Los ciclos requieren un inicio de ensayo registrado.';
    $('research-csv').disabled=$('research-data').disabled=true;
    for (const id of ['vd','vi','d2','cycles','thermal','relation','aligned','scatter']) $('research-'+id).replaceChildren();
    return;
  }
  $('research-csv').disabled=$('research-data').disabled=false;
  const [start,end]=selected;
  const step=data.intervalo_nominal_s*1000;
  const sourceEvidence=evidence.filter(e=>(!e.channel || e.channel===data.canal) &&
    (!e.trial || e.trial===group.ensayo));
  const result=Investigacion.analyze(rows,start,end,step,sourceEvidence,kind==='cycle');
  const stamp=t=>Number.isFinite(t)?lima(t).replace('T',' '):'—';
  const percentage=p=>fmt(p)+' %';
  const shift=['Madrugada','Mañana','Tarde','Noche'][Math.floor(Number(lima(start).slice(11,13))/6)];
  period.textContent=(kind==='shift'?shift+' · ':'')+stamp(start)+' a '+stamp(end)+' (fin exclusivo, Perú) · '+
    result.recorded.count+' marcas · '+percentage(result.recorded.pct)+' de cobertura · '+
    (result.recorded.complete?'completo':'incompleto')+(kind==='trial'&&!trial?' · periodo publicado; falta declarar el ensayo':'');
  const columns=['id','dimension','label','result','unit','method','origin','state'];
  for (const group of ['vd','vi'])
    table('research-'+group,['ID','Dimensión','Indicador','Resultado','Unidad','Método','Procedencia','Estado'],
      result.matrix[group].map(row=>columns.map(c=>c==='result'?fmt(row[c]):row[c])));
  table('research-d2',['Parámetro','Unidad','Procedencia','Inicio del tramo (Perú)','Fin exclusivo',
    'n','Cobertura','Estado','Media','Mín.','Hora mín.','Máx.','Hora máx.','s','Amplitud',
    'Cambio neto','Δ medias extremos','Tasa 5 min /h','Pendiente /h','n inicio / fin','Cobertura extremos','Tiempos medios (Perú)'],
    result.periods.map(s=>[s.parameter,s.unit,s.origin,stamp(s.start),stamp(s.end),s.n,
      percentage(s.coverage.pct),s.coverage.complete?'Completo':'Incompleto',fmt(s.mean),
      fmt(s.min?.[1]),stamp(s.min?.[0]),fmt(s.max?.[1]),stamp(s.max?.[0]),fmt(s.sd),fmt(s.amplitude),
      fmt(s.net),fmt(s.rate.delta),fmt(s.rate.value),fmt(s.slope),s.rate.n1+' / '+s.rate.n2,
      percentage(s.rate.c1)+' / '+percentage(s.rate.c2),stamp(s.rate.t1)+' / '+stamp(s.rate.t2)]));
  const cycles=[];
  if (trialBounds) {
    const day=86400000;
    const first=Math.max(0,Math.ceil((start-trialBounds[0])/day));
    const last=Math.min(end,trialBounds[1]);
    for (let a=trialBounds[0]+first*day;a+day<=last;a+=day) {
      const cycle=kind==='cycle'&&a===start?result:Investigacion.analyze(rows,a,a+day,step,[],true);
      const thermal=cycle.periods.find(p=>p.parameter==='Temperatura'&&p.origin.startsWith('REAL'));
      const value=cycle.matrix.vd.find(r=>r.id==='I5'&&r.result!==null)?.result;
      cycles.push([stamp(a),stamp(a+day),fmt(value),stamp(thermal?.min?.[0]),stamp(thermal?.max?.[0]),
        percentage(thermal?.coverage.pct??0),value==null?'Incompleto':'Completo']);
    }
  }
  table('research-cycles',['Inicio (Perú)','Fin exclusivo','ΔT (°C)','Hora mínima','Hora máxima','Cobertura','Estado'],cycles);
  table('research-thermal',['Dirección','Inicio (Perú)','Fin','T inicial (°C)','T final (°C)','Tasa (°C/h)'],
    result.phases.map(p=>[p.trend,stamp(p.start),stamp(p.end),fmt(p.first),fmt(p.last),fmt(p.rate)]));
  const fitNames={original:'Pares reales',horario:'Promedios horarios',variaciones:'Variaciones de horas consecutivas',
    calentamiento:'Calentamiento',enfriamiento:'Enfriamiento'};
  table('research-relation',['Serie','n','Pearson r','Pendiente (pH/°C)','R²','Evaluación'],
    Object.entries(result.relation.fits).map(([name,f])=>[fitNames[name],f.n,fmt(f.r),fmt(f.slope),fmt(f.r2),
      f.note || (result.relation.coverage.complete?'Cobertura completa':'Cobertura parcial de los pares')]));
  plotRelation(result.relation,step);
  const pair={canal:data.canal,ensayo:group.ensayo,reservorio:group.reservorio,inicio:stamp(start),fin:stamp(end)};
  const exportRows=[
    ...Object.entries(result.matrix).flatMap(([variable,items])=>items.map(r=>({...pair,variable,...r}))),
    ...result.periods.map(s=>({...pair,variable:'D2',label:s.parameter,origin:s.origin,unit:s.unit,
      n:s.n,cobertura:s.coverage.pct,estado:s.coverage.complete?'completo':'incompleto',inicio:stamp(s.start),fin:stamp(s.end),
      promedio:s.mean,minimo:s.min?.[1],maximo:s.max?.[1],hora_minimo:stamp(s.min?.[0]),hora_maximo:stamp(s.max?.[0]),
      desviacion:s.sd,amplitud:s.amplitude,cambio_neto:s.net,tasa_5min:s.rate.value,pendiente:s.slope,
      n_inicio:s.rate.n1,n_fin:s.rate.n2,cobertura_inicio:s.rate.c1,cobertura_fin:s.rate.c2})),
    ...cycles.map(([inicio,fin,amplitud,hora_minimo,hora_maximo,cobertura,estado])=>
      ({...pair,variable:'D2',id:'I5',label:'Ciclo térmico',unit:'°C',inicio,fin,amplitud,hora_minimo,hora_maximo,cobertura,estado})),
    ...result.phases.map(p=>({...pair,variable:'D2',id:'I5',label:p.trend,unit:'°C/h',origin:'REAL',
      inicio:stamp(p.start),fin:stamp(p.end),temperatura_inicial:p.first,temperatura_final:p.last,result:p.rate})),
    ...Object.entries(result.relation.fits).map(([name,f])=>({...pair,variable:'Complementario',label:fitNames[name],
      n:f.n,pearson:f.r,pendiente:f.slope,r2:f.r2,state:f.note})),
  ];
  $('research-csv').onclick=()=>downloadCSV(exportRows,
    [...new Set(exportRows.flatMap(Object.keys))],'indicadores-'+group.ensayo+'.csv');
  $('research-data').onclick=()=>downloadCSV(rows.filter(r=>Date.parse(r.fecha_peru)>=start && Date.parse(r.fecha_peru)<end),
    ['channel_id','entry_id','fecha_peru','ensayo','reservorio',...fields.flatMap(f=>[f.name,f.name+'_origen'])],'mediciones-intervalo.csv');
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
  $('bucket').onchange=renderStats;
  $('research-filter').onsubmit=event=>{event.preventDefault(); if (data) renderResearch();};
  $('research-kind').onchange=()=>{
    $('research-end-label').hidden=$('research-kind').value!=='custom';
    $('research-anchor-label').hidden=$('research-kind').value==='trial';
    if (data) renderResearch();
  };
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
  for(const [file,label] of [['informe.html','Informe HTML'],['datos_limpios.csv','Mediciones CSV'],['resumen_dashboard.json','Análisis JSON'],['calidad_transmision.csv','Continuidad CSV']]){
    const a=el('a',label); a.dataset.file=file; $('files').append(a);
  }
  updateDownloads();
}

function updateDownloads() {
  for(const link of $('files').children) link.href=currentChannel.path+'/'+link.dataset.file;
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
