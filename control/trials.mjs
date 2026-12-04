const label = /^[A-Z0-9_-]{1,11}$/;
export const validChannel = value => typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 4294967295;
const HOUR = 3600000;
const metaFields = ['type', 'material', 'volume', 'sun', 'notes'];
const modes = ['auto', 'manual', 'termo'];
const defaultProfile = {orp:[450,300,.025,12,0,2],ntu:[.6,6.4,.032,.15,0,.03],align:'elapsed'};

export function trialState(trial, now = Date.now()) {
  if (trial.kind === 'history')
    return Date.parse(trial.end) <= now ? 'finalizado' : 'en curso (retrospectivo)';
  if (trial.state === 'finalizando' || trial.state === 'iniciando') return trial.state;
  if (trial.end || (trial.start && Date.parse(trial.start) + trial.hours * HOUR <= now)) return 'finalizado';
  return trial.start ? 'activo' : 'borrador';
}

function text(value, max) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/.test(value))
    throw new Error('Revisa el texto y su longitud.');
  return value.trim();
}

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?-05:00$/.test(value))
    throw new Error('Selecciona una fecha y hora de Perú.');
  const n = Date.parse(value);
  if (!Number.isFinite(n) ||
      new Date(n - 5 * HOUR).toISOString().slice(0, value.length - 6) !== value.slice(0,-6))
    throw new Error('La fecha indicada no existe.');
  return new Date(n).toISOString();
}

export function parseAction(input) {
  const {action, trial} = input || {};
  if (typeof trial !== 'string' || !label.test(trial) || ['FUERA-ENS','SIN_ENSAYO'].includes(trial))
    throw new Error('Identificador de ensayo inválido o reservado.');
  if (action === 'start' || action === 'finish') return {action,trial};
  if (action !== 'save') throw new Error('Acción de ensayo inválida.');
  const {channel,reservoir,kind} = input;
  if (!validChannel(channel) || typeof reservoir !== 'string' || !label.test(reservoir) ||
      !['live','history'].includes(kind)) throw new Error('Revisa el canal, el reservorio y el tipo.');
  const metadata = Object.fromEntries(metaFields.map(k=>[k,text(input.metadata?.[k] ?? '', k === 'notes' ? 400 : 80)]));
  const name = text(input.name || trial, 100);
  const mode = input.mode || 'auto';
  const seed = input.seed ?? 1;
  if (!modes.includes(mode) || !Number.isInteger(seed) || seed < 0 || seed > 4294967295)
    throw new Error('Modo o semilla de simulación inválidos.');
  if (kind === 'history') {
    const start = instant(input.start), end = instant(input.end);
    if (end <= start) throw new Error('El fin debe ser posterior al inicio.');
    return {action,trial,channel,reservoir,kind,name,metadata,start,end,hours:(Date.parse(end)-Date.parse(start))/HOUR};
  }
  const hours = input.hours ?? 72;
  if (!Number.isFinite(hours) || hours < 1/60 || hours > 8760 || !Number.isInteger(hours * 3600))
    throw new Error('Indica una duración entre un minuto y un año, con precisión de segundos.');
  const p = input.profile ?? defaultProfile;
  const validModel = (model,max) => Array.isArray(model) && model.length === 6 &&
    model.every((n,i)=>Number.isFinite(n) && n >= (i === 4 ? -24 : 0) && n <= [max,max,1,max,24,max][i]);
  if (!p || !['elapsed','lima'].includes(p.align) || !validModel(p.orp,2000) || !validModel(p.ntu,1000))
    throw new Error('Revisa los seis números de cada modelo y la fase diaria.');
  const rounded = values=>values.map(n=>Math.round(n*1e6)/1e6);
  const profile = {orp:rounded(p.orp),ntu:rounded(p.ntu),align:p.align};
  return {action,trial,channel,reservoir,kind,name,metadata,mode,seed,hours,profile};
}

