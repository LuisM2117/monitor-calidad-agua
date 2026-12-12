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
const simulated = origin => origin?.startsWith('SIM');
const originLabel = origin => Investigacion.originName[origin] || 'Sin datos';
const studyLabel = name => name==='Medición física'?'Medido':name;
const fieldTitle = field => field.name==='pH'?'pH':field.name+' ('+field.unit+')';
let data, rows = [], groups = [], page = 0, active = 'resumen', range, detailField;
let retroById = new Map(), modelById = new Map();
let chartBounds, chartOrigin;
let thesis, thesisRows = [], chartSource, documented=[], editingPeriod;
const currentView=()=>groups[Number($('group').value)];
let viewCatalog=[], hiddenViewKeys=new Set();
const analysisRows=()=>thesis?.complete && $('research-base').value==='thesis'?thesisRows:rows;
const sourceLabel=()=>analysisRows()===thesisRows?'Corte verificado de la tesis':'Historial actualizado';
const exclusion = r=>Investigacion.intervention(Date.parse(r.fecha_peru),documented)?.label || '';
const viewId=group=>group.period?.id || group.ensayo || 'historial';
const chartSettings=()=>({minutes:Number($('timescale').value),method:$('chart-method').value,style:$('chart-style').value,
  include:$('show-interventions').checked});
const intervalText=minutes=>minutes>=60?minutes/60+' h':minutes+' min';
const chartGap=()=>1500*data.intervalo_nominal_s;
const references={
  pH:[[6.5,'Límite normativo inferior'],[8.5,'Límite normativo superior']],
  ORP:[[650,'Referencia operacional']],
  Turbidez:[[5,'Límite normativo']],
  Temperatura:[[25,'Umbral de vigilancia térmica']],
};
const referenceText={
  pH:'6,5–8,5 pH · normativa',ORP:'≥ 650 mV · operacional',
  Turbidez:'≤ 5 NTU · normativa',Temperatura:'≤ 25 °C · vigilancia térmica',
};
let evidence = [];
let bounds, pendingData, checking=false, version, publishedAt=null;
let currentChannel = {path:'datos',available:true};
const plots = new Map();

function reportFailure(message,error) {
  console.error(message,error);
  window.dispatchEvent(new CustomEvent('dashboard:failed',{detail:message}));
}

function clearStatus() {
  $('message').hidden=true;
  $('reload-dashboard').hidden=true;
}

async function readJson(path, timeout=20000) {
  const response=await fetch(path,{cache:'no-cache',signal:AbortSignal.timeout(timeout)});
  if (!response.ok) throw new Error('HTTP '+response.status+' en '+path);
  return {response,payload:await response.json()};
}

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
function chartPoints(list,field,mode) {
  const selectedMode=mode||'compare';
  const points=[];
  for (const r of list) {
    const t=Date.parse(r.fecha_peru), entry={row:r,t,intervention:exclusion(r)};
    for (const reading of Investigacion.observations(r,field.name)) {
      if (Investigacion.includesOrigin(field.name,reading.origin,selectedMode))
        points.push({...entry,...reading,gap:reading.gap || reading.origin==='SIM_TERMO_ESP32' && r.termico_intervalo_omitido});
    }
  }
  return points;
}

function plotView(id) {
  const plot=plots.get(id), layout=$(id).layout;
  const [start,end]=plot.interval;
  const visible=layout?.xaxis?.range;
  if (!visible || layout.xaxis.autorange) return [start,end];
  const read=v=>(typeof v==='number'?v:Date.parse(v.replace(' ','T')+'Z'))+5*3600000;
  return [Math.max(start,read(visible[0])),Math.min(end,read(visible[1]))];
}

function exportChart(id,field,grouped) {
  const {points,buckets,settings,interval}=plots.get(id);
  const [a,b]=plotView(id);
  const meta={channel_id:data.canal,vista:viewId(currentView()),variable:field.name,unidad:field.unit,
    inicio_vista:researchStamp(a),fin_vista_exclusivo:researchStamp(b),
    inicio_consulta:researchStamp(interval[0]),fin_consulta_exclusivo:researchStamp(interval[1]),
    criterio_exclusion:settings.include?'Intervenciones incluidas':criteria({interventions:documented})||'Sin exclusiones'};
  if (grouped) {
    const list=buckets.filter(p=>p.start<b && p.end>a).map(p=>({...meta,procedencia:p.origin,
      agrupacion_minutos:settings.minutes,metodo:settings.method,inicio_intervalo:researchStamp(p.start),
      fin_intervalo_exclusivo:researchStamp(p.end),valor:p.value,minimo:p.min,maximo:p.max,n:p.n,
      primer_entry_id:p.first.row.entry_id,ultimo_entry_id:p.last.row.entry_id,en_intervencion:p.interventions}));
    downloadCSV(list,[...Object.keys(meta),'procedencia','agrupacion_minutos','metodo','inicio_intervalo','fin_intervalo_exclusivo',
      'valor','minimo','maximo','n','primer_entry_id','ultimo_entry_id','en_intervencion'],field.name+'-agrupados.csv');
    return;
  }
  const list=points.filter(p=>p.t>=a && p.t<b).map(({row:r,value,origin,intervention})=>({...meta,channel_id:r.channel_id,
    entry_id:r.entry_id,fecha_peru:r.fecha_peru,ensayo:r.ensayo,reservorio:r.reservorio,valor:value,procedencia:origin,
    metodo:'sin agrupación',intervencion:intervention}));
  downloadCSV(list,[...Object.keys(meta),'entry_id','fecha_peru','ensayo','reservorio','valor','procedencia','metodo','intervencion'],
    field.name+'-originales.csv');
}

function chartTraces(points,buckets,field,settings) {
  const byOrigin=new Map();
  const aggregated=settings.minutes>0;
  for (const p of aggregated?buckets:points) {
    if (!byOrigin.has(p.origin)) byOrigin.set(p.origin,[]);
    byOrigin.get(p.origin).push(p);
  }
  return [...byOrigin].flatMap(([origin,items])=>{
    const x=[],y=[], low=[],high=[], tooltip=[];
    let before;
    for (const p of items) {
      const stamp=aggregated?p.start+(p.end-p.start)/2:p.t;
      if (before!==undefined && (p.gap || !aggregated && stamp-before>chartGap())) {
        x.push(null);y.push(null);low.push(null);high.push(null);tooltip.push(null);
      }
      x.push(lima(stamp));y.push(p.value);low.push(p.min??null);high.push(p.max??null);
      tooltip.push(aggregated?researchStamp(p.start)+' – '+researchStamp(p.end)+' · n '+p.n:researchStamp(p.t));
      before=stamp;
    }
    const retrospective=origin==='SIM_TERMO_RETRO'||origin==='SIM_TERMO_RETRO_EXT';
    const color=retrospective?(origin==='SIM_TERMO_RETRO_EXT'?'#84387f':'#174e58'):field.color;
    const name=originLabel(origin);
    const traces=[];
    if (aggregated && settings.method==='banda') traces.push(
      {x,y:low,type:'scatter',mode:'lines',line:{color,width:0},hoverinfo:'skip',showlegend:false,connectgaps:false},
      {x,y:high,type:'scatter',mode:'lines',line:{color,width:0},fill:'tonexty',hoverinfo:'skip',showlegend:false,connectgaps:false});
    traces.push({x,y,customdata:tooltip,type:'scatter',mode:settings.style,name,connectgaps:false,
      line:{color,width:1.7,dash:retrospective?'dash':simulated(origin)?'dot':'solid'},
      marker:{color,size:3,symbol:simulated(origin)?'diamond':'circle'},
      hovertemplate:'%{customdata} · Perú<br>%{y:.4f} '+field.unit+'<extra>'+name+'</extra>'});
    return traces;
  });
}

