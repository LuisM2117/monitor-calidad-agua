'use strict';
const Vistas = (() => {
  const PET = 5*3600000;
  const initial = [{id:'AMP96',name:'Monitoreo ampliado de 96 horas',channel:'3592424',
    start:Date.parse('2026-12-03T16:13:00-05:00'),end:Date.parse('2026-12-07T16:13:00-05:00')}];
  const key = 'agua-periodos-analisis-v1';
  const visibilityKey = 'agua-vistas-ocultas-v1/';

  function period(input) {
    const id=String(input?.id||'').trim().toUpperCase();
    const name=String(input?.name||'').trim();
    const {channel,start,end}=input||{};
    if (!/^[A-Z0-9_-]{1,24}$/.test(id) || !name || name.length>100 ||
        typeof channel!=='string' || !/^[1-9]\d{0,9}$/.test(channel) || Number(channel)>4294967295 ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start>=end ||
        !Number.isFinite(new Date(start).getTime()) || !Number.isFinite(new Date(end).getTime()))
      throw new Error('Revisa el nombre, el identificador y las fechas del periodo.');
    return {id,name,channel,start,end};
  }

  function read(storage) {
    const raw=storage.getItem(key);
    if (raw==null) return initial.map(p=>({...p}));
    const all=JSON.parse(raw);
    if (!Array.isArray(all)) throw new Error('La lista guardada es inválida.');
    return all.map(period);
  }

  function save(storage,input,bounds,previous) {
    const next=period(input);
    if (next.start<bounds[0] || next.end>bounds[1]) throw new Error('El periodo debe estar dentro del historial publicado del canal.');
    const list=read(storage).filter(p=>!(p.channel===next.channel && p.id===previous));
    if (list.some(p=>p.channel===next.channel && p.id===next.id))
      throw new Error('El identificador ya existe en este canal.');
    storage.setItem(key,JSON.stringify([...list,next]));
    return next;
  }
  function remove(storage,channel,id) {
    storage.setItem(key,JSON.stringify(read(storage).filter(p=>p.channel!==channel || p.id!==id)));
  }

  function hiddenViews(storage,channel) {
    const saved=JSON.parse(storage.getItem(visibilityKey+channel)??'[]');
    if (!Array.isArray(saved) || saved.some(id=>typeof id!=='string'))
      throw new Error('La lista de vistas ocultas es inválida.');
    return new Set(saved.filter(id=>id!=='channel'));
  }

  function setHidden(storage,channel,id,hidden) {
    const views=hiddenViews(storage,channel);
    if (id==='channel') throw new Error('El historial completo debe seguir disponible.');
    if (hidden) views.add(id);
    else views.delete(id);
    storage.setItem(visibilityKey+channel,JSON.stringify([...views]));
  }

  function visibleViews(catalog, hidden, preferred) {
    const views=catalog.filter(view=>view.key==='channel' || !hidden.has(view.key));
    const selection=[preferred,'trial/E04/R04','trial/E02/R02']
      .map(id=>views.findIndex(view=>view.key===id)).find(index=>index>=0);
    const firstTrial=views.findIndex(view=>view.kind==='trial');
    return {views,index:selection??Math.max(0,firstTrial)};
  }

  function trialLabel(trial,reservoir) {
    const label=trial+' / '+reservoir;
    return trial==='E04' && reservoir==='R04'?'Ensayo 4 ('+label+')':label;
  }

  function select(rows,channel,start,end) {
    return rows.filter(r=>String(r.channel_id)===channel && Date.parse(r.fecha_peru)>=start && Date.parse(r.fecha_peru)<end);
  }

  function aggregate(points,start,end,minutes,method,gap) {
    if (![1,5,15,30,60,360,1440].includes(minutes) ||
        !['media','mediana','minimo','maximo','banda'].includes(method)) return [];
    const width=minutes*60000, groups=new Map();
    for (const p of points) {
      if (p.t<start || p.t>=end || !Number.isFinite(p.value)) continue;
      const bucket=Math.floor((p.t-PET)/width)*width+PET;
      if (!groups.has(p.origin)) groups.set(p.origin,new Map());
      const intervals=groups.get(p.origin);
      if (!intervals.has(bucket)) intervals.set(bucket,[]);
      intervals.get(bucket).push(p);
    }
    return [...groups].flatMap(([origin,intervals])=>{
      let previous;
      return [...intervals].sort(([a],[b])=>a-b).map(([bucket,samples])=>{
        const ordered=samples.sort((a,b)=>a.t-b.t);
        const values=ordered.map(p=>p.value).sort((a,b)=>a-b);
        const n=values.length, first=ordered[0], last=ordered[n-1];
        const min=values[0], max=values[n-1], mean=values.reduce((a,b)=>a+b,0)/n;
        const median=(values[(n-1)>>1]+values[n>>1])/2;
        const value={minimo:min,maximo:max,media:mean,mediana:median,banda:mean}[method];
        const result={origin,bucket,start:Math.max(start,bucket),end:Math.min(end,bucket+width),
          value,min,max,n,first,last,interventions:ordered.filter(p=>p.intervention).length,
          gap:!previous || bucket-previous.bucket!==width || first.t-previous.last.t>gap || first.gap};
        previous=result;
        return result;
      });
    });
  }

  return {period,read,save,remove,hiddenViews,setHidden,visibleViews,trialLabel,select,aggregate};
})();
if (typeof module!=='undefined') module.exports=Vistas;