export async function changeTrial(tx, input, keys, now = Date.now()) {
  const {action,trial} = input;
  const path = 'trial/'+trial;
  const old = await tx.get(path);
  if (action === 'save') {
    const {action:_, ...saved} = input;
    if (old && ((old.kind || 'live') !== saved.kind ||
       (old.kind !== 'history' && (old.channel !== saved.channel || old.reservoir !== saved.reservoir))))
      return [409,{error:'El identificador conserva su tipo y la asociación de captura.'}];
    if (saved.kind === 'history') {
      const others = await tx.list({prefix:'trial/'});
      for (const other of others.values()) {
        if (other.trial === trial || other.channel !== saved.channel) continue;
        const finish = other.kind === 'history' ? other.end :
          other.end || (other.start && new Date(Date.parse(other.start) + other.hours * HOUR).toISOString());
        if (other.start && finish && saved.start < finish && saved.end > other.start)
          return [409,{error:'El intervalo se superpone con otro ensayo del canal.'}];
      }
    } else if (old && trialState(old,now) !== 'borrador') {
      // La configuración capturada queda fija. La descripción puede corregirse.
      if (keys) return [409,{error:'Las claves no se cambian mientras se edita un ensayo iniciado.'}];
      const annotated = {...old,name:saved.name,metadata:saved.metadata};
      await tx.put(path,annotated);
      return [200,annotated];
    }
    const credentials = keys || await tx.get('channel/'+saved.channel);
    if (!credentials && !(saved.kind === 'history' && saved.channel === '3592424'))
      return [422,{error:'Registra primero las dos claves del canal.'}];
    if (keys) await tx.put('channel/'+saved.channel,keys);
    await tx.put(path,saved);
    return [200,saved];
  }
  if (!old || old.kind !== 'live') return [404,{error:'Selecciona un ensayo de captura.'}];
  const current = trialState(old, now);
  const desired = await tx.get('desired');
  if (action === 'start') {
    if (current !== 'borrador') return [409,{error:'El ensayo ya se inició y su identificador es permanente.'}];
    const other = desired?.op ? await tx.get('trial/'+desired.trial) : null;
    if (other && !['borrador','finalizado'].includes(trialState(other,now)))
      return [409,{error:'Finaliza el ensayo en el ESP32 antes de iniciar otro.'}];
    if (!await tx.get('channel/'+old.channel)) return [422,{error:'Registra las claves del canal.'}];
    const trials = await tx.list({prefix:'trial/'});
    if ([...trials.values()].some(t=>t.kind==='history' && t.channel===old.channel &&
        Date.parse(t.start)<now+old.hours*HOUR && Date.parse(t.end)>now))
      return [409,{error:'La captura se superpone a un intervalo retrospectivo del canal.'}];
  } else if (current !== 'activo' || desired?.trial !== trial) {
    return [409,{error:'El ESP32 debe confirmar el inicio antes de poder finalizar.'}];
  }
  if (desired?.revision === 4294967295) return [409,{error:'Límite de revisiones alcanzado.'}];
  const next = {
    channel:old.channel, trial,reservoir:old.reservoir, revision:(desired?.revision || 0)+1,
    op:action, duration:Math.round(old.hours * 3600), mode:old.mode,seed:old.seed,profile:old.profile || defaultProfile,
  };
  await tx.put(path,{...old,state:action === 'start' ? 'iniciando' : 'finalizando'});
  await tx.put('desired',next);
  return [202,next];
}

export async function acknowledge(tx, desired, payload, now = Date.now()) {
  const [revision,effective,...extra] = payload.split(' ');
  if (!desired || String(desired.revision) !== revision) return 409;
  const previous = await tx.get('ack');
  if (previous?.revision === desired.revision) return 204;
  if (desired.op) {
    if (extra.length || !/^\d{10}$/.test(effective)) return 400;
    const stamp = Number(effective)*1000;
    if (stamp < Date.UTC(2023,10,14) || stamp > now+300000) return 400;
    const path = 'trial/'+desired.trial;
    const old = await tx.get(path);
    const at = new Date(stamp).toISOString();
    if (desired.op === 'finish' && (!old.start || at < old.start)) return 400;
    const change = desired.op === 'start' ? {start:at,state:'activo'} : {
      end:new Date(Math.min(stamp,Date.parse(old.start)+old.hours*HOUR)).toISOString(),state:'finalizado',
    };
    await tx.put(path,{...old,...change});
  }
  await tx.put('ack',{revision:desired.revision,at:new Date(now).toISOString()});
  return 204;
}

export function analysisTrials(trials) {
  return trials.filter(t=>t.kind === 'history' || t.start).map(t=>{
    const plannedEnd=t.kind === 'history'?t.end:new Date(Date.parse(t.start)+t.hours*HOUR).toISOString();
    return {trial:t.trial,reservoir:t.reservoir,channel:t.channel,kind:t.kind,
      start:t.start,end:t.end || plannedEnd,plannedEnd};
  });
}