function draw(id,field,list,interval,settings,view,mode) {
  const points=chartPoints(list,field,mode);
  const buckets=Vistas.aggregate(points,...interval,settings.minutes,settings.method,chartGap());
  const traces=chartTraces(points,buckets,field,settings);
  const layout={margin:{l:58,r:18,t:32,b:52},paper_bgcolor:'#fff',plot_bgcolor:'#fff',
    font:{family:'Segoe UI, sans-serif',color:'#284852'},showlegend:true,legend:{orientation:'h',y:1.02},
    dragmode:view?.dragmode??'zoom',xaxis:{type:'date',title:{text:'Hora de Perú'},
      range:view?.xaxis.range??interval.map(lima),autorange:view?.xaxis.autorange,gridcolor:'#e2ecec',nticks:5},
    yaxis:{title:{text:field.unit},range:view?.yaxis.range,autorange:view?.yaxis.autorange,gridcolor:'#dce9e9',zeroline:false},
    annotations:traces.length?[]:[{text:'Sin lecturas válidas en el intervalo',xref:'paper',yref:'paper',x:.5,y:.5,showarrow:false}]};
  layout.shapes=references[field.name].map(([y,label])=>({type:'line',xref:'paper',x0:0,x1:1,y0:y,y1:y,
    line:{color:label.includes('normativo')?'#a24348':'#496480',width:1,dash:label.includes('normativo')?'dash':'dot'},
    label:{text:label+' · '+y+' '+field.unit,textposition:'end',font:{size:11}}}));
  if (settings.include) layout.shapes.push(...documented
    .filter(i=>i.end>interval[0] && i.start<interval[1])
    .map(i=>({type:'rect',xref:'x',yref:'paper',x0:lima(Math.max(i.start,interval[0])),x1:lima(Math.min(i.end,interval[1])),y0:0,y1:1,
      fillcolor:'rgba(180,123,49,.15)',line:{width:0},layer:'below'})));
  plots.set(id,{points,buckets,settings,interval});
  return Plotly.react($(id),traces,layout,{responsive:true,scrollZoom:true,displaylogo:false,
    modeBarButtonsToRemove:['select2d','lasso2d','toImage']})
    .then(graph=>{if(graph.getClientRects().length) return Plotly.Plots.resize(graph);});
}

function downloadChart(id,field) {
  const format=s=>lima(s).replaceAll(':','').replace('T','-');
  const view=plotView(id), {settings}=plots.get(id);
  return Plotly.downloadImage($(id),{format:'png',filename:[field.name,data.canal,viewId(currentView()),
    ...view.map(format),settings.minutes?settings.minutes+'min-'+settings.method:'original',
    settings.include?'con-intervenciones':'sin-intervenciones'].join('-')});
}

function selected() {
  return Vistas.select(chartSource||rows,String(data.canal),...range)
    .filter(r=>$('show-interventions').checked || !exclusion(r));
}
function updateRange(a,b) {
  range=[a,b]; $('from').value=lima(a); $('to').value=lima(b);
  if(active==='graficas') renderCharts();
}
function renderCharts(preserveView=false) {
  const list=selected(),settings=chartSettings();
  $('chart-method').disabled=!settings.minutes;
  $('detail-grouped').disabled=!settings.minutes;
  $('interventions-note').hidden=!documented.length || !settings.include;
  $('range-status').textContent=list.length+' mensajes · '+researchStamp(range[0])+' a '+researchStamp(range[1])+
    ' (fin exclusivo, Perú). '+(settings.minutes?'Bloques de '+intervalText(settings.minutes)+' alineados a la hora de Perú.':'Datos sin agrupación.');
  fields.forEach((field,i)=>{
    const id='plot-'+i;
    $('grouped-'+i).disabled=!settings.minutes;
    draw(id,field,list,range,settings,preserveView?$(id).layout:undefined,chartOrigin);
  });
}
function renderOverview() {
  const last=rows.at(-1);
  const evaluation=new Map(Investigacion.overview(rows).map(row=>[row.key,row]));
  const measured={within:[],outside:[],watch:[]};
  const grade=(name,reading)=>reading?
    (Investigacion.within(name,reading.value)?'within':name==='Temperatura'?'watch':'outside'):'absent';
  $('cards').replaceChildren(...fields.map(field=>{
    const card=el('article',undefined,'card'), head=el('header'), value=el('div',undefined,'reading');
    const {latest:reading,lastPhysical}=evaluation.get(field.name);
    const temperature=field.name==='Temperatura';
    const status=grade(field.name,reading);
    const state={within:temperature?'Dentro del umbral':'Dentro de referencia',outside:'Fuera de referencia',
      watch:'Supera el umbral de vigilancia',absent:'Sin lectura disponible'}[status];
    if (lastPhysical) measured[grade(field.name,lastPhysical)].push(field.name);
    card.style.setProperty('--tone',field.color);
    head.append(el('h3',field.name),badge(reading?.origin));
    value.append(document.createTextNode(researchFmt(reading?.value,readingDigits(field.name))),el('small',' '+field.unit));
    const meta=el('div',undefined,'card-meta');
    meta.append(el('small',referenceText[field.name]),el('span',state,'state '+status),
      el('small','Última válida · '+dateLabel(reading?.date)+(reading?' · Perú':'')));
    card.append(head,value,meta);
    return card;
  }));
  const descriptions=[['Dentro de referencia o umbral',measured.within],['Fuera de referencia',measured.outside],
    ['Supera el umbral de vigilancia',measured.watch]].filter(([,values])=>values.length)
    .map(([label,values])=>label+': '+values.join(', '));
  const unavailable=fields.filter(f=>!Object.values(measured).some(names=>names.includes(f.name))).map(f=>f.name);
  $('measured-status').textContent='Evaluación de las últimas lecturas físicas. '+
    [...descriptions,...(unavailable.length?['Sin última lectura física: '+unavailable.join(', ')]:[])].join('. ')+'.';
  table('period-evaluation',['Parámetro','Referencia','Válidas','Mínimo','Máximo','Media','Dentro','Fuera','Procedencia'],
    fields.flatMap(field=>{
      const {history}=evaluation.get(field.name);
      return (history.length?history:[{n:0}]).map(s=>[
        fieldTitle(field),referenceText[field.name],fmt(s.n),...['min','max','mean'].map(k=>researchFmt(s[k],readingDigits(field.name))),
        researchPct(s.inside,2),researchPct(s.outside,2),originLabel(s.origin)
      ]);
    }));
  const q=viewQuality();
  facts('facts',[['Mensajes del grupo',fmt(rows.length)],['Última transmisión · Perú',dateLabel(last?.fecha_peru)],['Intervalos largos',fmt(q.intervalos_mayores_1_5x)]]);
}
const readingDigits = parameter => parameter==='ORP'?1:2;
const researchFmt = (value,digits=2) => typeof value==='number'
  ? value.toLocaleString('es-PE',{maximumFractionDigits:digits}) : value ?? '—';
const researchStamp = t=>Number.isFinite(t)?lima(t).replace('T',' '):'—';
const researchPct = (p,digits=1)=>p==null?'—':researchFmt(p,digits)+' %';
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

function intervalResults(state,family) {
  state.intervals ||= {};
  if (state.intervals[family]) return state.intervals[family];
  const {trialBounds,now,step,mode,source,protocol}=state;
  return state.intervals[family]=Investigacion.windows(family,trialBounds,now).map((slot,i)=>{
    const [start,end]=Investigacion.intersection(slot,trialBounds,now);
    const full=slot[0]===start && slot[1]===end;
    const result=Investigacion.analyze(source,start,end,step,[],family==='cycle',{},mode,full,protocol);
    const exclusions=(protocol?.interventions||[]).filter(r=>r.start<end && r.end>start);
    const label=family==='cycle'?'Día '+(i+1):family==='shift'?
      ['Madrugada','Mañana','Tarde','Noche'][Math.floor(Number(lima(slot[0]).slice(11,13))/6)]:'Hora '+(i+1);
    return {slot,start,end,full,result,exclusions,label};
  });
}

