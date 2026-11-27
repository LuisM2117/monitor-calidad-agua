#!/usr/bin/env python3
"""Monitor de agua: lectura HTTPS, análisis local y salida CSV/JSON/HTML.
Python 3.10+. La clave de lectura se solicita localmente o por variable de entorno.
"""
import argparse, csv, getpass, html, json, math, os, statistics as st, sys, webbrowser
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen, Request
from urllib.error import HTTPError, URLError

LIMA = timezone(timedelta(hours=-5), 'Peru UTC-5')
FIELDS = [(1,'pH','pH','PH'), (2,'ORP','mV','ORP'), (3,'Turbidez','NTU','TURB'), (4,'Temperatura','°C','TEMP')]

def parse_time(s):
    t = datetime.fromisoformat(s.replace('Z','+00:00'))
    return (t if t.tzinfo else t.replace(tzinfo=LIMA)).astimezone(LIMA)

def num(x):
    try:
        v=float(x)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None

def tags(s):
    return {k.strip().upper():v.strip().upper() for k,v in (p.split('=',1) for p in str(s or '').split(';') if '=' in p)}

def source(tag):
    if tag == 'REAL': return 'REAL'
    if tag in ('SIM','DEMO'): return 'SIM'
    if tag in ('INVALIDO','ERR','ERROR','ESP','ND','NO','NO_CAL','CAL?','NO_SENSOR'): return 'INVALIDO'
    return 'NO_IDENTIFICADO'

def download(channel, key, start, end, fresh_tail=False):
    def fetch(a,b,limit):
        p={'start':a.astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M:%S'), 'end':b.astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M:%S'), 'timezone':'UTC','results':limit,'status':'true'}
        if key: p['api_key']=key
        req=Request(f'https://api.thingspeak.com/channels/{channel}/feeds.json?'+urlencode(p), headers={'User-Agent':'MonitorAguaUNI/1.0'})
        with urlopen(req,timeout=40) as resp: data=json.load(resp)
        if not isinstance(data,dict) or not isinstance(data.get('feeds'),list): raise ValueError('Respuesta inesperada de ThingSpeak. Comprueba canal y clave de lectura.')
        f=data['feeds']
        if len(f)>=limit:
            if (b-a).total_seconds() < 2:
                raise ValueError('Consulta saturada; no se puede garantizar una descarga completa.')
            mid=a+timedelta(seconds=int((b-a).total_seconds()/2))
            return fetch(a,mid,limit)+fetch(mid,b,limit)
        return f
    all_feeds={}
    a=start
    # ThingSpeak omite la caché en peticiones de hasta 100 registros.
    recent=max(start,end-timedelta(minutes=10)) if fresh_tail else end
    while a<end:
        b=min(a+timedelta(hours=24),recent) if a<recent else end
        limit=8000 if a<recent else 100
        print(f'Consultando {a:%d/%m %H:%M} a {b:%d/%m %H:%M} (Peru)...',flush=True)
        for f in fetch(a,b,limit):
            if not isinstance(f,dict) or type(f.get('entry_id')) is not int or not f.get('created_at'):
                raise ValueError('ThingSpeak devolvió un mensaje incompleto.')
            stamp=parse_time(f['created_at'])
            if not start <= stamp < end: continue
            ident=f['entry_id']
            previous=all_feeds.setdefault(ident,f)
            if previous != f:
                raise ValueError('ThingSpeak devolvió contenido distinto para el mismo ID.')
        a=b
    return list(all_feeds.values())

def csvout(path, columns, rows):
    with path.open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=columns,extrasaction='ignore'); w.writeheader(); w.writerows(rows)

def summarize(vals):
    # vals = (datetime, value); chronological order
    x=[v for t,v in vals]; n=len(x)
    if not n: return {}
    h=[(t-vals[0][0]).total_seconds()/3600 for t,v in vals]
    slope=None
    if n>=3 and max(h)>min(h):
        hm=st.mean(h); xm=st.mean(x)
        slope=sum((a-hm)*(b-xm) for a,b in zip(h,x))/sum((a-hm)**2 for a in h)
    low, high = min(x), max(x)
    return dict(n=n, ultimo=x[-1], fecha_ultimo=vals[-1][0].isoformat(),
                min=low, fecha_min=vals[x.index(low)][0].isoformat(),
                max=high, fecha_max=vals[x.index(high)][0].isoformat(),
                media=st.mean(x), mediana=st.median(x), desv_est=st.stdev(x) if n>1 else None,
                rango=high-low, delta_final_inicial=x[-1]-x[0] if n>1 else None, pendiente_por_h=slope)


