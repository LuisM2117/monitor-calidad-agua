"""Comprueba las salidas del analizador contra las filas exportadas."""
import csv
import json
import math
import os
import statistics
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import urlopen
import simulacion

FIELDS = ('pH', 'ORP', 'Turbidez', 'Temperatura')


def check(condition, message):
    if not condition:
        raise ValueError(message)


def read_csv(folder, name):
    with (folder / name).open(encoding='utf-8-sig', newline='') as stream:
        return list(csv.DictReader(stream))


def verify(folder):
    data = json.loads((folder / 'resumen_dashboard.json').read_text(encoding='utf-8'))
    rows = read_csv(folder, 'datos_limpios.csv')
    check(len(rows) == len(data['mediciones']) == data['registros'] > 0, 'Conteo de mensajes incoherente.')
    seen = set()
    groups = defaultdict(list)
    times = defaultdict(list)
    start, end = map(datetime.fromisoformat, (data['consulta_inicio'], data['consulta_fin_exclusivo']))
    previous = None
    for row, sample in zip(rows, data['mediciones']):
        stamp = datetime.fromisoformat(row['fecha_peru'])
        check(start <= stamp < end and (previous is None or previous <= stamp), 'Fecha fuera de orden o intervalo.')
        previous = stamp
        identity = row.get('channel_id',str(data['canal'])), row['entry_id']
        check(identity[0] == str(data['canal']) and identity not in seen, 'Canal incorrecto o ID duplicado.')
        check(sample.get('channel_id',str(data['canal'])) == identity[0], 'Canal distinto en CSV y JSON.')
        seen.add(identity)
        for k in ('entry_id', 'fecha_peru', 'ensayo', 'reservorio'):
            check(str(sample[k]) == row[k], 'Identificación distinta en CSV y JSON.')
        times[row['ensayo'], row['reservorio']].append(stamp)
        for field in FIELDS:
            value = float(row[field]) if row[field] else None
            origin = row[field+'_origen']
            check(sample[field] == value and sample[field+'_origen'] == origin, 'Dato distinto en CSV y JSON.')
            if value is not None and origin != 'INVALIDO':
                groups[row['ensayo'],row['reservorio'],field,origin].append((row['fecha_peru'],value))
    if modeled := data.get('sim_modelo_python'):
        exported = read_csv(folder, 'sim_modelo_python.csv')
        original = {tuple(r[k] for k in simulacion.IDENTIDAD):r for r in data['mediciones']}
        authorized = {(r['trial'],r['reservoir']) for r in data['ensayos_configurados']
                      if r.get('simulation') == simulacion.MODELO}
        model_ids = set()
        check(len(exported)==len(modeled), 'Conteo distinto en la simulación Python.')
        for point, row in zip(modeled, exported):
            identity = tuple(point[k] for k in simulacion.IDENTIDAD)
            sample = original.get(identity)
            check(sample and identity not in model_ids and
                  (sample['ensayo'],sample['reservorio']) in authorized and
                  point['origen']==simulacion.ORIGEN, 'Identidad de simulación Python inválida.')
            model_ids.add(identity)
            for column in simulacion.COLUMNAS:
                value = point[column]
                check(row[column]==('' if value is None else str(value)), 'Simulación Python distinta en CSV y JSON.')
            for field in simulacion.CANALES:
                if point[field] is not None:
                    check(sample[field] is None or sample[field+'_origen']=='INVALIDO',
                          'La simulación Python reemplaza una lectura de origen.')
                    groups[sample['ensayo'],sample['reservorio'],field,simulacion.ORIGEN].append(
                        (sample['fecha_peru'],point[field]))
    key = lambda r: (r['ensayo'],r['reservorio'],r['variable'],r['origen'])
    check(len(data['series']) == len(groups), 'Cantidad de series incorrecta.')
    for series in data['series']:
        points = [(p['fecha'],p['valor']) for p in series['puntos']]
        check(points == groups[key(series)], 'Los puntos de la gráfica difieren del CSV.')
    for bucket in ('global','horario','diario'):
        by_period = defaultdict(list)
        for group, points in groups.items():
            for stamp, value in points:
                period = '' if bucket=='global' else stamp[:13 if bucket=='horario' else 10]
                by_period[group,period].append((stamp,value))
        exported = read_csv(folder, 'resumen_'+bucket+'.csv')
        check(len(data[bucket]) == len(exported) == len(by_period), 'Cantidad de resúmenes incorrecta.')
        for r, csvrow in zip(data[bucket],exported):
            for k,v in r.items():
                check(csvrow[k] == ('' if v is None else str(v)), 'Estadístico distinto en CSV y JSON.')
            period = r.get('periodo_inicio_peru','')[:13 if bucket=='horario' else 10]
            points = by_period.pop((key(r),period))
            values = [v for _,v in points]
            check(r['n']==len(values) and math.isclose(r['media'],statistics.mean(values)), 'Conteo o promedio incorrecto.')
            check(r['ultimo']==values[-1] and r['mediana']==statistics.median(values), 'Último valor o mediana incorrectos.')
            for col, extremum in [('min',min(values)),('max',max(values))]:
                check(r[col]==extremum and r['fecha_'+col]==points[values.index(extremum)][0], 'Extremo o fecha incorrectos.')
    interval = data['intervalo_nominal_s']
    for q in data['calidad']:
        stamps = times.pop((q['ensayo'],q['reservorio']))
        gaps = [(b-a).total_seconds() for a,b in zip(stamps,stamps[1:])]
        long_gaps = [s for s in gaps if s>1.5*interval]
        losses = sum(int(s/interval+.5)-1 for s in long_gaps) if gaps else None
        check(q['mensajes']==len(stamps) and q['intervalos_mayores_1_5x']==len(long_gaps)
              and q['perdidos_estimados']==losses, 'Continuidad incoherente.')
    check(not times,'Faltan grupos de transmisión.')
    retro = data.get('sim_termo_retro') or []
    if retro:
        from termo import fin_retro
        exported = read_csv(folder,'sim_termo_retro.csv')
        e02 = []
        for sample in data['mediciones']:
            if (sample['channel_id'],sample['ensayo'],sample['reservorio'])!=('3592424','E02','R02'):
                continue
            if fin_retro(sample):
                break
            e02.append(sample)
        check(len(retro)==len(exported)==len(e02),'Cantidad de registros térmicos retrospectivos incorrecta.')
        for point,row,sample in zip(retro,exported,e02):
            for field in ('channel_id','entry_id','fecha_peru'):
                check(point[field]==sample[field],'Identidad térmica retrospectiva incorrecta.')
            for field,value in point.items():
                check(row[field]==('' if value is None else str(value)),'Simulación retrospectiva distinta en CSV y JSON.')
    if extended := data.get('sim_termo_extension'):
        end_e02 = next(datetime.fromisoformat(t['end']) for t in data['ensayos_configurados']
                       if t['trial']=='E02' and t['reservoir']=='R02' and t['channel']==data['canal'])
        originals = {(r['channel_id'],r['entry_id']):r['fecha_peru'] for r in data['mediciones']}
        keys = [(r['channel_id'],r['entry_id']) for r in extended]
        check(len(keys)==len(set(keys)) and not set(keys).intersection((r['channel_id'],r['entry_id']) for r in retro),
              'La extensión térmica se superpone con la reconstrucción oficial.')
        check(all(originals.get(key)==r['fecha_peru'] and datetime.fromisoformat(r['fecha_peru'])>=end_e02
                  for key,r in zip(keys,extended)), 'La extensión térmica incluye lecturas fuera del periodo.')
    if (thesis := data.get('corte_tesis')) and thesis['complete']:
        left,right = map(datetime.fromisoformat,(thesis['start'],thesis['end']))
        originals = [r for r in data['mediciones'] if (r['channel_id'],r['ensayo'],r['reservorio'])==
                     (thesis['channel'],thesis['trial'],thesis['reservoir'])
                     and left<=datetime.fromisoformat(r['fecha_peru'])<right
                     and any(a<=r['entry_id']<=b for a,b in thesis['entry_ranges'])]
        fields = ('channel_id','entry_id','fecha_peru')
        identities = lambda series: [tuple(r[k] for k in fields) for r in series]
        check(identities(originals)==identities(thesis['retrospective']),
              'El corte de tesis no coincide con los registros originales y su reconstrucción.')
    return data