function renderIntervals(state) {
  const family=$('research-table-kind').value;
  const csv=intervalResults(state,family).flatMap(({slot,start,end,full,result,exclusions,label})=>
    result.matrix.vd.filter(r=>r.dimension==='D2' && (r.id!=='IVD5' || family==='cycle' || r.unit==='°C/h'))
    .map(r=>({
      canal:data.canal,ensayo:state.group.ensayo,reservorio:state.group.reservorio,vista:viewId(state.group),corte:state.base,
      intervalo:label,inicio_programado:researchStamp(slot[0]),fin_programado:researchStamp(slot[1]),
      inicio:researchStamp(start),fin_exclusivo:researchStamp(end),periodo:full?'Transcurrido':'Parcial',
      indicador:r.id,descripcion:r.label,procedencia:r.origin,resultado:r.result,unidad:r.unit,metodo:r.method,
      registros_validos:r.n,cobertura_parametro:r.cobertura,
      esperados:result.tally.expected,ocupadas:result.tally.occupied,no_disponibles:result.tally.missing,
      recibidos:result.tally.available,adicionales:result.tally.additional,
      disponibilidad_pct:result.tally.availability,excluidos:result.tally.excluded,elegibles:result.tally.eligible,
      cobertura_analisis_pct:result.tally.analysisCoverage,cobertura_inicio:r.cobertura_inicio,cobertura_fin:r.cobertura_fin,
      intervencion:exclusions.map(r=>r.label).join(' / '),
      criterio_exclusion:criteria({interventions:exclusions,include:state.protocol?.include}),estado:r.state,
    })));
  table('research-intervals',['Intervalo en Perú','Indicador','Resultado','Cobertura','Estado'],
    csv.map(r=>[r.intervalo+' · '+r.inicio+' – '+r.fin_exclusivo+(r.periodo==='Parcial'?' · parcial':''),
      r.indicador+' · '+r.descripcion+' · '+studyLabel(r.procedencia),
      r.resultado==null?'—':researchFmt(r.resultado,r.unidad==='pH/h'||r.unidad==='NTU/h'?4:3)+' '+r.unidad,
      researchPct(r.cobertura_parametro),[r.estado,r.intervencion].filter(Boolean).join(' · ')]));
  $('research-interval-csv').onclick=()=>downloadCSV(csv,Object.keys(csv[0] || {}),
    ({hour:'horas',shift:'franjas-6h',cycle:'ciclos-24h'}[family])+'-'+viewId(state.group)+'.csv');
}

function renderDaily(state) {
  const cycles=intervalResults(state,'cycle');
  const x=cycles.map(c=>c.label);
  const dailyMeasure=id=>cycles.map(c=>c.result.matrix.vd.find(r=>r.id===id && r.origin==='Medición física' &&
    (id!=='IVD5' || r.unit==='°C'))?.result??null);
  const matches=c=>c.result.matrix.vd.filter(r=>r.dimension==='D1' && r.n);
  const byOrigin=new Map();
  cycles.forEach((c,i)=>matches(c).forEach(r=>{
    const key=r.label+' · '+studyLabel(r.origin);
    if (!byOrigin.has(key)) byOrigin.set(key,Array(x.length).fill(null));
    byOrigin.get(key)[i]=r.inside;
  }));
  const charts=[['pH medio','pH',[{x,y:dailyMeasure('IVD1')}]],
    ['Temperatura media','°C',[{x,y:dailyMeasure('IVD3')}]],['Fluctuación térmica','°C',[{x,y:dailyMeasure('IVD5')}]],
    ['Dentro de referencia','%',[...byOrigin].map(([name,y])=>({name,x,y}))]];
  const container=$('research-daily-charts');
  container.replaceChildren();
  charts.forEach(([title,unit,traces])=>{
    const panel=el('article',undefined,'panel'), plot=el('div',undefined,'plot');
    panel.append(el('h3',title),plot);
    container.append(panel);
    Plotly.react(plot,traces.map((trace,i)=>({...trace,type:'bar',marker:{color:fields[i%fields.length].color}})),
      {margin:{l:47,r:15,t:5,b:50},xaxis:{type:'category'},yaxis:{title:unit,...(unit==='%'?{range:[0,100]}:{})},
       barmode:'group',showlegend:unit==='%',legend:{orientation:'h'}},
      {responsive:true,displaylogo:false,toImageButtonOptions:{filename:title,format:'png'}});
  });
}

function getTrial(group) {
  if (thesis) return {start:thesis.start,end:thesis.end,plannedEnd:thesis.end};
  return data.ensayos_configurados?.find(t=>t.trial===group.ensayo && t.reservoir===group.reservorio);
}

function renderInstrument() {
  const {result:{matrix},group,start,end,base}=researchState;
  const dimension=$('research-dimension-vi').value;
  const history=evidence.filter(e=>e.historical);
  const origin=r=>({REAL:'Prueba de banco',AUTOMATIZADA:'Registros de ThingSpeak',TEORICO:'Referencia teórica'})[r.origin]||r.origin;
  const card=r=>researchCard(r.id+' · '+(r.label||'Caracterización anterior'),
    r.result==null?'—':researchFmt(r.result,6)+' '+r.unit,
    [['Procedencia',origin(r)],...(r.trial_source?[['Ensayo',r.trial_source]]:[])],
    [['Estado',r.state],['Ecuación o método',r.method],...(r.details||[]).map(d=>['Interpretación y alcance',d])]);
  $('instrument-period').textContent='Frecuencia del periodo · '+researchStamp(start)+' a '+researchStamp(end)+
    ' · Perú (fin exclusivo). '+base+'. Las pruebas de banco son resultados fijos.';
  showResearchCards('research-vi',matrix.vi.filter(r=>r.dimension===dimension).map(card));
  showResearchCards('instrument-history',history.map(card));
  $('instrument-csv').onclick=()=>downloadCSV([...matrix.vi,...history].map(r=>{
    const calculated=r.origin==='Registros de ThingSpeak';
    return {...r,origin:origin(r),historical:r.historical?'Sí':'',details:r.details?.join(' / '),
      ...(calculated?{canal:data.canal,ensayo:group.ensayo,reservorio:group.reservorio,
        inicio:researchStamp(start),fin:researchStamp(end),corte:base}:{})};
  }),['canal','ensayo','reservorio','inicio','fin','corte','id','label','result','unit','origin','trial_source','state','method','details','historical'],
  'validacion-instrumental-'+viewId(group)+'.csv');
}

function renderComparison() {
  const manifest=data.ensayos_configurados||[];
  const trials=['E02','E04'].map(id=>manifest.find(item=>item.trial===id));
  const hours=$('comparison-hours').valueAsNumber;
  const info=$('comparison-period'), exportButton=$('comparison-csv');
  const scope=data.corte_tesis;
  const interventions=(scope?.interventions||[]).map(i=>({start:Date.parse(i.start),end:Date.parse(i.end)}));
  const step=data.intervalo_nominal_s*1000;
  const sources=trials.map(trial=>trial&&{
    trial,start:Date.parse(trial.start),end:Math.min(bounds[1],Date.parse(trial.end)),
    rows:data.mediciones.filter(r=>r.ensayo===trial.trial && r.reservorio===trial.reservoir),
  });
  $('comparison-results').replaceChildren();
  exportButton.disabled=true;
  if (!sources.every(s=>s?.rows.length) || !Number.isInteger(hours) || hours<1 || hours>72) {
    info.textContent='Se requieren registros de ambos ensayos y una duración entera entre 1 y 72 horas.';
    return;
  }
  const duration=Math.min(hours*3600000,...sources.map(s=>Math.min(s.end,Date.parse(s.rows.at(-1).fecha_peru)+step)-s.start));
  if (duration<=0) { info.textContent='No hay un tramo común disponible.'; return; }
  info.textContent='Intervalo equivalente por ensayo · '+researchHours(duration)+
    (duration<hours*3600000?' de '+hours+' h solicitadas.':' solicitado.');
  const results=sources.flatMap(({trial,rows,start})=>{
    const end=start+duration;
    const {params,effective,fit}=Investigacion.compareTrial(rows,start,end,step,trial.trial==='E02'?interventions:[]);
    return params.map(s=>({
      ensayo:trial.trial,parámetro:s.key,inicio_peru:researchStamp(start),fin_exclusivo_peru:researchStamp(end),
      duración_efectiva_h:effective==null?null:effective/3600000,n:s.n,inicial:s.initial,final:s.final,media:s.mean,
      mínimo:s.min?.[1],máximo:s.max?.[1],desviación:s.sd,cambio_neto:s.key==='pH'?s.net:null,
      amplitud:s.amplitude,dentro_pct:s.inside,pearson_pH_temperatura:fit.r,pares:fit.n
    }));
  });
  table('comparison-results',['Ensayo / parámetro','Duración efectiva','Válidas','Inicial','Final','Media','Mínimo','Máximo',
    'Desv. estándar','Cambio neto pH','Amplitud / fluctuación','Dentro','Pearson (pares)'],
  results.map(r=>[r.ensayo+' · '+r.parámetro+(r.parámetro==='Temperatura'?' (°C)':''),
    r.duración_efectiva_h==null?'—':researchFmt(r.duración_efectiva_h,2)+' h',fmt(r.n),
    ...['inicial','final','media','mínimo','máximo','desviación','cambio_neto','amplitud'].map(k=>researchFmt(r[k],3)),
    researchPct(r.dentro_pct,2),r.parámetro==='pH'?researchFmt(r.pearson_pH_temperatura,3)+' ('+fmt(r.pares)+')':'—']));
  exportButton.disabled=false;
  exportButton.onclick=()=>downloadCSV(results,Object.keys(results[0]),'comparacion-E02-E04.csv');
}