def read_archive(path):
    """Reproduce una descarga previa, conservando la procedencia de cada campo."""
    with path.open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream)
        required = {'entry_id', 'fecha_peru', 'ensayo', 'reservorio'}
        for _, name, _, _ in FIELDS:
            required.update((name, name+'_origen'))
        if not required.issubset(reader.fieldnames or []):
            raise ValueError('El CSV no tiene el formato de datos_limpios.csv.')
        feeds = []
        for row in reader:
            feed = {'entry_id': int(row['entry_id']), 'created_at': row['fecha_peru']}
            labels = {'ENS': row['ensayo'], 'RES': row['reservorio']}
            for i, name, _, tag in FIELDS:
                feed[f'field{i}'] = row[name]
                labels[tag] = row[name+'_origen']
            feed['status'] = ';'.join(f'{k}={v}' for k, v in labels.items())
            feeds.append(feed)
        if not feeds:
            raise ValueError('El archivo de mediciones está vacío.')
        return feeds

def analyze(feeds, start, end, interval, output, channel, trial=None, demo=False, public=False, archived=False):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    import matplotlib.dates as mdates
    output.mkdir(parents=True,exist_ok=True)
    rows=[]; seen=set()
    for f in feeds:
        try: t=parse_time(f['created_at'])
        except (ValueError, KeyError, TypeError, AttributeError): continue
        if not start<=t<end: continue
        s=tags(f.get('status')); ens=s.get('ENS','SIN_ENSAYO'); res=s.get('RES','SIN_RESERVORIO')
        if trial and ens!=trial.upper(): continue
        ident=f.get('entry_id')
        if ident is not None and ident in seen: continue
        if ident is not None: seen.add(ident)
        r={'entry_id':ident,'fecha_peru':t.isoformat(),'ensayo':ens,'reservorio':res,'status':f.get('status') or '', '_t':t}
        for i,name,unit,tag in FIELDS:
            r[name]=num(f.get(f'field{i}')); r[name+'_origen']=source(s.get(tag))
        rows.append(r)
    rows.sort(key=lambda r:r['_t'])
    if not rows: raise ValueError('No hay registros para el periodo o ensayo seleccionado. Revisa el canal, fechas y Read API Key.')
    cols=['entry_id','fecha_peru','ensayo','reservorio']+[k for _,name,_,_ in FIELDS for k in (name,name+'_origen')]+['status']
    if public:
        # Conserva los grupos sin exponer identificadores o texto libre de la estación.
        for field, prefix in [('ensayo','E'), ('reservorio','R')]:
            aliases = {v: f'{prefix}{i:02d}' for i, v in enumerate(sorted({r[field] for r in rows}), 1)}
            for r in rows:
                r[field] = aliases[r[field]]
        cols.remove('status')
    csvout(output/'datos_limpios.csv',cols,rows)
    # Never combine experimental and simulated values, or different trials/reservoirs.
    groups=defaultdict(list); quality_groups=defaultdict(list)
    for r in rows:
        quality_groups[(r['ensayo'],r['reservorio'])].append(r['_t'])
        for _,name,unit,_ in FIELDS:
            origin=r[name+'_origen']; v=r[name]
            if v is not None and origin!='INVALIDO': groups[(r['ensayo'],r['reservorio'],name,unit,origin)].append((r['_t'],v))
    stats=[]; hourly=[]; daily=[]; quality=[]; figures=[]; series=[]
    if not groups:
        raise ValueError('El periodo contiene mensajes sin mediciones utilizables.')
    metric_cols=['n','ultimo','fecha_ultimo','min','fecha_min','max','fecha_max','media','mediana','desv_est','rango','delta_final_inicial','pendiente_por_h','I5_deltaT_C','I6_pendiente_ORP_mV_h','pct_ph_fuera_6_5_8_5']
    basecols=['ensayo','reservorio','variable','unidad','origen']
    def statrow(base, vv):
        s=summarize(vv); row={**base,**s}
        if base['origen']=='REAL':
            if base['variable']=='Temperatura' and len(vv)>1: row['I5_deltaT_C']=s['rango']
            if base['variable']=='ORP': row['I6_pendiente_ORP_mV_h']=s['pendiente_por_h']
            if base['variable']=='pH': row['pct_ph_fuera_6_5_8_5']=100*sum(not 6.5<=v<=8.5 for _,v in vv)/len(vv)
        return row
    for j,(key,vv) in enumerate(sorted(groups.items()),1):
        ens,res,name,unit,origin=key; base=dict(zip(basecols,key))
        stats.append(statrow(base,vv)); h=defaultdict(list); d=defaultdict(list)
        for t,v in vv:
            h[t.replace(minute=0,second=0,microsecond=0)].append((t,v)); d[t.replace(hour=0,minute=0,second=0,microsecond=0)].append((t,v))
        for buckets,target in ((h,hourly),(d,daily)):
            for stamp,items in sorted(buckets.items()): target.append({'periodo_inicio_peru':stamp.isoformat(),**statrow(base,items)})
        series.append({**base,'puntos':[{'fecha':t.isoformat(),'valor':v} for t,v in vv]})
        fig,ax=plt.subplots(figsize=(10,4)); ts=[]; ys=[]
        for k,(t,v) in enumerate(vv):
            if k and (t-vv[k-1][0]).total_seconds()>1.5*interval:
                ts.append(t); ys.append(float('nan'))
            ts.append(t); ys.append(v)
        ax.plot(ts,ys,linewidth=1.2,marker='.' if len(vv)<500 else None,markersize=4)
        ax.set_title(f'{name} — {origin} | {ens} / {res}'); ax.set_ylabel(unit); ax.set_xlabel('Fecha y hora de Peru (UTC-5)'); ax.grid(alpha=.25)
        loc=mdates.AutoDateLocator(tz=LIMA); ax.xaxis.set_major_locator(loc); ax.xaxis.set_major_formatter(mdates.ConciseDateFormatter(loc,tz=LIMA)); fig.tight_layout()
        filename=f'grafica_{j:02d}_{name}_{origin}.png'; fig.savefig(output/filename,dpi=150); plt.close(fig); figures.append((filename,f'{name} — {origin} ({ens}/{res})'))
    for (ens,res),times in sorted(quality_groups.items()):
        delta=[(b-a).total_seconds() for a,b in zip(times,times[1:])]
        gaps=[v for v in delta if v>1.5*interval]
        missing=sum(max(0, math.floor(v/interval + .5)-1) for v in gaps)
        expected=len(times)+missing
        quality.append({'ensayo':ens,'reservorio':res,'primer_registro':times[0].isoformat(),'ultimo_registro':times[-1].isoformat(),'mensajes':len(times),'esperados_tramo_observado_aprox':expected,'perdidos_estimados':missing if delta else None,'cobertura_tramo_observado_pct_aprox':100*len(times)/expected if delta else None,'intervalos_mayores_1_5x':len(gaps),'mayor_separacion_s':max(delta) if delta else None})
    csvout(output/'resumen_global.csv',basecols+metric_cols,stats)
    for name,data in [('horario',hourly),('diario',daily)]: csvout(output/f'resumen_{name}.csv',['periodo_inicio_peru']+basecols+metric_cols,data)
    csvout(output/'calidad_transmision.csv',list(quality[0]),quality)
    dashboard={'modo':'PRUEBA_SINTETICA' if demo else 'DATOS_THINGSPEAK','canal':str(channel),'generado_peru':datetime.now(LIMA).isoformat(),'consulta_inicio':start.isoformat(),'consulta_fin_exclusivo':end.isoformat(),'intervalo_nominal_s':interval,'registros':len(rows),'global':stats,'horario':hourly,'diario':daily,'calidad':quality,'series':series,'advertencia':'REAL identifica procedencia, no demuestra calibracion ni potabilidad. SIM es solo prueba. I7/I8 no evaluados.'}
    if archived:
        dashboard['modo'] = 'ARCHIVO_LOCAL'
    dashboard['mediciones'] = [{k:r[k] for k in cols if k!='status'} for r in rows]
    (output/'resumen_dashboard.json').write_text(json.dumps(dashboard,ensure_ascii=False,separators=(',',':'),allow_nan=False),encoding='utf-8')
    esc=html.escape
    def fmt(v): return '—' if v is None else f'{v:.3f}'.rstrip('0').rstrip('.') if isinstance(v,float) else str(v)
    def table(data,keys,labels):
        return '<div class="scroll"><table><thead><tr>'+''.join('<th>'+esc(s)+'</th>' for s in labels)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+esc(fmt(r.get(k)))+'</td>' for k in keys)+'</tr>' for r in data)+'</tbody></table></div>'
    title='Monitor de calidad del agua | Análisis local'
    report='<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+title+'</title><style>body{font:15px system-ui,sans-serif;background:#f1f5f9;color:#17243b;margin:0}main{max-width:1100px;margin:auto;padding:28px}h1{font-size:30px;margin-bottom:5px}h2{margin-top:28px}p{line-height:1.6}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}.card,section{background:white;border:1px solid #dbe3eb;border-radius:10px;padding:18px}.value{font-size:28px;font-weight:700}small{color:#526477}.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:15px}.charts img{width:100%;height:auto}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:9px;border-bottom:1px solid #dbe3eb}th{background:#e9eff5}a{color:#155b93}.warn{color:#87551a}</style><main><h1>'+title+'</h1>'
    report+=f'<p>Canal {esc(str(channel))} · {len(rows)} mensajes recibidos · Consulta: {esc(start.isoformat())} a {esc(end.isoformat())} (fin exclusivo)</p>'
    if demo: report+='<p class="warn"><b>PRUEBA SINTÉTICA. No son mediciones de agua.</b></p>'
    report+='<p>REAL: procedencia física declarada por el firmware, no certifica calibración. SIM: potenciómetro, no medición de agua. No se determina potabilidad.</p><h2>Últimas lecturas de cada grupo</h2><div class="cards">'
    for r in stats: report+=f'<div class="card"><small>{esc(r["ensayo"])} / {esc(r["reservorio"])}</small><br><b>{esc(r["variable"])} · {esc(r["origen"])}</b><div class="value">{esc(fmt(r["ultimo"]))} {esc(r["unidad"])}</div><small>{r["n"]} lecturas</small></div>'
    report+='</div><h2>Evolución temporal</h2><div class="charts">'+''.join(f'<section><img src="{esc(file)}" alt="{esc(label)}"></section>' for file,label in figures)+'</div><h2>Resumen global por procedencia</h2>'
    keys=basecols+['n','media','min','fecha_min','max','fecha_max','desv_est','rango','delta_final_inicial','pendiente_por_h']
    labels=['Ensayo','Reservorio','Variable','Unidad','Origen','n','Media','Mín','Hora del mínimo','Máx','Hora del máximo','Desv. est.','Rango','Δ final-inicial','Pendiente/h']
    report+=table(stats,keys,labels)
    for title, data in [('Horario',hourly),('Diario',daily)]:
        report+='<details><summary>Resumen '+title.lower()+'</summary>'+table(data,['periodo_inicio_peru']+keys,['Inicio (Perú)']+labels)+'</details>'
    report+='<h2>Continuidad de transmisión</h2><p>Entre el primer y el último mensaje de cada grupo se estiman envíos omitidos en separaciones superiores a 1,5 intervalos nominales. Los extremos corresponden a la primera aparición en caso de empate.</p>'+table(quality,['ensayo','reservorio','mensajes','perdidos_estimados','cobertura_tramo_observado_pct_aprox','intervalos_mayores_1_5x','mayor_separacion_s'],['Ensayo','Reservorio','Recibidos','Pérdidas estimadas','Cobertura %','Intervalos largos','Máx. separación (s)'])
    report+='<h2>Archivos</h2><p>'+ ' · '.join(f'<a href="{f}">{f}</a>' for f in ['datos_limpios.csv','resumen_global.csv','resumen_horario.csv','resumen_diario.csv','calidad_transmision.csv','resumen_dashboard.json'])+'</p><p>Los grupos horarios y diarios se forman por hora y fecha calendario de Perú; el primero y último pueden ser parciales. I7 e I8 no se calculan sin mediciones apropiadas.</p></main></html>'
    (output/'informe.html').write_text(report,encoding='utf-8')
    return dashboard

def choose_period(args):
    print('Hora de Perú · 1) 30 min   2) 1 h   3) 6 h   4) 24 h   5) 7 días   6) Fechas exactas')
    choice=input('Periodo [4]: ').strip() or '4'
    if choice=='6':
        args.start=input('Inicio (AAAA-MM-DD HH:MM:SS): ').strip()
        args.end=input('Fin exclusivo (AAAA-MM-DD HH:MM:SS): ').strip()
        if not args.start or not args.end:
            raise ValueError('Ingresa ambas fechas.')
    elif choice in ('1','2','3','4','5'):
        args.hours=[.5,1,6,24,168][int(choice)-1]
    else:
        raise ValueError('Elige un número entre 1 y 6.')


def main(base_dir=None):
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--channel',default=os.getenv('THINGSPEAK_CHANNEL_ID','3592424'))
    p.add_argument('--hours',type=float)
    p.add_argument('--start',help='Hora de Perú o fecha ISO con zona')
    p.add_argument('--end',help='Fin exclusivo')
    p.add_argument('--trial')
    p.add_argument('--interval',type=int,default=30)
    p.add_argument('--output',type=Path)
    p.add_argument('--no-open',action='store_true')
    p.add_argument('--non-interactive',action='store_true')
    p.add_argument('--public-data',action='store_true',help='Anonimiza grupos y excluye texto libre')
    mode=p.add_mutually_exclusive_group()
    mode.add_argument('--input-csv',type=Path,help='Reprocesa una descarga anterior')
    mode.add_argument('--demo',action='store_true',help='Prueba sintética local')
    a=p.parse_args()
    if not a.channel.isascii() or not a.channel.isdigit() or a.interval<=0 or (a.hours is not None and (not math.isfinite(a.hours) or a.hours<=0)):
        p.error('Canal numérico, horas e intervalo positivos.')
    try:
        feeds=read_archive(a.input_csv) if a.input_csv else []
        times=[parse_time(r['created_at']) for r in feeds]
        if not (a.non_interactive or a.start or a.end or a.hours or a.demo or a.input_csv):
            choose_period(a)
        default_end=max(times)+timedelta(seconds=1) if times else datetime.now(LIMA).replace(microsecond=0)
        end=parse_time(a.end) if a.end else default_end
        if a.start:
            start=parse_time(a.start)
        elif times and a.hours is None:
            start=min(times)
        else:
            start=end-timedelta(hours=a.hours or 24)
        if start>=end: raise ValueError('La fecha inicial debe ser anterior a la final.')
        key=(os.getenv('THINGSPEAK_READ_API_KEY') or os.getenv('THINGSPEAK_READ_KEY','')).strip()
        if a.demo:
            start=end-timedelta(minutes=3); feeds=[{'entry_id':i+1,'created_at':(start+timedelta(seconds=i*30)).isoformat(),'field1':6.1+i*.01,'field2':700+i*5,'field3':1+i*.1,'field4':28-i*.125,'status':'ENS=PRUEBA-SINTETICA;RES=DEMO;PH=REAL;ORP=SIM;TURB=SIM;TEMP=REAL;MODO=MIXTO'} for i in (0,1,3,4,5)]
            # The labels REAL only exercise the classifier; all fixture values are artificial.
        elif not a.input_csv:
            if not key and not a.non_interactive: key=getpass.getpass('Pega tu Read API Key de ThingSpeak (no se muestra al escribir): ').strip()
            if not key: raise ValueError('Falta la Read API Key. El canal privado requiere esa clave.')
            feeds=download(a.channel,key,start,end,fresh_tail=not a.end)
        out=a.output or (base_dir or Path(__file__).resolve().parent)/('PRUEBA_SINTETICA' if a.demo else 'resultados')/datetime.now(LIMA).strftime('%Y%m%d_%H%M%S_%f')
        result=analyze(feeds,start,end,a.interval,out,a.channel,a.trial,a.demo,a.public_data,bool(a.input_csv))
        print(f'Registros procesados: {result["registros"]}')
        if not a.public_data:
            print(f'Resultados: {out.resolve()}\nInforme: {out.resolve()/"informe.html"}')
        if not a.no_open and not a.non_interactive: webbrowser.open((out/'informe.html').resolve().as_uri())
        return 0
    except HTTPError as e:
        print(f'ERROR HTTP {e.code}. Verifica Channel ID y Read API Key; no uses la Write API Key.',file=sys.stderr)
    except URLError:
        print('ERROR de conexión HTTPS. Comprueba Internet y el acceso a api.thingspeak.com.',file=sys.stderr)
    except (ValueError,TimeoutError,ImportError,OSError) as e: print(f'ERROR: {e}',file=sys.stderr)
    return 1

if __name__=='__main__': raise SystemExit(main())
