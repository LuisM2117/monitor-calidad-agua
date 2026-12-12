'use strict';

const Atc = (() => {
  function parameters(tCal, phIso) {
    return Number.isFinite(tCal) && tCal > -273.15 && Number.isFinite(phIso) && phIso >= 0 && phIso <= 14;
  }

  function derive(ph, temp, tCal, phIso) {
    return phIso + (ph - phIso) * ((tCal + 273.15) / (temp + 273.15));
  }

  function analyze(records, trial, tCal, phIso, step) {
    if (!parameters(tCal,phIso)) throw new RangeError('Parámetros de calibración inválidos.');
    const start=Date.parse(trial.start), end=Date.parse(trial.end);
    const interventions=(trial.interventions||[]).map(i=>[Date.parse(i.start),Date.parse(i.end)]);
    const pairs=[];
    let excluded=0, invalid=0, previous=null, segment=0;
    for (const r of records) {
      const t=Date.parse(r.fecha_peru);
      if (r.channel_id!==trial.channel || r.ensayo!==trial.trial || r.reservorio!==trial.reservoir ||
          !(start<=t && t<end) || (trial.entry_ranges && !trial.entry_ranges.some(([a,b])=>a<=r.entry_id && r.entry_id<=b))) continue;
      if (interventions.some(([a,b])=>a<=t && t<b)) {
        excluded++;
        previous=null;
        continue;
      }
      if (r.pH_origen!=='REAL' || r.Temperatura_origen!=='REAL' ||
          !Number.isFinite(r.pH) || r.pH<0 || r.pH>14 ||
          !Number.isFinite(r.Temperatura) || r.Temperatura< -55 || r.Temperatura>125) {
        invalid++;
        previous=null;
        continue;
      }
      if (previous===null || t-previous<.5*step || t-previous>1.5*step ||
          interventions.some(([a,b])=>previous<b && t>=a)) segment++;
      previous=t;
      const phAtc=derive(r.pH,r.Temperatura,tCal,phIso);
      pairs.push({ensayo:r.ensayo,channel_id:r.channel_id,entry_id:r.entry_id,fecha_peru:r.fecha_peru,
        temperatura_c:r.Temperatura,ph_original:r.pH,ph_atc_teorico:phAtc,delta_ph:phAtc-r.pH,
        t_cal_c:tCal,ph_iso:phIso,segmento:segment});
    }
    if (!pairs.length) return {pairs,excluded,invalid};
    const n=pairs.length;
    const magnitudes=pairs.map(p=>Math.abs(p.delta_ph)).sort((a,b)=>a-b);
    const point=.95*(n-1), index=Math.floor(point);
    return {pairs,excluded,invalid,
      signedMean:pairs.reduce((sum,p)=>sum+p.delta_ph,0)/n,
      absoluteMean:magnitudes.reduce((sum,x)=>sum+x,0)/n,
      max:magnitudes.at(-1), p95:magnitudes[index]+(magnitudes[Math.ceil(point)]-magnitudes[index])*(point-index)};
  }
  return {parameters,derive,analyze};
})();

if (typeof module!=='undefined') module.exports=Atc;