function describeFit(fit) {
  const {direction,intensity,explained,slope,n,note}=Investigacion.interpretFit(fit);
  const text=[direction===null?(note||'Pearson carece de una estimación para la serie seleccionada.') :
    direction==='nula'?'Pearson es cero, en el tramo de intensidad muy débil de la escala descriptiva.':
      'Se observa una asociación lineal '+direction+' '+intensity+' entre el pH y la temperatura.'];
  if (explained!==null) text.push('El ajuste lineal representa aproximadamente el '+researchPct(explained)+' de la variabilidad del pH en esta serie.');
  if (slope!=null) text.push('Por cada aumento de 1 °C, el ajuste estima '+(slope===0?'un cambio de 0 pH':
    'una '+(slope>0?'subida':'bajada')+' de '+researchFmt(Math.abs(slope),4)+' unidades de pH')+'.');
  text.push('Pares válidos en la serie seleccionada · '+fmt(n)+'.');
  return text.join(' ');
}

function renderResearchPanel() {
  if (!researchState) {
    const id={vd:'research-vd',vi:'research-vi',relation:'research-relation',stats:'stats'}[researchTab];
    showResearchCards(id,[]);
    $('research-fit-interpretation').textContent='';
    $('instrument-period').textContent='';
    $('instrument-csv').disabled=true;
    return;
  }
  $('instrument-csv').disabled=false;
  const {result,step,start,end,mode,eligible}=researchState;
  if (researchTab==='vi') { renderInstrument(); return; }
  if (researchTab==='stats') {
    const descriptions=Investigacion.descriptive(eligible,start,end,$('bucket').value,mode);
    showResearchCards('stats',descriptions.map(s=>researchCard(s.parameter,researchFmt(s.mean)+' '+s.unit,
      [['Procedencia',studyLabel(s.origin)],['Lecturas',s.n],['Desviación estándar',researchFmt(s.sd)],
       ...(s.period===null?[]:[['Periodo (Perú)',researchStamp(s.period)]])],
      [['Mínimo',researchFmt(s.min[1])],['Hora del mínimo',researchStamp(s.min[0])],
       ['Máximo',researchFmt(s.max[1])],['Hora del máximo',researchStamp(s.max[0])]])));
    if ($('trial-comparison').open) renderComparison();
    return;
  }
  if (researchTab==='relation') {
    const name=$('research-fit').value, f=result.relation.fits[name];
    showResearchCards('research-relation',[researchCard(fitNames[name],null,
      [['Pares',f.n],['Pearson r',researchFmt(f.r,3)],['Pendiente (pH/°C)',researchFmt(f.slope,3)],['R²',researchFmt(f.r2,3)],
       ['Evaluación',f.note || (result.relation.coverage.complete?'Cobertura completa':'Cobertura parcial de los pares')]])]);
    $('research-fit-interpretation').textContent=describeFit(f);
    if (researchState.plotted) {
      for (const id of ['research-aligned','research-scatter']) if ($(id).layout) Plotly.Plots.resize($(id));
    } else {
      plotRelation(result.relation,step);
      researchState.plotted=true;
    }
    return;
  }
  const dimension=$('research-dimension-'+researchTab).value;
  const items=result.matrix.vd.filter(r=>r.dimension===dimension);
  showResearchCards('research-'+researchTab,items.map(r=>researchCard(r.id+' · '+r.label,
    r.result==null?'—':researchFmt(r.result,r.unit==='pH/h'||r.unit==='NTU/h'?4:3)+' '+r.unit,
    [['Procedencia',studyLabel(r.origin)],['Estado',r.state],
     ...(dimension==='D1'?[['Válidos',r.n],['Mínimo',researchFmt(r.min,3)],['Máximo',researchFmt(r.max,3)],
       ['Desviación estándar',researchFmt(r.sd,3)],['Hora del mínimo · Perú',researchStamp(r.minTime)],['Hora del máximo · Perú',researchStamp(r.maxTime)],
       ['Dentro de referencia',researchPct(r.inside,2)],['Fuera de referencia',researchPct(r.outside,2)]]:[['Cobertura',researchPct(r.cobertura)]])],
    [['Método',r.method]])));
  $('research-reference').hidden=dimension!=='D1';
  $('research-d2-section').hidden=dimension!=='D2';
  if (dimension!=='D2') return;
  showResearchCards('research-d2',result.periods.map(s=>researchCard(s.parameter+' · '+s.unit,null,
    [['Procedencia',studyLabel(s.origin)],['Registros',s.n],['Cobertura',researchPct(s.coverage.pct)],
     ['Estado',s.coverage.complete?'Completo':'Incompleto'],['Amplitud',researchFmt(s.amplitude)],['Cambio neto',researchFmt(s.net)]],
    [['Inicio (Perú)',researchStamp(s.start)],['Fin exclusivo',researchStamp(s.end)],['Media',researchFmt(s.mean)],
     ['Mínimo',researchFmt(s.min?.[1])],['Hora mínima',researchStamp(s.min?.[0])],['Máximo',researchFmt(s.max?.[1])],
     ['Hora máxima',researchStamp(s.max?.[0])],['Desviación estándar',researchFmt(s.sd)],['Cambio entre medias',researchFmt(s.rate.delta)],
     ['Tasa 5 min /h',researchFmt(s.rate.value,3)],['Pendiente /h',researchFmt(s.slope,3)],
     ['n inicio / fin',s.rate.n1+' / '+s.rate.n2],['Cobertura de extremos',researchPct(s.rate.c1)+' / '+researchPct(s.rate.c2)],
     ['Tiempos medios (Perú)',researchStamp(s.rate.t1)+' / '+researchStamp(s.rate.t2)]])));
  renderIntervals(researchState);
  if ($('research-daily').open) renderDaily(researchState);
  showResearchCards('research-thermal',result.phases.map(p=>researchCard(p.trend,researchFmt(p.rate,3)+' °C/h',
    [['Inicio (Perú)',researchStamp(p.start)],['Fin',researchStamp(p.end)]],
    [['T inicial',researchFmt(p.first)+' °C'],['T final',researchFmt(p.last)+' °C']])),'Sin tramos térmicos identificados.');
}

