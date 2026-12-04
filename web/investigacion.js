'use strict';
const Investigacion = (() => {
  const HOUR = 3600000, DAY = 24*HOUR, LIMA = 5*HOUR, ENDPOINT = 300000;
  const QUANTUM = .125; // DS18B20 configurado a 11 bits.
  const variables = [
    ['pH','pH','Potencial de hidrógeno',x=>x>=6.5 && x<=8.5],
    ['ORP','mV','Potencial redox',x=>x>=650],
    ['Temperatura','°C','Temperatura',x=>x<25],
    ['Turbidez','NTU','Turbidez',x=>x<=5],
  ];
  const originName = {REAL:'REAL · experimental',SIM:'SIM · histórica',SIM_MANUAL:'SIM · potenciómetros',
    SIM_AUTO:'SIM · automática',SIM_TERMO:'SIM · modelo térmico anterior',
    SIM_TERMO_ESP32:'SIM_TERMO · ESP32',SIM_TERMO_RETRO:'SIM_TERMO · retrospectiva',
    NO_IDENTIFICADO:'Procedencia sin identificar'};
  const pending = {
    1:['D1','Porcentaje de error del sensor','%','Diferencia respecto a un patrón trazable, relativa al patrón.','Referencia y lecturas emparejadas'],
    3:['D2','Rango de voltaje adaptado al ADC','mV','Mínimo y máximo bajo condiciones controladas.','Medición en la entrada del ADC'],
    4:['D2','Fluctuación del voltaje de salida','mV','Amplitud pico a pico y desviación en un tramo estable.','Serie de voltaje bajo condición estable'],
    5:['D3','Resolución efectiva del convertidor','mV/bit','Estimar el menor cambio distinguible frente a la dispersión medida.','Barrido de entrada y repetición de códigos'],
    6:['D3','Error de cuantificación del ADC','mV','Aislar el residuo del código cuantizado respecto al modelo de transferencia.','Referencias, transiciones de código y otros errores separados'],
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
    const expected=Math.floor((end-start)/step);
    const pct=end>start?100*covered/(end-start):0;
    const complete=count>0 && count>=expected && first-start<step && end-previous<=step && !gaps;
    return {count,expected,pct,gaps,complete,first,last:previous,maxGap};
  }
  const valid = (r,key) => Number.isFinite(r[key]) && r[key+'_origen'] !== 'INVALIDO';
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
    if (!simulatedField(key) || mode==='compare' || !mode || origin==='REAL') return true;
    const thermal=origin==='SIM_TERMO_RETRO' || origin==='SIM_TERMO_ESP32';
    return mode==='thermal'?thermal:!thermal;
  }
  function selectedSeries(rows,key,mode) {
    const groups=new Map();
    const add=(origin,t,v)=>{
      if (!includesOrigin(key,origin,mode) || !Number.isFinite(v)) return;
      if (!groups.has(origin)) groups.set(origin,[]);
      groups.get(origin).push([t,v]);
    };
    for (const r of rows) {
      if (valid(r,key)) add(r[key+'_origen'] || 'NO_IDENTIFICADO',r.t,r[key]);
      if (simulatedField(key)) add('SIM_TERMO_RETRO',r.t,r.retro?.[key+'_SIM_TERMO_RETRO']);
    }
    return [...groups].map(([origin,points])=>({origin,points}));
  }
  function rate(points,start,end,step) {
    if (end-start<2*ENDPOINT) return {value:null,n1:0,n2:0,c1:0,c2:0,note:'Se requieren dos ventanas disjuntas de 5 min.'};
    const first=points.filter(p=>p[0]<start+ENDPOINT);
    const last=points.filter(p=>p[0]>=end-ENDPOINT);
    const before=coverage(first.map(p=>p[0]),start,start+ENDPOINT,step);
    const after=coverage(last.map(p=>p[0]),end-ENDPOINT,end,step);
    const t1=mean(first.map(p=>p[0])), t2=mean(last.map(p=>p[0]));
    const eligible=before.count>=2 && after.count>=2 && before.pct>=50 && after.pct>=50 && t2>t1;
    const delta=eligible?mean(last.map(p=>p[1]))-mean(first.map(p=>p[1])):null;
    return {value:eligible?delta*HOUR/(t2-t1):null,delta,
      n1:first.length,n2:last.length,c1:before.pct,c2:after.pct,t1,t2,
      note:eligible?'':'Cobertura insuficiente en uno o ambos extremos.'};
  }
  function stats(points,start,end,step) {
    const values=points.map(p=>p[1]), ts=points.map(p=>p[0]);
    const m=mean(values);
    const min=points.reduce((p,x)=>!p || x[1]<p[1]?x:p,null);
    const max=points.reduce((p,x)=>!p || x[1]>p[1]?x:p,null);
    const coverageInfo=coverage(ts,start,end,step);
    return {n:values.length,mean:m,min,max,sd:dispersion(values,m),
      amplitude:points.length>1?max[1]-min[1]:null,net:points.length>1?values.at(-1)-values[0]:null,
      slope:regression(ts.map(t=>(t-start)/HOUR),values)?.slope??null,
      rate:rate(points,start,end,step),coverage:coverageInfo};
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
  function analyze(rows,start,end,step,evidence=[],isCycle=false,nominal={},mode,fullPeriod=true) {
    const window=rows.map(r=>({...r,t:Date.parse(r.fecha_peru)})).filter(r=>r.t>=start && r.t<end);
    const recorded=coverage(window.map(r=>r.t),start,end,step);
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
        const s=stats(points,segmentStart,segmentEnd,step);
        const timeState=fullPeriod?'Periodo transcurrido':'Periodo parcial';
        const name=originName[origin] || 'Sin datos';
        const state=!s.n?'Sin observaciones':s.coverage.complete?'Completo':'Incompleto';
        const info={parameter:key,unit,origin:name,segment:segment+1,start:segmentStart,end:segmentEnd,
          first:points[0]?.[0],last:points.at(-1)?.[0],...s};
        periods.push(info);
        const outside=points.filter(p=>!reference(p[1])).length;
        add('vd','I'+(idx+1),'D1',label,s.mean,unit,'Media de lecturas válidas',name,
          s.n ? state+' · '+outside+'/'+s.n+' fuera de referencia' : state);
        Object.assign(matrix.vd.at(-1),{n:s.n,min:s.min?.[1],max:s.max?.[1],sd:s.sd,
          inside:s.n?100*(s.n-outside)/s.n:null,outside:s.n?100*outside/s.n:null,cobertura:s.coverage.pct});
        add('vi','I2','D1','Desviación en el reservorio · '+key,s.sd,unit,
          'Desviación estándar muestral de las lecturas del reservorio en el intervalo. Incluye la variación del agua durante el ensayo.',name,state);
        if (key==='Temperatura') {
          const eligible=isCycle && end-start===DAY && blocks.length===1 && origin==='REAL' && s.coverage.complete;
          const partial=mode && !eligible && origin==='REAL' && end-start<=DAY ? s.amplitude : null;
          add('vd','I5','D2',partial!==null?'Amplitud térmica parcial':'Fluctuación térmica diaria',eligible?s.amplitude:partial,unit,
            partial!==null?'T máxima − T mínima de las lecturas reales del tramo disponible':
              'T máxima − T mínima en ciclo completo, con datos reales',name,
            eligible?'Ciclo con cobertura completa':partial!==null?'Amplitud del tramo observado · '+timeState:
              s.n?'Consultar los ciclos consecutivos':'Sin observaciones');
        } else {
          const index={ORP:6,pH:7,Turbidez:8}[key];
          add('vd','I'+index,'D2','Tasa de variación · '+key,s.rate.value,unit+'/h',
            'Diferencia de medias de 5 min / diferencia de tiempos medios',name,
            s.rate.value!==null?(mode?timeState+' · '+state:state):(s.n?s.rate.note:state));
        }
        Object.assign(matrix.vd.at(-1),{cobertura:s.coverage.pct,n:s.n,
          ...(key==='Temperatura'?{}:{cobertura_inicio:s.rate.c1,cobertura_fin:s.rate.c2})});
      }
    }
    for (const [k,[dimension,label,unit,method,missing]] of Object.entries(pending)) {
      const matches=evidence.filter(e=>e.id==='VI-I'+k);
      if (matches.length) for (const e of matches)
        add('vi','I'+k,dimension,label,e.result,e.unit,e.method,e.origin,e.state);
      else add('vi','I'+k,dimension,label,null,unit,method,'Pendiente de validación física',missing);
    }
    add('vi','I2','D1','Repetibilidad instrumental',null,'unidad del sensor',
      'Desviación muestral de medidas repetidas sobre el mismo patrón, bajo condiciones controladas.',
      'Ensayo instrumental','Pendiente de validación física');
    const frequency=recorded.count>1?(recorded.count-1)*1000/(recorded.last-recorded.first):null;
    add('vi','I8','D4','Cadencia observada de registros',frequency,'Hz','Número de intervalos entre registros recibidos dividido por el tiempo entre sus marcas de adquisición. Incluye huecos.',
      'Marcas de adquisición',recorded.complete?'Completo':'Incompleto');
    for (const [label,seconds,method] of [
      ['Adquisición de sensores',nominal.adquisicion ?? 2,'Periodo configurado para adquirir las lecturas. La cadencia efectiva requiere medición interna.'],
      ['Actualización de la HMI (OLED)',nominal.refresco_OLED ?? .5,'Periodo de refresco configurado de la pantalla. La cadencia efectiva requiere medir sus actualizaciones.'],
      ['Generación de registros',step/1000,'Periodo configurado para generar registros destinados al almacenamiento y transmisión.'],
      ['Publicación web',nominal.actualizacion_web_programada ?? 900,'Intervalo programado entre ejecuciones. La frecuencia efectiva requiere observar varias publicaciones.'],
    ]) {
      add('vi','I8','D4',label,1/seconds,'Hz',method,'Configuración del sistema',
        label==='Publicación web'?'Programada':'Nominal');
    }
    for (const group of ['vd','vi']) matrix[group].sort((a,b)=>Number(a.id.slice(1))-Number(b.id.slice(1)));
    return {matrix,periods,phases,recorded,relation:relation(window,start,end,step,phases)};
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
        if (valid(r,parameter)) add(parameter,unit,r[parameter+'_origen'],r[parameter]);
        if (mode && simulatedField(parameter)) add(parameter,unit,'SIM_TERMO_RETRO',r.retro?.[parameter+'_SIM_TERMO_RETRO']);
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
  return {analyze,coverage,descriptive,elapsed,interval,windows,intersection,includesOrigin,rate,regression,within};
})();
if (typeof module !== 'undefined') module.exports=Investigacion;
