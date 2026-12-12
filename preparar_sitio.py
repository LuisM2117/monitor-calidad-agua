"""Construye una carpeta estática verificada a partir de una descarga o un CSV histórico."""
import argparse
from hashlib import sha256
import ipaddress
import json
import math
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path

from plotly.offline import get_plotlyjs
from analizar import LIMA, NoRecords, analyze, download, parse_time
from canales import HISTORICO, canal_valido, catalog, control_url, local_catalog
from ensayos import cargar as cargar_ensayos
from verificar import fetch_latest, verify, verify_latest
from simulacion import inicio_descarga

ROOT = Path(__file__).resolve().parent
WEB_ASSETS = ('estilo.css','plotly.min.js','investigacion.js','vistas.js','atc.js','app.js')


def build_assets(staging, source):
    """Vincula cada documento con las versiones exactas de sus recursos."""
    index = (source/'index.html').read_text(encoding='utf-8')
    assets = staging/'assets'
    assets.mkdir()
    for name in WEB_ASSETS:
        content = (get_plotlyjs().encode('utf-8') if name=='plotly.min.js' else (source/name).read_bytes())
        stem, suffix = name.rsplit('.',1)
        filename = f'{stem}.{sha256(content).hexdigest()[:16]}.{suffix}'
        tag = f'"{name}"'
        if index.count(tag)!=1:
            raise ValueError(f'La referencia a {name} debe aparecer una sola vez en el documento.')
        index = index.replace(tag,f'"assets/{filename}"')
        (assets/filename).write_bytes(content)
    (staging/'index.html').write_text(index,encoding='utf-8')
    revision = sha256(index.encode('utf-8')).hexdigest()[:16]
    # El HTML previo al versionado aún puede pedir app.js desde una caché antigua.
    (staging/'app.js').write_text(f"""(() => {{
  const url = new URL(location.href);
  if (url.searchParams.get('ui') !== '{revision}') {{
    url.searchParams.set('ui', '{revision}');
    location.replace(url);
  }} else {{
    const message = document.getElementById('message');
    message.replaceChildren('La página guardada necesita actualizarse. ');
    const retry = document.createElement('a');
    url.searchParams.set('ui', Date.now().toString(36));
    retry.href = url;
    retry.textContent = 'Abrir la versión actual';
    message.append(retry);
  }}
}})();
""",encoding='utf-8')


def revisar_contenido(content, label, private=()):
    secrets = [value.encode() for value in local_catalog().values()]
    if token := os.getenv('AGUA_PUBLISH_TOKEN'):
        secrets.append(token.encode())
    forbidden = re.compile(rb'(?i)(?:[a-z]:[\\/]+users[\\/]|/home/runner[/]work/|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|(?:api_key|password|wifi_ssid|wifi_password|thingspeak_(?:read|write)(?:_api)?_key)\s*["\']?\s*[:=]\s*["\'][A-Za-z0-9_+./@!#%=-]{6,}["\'])')
    tokens = re.compile(rb'(?i)(?:gh[pousr]_[a-z0-9]{25,}|github_pat_[a-z0-9_]{30,}|[?&]api_key=[a-z0-9]{16}\b|\[(?:::1|f[cd][0-9a-f]{2}:[0-9a-f:]+|fe[89ab][0-9a-f]:[0-9a-f:]+)\])')
    if forbidden.search(content) or tokens.search(content) or any(secret in content for secret in (*secrets,*private)):
        raise ValueError('Posible credencial o ruta privada en '+label)
    for candidate in re.finditer(rb'(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])',content):
        try:
            address=ipaddress.IPv4Address(candidate[0].decode())
        except ValueError:
            continue
        if address.is_private or address.is_link_local or address.is_loopback:
            raise ValueError('Posible dirección local en '+label)


def revisar_publicacion(paths, private=()):
    for path in paths:
        revisar_contenido(path.read_bytes(),path.name,private)


def load_evidence(path):
    """Incorpora evidencia aprobada sin publicar adjuntos ni metadatos libres."""
    if not path:
        return []
    try:
        items=json.loads(path.read_text(encoding='utf-8-sig'))
        if not isinstance(items,list):
            raise ValueError()
        output=[]
        for item in items:
            result=item['result']
            code=item['id'].replace('VI-I','IVI')
            if (code not in {f'IVI{i}' for i in range(1,9)} or
                item['origin'] not in ('REAL','SIM','TEORICO','AUTOMATIZADA') or
                type(result) not in (str,float,int,type(None)) or
                len(str(result))>80 or
                any(not isinstance(item[k],str) or not 0<len(item[k])<=160 for k in ('method','state','unit'))):
                raise ValueError()
            if (type(result) is float and not math.isfinite(result) or
                'channel' in item and not canal_valido(item['channel']) or
                'trial' in item and not re.fullmatch(r'[A-Z0-9_-]{1,11}',item['trial'])):
                raise ValueError()
            if ('label' in item and (not isinstance(item['label'],str) or not 0<len(item['label'])<=130)
                or 'trial_source' in item and (not isinstance(item['trial_source'],str) or not 0<len(item['trial_source'])<=80)
                or 'historical' in item and type(item['historical']) is not bool
                or 'details' in item and (not isinstance(item['details'],list) or len(item['details'])>12 or
                        any(not isinstance(detail,str) or not 0<len(detail)<=200 for detail in item['details']))):
                raise ValueError()
            output.append({k:item[k] for k in ('result','origin','method','state','unit','channel','trial',
                                             'label','details','trial_source','historical') if k in item} | {'id':code})
        return output
    except (OSError,TypeError,ValueError,KeyError,AttributeError):
        raise ValueError('Archivo de evidencia inválido. Revisa indicador, resultado y procedencia.') from None