function exportResearch(state) {
  const {result,group,start,end}=state;
  const stamp=researchStamp;
  const pair={canal:data.canal,ensayo:group.ensayo,reservorio:group.reservorio,inicio:stamp(start),fin:stamp(end),vista:viewId(group),corte:state.base,agrupacion_grafica:'no aplicada a indicadores',criterio_exclusion:criteria(state.protocol)};
  const exportRows=[
    ...result.matrix.vd.map(({minTime,maxTime,...r})=>({...pair,variable:'VD',...r,hora_minimo:stamp(minTime),hora_maximo:stamp(maxTime)})),
    ...result.periods.map(s=>({...pair,variable:'D2',label:s.parameter,origin:s.origin,unit:s.unit,
      n:s.n,cobertura:s.coverage.pct,estado:s.coverage.complete?'completo':'incompleto',inicio:stamp(s.start),fin:stamp(s.end),
      promedio:s.mean,minimo:s.min?.[1],maximo:s.max?.[1],hora_minimo:stamp(s.min?.[0]),hora_maximo:stamp(s.max?.[0]),
      desviacion:s.sd,amplitud:s.amplitude,cambio_neto:s.net,tasa_5min:s.rate.value,pendiente:s.slope,
      n_inicio:s.rate.n1,n_fin:s.rate.n2,cobertura_inicio:s.rate.c1,cobertura_fin:s.rate.c2})),
    ...result.phases.map(p=>({...pair,variable:'D2',id:'IVD5',label:p.trend,unit:'°C/h',origin:'REAL',
      inicio:stamp(p.start),fin:stamp(p.end),temperatura_inicial:p.first,temperatura_final:p.last,result:p.rate})),
    ...Object.entries(result.relation.fits).map(([name,f])=>({...pair,variable:'Complementario',label:fitNames[name],
      n:f.n,pearson:f.r,pendiente:f.slope,r2:f.r2,state:f.note,interpretación:describeFit(f)})),
    {...pair,variable:'Registros',label:'Disponibilidad y cobertura',...result.tally},
    ...Investigacion.descriptive(state.eligible,start,end,$('bucket').value,state.mode).map(s=>({...pair,variable:'Descriptivos',
      label:s.parameter,origin:s.origin,unit:s.unit,agrupacion:$('bucket').value,inicio_periodo:stamp(s.period),
      n:s.n,promedio:s.mean,minimo:s.min[1],maximo:s.max[1],hora_minimo:stamp(s.min[0]),hora_maximo:stamp(s.max[0]),desviacion:s.sd})),
  ];
  downloadCSV(exportRows,[...new Set(exportRows.flatMap(Object.keys))],'indicadores-'+viewId(group)+'.csv');
}

function criteria(protocol) {
  if (protocol?.include) return 'Intervenciones incluidas (análisis exploratorio)';
  return (protocol?.interventions||[]).map(i=>researchStamp(i.start)+' a '+researchStamp(i.end)+' fin exclusivo · '+i.label).join(' / ');
}

function exportSamples(state,filtered) {
  const original=state.source.filter(r=>{const t=Date.parse(r.fecha_peru);return t>=state.start && t<state.end;});
  const selected=filtered?state.eligible.filter(r=>{const t=Date.parse(r.fecha_peru);return t>=state.start && t<state.end;}):original;
  const columns=['channel_id','entry_id','fecha_peru','ensayo','reservorio','vista','corte','inicio','fin_exclusivo','unidades','metodo','elegible','intervencion','criterio_exclusion',
    ...fields.flatMap(f=>[f.name,f.name+'_origen'])];
  if (filtered) columns.push('ORP_SIM_TERMO_RETRO','Turbidez_SIM_TERMO_RETRO','procedencia_reconstruccion',
    'ORP_SIM_MODELO_PYTHON','Turbidez_SIM_MODELO_PYTHON','procedencia_modelo_python','intervalo_omitido_modelo_s');
  const rule=criteria(state.protocol);
  downloadCSV(selected.map(r=>{
    const row={...r,vista:viewId(state.group),corte:state.base,metodo:'sin agrupación',inicio:researchStamp(state.start),fin_exclusivo:researchStamp(state.end),
      unidades:'pH (pH) / ORP (mV) / Turbidez (NTU) / Temperatura (°C)',
      elegible:Investigacion.physical(r) && (state.protocol?.include || !exclusion(r)),
      intervencion:exclusion(r),criterio_exclusion:rule};
    if (filtered) for (const key of ['ORP','Turbidez']) {
      if (!Investigacion.includesOrigin(key,r[key+'_origen'],state.mode)) {
        row[key]=null;
        row[key+'_origen']=null;
      }
      const origin=r.retro?.origin||'SIM_TERMO_RETRO';
      if (Investigacion.includesOrigin(key,origin,state.mode)) {
        row[key+'_SIM_TERMO_RETRO']=r.retro?.[key+'_SIM_TERMO_RETRO'];
        if (r.retro) row.procedencia_reconstruccion=origin;
      }
      if (r.model && Investigacion.includesOrigin(key,r.model.origen,state.mode)) {
        row[key+'_SIM_MODELO_PYTHON']=r.model[key];
        row.procedencia_modelo_python=r.model.origen;
        row.intervalo_omitido_modelo_s=r.model.intervalo_omitido_s;
      }
    }
    return row;
  }),columns,(filtered?'mediciones-elegibles-':'mediciones-originales-')+viewId(state.group)+'.csv');
}