def fetch_latest(channel, key=None):
    from analizar import parse_time
    check(channel.isascii() and channel.isdigit(),'Origen de publicación incorrecto.')
    if key is None:
        from canales import catalog
        key=catalog().get(channel)
    check(bool(key),'Falta la clave de lectura para verificar la última entrada.')
    url=f'https://api.thingspeak.com/channels/{channel}/feeds/last.json?'+urlencode({'api_key':key,'status':'true'})
    try:
        with urlopen(url,timeout=30) as response:
            latest=json.load(response)
        parse_time(latest['created_at'])
        check(type(latest['entry_id']) is int and latest['entry_id']>0,'ID de la última entrada incorrecto.')
        check(latest.get('channel_id') is None or str(latest['channel_id'])==channel,'Canal de la última entrada incorrecto.')
    except (URLError,OSError,TypeError,ValueError,KeyError):
        raise ValueError('No se pudo confirmar la última entrada de ThingSpeak.') from None
    return latest


def verify_latest(data, key=None, query_start=None, latest=None):
    from analizar import num, parse_time
    channel=str(data['canal'])
    check(channel.isascii() and channel.isdigit() and data['modo']=='DATOS_THINGSPEAK','Origen de publicación incorrecto.')
    if latest is None:
        latest=fetch_latest(channel,key)
    stamp=parse_time(latest['created_at'])
    ident=latest['entry_id']
    print(f'Última entrada directa del canal {channel}: ID {ident}, {stamp.isoformat()}.')
    if (query_start or parse_time(data['consulta_inicio'])) <= stamp < parse_time(data['consulta_fin_exclusivo']):
        row=next((r for r in data['mediciones'] if r['entry_id']==ident),None)
        check(row is not None and parse_time(row['fecha_peru'])==stamp,'La última entrada del canal falta en el intervalo publicado.')
        for index,field in enumerate(FIELDS,1):
            check(row[field]==num(latest.get(f'field{index}')),'Lectura distinta de la última entrada del canal.')
        print('Hora y cuatro campos de la última entrada verificados.')
    else:
        print('La última entrada directa queda fuera del intervalo de esta publicación.')


if __name__=='__main__':
    validated=verify(Path(sys.argv[1]))
    if '--ultima-entrada' in sys.argv[2:]:
        verify_latest(validated)
    print('Mensajes verificados:', validated['registros'])