def build_live(staging, args):
    channels = catalog()
    trials = cargar_ensayos(getattr(args,'trials_file',None),remoto=True,publicar=True)
    primary = os.getenv('THINGSPEAK_CHANNEL_ID') or HISTORICO
    if primary not in channels:
        raise ValueError('Falta la Read API Key del canal principal.')
    if args.hours is not None and (not 0 < args.hours < float('inf')):
        raise ValueError('Las horas deben ser positivas y finitas.')
    end = parse_time(args.end) if args.end else datetime.now(LIMA).replace(microsecond=0)
    start = (parse_time(args.start) if args.start else end-timedelta(hours=args.hours)
             if args.hours is not None else datetime(2010,1,1,tzinfo=LIMA))
    if start >= end:
        raise ValueError('El inicio debe ser anterior al fin.')
    manifest = {'control':control_url(),'channels':[]}
    if args.verify_latest and (args.start or args.hours is not None):
        raise ValueError('La verificación de publicación requiere reconstruir el historial completo.')
    total = 0
    for channel, key in sorted(channels.items(),key=lambda pair:(pair[0] != primary,int(pair[0]))):
        folder = 'datos' if channel == primary else 'datos/canales/'+channel
        available = False
        try:
            prefix = inicio_descarga(trials,channel,start,end)
            feeds = download(channel,key,prefix,end,fresh_tail=not args.end,window_hours=24*180)
            latest = fetch_latest(channel,key) if args.verify_latest and (feeds or channel==primary) else None
            if (latest is not None and start <= parse_time(latest['created_at']) < end and
                    not any(f['entry_id']==latest['entry_id'] for f in feeds)):
                # La vista por fechas y la última entrada pueden reflejar
                # actualizaciones diferentes durante la misma ejecución.
                feeds.append(latest)
            report_start = start
            if feeds and not args.start and args.hours is None:
                report_start = min(parse_time(feed['created_at']) for feed in feeds)
            analyze(feeds,report_start,end,30,staging/folder,channel,public=True,trial_catalog=trials)
            result = verify(staging/folder)
            for trial in (t for t in trials if t['channel']==channel and t['kind']=='history'):
                count = sum(r['ensayo']==trial['trial'] and r['reservorio']==trial['reservoir']
                            for r in result['mediciones'])
                print(f"Clasificación histórica · canal {channel} · ensayo {trial['trial']} · {count} filas")
            if args.verify_latest:
                verify_latest(result,key,query_start=start,latest=latest)
            total += result['registros']
            available = True
        except NoRecords:
            if channel == primary:
                raise
        except OSError:
            raise ValueError(f'Falló la descarga o verificación del canal {channel}.') from None
        manifest['channels'].append({'id':channel,'path':folder,'available':available})
    return manifest,total,tuple(key.encode() for key in channels.values())


def build():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,help='Destino nuevo de la versión verificada')
    parser.add_argument('--input-csv',type=Path)
    parser.add_argument('--channel',help='Canal de origen del CSV')
    parser.add_argument('--trials-file',type=Path,help='Catálogo local de intervalos de ensayo')
    parser.add_argument('--evidence-file',type=Path,help='Resultados instrumentales revisados para publicación')
    parser.add_argument('--hours',type=float)
    parser.add_argument('--start')
    parser.add_argument('--end')
    parser.add_argument('--verify-latest',action='store_true')
    args=parser.parse_args()
    destination=(args.output or ROOT/'vistas'/datetime.now().strftime('%Y%m%d_%H%M%S_%f')).resolve()
    if destination.exists():
        parser.error('Selecciona una carpeta nueva. Cada versión conserva sus resultados.')
    destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        staging=Path(temp)/'sitio'
        data_dir=staging/'datos'
        command=[sys.executable,str(ROOT/'analizar.py'),'--non-interactive','--public-data','--output',str(data_dir)]
        for flag,value in [('input-csv',args.input_csv),('channel',args.channel),
                           ('hours',args.hours),('start',args.start),('end',args.end),('trials-file',args.trials_file)]:
            if value is not None:
                command.extend(('--'+flag,str(value)))
        if args.input_csv:
            subprocess.run(command,check=True)
            data=verify(data_dir)
            manifest = {'control':'','channels':[{'id':data['canal'],'path':'datos','available':True}]}
            total,private = data['registros'],()
        else:
            manifest,total,private = build_live(staging,args)
        (staging/'canales.json').write_text(json.dumps(manifest),encoding='utf-8')
        evidence_file = args.evidence_file or (ROOT/'evidencia_investigacion.json' if
                                               (ROOT/'evidencia_investigacion.json').is_file() else None)
        (staging/'evidencia.json').write_text(json.dumps(load_evidence(evidence_file),ensure_ascii=False),encoding='utf-8')
        build_assets(staging,ROOT/'web')
        revisar_publicacion((p for p in staging.rglob('*') if p.is_file()),private)
        staging.rename(destination)
    print(f'Sitio verificado ({total} mensajes).')


if __name__=='__main__':
    try:
        build()
    except (OSError,ValueError,subprocess.CalledProcessError) as exc:
        sys.exit(f'No se generó la publicación: {exc}')
