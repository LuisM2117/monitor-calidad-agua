"""Escenario sintético de la tesis. Las salidas se guardan aparte del feed."""
import math
from datetime import timedelta
from itertools import groupby

from termo import valida, viscosidad

MODELO = 'tesis_v1'
ORIGEN = 'SIM_MODELO_PYTHON'
CANALES = ('ORP', 'Turbidez')
IDENTIDAD = ('channel_id', 'entry_id', 'fecha_peru')
COLUMNAS = (*IDENTIDAD, 'origen', *CANALES, 'intervalo_omitido_s')


def reconstruir(rows, inicio, nominal):
    """Integra intervalos observables con la temperatura del extremo anterior."""
    k, u = 0., 7.
    max_gap = 1.5 * nominal
    anterior, temperatura = inicio, None
    for index, (stamp, group) in enumerate(groupby(rows, key=lambda row: row['_t'])):
        muestras = list(group)
        temperaturas = [r['Temperatura'] for r in muestras
                        if r['Temperatura_origen'] == 'REAL' and valida(r['Temperatura'], 0, 100)]
        actual = next(iter(temperaturas), None)
        delta = (stamp - anterior).total_seconds()
        if index == 0 and delta <= max_gap:
            temperatura = actual
        omitido = delta if delta > max_gap or temperatura is None else 0
        if delta and not omitido:
            dt = delta / 3600
            k += .015 * 2 ** ((temperatura - 25) / 10) * dt
            ks = .025 * viscosidad(25) / viscosidad(temperatura)
            equilibrio = .6 + .02 / ks
            u = equilibrio + (u - equilibrio) * math.exp(-ks * dt)
        anterior, temperatura = stamp, actual
        for row in muestras:
            t, ph = row['Temperatura'], row['pH']
            con_temperatura = row['Temperatura_origen'] == 'REAL' and valida(t, 0, 100)
            con_ph = row['pH_origen'] == 'REAL' and valida(ph, 0, 14)
            falta_orp, falta_ntu = (row[c] is None or row[c+'_origen'] == 'INVALIDO' for c in CANALES)
            orp = None
            if con_temperatura and con_ph and falta_orp:
                pendiente = 1000 * 2.303 * 8.314 * (t + 273.15) / 96485
                orp = 450 + 300 * math.exp(-k) - pendiente * (ph - 7.1)
            yield {**{key: row[key] for key in IDENTIDAD}, 'origen': ORIGEN,
                   'ORP': orp, 'Turbidez': u if con_temperatura and falta_ntu else None,
                   'intervalo_omitido_s': omitido}


def inicio_descarga(trials, channel, start, end):
    return min([start, *(item['start'] for item in trials
                        if item.get('simulation') == MODELO and item['channel'] == channel
                        and item['start'] < end and item['end'] > start)])


def procesar(rows, trials, start, end, nominal):
    resultados = []
    for item in trials:
        if item.get('simulation') != MODELO:
            continue
        inicio, fin = item['start'], item['end']
        seleccion = [row for row in rows if inicio <= row['_t'] < fin
                     and (row['ensayo'], row['reservorio']) == (item['trial'], item['reservoir'])]
        # Un CSV recortado no proporciona el estado anterior al primer registro.
        if not seleccion or seleccion[0]['_t'] >= inicio + timedelta(seconds=nominal):
            continue
        resultados.extend(value for row, value in zip(seleccion, reconstruir(seleccion, inicio, nominal))
                          if start <= row['_t'] < end)
    return sorted(resultados, key=lambda row: (row['fecha_peru'], row['entry_id'] or 0))
