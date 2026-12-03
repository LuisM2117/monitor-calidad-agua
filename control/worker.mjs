import adminPage from './admin.html';
import adminScript from './admin.js.txt';
import {acknowledge, analysisTrials, changeTrial, parseAction, validChannel} from './trials.mjs';

const tag = /^[A-Z0-9_-]{1,11}$/;
const key = /^[a-zA-Z0-9]{16}$/;

function authenticated(request, token) {
  if (typeof token !== 'string' || token.length < 32) return false;
  const supplied = request.headers.get('Authorization') || '';
  const expected = 'Bearer ' + token;
  if (supplied.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return difference === 0;
}

async function readBody(request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let bytes = 0, value = '';
  while (true) {
    const {done, value:chunk} = await reader.read();
    if (done) return value + decoder.decode();
    bytes += chunk.length;
    if (bytes > 4096) {
      await reader.cancel();
      throw new Error('Solicitud demasiado grande');
    }
    value += decoder.decode(chunk, {stream:true});
  }
}

async function validateTrial(body) {
  let input;
  try { input = JSON.parse(body); } catch { return [400,'Formato inválido']; }
  if (input?.action) {
    try { parseAction(input); } catch (error) { return [400,error.message]; }
    if (input.action !== 'save') return [];
  }
  const {channel,trial,reservoir,read,write} = input || {};
  if (![channel,trial,reservoir,read,write].every(v=>typeof v==='string') ||
      !validChannel(channel) || !tag.test(trial) ||
      !tag.test(reservoir) || Boolean(read) !== Boolean(write) ||
      (read && (!key.test(read) || !key.test(write))))
    return [400,'Revisa el canal, los identificadores y las claves'];
  if (!read) return [];
  try {
    const url = new URL('https://api.thingspeak.com/channels/'+channel+'/feeds.json');
    url.search = new URLSearchParams({api_key:read,results:'1'});
    const response = await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(8000)});
    const data = response.ok ? await response.json() : null;
    if (String(data?.channel?.id) !== channel || !Array.isArray(data.feeds))
      return [422,'ThingSpeak rechazó la lectura del canal'];
    return [];
  } catch {
    return [502,'No se pudo comprobar la lectura del canal'];
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const headers = {
      'Cache-Control':'no-store', 'Content-Type':'application/json', 'X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer',
    };
    const reply = (value, status=200) => new Response(JSON.stringify(value), {status,headers});
    if (origin && origin !== url.origin) return reply({error:'Origen rechazado'},403);
    const route = url.pathname;
    if (request.method === 'GET' && (route === '/admin' || route === '/admin.js')) {
      headers['Content-Type'] = route === '/admin' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8';
      headers['Content-Security-Policy'] =
        "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
      return new Response(route === '/admin' ? adminPage : adminScript,{headers});
    }
    const rules = {
      'GET /trials':env.ADMIN_TOKEN, 'POST /trials':env.ADMIN_TOKEN,
      'GET /device':env.DEVICE_TOKEN, 'POST /ack':env.DEVICE_TOKEN,
      'GET /catalog':env.PUBLISH_TOKEN, 'GET /analysis':env.PUBLISH_TOKEN,
    };
    if (!authenticated(request, rules[request.method+' '+route])) return reply({error:'Acceso rechazado'},401);
    try {
      const body = request.method === 'POST' ? await readBody(request) : undefined;
      if (request.method === 'POST' && route === '/trials') {
        const [status,error] = await validateTrial(body);
        if (status) return reply({error},status);
      }
      const control = env.CONTROL.get(env.CONTROL.idFromName('esp32'));
      const response = await control.fetch(new URL(route, url),{method:request.method,body});
      if (response.headers.has('Content-Type')) headers['Content-Type'] = response.headers.get('Content-Type');
      return new Response(response.body,{status:response.status,headers});
    } catch {
      return reply({error:'Servicio de configuración no disponible'},503);
    }
  },
};

export class TrialControl {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    const reply = (data,status=200) => Response.json(data,{status});
    const route = new URL(request.url).pathname;
    const action = request.method+' '+route;
    if (action === 'POST /trials') {
      const input = await request.json();
      const {channel,trial,reservoir,read,write} = input;
      if (input.action) {
        const [status,data] = await this.storage.transaction(tx=>
          changeTrial(tx,parseAction(input),read ? {read,write} : undefined));
        return reply(data,status);
      }
      return this.storage.transaction(async tx=>{
        const old = await tx.get('trial/'+trial);
        const credentials = read ? {read,write} : await tx.get('channel/'+channel);
        const previous = await tx.get('desired');
        if (old?.kind || previous?.op) return reply({error:'Usa el panel con gestión de estados.'},409);
        if (old && (old.channel !== channel || old.reservoir !== reservoir))
          return reply({error:'El identificador de ensayo ya tiene otro canal o reservorio'},409);
        if (!credentials) return reply({error:'Registra primero las dos claves del canal'},422);
        if (previous?.revision === 4294967295) return reply({error:'Límite de revisiones alcanzado'},409);
        const desired = {channel,trial,reservoir,revision:(previous?.revision || 0)+1};
        if (read) await tx.put('channel/'+channel,credentials);
        await tx.put('trial/'+trial,{channel,trial,reservoir});
        await tx.put('desired',desired);
        return reply(desired,202);
      });
    }
    if (action === 'POST /ack') {
      const payload = await request.text();
      const status = await this.storage.transaction(async tx=>acknowledge(tx,await tx.get('desired'),payload));
      return status === 204 ? new Response(null,{status}) : reply({error:'Confirmación inválida o sustituida'},status);
    }
    return this.storage.transaction(async tx=>{
      const desired = await tx.get('desired');
      if (action === 'GET /device') {
        if (!desired) return new Response(null,{status:204});
        const {channel,trial,reservoir,revision} = desired;
        const credentials = await tx.get('channel/'+channel);
        const parts = [revision,channel,trial,reservoir,credentials.write,credentials.read];
        if (desired.op) {
          const {orp,ntu,align} = desired.profile;
          parts.push(desired.op,desired.duration,desired.mode,desired.seed,align,[...orp,...ntu].join(','));
        }
        const line = parts.join(' ');
        return new Response(line,{headers:{'Content-Type':'text/plain'}});
      }
      const channels = [...await tx.list({prefix:'channel/'})];
      if (action === 'GET /catalog')
        return reply(Object.fromEntries(channels.map(([name,value])=>[name.slice(8),value.read])));
      if (action === 'GET /analysis') return reply(analysisTrials([...(await tx.list({prefix:'trial/'})).values()]));
      if (action === 'GET /trials') {
        const trials = [...(await tx.list({prefix:'trial/'})).values()];
        return reply({desired,ack:await tx.get('ack'),channels:channels.map(([name])=>name.slice(8)),trials});
      }
      return reply({error:'Ruta desconocida'},404);
    });
  }
}

