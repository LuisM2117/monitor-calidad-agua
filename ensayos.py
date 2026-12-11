"""Clasificación por intervalos de adquisición sin editar el canal de origen."""
import json
import re
from datetime import datetime
from pathlib import Path
from canales import canal_valido, read_control
from simulacion import MODELO

INICIALES = Path(__file__).with_name('ensayos_iniciales.json')


def leer(path):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        raise ValueError('El archivo de ensayos no se pudo leer.') from None


def cargar(path=None, remoto=False, publicar=False):
    if path:
        raw = leer(path)
    else:
        raw = read_control('/analysis') if remoto else None
        if publicar:
            # La configuración del panel reemplaza, por ID, el intervalo inicial.
            # La clasificación de E02 funciona incluso antes del primer Worker.
            defaults = leer(INICIALES)
            if raw is None:
                raw = defaults
            elif isinstance(raw,list) and all(isinstance(r,dict) for r in raw):
                ids = {r.get('trial') for r in raw if isinstance(r.get('trial'),str)}
                models = {r['trial']:r['simulation'] for r in defaults if 'simulation' in r}
                # El Worker administra fechas y grupos. El modelo reside en Python.
                raw = [dict({'simulation':models.get(r.get('trial'))}, **r)
                       if isinstance(r.get('trial'),str) else r for r in raw]
                raw += [r for r in defaults if r['trial'] not in ids]
    if raw is None:
        return []
    if not isinstance(raw,list):
        raise ValueError('El catálogo de ensayos debe ser una lista.')
    seen, result = set(), []
    for row in raw:
        try:
            trial, reservoir, channel, kind = (row[k] for k in ('trial','reservoir','channel','kind'))
            start,end = (datetime.fromisoformat(row[k]) for k in ('start','end'))
            planned = datetime.fromisoformat(row['plannedEnd']) if 'plannedEnd' in row else end if kind=='history' else None
            simulation = row.get('simulation')
            if (not all(re.fullmatch(r'[A-Z0-9_-]{1,11}', s) for s in (trial,reservoir))
                    or not canal_valido(channel) or kind not in ('live','history') or trial in seen
                    or not (start.tzinfo and end.tzinfo and start < end)
                    or (planned is not None and not (planned.tzinfo and end <= planned))
                    or simulation not in (None, MODELO)):
                raise ValueError()
        except (TypeError, KeyError, ValueError):
            raise ValueError('El catálogo contiene un ensayo inválido o repetido.') from None
        seen.add(trial)
        result.append(dict(trial=trial,reservoir=reservoir,channel=channel,kind=kind,start=start,end=end,
                           plannedEnd=planned,simulation=simulation))
    for first,second in zip(ordered:=sorted((r for r in result if r['kind']=='history'),
                                           key=lambda r:(r['channel'],r['start'])),ordered[1:]):
        if first['channel']==second['channel'] and first['end'] > second['start']:
            raise ValueError('Los ensayos retrospectivos se superponen en un canal.')
    return result


class Clasificacion:
    def __init__(self, records, channel):
        self.records = [r for r in records if r['channel']==str(channel)]
        self.bounds = {(r['trial'],r['reservoir']):(r['start'],r['end']) for r in self.records}

    def asignar(self, stamp, trial, reservoir):
        # El firmware fija el ensayo en el origen. La ventana retrospectiva cubre
        # muestras antiguas y recuperadas, sin sustituir etiquetas de capturas gestionadas.
        bound = self.bounds.get((trial,reservoir))
        if bound and bound[0] <= stamp < bound[1]:
            return trial,reservoir
        for item in self.records:
            if item['kind']=='history' and item['start'] <= stamp < item['end']:
                return item['trial'],item['reservoir']
        if bound:
            return 'FUERA-ENS',reservoir
        return trial,reservoir

    def aliases(self, rows, field, prefix):
        registered = {r['trial' if field=='ensayo' else 'reservoir'] for r in self.records}
        names = sorted({r[field] for r in rows})
        aliases = {name:name for name in names if name in registered}
        candidates = (f'{prefix}{i:02d}' for i in range(1,len(registered)+len(names)+1))
        available = (value for value in candidates if value not in registered)
        for name in names:
            if name not in aliases:
                aliases[name] = next(available)
        return aliases
