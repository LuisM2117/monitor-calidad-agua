"""Comprueba las salidas del analizador contra las filas exportadas."""
import csv
import json
import math
import statistics
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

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
        check(row['entry_id'] not in seen, 'ID duplicado.')
        seen.add(row['entry_id'])
        for k in ('entry_id', 'fecha_peru', 'ensayo', 'reservorio'):
            check(str(sample[k]) == row[k], 'Identificación distinta en CSV y JSON.')
        times[row['ensayo'], row['reservorio']].append(stamp)
        for field in FIELDS:
            value = float(row[field]) if row[field] else None
            origin = row[field+'_origen']
            check(sample[field] == value and sample[field+'_origen'] == origin, 'Dato distinto en CSV y JSON.')
            if value is not None and origin != 'INVALIDO':
                groups[row['ensayo'],row['reservorio'],field,origin].append((row['fecha_peru'],value))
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
    return data


if __name__=='__main__':
    print('Mensajes verificados:', verify(Path(sys.argv[1]))['registros'])
