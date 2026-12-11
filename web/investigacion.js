'use strict';
const Investigacion = (() => {
  const HOUR = 3600000, DAY = 24*HOUR, LIMA = 5*HOUR, ENDPOINT = 300000;
  const QUANTUM = .125; // DS18B20 configurado a 11 bits.
  const variables = [
    ['pH','pH','Potencial de hidrógeno',x=>x>=6.5 && x<=8.5],
    ['ORP','mV','Potencial de oxidación-reducción',x=>x>=650],
    ['Temperatura','°C','Temperatura',x=>x<=25],
    ['Turbidez','NTU','Turbidez',x=>x<=5],
  ];
  const originName = {REAL:'Medición física',SIM:'Simulado · firmware histórico',SIM_MANUAL:'Simulado · firmware (potenciómetros)',
    SIM_AUTO:'Simulado · firmware (automática)',SIM_TERMO:'Simulado · firmware (modelo anterior)',
    SIM_TERMO_ESP32:'Simulado · firmware (ESP32)',SIM_TERMO_RETRO:'Simulado · retrospectiva histórica',
    SIM_TERMO_RETRO_EXT:'Simulado · extensión retrospectiva',
    SIM_MODELO_PYTHON:'Simulado · modelo Python',
    NO_IDENTIFICADO:'Procedencia sin identificar'};
  const pending = {
    1:['D1','Error absoluto medio de las lecturas del sensor (MAE)','pH','Media de las diferencias absolutas respecto a una solución de referencia.','Referencia y lecturas emparejadas'],
    2:['D1','Desviación estándar agrupada de las lecturas','pH','Agrupa las varianzas internas de las secuencias controladas.','Pendiente de validación física'],
    3:['D2','Rango de tensión adaptada al ADC','V','Mínimo y máximo bajo condiciones controladas.','Medición en la entrada del ADC'],
    4:['D2','Fluctuación de tensión acondicionada','mV','Amplitud pico a pico en un tramo estable.','Serie de tensión bajo condición estable'],
    5:['D3','Paso de conversión del ADC','mV/código','Cociente entre el cambio de tensión de referencia y el cambio en códigos crudos.','Medición experimental pendiente'],
    6:['D3','Diferencia de conversión respecto a una referencia de tensión','mV','Diferencia absoluta media entre el ESP32 y la referencia de tensión.','Pendiente de contraste experimental'],
    7:['D4','Latencia de despliegue en pantalla','ms','Diferencia entre inicio de adquisición y fin de actualización OLED del mismo ciclo.','Marcas temporales emparejadas en placa'],
  };
  const mean = xs=>xs.length ? xs.reduce((a,b)=>a+b,0)/xs.length : null;
  function median(xs) {
    const sorted = [...xs].sort((a,b)=>a-b);
    return sorted.length ? (sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])/2 : null;
  }
  function dispersion(xs,m=mean(xs)) {
    return xs.length > 1 ? Math.sqrt(xs.reduce((s,v)=>s+(v-m)**2,0)/(xs.length-1)) : null;
  }
  function regression(xs,ys) {
    if (xs.length < 2 || xs.length !== ys.length) return null;
    const x=mean(xs), y=mean(ys);
    let xx=0, yy=0, xy=0;
    for (let i=0;i<xs.length;i++) {
      const dx=xs[i]-x, dy=ys[i]-y;
      xx+=dx*dx; yy+=dy*dy; xy+=dx*dy;
    }
    if (!xx) return null;
    const slope=xy/xx, r=yy?Math.max(-1,Math.min(1,xy/Math.sqrt(xx*yy))):null;
    return {slope,intercept:y-slope*x,r,r2:r===null?null:r*r};
  }
  function coverage(times,start,end,step) {
    let count=0, covered=0, previous, cursor=start, first, gaps=0, maxGap=0;
    for (const t of times) {
      if (t<start || t>=end || t===previous) continue;
      if (previous!==undefined) {
        const gap=t-previous;
        if (gap>1.5*step) gaps++;
        maxGap=Math.max(maxGap,gap);
      } else first=t;
      const right=Math.min(t+step,end);
      covered+=Math.max(0,right-Math.max(t,cursor));
      cursor=Math.max(cursor,right);
      previous=t;
      count++;
    }
    const expected=Math.max(0,Math.ceil((end-start)/step));
    const pct=end>start?100*covered/(end-start):0;
    const complete=count>0 && count>=expected && first-start<step && end-previous<=step && !gaps;
    return {count,expected,pct,gaps,complete,first,last:previous,maxGap};
  }
  const valid = (r,key) => Number.isFinite(r[key]) && r[key+'_origen'] !== 'INVALIDO';
  const physical = row => variables.some(([key])=>valid(row,key) && row[key+'_origen']==='REAL');
  const identity = r => String(r.channel_id)+':'+r.entry_id;
  function unique(rows) {
    const seen=new Set();
    return rows.filter(r=>{
      if (r.entry_id==null || r.channel_id==null) return true;
      const key=identity(r);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a,b)=>Date.parse(a.fecha_peru)-Date.parse(b.fecha_peru) || a.entry_id-b.entry_id);
  }
  function intervention(stamp, interventions=[]) {
    return interventions.find(i=>stamp>=i.start && stamp<i.end);
  }
  function tally(rows,start,end,step,interventions,anchor=start) {
    const received=rows.filter(r=>{const t=Date.parse(r.fecha_peru);return t>=start && t<end;});
    const available=unique(received);
    const occupied=new Set(), eligibleSlots=new Set(), times=new Set();
    const expected=end>start?Math.ceil((end-anchor)/step)-Math.floor((start-anchor)/step):0;
    let eligible=0;
    for (const row of available) {
      const t=Date.parse(row.fecha_peru);
      const slot=Math.floor((t-anchor)/step);
      times.add(t);
      occupied.add(slot);
      if (physical(row) && !intervention(t,interventions)) {
        eligible++;
        eligibleSlots.add(slot);
      }
    }
    return {expected,received:received.length,available:available.length,eligible,
      occupied:occupied.size,eligibleSlots:eligibleSlots.size,excluded:available.length-eligible,
      duplicatedIds:received.length-available.length,coincident:available.length-times.size,
      additional:available.length-occupied.size,missing:expected-occupied.size,
      availability:expected?100*occupied.size/expected:null,
      analysisCoverage:expected?100*eligibleSlots.size/expected:null};
  }
  function series(rows,key) {
    const blocks=[];
    for (const r of rows) {
      if (!valid(r,key)) continue;
      const origin=r[key+'_origen'] || 'NO_IDENTIFICADO';
      if (blocks.at(-1)?.origin !== origin) blocks.push({origin,points:[]});
      blocks.at(-1).points.push([r.t,r[key]]);
    }
    return blocks;
  }
  const simulatedField = key => key==='ORP' || key==='Turbidez';
  function includesOrigin(key,origin,mode) {
    const thermalMode=['retro','esp','thermal','python'].includes(mode);
    if (!simulatedField(key)) return !thermalMode || origin==='REAL';
    if (mode==='compare' || !mode) return true;
    if (origin==='REAL') return !thermalMode;
    if (mode==='retro') return origin==='SIM_TERMO_RETRO' || origin==='SIM_TERMO_RETRO_EXT';
    if (mode==='esp') return origin==='SIM_TERMO_ESP32';
    if (mode==='python') return origin==='SIM_MODELO_PYTHON';
    const thermal=['SIM_TERMO_RETRO','SIM_TERMO_RETRO_EXT','SIM_TERMO_ESP32','SIM_MODELO_PYTHON'].includes(origin);
    return mode==='thermal'?thermal:!thermal;
  }
  function observations(row,key) {
    const results=[];
    if (valid(row,key)) results.push({origin:row[key+'_origen'] || 'NO_IDENTIFICADO',value:row[key]});
    if (Number.isFinite(row.model?.[key])) results.push({origin:'SIM_MODELO_PYTHON',value:row.model[key],
      gap:row.model.intervalo_omitido_s>0});
    if (Number.isFinite(row.retro?.[key+'_SIM_TERMO_RETRO']))
      results.push({origin:row.retro.origin||'SIM_TERMO_RETRO',value:row.retro[key+'_SIM_TERMO_RETRO'],
        gap:row.retro.intervalo_omitido_s>0});
    return results;
  }
  function selectedSeries(rows,key,mode) {
    const groups=new Map();
    const add=(origin,t,v)=>{
      if (!includesOrigin(key,origin,mode) || !Number.isFinite(v)) return;
      if (!groups.has(origin)) groups.set(origin,[]);
      groups.get(origin).push([t,v]);
    };
    for (const r of rows) for (const reading of observations(r,key)) add(reading.origin,r.t,reading.value);
    return [...groups].map(([origin,points])=>({origin,points}));
  }
  function rate(points,start,end,step,protocol=false) {
    if (end-start<2*ENDPOINT) return {value:null,n1:0,n2:0,c1:0,c2:0,note:'Se requieren dos ventanas disjuntas de 5 min.'};
    const left=protocol?(points[0]?.[0]??start):start;
    const right=protocol?(points.at(-1)?.[0]??end)+1:end;
    const first=points.filter(p=>p[0]<left+ENDPOINT);
    const last=points.filter(p=>p[0]>=right-ENDPOINT);
    const before=coverage(first.map(p=>p[0]),left,left+ENDPOINT,step);
    const after=coverage(last.map(p=>p[0]),right-ENDPOINT,right,step);
    const t1=mean(first.map(p=>p[0])), t2=mean(last.map(p=>p[0]));
    const eligible=protocol?before.count>=8 && after.count>=8 && first.at(-1)?.[0]<last[0]?.[0]:
      before.count>=2 && after.count>=2 && before.pct>=50 && after.pct>=50 && t2>t1;
    const delta=eligible?mean(last.map(p=>p[1]))-mean(first.map(p=>p[1])):null;
    return {value:eligible?delta*HOUR/(t2-t1):null,delta,
      n1:first.length,n2:last.length,c1:before.pct,c2:after.pct,t1,t2,
      note:eligible?'':protocol?'Se requieren ocho marcas válidas en cada extremo y ventanas sin lecturas compartidas.':
        'Cobertura insuficiente en uno o ambos extremos.'};
  }
  function stats(points,start,end,step,protocol=false) {
    const values=points.map(p=>p[1]), ts=points.map(p=>p[0]);
    const m=mean(values);
    const min=points.reduce((p,x)=>!p || x[1]<p[1]?x:p,null);
    const max=points.reduce((p,x)=>!p || x[1]>p[1]?x:p,null);
    const coverageInfo=coverage(ts,start,end,step);
    return {n:values.length,mean:m,min,max,sd:dispersion(values,m),
      amplitude:points.length>1?max[1]-min[1]:null,net:points.length>1?values.at(-1)-values[0]:null,
      slope:regression(ts.map(t=>(t-start)/HOUR),values)?.slope??null,
      rate:rate(points,start,end,step,protocol),coverage:coverageInfo};
  }
  function phase(points,step) {
    const width=HOUR/2, bins=new Map();
    for (const p of points) {
      const at=Math.floor((p[0]-LIMA)/width)*width+LIMA;
      if (!bins.has(at)) bins.set(at,[]);
      bins.get(at).push(p);
    }
    const blocks=[];
    let previous;
    for (const [at,items] of bins) {
      const times=items.map(x=>x[0]);
      const cv=coverage(times,at,at+width,step);
      if (cv.pct<70 || cv.gaps) { previous=undefined; continue; }
      const current=[at+width/2,median(items.map(x=>x[1]))];
      if (previous && current[0]-previous[0]===width) {
        const change=current[1]-previous[1];
        if (Math.abs(change)>=2*QUANTUM) {
          const trend=change>0?'calentamiento':'enfriamiento';
          const last=blocks.at(-1);
          if (last?.trend===trend && last.end===previous[0]) { last.end=current[0]; last.last=current[1]; }
          else blocks.push({trend,start:previous[0],end:current[0],first:previous[1],last:current[1]});
        }
      }
      previous=current;
    }
    return blocks.map(p=>({...p,rate:(p.last-p.first)*HOUR/(p.end-p.start)}));
  }
  function thermalFit(pairs) {
    const x=pairs.map(p=>p.temp), y=pairs.map(p=>p.ph);
    const span=x.reduce((a,b)=>Math.max(a,b),-Infinity)-x.reduce((a,b)=>Math.min(a,b),Infinity);
    if (pairs.length<3) return {n:pairs.length,note:'Se requieren al menos tres pares.'};
    if (span<2*QUANTUM) return {n:pairs.length,note:'Variación térmica menor que dos pasos nominales (0,25 °C).'};
    const fit=regression(x,y);
    return {n:pairs.length,span,...fit,note:fit.r===null?'pH sin variación para Pearson.':''};
  }
  function interpretFit(fit) {
    const {r,r2,slope,n,note}=fit;
    const magnitude=Math.abs(r);
    return {n,note,slope,explained:r2==null?null:100*r2,
      direction:r==null?null:r===0?'nula':r>0?'positiva':'negativa',
      intensity:r==null?null:magnitude<.2?'muy débil':magnitude<.4?'débil':
        magnitude<.6?'moderada':magnitude<.8?'fuerte':'muy fuerte'};
  }
  function relation(rows,start,end,step,phases) {
    const pairs=rows.filter(r=>r.pH_origen==='REAL' && r.Temperatura_origen==='REAL' &&
      Number.isFinite(r.pH) && Number.isFinite(r.Temperatura)).map(r=>({time:r.t,ph:r.pH,temp:r.Temperatura}));
    const hours=new Map();
    for (const p of pairs) {
      const at=Math.floor((p.time-LIMA)/HOUR)*HOUR+LIMA;
      if (!hours.has(at)) hours.set(at,[]);
      hours.get(at).push(p);
    }
    const hourly=[];
    for (const [at,list] of hours) {
      if (coverage(list.map(p=>p.time),at,at+HOUR,step).pct>=70)
        hourly.push({time:at,ph:mean(list.map(p=>p.ph)),temp:mean(list.map(p=>p.temp))});
    }
    const changes=hourly.slice(1).flatMap((p,i)=>{
      const prev=hourly[i];
      return p.time-prev.time===HOUR?[{ph:p.ph-prev.ph,temp:p.temp-prev.temp}]:[];
    });
    const byPhase={calentamiento:[],enfriamiento:[]};
    let index=0;
    for (const pair of pairs) {
      while (index<phases.length && pair.time>=phases[index].end) index++;
      const current=phases[index];
      if (current && pair.time>=current.start) byPhase[current.trend].push(pair);
    }
    return {pairs,hourly,coverage:coverage(pairs.map(p=>p.time),start,end,step),
      fits:{original:thermalFit(pairs),horario:thermalFit(hourly),variaciones:thermalFit(changes),
        calentamiento:thermalFit(byPhase.calentamiento),enfriamiento:thermalFit(byPhase.enfriamiento)}};
  }
  function analyze(rows,start,end,step,evidence=[],isCycle=false,nominal={},mode,fullPeriod=true,protocol=null) {
    const acquired=unique(rows.filter(r=>{const t=Date.parse(r.fecha_peru);return t>=start && t<end;}))
      .map(r=>({...r,t:Date.parse(r.fecha_peru)}));
    const window=acquired.filter(r=>!intervention(r.t,protocol?.interventions));
    const recorded=coverage(acquired.map(r=>r.t),start,end,step);
    const counts=tally(rows,start,end,step,protocol?.interventions,protocol?.anchor??start);
    const periods=[];
    const matrix={vd:[],vi:[]};
    const add=(group,id,dimension,label,result,unit,method,origin,state)=>
      matrix[group].push({id,dimension,label,result,unit,method,origin,state});
    const phases=phase(window.filter(r=>r.Temperatura_origen==='REAL' && Number.isFinite(r.Temperatura))
      .map(r=>[r.t,r.Temperatura]),step);
    for (const [idx,[key,unit,label,reference]] of variables.entries()) {
      const blocks=mode ? selectedSeries(window,key,mode) : series(window,key);
      if (!blocks.length) blocks.push({origin:'',points:[]});
      for (const [segment,{origin,points}] of blocks.entries()) {
        const segmentStart=!mode && segment ? points[0][0] : start;
        const segmentEnd=(!mode && blocks[segment+1]?.points[0][0]) || end;
        const s=stats(points,segmentStart,segmentEnd,step,Boolean(protocol));
        const timeState=fullPeriod?'Periodo transcurrido':'Periodo parcial';
        const name=originName[origin] || 'Sin datos';
        const state=!s.n?'Sin observaciones':s.coverage.complete?'Completo':'Incompleto';
        const info={parameter:key,unit,origin:name,segment:segment+1,start:segmentStart,end:segmentEnd,
          first:points[0]?.[0],last:points.at(-1)?.[0],...s};
        periods.push(info);
        const outside=points.filter(p=>!reference(p[1])).length;
        add('vd','IVD'+(idx+1),'D1',label,s.mean,unit,'Media de lecturas válidas',name,
          s.n ? state+' · '+outside+'/'+s.n+' fuera de referencia' : state);
        Object.assign(matrix.vd.at(-1),{n:s.n,min:s.min?.[1],max:s.max?.[1],minTime:s.min?.[0],maxTime:s.max?.[0],sd:s.sd,
          inside:s.n?100*(s.n-outside)/s.n:null,outside:s.n?100*outside/s.n:null,cobertura:s.coverage.pct});
        if (key==='Temperatura') {
          const eligible=isCycle && end-start===DAY && blocks.length===1 && origin==='REAL' && (protocol?s.n>1:s.coverage.complete);
          const partial=mode && !eligible && origin==='REAL' && end-start<=DAY ? s.amplitude : null;
          add('vd','IVD5','D2',partial!==null?'Amplitud térmica parcial':'Fluctuación térmica diaria',eligible?s.amplitude:partial,unit,
            partial!==null?'T máxima − T mínima de las lecturas reales del tramo disponible':
              'T máxima − T mínima de las lecturas válidas del ciclo de 24 h',name,
            eligible?state:partial!==null?'Amplitud del tramo observado · '+timeState:
              s.n?'Consultar los ciclos consecutivos':'Sin observaciones');
        } else {
          const index={ORP:6,pH:7,Turbidez:8}[key];
          add('vd','IVD'+index,'D2','Tasa de variación · '+key,s.rate.value,unit+'/h',
            'Diferencia de medias de 5 min / diferencia de tiempos medios',name,
            s.rate.value!==null?(mode?timeState+' · '+state:state):(s.n?s.rate.note:state));
        }
        Object.assign(matrix.vd.at(-1),{cobertura:s.coverage.pct,n:s.n,
          ...(key==='Temperatura'?{}:{cobertura_inicio:s.rate.c1,cobertura_fin:s.rate.c2})});
        if (key==='Temperatura' && protocol) {
          add('vd','IVD5','D2','Tasa de variación de temperatura',s.rate.value,'°C/h',
            'Complemento de IVD5. Diferencia de las medias de cinco minutos dividida por el tiempo entre sus centros.',name,
            s.rate.value!==null?timeState+' · '+state:s.rate.note);
          Object.assign(matrix.vd.at(-1),{n:s.n,cobertura:s.coverage.pct,cobertura_inicio:s.rate.c1,cobertura_fin:s.rate.c2});
        }
      }
    }
    for (const [k,[dimension,label,unit,method,missing]] of Object.entries(pending)) {
      const matches=evidence.filter(e=>e.id==='IVI'+k && !e.historical);
      if (matches.length) for (const e of matches) {
        add('vi','IVI'+k,dimension,e.label||label,e.result,e.unit,e.method,e.origin,e.state);
        Object.assign(matrix.vi.at(-1),{details:e.details||[],trial_source:e.trial_source});
      }
      else add('vi','IVI'+k,dimension,label,null,unit,method,'Pendiente de validación física',missing);
    }
    for (const e of evidence.filter(e=>e.id==='IVI8' && !e.historical))
      matrix.vi.push({dimension:'D4',...e});
    const frequency=recorded.last>recorded.first?(recorded.count-1)*1000/(recorded.last-recorded.first):null;
    add('vi','IVI8','D4','Frecuencia efectiva del periodo seleccionado',frequency,'Hz','f = (N de instantes distintos − 1) / (t último − t primero). Incluye intervenciones y huecos.',
      'Registros de ThingSpeak',recorded.complete?'Completo':'Incompleto');
    for (const [label,seconds,method] of [
      ['Adquisición de sensores',nominal.adquisicion ?? 2,'Periodo configurado para adquirir las lecturas. La cadencia efectiva requiere medición interna.'],
      ['Actualización de la HMI (OLED)',nominal.refresco_OLED ?? .5,'Periodo de refresco configurado de la pantalla. La cadencia efectiva requiere medir sus actualizaciones.'],
      ['Frecuencia nominal de registro',step/1000,'Periodo configurado para generar registros destinados al almacenamiento y transmisión.'],
      ['Publicación web',nominal.actualizacion_web_programada ?? 900,'Intervalo programado entre ejecuciones. La frecuencia efectiva requiere observar varias publicaciones.'],
    ]) {
      add('vi','IVI8','D4',label,1/seconds,'Hz',method,'Configuración del sistema',
        label==='Publicación web'?'Programada':'Nominal');
    }
    for (const group of ['vd','vi']) matrix[group].sort((a,b)=>Number(a.id.slice(3))-Number(b.id.slice(3)));
    return {matrix,periods,phases,recorded,tally:counts,relation:relation(window,start,end,step,phases)};
  }
  function elapsed(rows,trial,plannedEnd,now,step) {
    if (!trial || !Number.isFinite(trial[0]) || !Number.isFinite(trial[1]) || !Number.isFinite(now)) return null;
    const [start,finish]=trial;
    const end=Math.max(start,Math.min(now,finish));
    const elapsedMs=end-start;
    const plannedMs=Number.isFinite(plannedEnd) && plannedEnd>start?plannedEnd-start:null;
    const pct=plannedMs===null?null:100*Math.min(elapsedMs/plannedMs,1);
    const records=coverage(rows.map(r=>Date.parse(r.fecha_peru)),start,end,step);
    return {end,elapsedMs,plannedMs,pct,records};
  }
  function descriptive(rows,start,end,bucket,mode) {
    const groups=new Map();
    const width={horario:HOUR,diario:DAY}[bucket];
    for (const r of rows) {
      const t=Date.parse(r.fecha_peru);
      if (t<start || t>=end) continue;
      const period=width ? Math.floor((t-LIMA)/width)*width+LIMA : null;
      const add=(parameter,unit,code,value)=>{
        if (!Number.isFinite(value) || !includesOrigin(parameter,code,mode)) return;
        const origin=originName[code] || 'Procedencia sin identificar';
        const id=JSON.stringify([period,parameter,origin]);
        if (!groups.has(id)) groups.set(id,{period,parameter,unit,origin,points:[]});
        groups.get(id).points.push([t,value]);
      };
      for (const [parameter,unit] of variables) {
        for (const reading of observations(r,parameter)) {
          if (!mode && reading.origin.startsWith('SIM_TERMO_RETRO')) continue;
          add(parameter,unit,reading.origin,reading.value);
        }
      }
    }
    return [...groups.values()].map(({points,...group})=>{
      const values=points.map(p=>p[1]), avg=mean(values);
      const min=points.reduce((a,b)=>b[1]<a[1]?b:a);
      const max=points.reduce((a,b)=>b[1]>a[1]?b:a);
      return {...group,min,max,mean:avg,sd:dispersion(values,avg),n:values.length};
    }).sort((a,b)=>a.period-b.period || a.parameter.localeCompare(b.parameter) || a.origin.localeCompare(b.origin));
  }
  function interval(kind,anchor,trial,range,now=Date.now()) {
    if (kind==='custom') return range;
    if (kind==='trial') return trial;
    if (kind==='now') return trial?[trial[0],Math.min(now,trial[1])]:null;
    if (kind==='cycle') {
      if (!trial) return null;
      if (anchor<trial[0] || anchor>=trial[1]) return null;
      const start=trial[0]+Math.floor((anchor-trial[0])/DAY)*DAY;
      return [start,start+DAY];
    }
    const width={hour:HOUR,shift:6*HOUR,day:DAY}[kind];
    const start=Math.floor((anchor-LIMA)/width)*width+LIMA;
    return [start,start+width];
  }
  function windows(kind,[start,end],now) {
    const limit=Math.min(end,now);
    if (limit<=start) return [];
    if (kind==='trial') return [[start,limit]];
    const width={hour:HOUR,six:6*HOUR,shift:6*HOUR,cycle:DAY}[kind];
    if (!width) return [];
    const slots=[];
    const first=kind==='shift'?Math.floor((start-LIMA)/width)*width+LIMA:start;
    for (let a=first;a<limit;a+=width) slots.push([a,a+width]);
    return slots;
  }
  function intersection([a,b],[start,end],now) {
    const from=Math.max(a,start),to=Math.min(b,end,now);
    return from<to?[from,to]:null;
  }
  const within = (key,value) => variables.find(v=>v[0]===key)[3](value);
  function overview(rows) {
    return variables.map(([key])=>{
      let latest, lastPhysical;
      const sources=new Map();
      for (const row of rows) {
        const readings=observations(row,key);
        if (readings.length) latest={...readings[0],date:row.fecha_peru};
        for (const {origin,value} of readings) {
          if (origin==='REAL') lastPhysical={value,date:row.fecha_peru};
          if (!sources.has(origin)) sources.set(origin,{origin,n:0,sum:0,inRef:0,min:value,max:value});
          const source=sources.get(origin);
          source.n++;
          source.sum+=value;
          source.inRef+=within(key,value)?1:0;
          source.min=Math.min(source.min,value);
          source.max=Math.max(source.max,value);
        }
      }
      const history=[...sources.values()].map(({origin,n,sum,inRef,min,max})=>({
        origin,n,min,max,mean:sum/n,inside:100*inRef/n,outside:100*(n-inRef)/n
      }));
      return {key,latest,lastPhysical,history};
    });
  }
  function compareTrial(rows,start,end,step,interventions=[]) {
    const sample=unique(rows).map(r=>({...r,t:Date.parse(r.fecha_peru)}))
      .filter(r=>r.t>=start && r.t<end && !intervention(r.t,interventions));
    const params=['pH','Temperatura'].map(key=>{
      const points=sample.filter(r=>valid(r,key) && r[key+'_origen']==='REAL').map(r=>[r.t,r[key]]);
      const s=stats(points,start,end,step);
      return {key,...s,initial:points[0]?.[1],final:points.at(-1)?.[1],
        inside:s.n?100*points.filter(p=>within(key,p[1])).length/s.n:null};
    });
    const recorded=coverage(sample.filter(physical).map(r=>r.t),start,end,step);
    return {params,effective:recorded.count>1?recorded.last-recorded.first:null,
      fit:relation(sample,start,end,step,[]).fits.original};
  }
  return {analyze,coverage,descriptive,elapsed,interval,windows,intersection,includesOrigin,rate,regression,within,
    identity,unique,intervention,tally,observations,originName,interpretFit,overview,compareTrial,physical};
})();
if (typeof module !== 'undefined') module.exports=Investigacion;