function renderResearch() {
  const group=currentView(), trial=getTrial(group);
  const trialBounds=trial?[Date.parse(trial.start),Date.parse(trial.end)]:chartBounds;
  const now=Math.min(Date.now(),bounds[1]), step=data.intervalo_nominal_s*1000;
  const kind=$('research-kind').value, mode=$('research-origin').value;
  const custom=kind==='custom';
  const choices=Investigacion.windows(kind,trialBounds,now);
  const slot=$('research-slot'), previous=slot.value;
  const pick=kind!=='trial' && !custom;
  $('research-slot-label').hidden=!pick;
  $('research-anchor-label').hidden=$('research-end-label').hidden=!custom;
  slot.replaceChildren(...(pick?choices.map(([a,b])=>{
    const shift=kind==='shift'?['Madrugada','Mañana','Tarde','Noche'][Math.floor(Number(lima(a).slice(11,13))/6)]+' · ':'';
    return new Option(shift+researchStamp(a)+' a '+researchStamp(b),a);
  }):[]));
  if (pick && choices.some(([a])=>String(a)===previous)) slot.value=previous;
  const planned=custom?[time($('research-anchor').value),time($('research-end').value)]:
    pick?choices[slot.selectedIndex]:choices[0];
  const effective=planned && Investigacion.intersection(planned,trialBounds,now);
  const progress=Investigacion.elapsed(rows,trialBounds,group.period?.end??Date.parse(trial?.plannedEnd||''),now,step);
  $('research-progress').hidden=$('research-progress-note').hidden=!(trial||group.period);
  $('research-csv').disabled=$('research-data').disabled=$('research-original').disabled=$('research-charts').disabled=!effective;
  if (!effective) {
    researchState=undefined;
    $('research-period').textContent='El intervalo no coincide con el periodo transcurrido del ensayo.';
    $('research-d2-section').hidden=true;
    for (const id of ['research-aligned','research-scatter']) if ($(id).data) Plotly.purge($(id));
    renderResearchPanel();
    return;
  }
  const [start,end]=effective;
  const full=planned[0]===start && planned[1]===end && (kind!=='trial' || now>=trialBounds[1]);
  const source=analysisRows(), include=$('research-interventions').checked;
  const protocol={interventions:include?[]:documented,include,anchor:trialBounds[0]};
  const eligible=source.filter(r=>include || !exclusion(r));
  const result=Investigacion.analyze(source,start,end,step,evidence,kind==='cycle',
    data.indicadores_investigacion?.nominales_s,mode,full,protocol);
  if (trial||group.period) {
    const tally=Investigacion.tally(source,trialBounds[0],progress.end,step,protocol?.interventions);
    facts('research-progress',[
      [trial?'Avance del ensayo':'Avance del periodo',researchHours(progress.elapsedMs)+(progress.plannedMs==null?'':' / '+researchHours(progress.plannedMs)+' · '+researchPct(progress.pct))],
      ['Oportunidades esperadas / ocupadas',fmt(tally.expected)+' / '+fmt(tally.occupied)],
      ['Disponibilidad',researchPct(tally.availability,2)],
      ['No disponibles',fmt(tally.missing)],
      ['Mensajes únicos / adicionales',fmt(tally.available)+' / '+fmt(tally.additional)],
      ['IDs duplicados / marcas coincidentes',fmt(tally.duplicatedIds)+' / '+fmt(tally.coincident)],
      ['Mensajes excluidos / elegibles',fmt(tally.excluded)+' / '+fmt(tally.eligible)],
      ['Cobertura de análisis',researchPct(tally.analysisCoverage,2)],
    ]);
  }
  const describe=([a,b])=>researchStamp(a)+' a '+researchStamp(b);
  $('research-period').textContent='Seleccionado: '+describe(planned)+' · Efectivo: '+describe(effective)+
    ' (fin exclusivo, Perú) · '+(full?'Periodo transcurrido':'Periodo parcial')+
    ' · '+fmt(result.tally.occupied)+' de '+fmt(result.tally.expected)+' oportunidades ocupadas'+
    ' · '+fmt(result.tally.available)+' mensajes únicos, '+fmt(result.tally.additional)+' adicionales'+
    ' · '+fmt(result.tally.eligible)+' elegibles · '+researchPct(result.tally.analysisCoverage,2)+' de cobertura de análisis'+
    (include && documented.length?' · Exploratorio con intervenciones incluidas':'');
  researchState={result,group,trialBounds,start,end,step,kind,mode,now,source,eligible,protocol,base:sourceLabel()};
  $('research-csv').onclick=()=>exportResearch(researchState);
  $('research-original').onclick=()=>exportSamples(researchState,false);
  $('research-data').onclick=()=>exportSamples({...researchState,eligible:eligible.filter(Investigacion.physical)},true);
  $('research-charts').onclick=()=>{
    chartOrigin=mode;
    chartSource=source;
    $('show-interventions').checked=include;
    updateRange(start,end);
    openTab('graficas');
  };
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
    {x,y:ph,name:'pH · Medido',type:'scattergl',mode:'lines',connectgaps:false},
    {x,y:temp,name:'Temperatura · Medido',type:'scattergl',mode:'lines',yaxis:'y2',connectgaps:false},
  ],{margin:{l:48,r:46,b:46,t:30},xaxis:{title:'Hora de Perú'},yaxis:{title:'pH'},
      yaxis2:{overlaying:'y',side:'right',title:'°C'},legend:{orientation:'h'}},plot);
  const scatter=[{x:relation.pairs.map(p=>p.temp),y:relation.pairs.map(p=>p.ph),name:'Pares medidos',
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
  table('records',['ID','Fecha y hora · Perú','Ensayo / reservorio',...fields.map(fieldTitle)],list.map(r=>
    [r.entry_id,dateLabel(r.fecha_peru),r.ensayo+' / '+r.reservorio,...fields.map(field=>{
      const reading=Investigacion.observations(r,field.name)[0];
      return reading?fmt(reading.value)+' · '+originLabel(reading.origin):'—';
    })]));
  $('page').textContent=(rows.length?page+1:0)+' / '+Math.ceil(rows.length/50);
  $('prev').disabled=page===0; $('next').disabled=end<=50;
}
function renderSystem() {
  const q=viewQuality();
  facts('system',[['Intervalo nominal',data.intervalo_nominal_s+' s'],['Mensajes recibidos',fmt(q.mensajes)],['Pérdidas estimadas',fmt(q.perdidos_estimados)],['Cobertura estimada',fmt(q.cobertura_tramo_observado_pct_aprox)+' %'],['Mayor separación',fmt(q.mayor_separacion_s)+' s'],['Último mensaje · Perú',dateLabel(q.ultimo_registro)],['Último análisis exitoso · Perú',dateLabel(data.generado_peru)]]);
}
function renderATC() {
  const group=currentView(), official=thesis?.complete;
  const view=official?thesis:{
    channel:data.canal,start:chartBounds[0],end:chartBounds[1],
    interventions:documented.map(i=>({...i,trial:data.corte_tesis.trial,reservoir:data.corte_tesis.reservoir})),
  };
  const tCal=$('atc-tcal').valueAsNumber, iso=$('atc-iso').valueAsNumber;
  const status=$('atc-status'), csv=$('atc-csv'), plot=$('atc-plot');
  $('atc-stats').replaceChildren();
  csv.disabled=true;
  function empty(message) {
    status.textContent=message;
    plot.hidden=true;
    if (plot.data) Plotly.purge(plot);
  }
  if (!Atc.parameters(tCal,iso)) return empty('Ingresa una temperatura superior a −273,15 °C y un pH isopotencial entre 0 y 14.');
  const {pairs,excluded,invalid,signedMean,absoluteMean,max,p95}=Atc.analyze(
    rows,view,tCal,iso,data.intervalo_nominal_s*1000);
  if (!pairs.length) return empty('La vista seleccionada carece de pares físicos válidos.');
  const source=official?' · corte de tesis':thesis?' · historial disponible':'';
  status.textContent=group.label+source+' · '+dateLabel(pairs[0].fecha_peru)+' a '+dateLabel(pairs.at(-1).fecha_peru)+
    ' (Perú). '+fmt(pairs.length)+' pares válidos. Exclusiones por intervención · '+fmt(excluded)+
    '. Registros sin par válido · '+fmt(invalid)+'.';
  facts('atc-stats',[['Δ media',researchFmt(signedMean,5)+' pH'],['Media de |Δ|',researchFmt(absoluteMean,5)+' pH'],
    ['Máxima |Δ|',researchFmt(max,5)+' pH'],['P95 de |Δ|',researchFmt(p95,5)+' pH']]);
  const x=[], original=[], atc=[];
  for (const [index,p] of pairs.entries()) {
    if (index && pairs[index-1].segmento!==p.segmento) {
      x.push(null); original.push(null); atc.push(null);
    }
    x.push(p.fecha_peru.slice(0,19)); original.push(p.ph_original); atc.push(p.ph_atc_teorico);
  }
  plot.hidden=false;
  Plotly.react(plot,[
    {x,y:original,mode:'lines',name:'pH original registrado',line:{color:'#143d60'},connectgaps:false},
    {x,y:atc,mode:'lines',name:'pH derivado por ATC',line:{color:'#b44d17',dash:'dash'},connectgaps:false},
  ],{margin:{l:50,r:16,t:22,b:48},legend:{orientation:'h',y:1.1},xaxis:{title:'Hora de Perú',type:'date'},yaxis:{title:'pH'}},
    {responsive:true,displaylogo:false});
  csv.disabled=false;
  csv.onclick=()=>downloadCSV(pairs,Object.keys(pairs[0]),viewId(group)+'-ph-atc.csv');
}
function openTab(name) {
  active=name;
  document.querySelectorAll('[data-tab]').forEach(b=>{
    const shown=b.dataset.tab===name;
    $(b.dataset.tab).hidden=!shown;
    if(shown){ b.setAttribute('aria-current','page'); $('title').textContent=name==='atc'?'Análisis de compensación térmica del pH':b.textContent; }
    else b.removeAttribute('aria-current');
  });
  if(pendingData && (name==='resumen' || name==='estado')){ applyPending(); return; }
  if(data) ({resumen:renderOverview,graficas:renderCharts,indicadores:renderResearch,historial:renderHistory,
    estado:renderSystem,atc:renderATC})[name]();
}
function viewQuality() {
  const group=currentView();
  if (group.kind==='trial') return group;
  const stamps=[...new Set(rows.map(r=>Date.parse(r.fecha_peru)))];
  const step=data.intervalo_nominal_s*1000;
  const end=Math.max(chartBounds[0],Math.min(chartBounds[1],bounds[1]));
  const info=Investigacion.coverage(stamps,chartBounds[0],end,step);
  return {mensajes:rows.length,perdidos_estimados:Math.max(0,info.expected-stamps.length),
    cobertura_tramo_observado_pct_aprox:info.pct.toFixed(2),mayor_separacion_s:info.maxGap/1000,
    ultimo_registro:rows.at(-1)?.fecha_peru,intervalos_mayores_1_5x:info.gaps};
}

function populateViews(preferred, focusKey) {
  let periods=[];
  try { periods=Vistas.read(localStorage); } catch {
    $('message').textContent='El navegador no pudo leer los periodos guardados.';
    $('message').hidden=false;
  }
  const trials=data.calidad.map(r=>({...r,key:'trial/'+r.ensayo+'/'+r.reservorio,kind:'trial',
    label:Vistas.trialLabel(r.ensayo,r.reservorio)}));
  viewCatalog=[{key:'channel',kind:'full',label:'Historial completo del canal'},...trials,
    ...periods.filter(p=>p.channel===String(data.canal)).map(period=>({key:'period/'+period.id,kind:'period',period,label:period.name}))];
  try { hiddenViewKeys=Vistas.hiddenViews(localStorage,String(data.canal)); } catch {
    hiddenViewKeys=new Set();
    $('message').textContent='El navegador no pudo leer las vistas ocultas.';
    $('message').hidden=false;
  }
  const {views,index}=Vistas.visibleViews(viewCatalog,hiddenViewKeys,preferred);
  groups=views;
  $('group').replaceChildren(...groups.map((v,i)=>new Option(v.label,i)));
  $('group').selectedIndex=index;
  $('group').disabled=$('period-new').disabled=$('views-manage').disabled=false;
  $('group').onchange();
  if ($('views-dialog').open) renderViewManager(focusKey);
}

function renderViewManager(focusKey) {
  let focus;
  const choices=viewCatalog.filter(view=>view.kind!=='full');
  $('views-list').replaceChildren(...choices.map(view=>{
    const hidden=hiddenViewKeys.has(view.key);
    const item=el('li'), name=el('div');
    const action=button(hidden?'Mostrar':'Ocultar',()=>{
      try {
        Vistas.setHidden(localStorage,String(data.canal),view.key,!hidden);
      } catch {
        $('views-status').textContent='El navegador no pudo guardar la preferencia.';
        return;
      }
      populateViews(currentView().key,view.key);
      $('views-status').textContent=view.label+(hidden?' vuelve a estar en el selector.':' se quitó del selector.');
    });
    action.setAttribute('aria-label',(hidden?'Mostrar ':'Ocultar ')+view.label);
    if (view.key===focusKey) focus=action;
    name.append(el('strong',view.label),el('small',hidden?'Oculta':'En el selector'));
    item.append(name,action);
    return item;
  }));
  if (!choices.length) $('views-list').append(el('li','No hay vistas adicionales en este canal.'));
  focus?.focus();
}

function editPeriod(period) {
  editingPeriod=period?.id;
  $('period-title').textContent=period?'Editar periodo de análisis':'Nuevo periodo de análisis';
  $('period-name').value=period?.name||'';
  $('period-id').value=period?.id||'';
  $('period-channel').value=data.canal;
  $('period-start').value=lima(period?.start??chartBounds[0]);
  $('period-end').value=lima(period?.end??Math.min(chartBounds[1],bounds[1]));
  $('period-delete').hidden=!period;
  $('period-error').textContent='';
  $('period-dialog').showModal();
}

function applyData(payload,nextVersion) {
  const previous=currentView()?.key;
  data=payload;
  modelById=new Map((payload.sim_modelo_python||[]).map(r=>[Investigacion.identity(r),r]));
  retroById=new Map((payload.sim_termo_retro||[]).map(r=>[Investigacion.identity(r),r]));
  for (const item of payload.sim_termo_extension||[])
    retroById.set(Investigacion.identity(item),{...item,origin:'SIM_TERMO_RETRO_EXT'});
  updateDownloads();
  bounds=[Date.parse(data.consulta_inicio),Date.parse(data.consulta_fin_exclusivo)];
  $('source').textContent=(data.modo==='ARCHIVO_LOCAL'?'ARCHIVO LOCAL':data.modo==='PRUEBA_SINTETICA'?'PRUEBA SINTÉTICA':'THINGSPEAK')+'  /  CANAL '+data.canal;
  document.querySelector('.station').lastChild.textContent=' Canal '+data.canal;
  $('updated').textContent='Análisis exitoso · '+dateLabel(data.generado_peru)+' (Perú)';
  clearStatus();
  populateViews(previous);
  publishedAt=Date.parse(payload.generado_peru);
  version=nextVersion;
  pendingData=null;
}

function applyPending() {
  const {payload,marker}=pendingData;
  if ($('detail').open) $('detail').close();
  try {
    applyData(payload,marker);
  } catch (error) {
    pendingData=null; // El siguiente intento debe volver a pedir esta publicación.
    reportFailure('La actualización no se pudo mostrar. Vuelve a cargar el dashboard.',error);
  }
}
function init() {
  $('group').onchange=()=>{
    const group=currentView(), scope=data.corte_tesis;
    const all=group.kind==='trial'?data.mediciones.filter(r=>r.ensayo===group.ensayo && r.reservorio===group.reservorio):
      group.period?Vistas.select(data.mediciones,String(data.canal),group.period.start,group.period.end):data.mediciones;
    rows=Investigacion.unique(all).map(r=>{
      const id=Investigacion.identity(r);
      return {...r,retro:retroById.get(id),model:modelById.get(id)};
    });
    const interventions=scope && String(data.canal)===scope.channel?scope.interventions.map(i=>({
      ...i,start:Date.parse(i.start),end:Date.parse(i.end),
    })):[];
    const official=group.kind==='trial' && group.ensayo===scope?.trial && group.reservorio===scope?.reservoir;
    thesis=official?scope:null;
    const reference=new Map((thesis?.retrospective||[]).map(r=>[Investigacion.identity(r),r]));
    thesisRows=thesis?.complete?rows.filter(r=>Date.parse(r.fecha_peru)>=Date.parse(thesis.start) &&
      Date.parse(r.fecha_peru)<Date.parse(thesis.end) && thesis.entry_ranges.some(([a,b])=>a<=r.entry_id && r.entry_id<=b))
      .map(r=>({...r,retro:reference.get(Investigacion.identity(r))})):[];
    $('research-base-label').hidden=!thesis?.complete;
    $('research-base').value=thesis?.complete?'thesis':'live';
    const trial=getTrial(group);
    chartBounds=group.period?[group.period.start,group.period.end]:group.kind==='full'?bounds.slice():
      [trial?Date.parse(trial.start):Date.parse(rows[0].fecha_peru),Date.parse(rows.at(-1).fecha_peru)+1000];
    documented=interventions.filter(i=>i.start<chartBounds[1] && i.end>chartBounds[0]);
    $('interventions-label').hidden=$('research-interventions-label').hidden=!documented.length;
    $('research-interventions').checked=false;
    $('show-interventions').checked=true;
    $('period-edit').hidden=!group.period;
    chartSource=undefined;
    chartOrigin=undefined;
    researchState=undefined;
    $('research-origin').value=thesis||group.period?.id==='AMP96'?'retro':rows.some(r=>r.model)?'python':'thermal';
    $('research-kind').value='trial';
    $('research-anchor').value=lima(chartBounds[0]);
    $('research-end').value=lima(chartBounds[1]);
    $('period').textContent=group.label+' · '+researchStamp(chartBounds[0])+' a '+researchStamp(chartBounds[1])+' (fin exclusivo, Perú)';
    updateRange(...chartBounds);
    page=0;openTab(active);
  };
  $('period-new').onclick=()=>editPeriod();
  $('period-edit').onclick=()=>editPeriod(currentView().period);
  $('views-manage').onclick=()=>{
    $('views-status').textContent='';
    renderViewManager();
    $('views-dialog').showModal();
  };
  $('views-close').onclick=()=>$('views-dialog').close();
  $('period-cancel').onclick=()=>$('period-dialog').close();
  $('period-delete').onclick=()=>{
    try {
      Vistas.remove(localStorage,String(data.canal),editingPeriod);
      $('period-dialog').close();
      populateViews('channel');
    } catch (error) { $('period-error').textContent=error.message; }
  };
  $('period-form').onsubmit=e=>{
    e.preventDefault();
    try {
      const saved=Vistas.save(localStorage,{id:$('period-id').value,name:$('period-name').value,channel:String(data.canal),
        start:time($('period-start').value),end:time($('period-end').value)},bounds,editingPeriod);
      $('period-dialog').close();
      populateViews('period/'+saved.id);
    } catch (error) { $('period-error').textContent=error.message; }
  };
  document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>openTab(b.dataset.tab));
  $('atc-form').onsubmit=e=>{e.preventDefault(); if(data) renderATC();};
  for (const id of ['atc-tcal','atc-iso']) $(id).oninput=()=>{$('atc-csv').disabled=true;};
  $('see-all').onclick=()=>openTab('graficas');
  for (const id of ['bucket','research-dimension-vd','research-fit'])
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
  for (const id of ['research-kind','research-slot','research-origin','research-base','research-interventions']) $(id).onchange=()=>{if(data) renderResearch();};
  $('research-dimension-vi').onchange=()=>{if(researchState) renderInstrument();};
  $('trial-comparison').ontoggle=()=>{if(data && $('trial-comparison').open) renderComparison();};
  $('comparison-hours').onchange=()=>{if(data) renderComparison();};
  $('research-table-kind').onchange=()=>{if(researchState) renderIntervals(researchState);};
  $('research-daily').ontoggle=()=>{if(researchState && $('research-daily').open) renderDaily(researchState);};
  for (const name of ['timescale','chart-method','chart-style','show-interventions'])
    $(name).onchange=()=>{if(data) renderCharts(true);};
  $('prev').onclick=()=>{page--;renderHistory();}; $('next').onclick=()=>{page++;renderHistory();};
  $('history-csv').onclick=()=>exportSamples({source:rows,eligible:rows,start:chartBounds[0],end:chartBounds[1],
    protocol:{include:true},group:currentView(),base:'Historial actualizado'},false);
  fields.forEach((field,i)=>{
    const box=el('article',undefined,'panel'), head=el('div',undefined,'panel-head'), graph=el('div',undefined,'plot');
    const actions=el('div',undefined,'quick');
    graph.id='plot-'+i;
    head.append(el('h2',fieldTitle(field)),button('Ampliar',()=>{
      detailField=field; $('detail-title').textContent=fieldTitle(field); $('detail').showModal();
      draw('detail-plot',field,selected(),range,chartSettings(),$(graph.id).layout,chartOrigin);
    }));
    const grouped=button('CSV agrupado',()=>exportChart(graph.id,field,true));grouped.id='grouped-'+i;
    actions.append(button('CSV original',()=>exportChart(graph.id,field,false)),grouped,
      button('PNG',()=>downloadChart(graph.id,field)));
    box.append(head,graph,actions); $('charts').append(box);
  });
  $('close').onclick=()=>$('detail').close();
  $('detail-csv').onclick=()=>exportChart('detail-plot',detailField,false);
  $('detail-grouped').onclick=()=>exportChart('detail-plot',detailField,true);
  $('detail-png').onclick=()=>downloadChart('detail-plot',detailField);
  for(const [label,hours] of [['30 min',.5],['1 h',1],['6 h',6],['24 h',24],['7 días',168],['Todo',null]]){
    $('quick').append(button(label,()=>{ chartOrigin=undefined; chartSource=undefined; updateRange(hours?Math.max(chartBounds[0],chartBounds[1]-hours*3600000):chartBounds[0],chartBounds[1]); }));
  }
  $('filter').onsubmit=e=>{
    e.preventDefault();
    const a=time($('from').value), b=time($('to').value);
    if(!(a<b && a>=chartBounds[0] && b<=Math.max(chartBounds[1],range[1]))){ $('range-status').textContent='Selecciona un intervalo dentro de las fechas de la consulta, con inicio anterior al fin.'; return; }
    updateRange(a,b);
  };
  for(const [file,label] of [['informe.html','Informe HTML'],['datos_limpios.csv','Mediciones CSV'],['resumen_dashboard.json','Análisis JSON'],['calidad_transmision.csv','Continuidad CSV'],['sim_termo_retro.csv','SIM_TERMO retrospectiva CSV'],['sim_modelo_python.csv','Simulación Python CSV']]){
    const a=el('a',label); a.dataset.file=file; $('files').append(a);
  }
  updateDownloads();
}

function updateDownloads() {
  for(const link of $('files').children) {
    link.href=currentChannel.path+'/'+link.dataset.file;
    if (link.dataset.file==='sim_termo_retro.csv') link.hidden=!retroById.size;
    if (link.dataset.file==='sim_modelo_python.csv') link.hidden=!modelById.size;
  }
}

async function loadChannels() {
  try {
    const {payload:manifest}=await readJson('canales.json',6000);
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
  if(checking || (publishedAt!==null && document.hidden)) return;
  checking=true;
  try {
    const path=currentChannel.path+'/resumen_dashboard.json?v='+Math.floor(Date.now()/60000);
    const marker=response=>response.headers.get('etag') || response.headers.get('last-modified');
    if(version || pendingData?.marker){
      const head=await fetch(path,{method:'HEAD',cache:'no-cache',signal:AbortSignal.timeout(5000)}).catch(()=>null);
      if(head?.ok && marker(head) && marker(head)===(pendingData?.marker||version)) return;
    }
    const {response,payload:next}=await readJson(path);
    if(!next || (currentChannel.id && String(next.canal)!==currentChannel.id))
      throw new Error('El canal del archivo no coincide con la página.');
    const times=[next.consulta_inicio,next.consulta_fin_exclusivo,next.generado_peru].map(Date.parse);
    if(!next.registros || !Array.isArray(next.calidad) || !next.calidad.length ||
        !Array.isArray(next.mediciones) || !next.mediciones.length || !times.every(Number.isFinite) || times[0]>=times[1])
      throw new Error('El archivo de mediciones está incompleto.');
    if((publishedAt!==null && times[2]<=publishedAt) ||
        (pendingData && times[2]<=Date.parse(pendingData.payload.generado_peru))) return;
    if(publishedAt===null || active==='resumen' || active==='estado'){
      applyData(next,marker(response));
    } else {
      pendingData={payload:next,marker:marker(response)};
      $('reload-dashboard').hidden=true;
      $('message').replaceChildren('Nueva publicación · '+dateLabel(next.generado_peru)+' (Perú) ',
        button('Ver datos actualizados',applyPending));
      $('message').hidden=false;
    }
  } catch (error) {
    reportFailure(publishedAt===null?'No se pudieron cargar las mediciones. Puedes volver a cargar el dashboard.':
      'No se pudo actualizar la publicación. Puedes volver a cargar el dashboard.',error);
    if(pendingData) $('message').append(' ',button('Ver datos actualizados',applyPending));
  } finally { checking=false; }
}

function startDashboard() {
  try {
    if (typeof Plotly==='undefined' || typeof Plotly.react!=='function' ||
        typeof Investigacion==='undefined' || typeof Vistas==='undefined')
      throw new Error('Falta una dependencia de la interfaz.');
    init();
    window.dispatchEvent(new Event('dashboard:started'));
  } catch(error) {
    reportFailure('El dashboard no pudo iniciarse. Vuelve a cargar la página para obtener la versión actual.',error);
    return;
  }
  loadChannels().then(()=>{
    checkPublication();
    setInterval(checkPublication,60000);
    document.addEventListener('visibilitychange',()=>{ if(!document.hidden) checkPublication(); });
  });
  readJson('evidencia.json',6000).then(({payload:items})=>{
    if (Array.isArray(items)) evidence=items;
    if (data && active==='indicadores') renderResearch();
    if (data && active==='estado') renderInstrument();
  }).catch(error=>console.warn('No se pudo cargar la evidencia instrumental.',error));
}
startDashboard();
