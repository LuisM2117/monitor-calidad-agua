"""Análisis retrospectivo del pH en E02 y E04 a partir de datos_limpios.csv."""
import argparse
import csv
import hashlib
import json
import math
import statistics as st
import tempfile
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timedelta
from itertools import pairwise
from pathlib import Path

from analizar import num, parse_time

ROOT = Path(__file__).resolve().parent
DIA = timedelta(hours=24)
HORAS = 3600
CADENCIA = 30
SENSIBILIDAD = (20., 25., 30.)
FUENTE_PUBLICA = 'https://luism2117.github.io/monitor-calidad-agua/datos/datos_limpios.csv'


@dataclass(frozen=True)
class Calibracion:
    temperatura: float = 25.
    isopotencial: float = 7.

    def __post_init__(self):
        if not (math.isfinite(self.temperatura) and self.temperatura > -273.15
                and math.isfinite(self.isopotencial) and 0 <= self.isopotencial <= 14):
            raise ValueError('Usa Tcal finita mayor que −273,15 °C y pHiso entre 0 y 14.')

    def aplicar(self, ph, temperatura):
        if not (0 <= ph <= 14 and -55 <= temperatura <= 125):
            raise ValueError('Par fuera del dominio de pH o del DS18B20.')
        factor = (self.temperatura + 273.15) / (temperatura + 273.15)
        return self.isopotencial + (ph - self.isopotencial) * factor


@dataclass(frozen=True)
class Medicion:
    ensayo: str
    canal: str
    entrada: int
    fecha: datetime
    ph: float | None
    temperatura: float | None
    origen_ph: str
    origen_temperatura: str

    def estado(self):
        ph = self.origen_ph == 'REAL' and self.ph is not None and 0 <= self.ph <= 14
        temp = (self.origen_temperatura == 'REAL' and self.temperatura is not None
                and -55 <= self.temperatura <= 125)
        return {(True, True):'valido',(True, False):'temperatura_invalida',
                (False, True):'ph_invalido',(False, False):'ambos_invalidos'}[ph, temp]


@dataclass(frozen=True)
class Par:
    medicion: Medicion
    compensado: float
    segmento: int

    @property
    def diferencia(self):
        return self.compensado - self.medicion.ph


def leer_csv(path):
    """Lee la copia exportada y comprueba que cada identidad sea inequívoca."""
    required = {'fecha_peru', 'entry_id', 'channel_id', 'ensayo', 'pH', 'Temperatura',
                'pH_origen', 'Temperatura_origen', 'reservorio'}
    with path.open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream)
        if not required <= set(reader.fieldnames or []):
            raise ValueError('Exporta un datos_limpios.csv con identidad, fecha y procedencias.')
        seen = {}
        for row in reader:
            try:
                entry, date = int(row['entry_id']), parse_time(row['fecha_peru'])
                if entry <= 0:
                    raise ValueError()
            except (TypeError, ValueError, AttributeError) as error:
                raise ValueError(f'Identidad o fecha inválida en la línea {reader.line_num}.') from error
            key = row['channel_id'], entry
            sample = Medicion(row['ensayo'], key[0], entry, date, num(row['pH']), num(row['Temperatura']),
                              row['pH_origen'], row['Temperatura_origen'])
            value = sample, row['reservorio']
            if key in seen and seen[key] != value:
                raise ValueError(f'Registro contradictorio para canal e ID {key}.')
            seen[key] = value
    return sorted(seen.values(), key=lambda row: (row[0].fecha, row[0].entrada, row[0].canal))


def preparar(samples, config, calibration, umbral):
    inicio, fin = (parse_time(config[k]) for k in ('start', 'end'))
    rangos = config.get('entry_ranges')
    intervenciones = [(parse_time(i['start']), parse_time(i['end']), i['label'])
                      for i in config.get('interventions', [])]
    audit, pares = [], []
    estados, tramos = Counter(), Counter()
    ultimo, segmento = None, 0
    for sample, res in samples:
        if (sample.ensayo, res, sample.canal) != (config['trial'], config['reservoir'], config['channel']):
            continue
        if not inicio <= sample.fecha < fin or (rangos and not any(a <= sample.entrada <= b for a, b in rangos)):
            continue
        motivo = next((label for a, b, label in intervenciones if a <= sample.fecha < b), '')
        estado = 'intervencion' if motivo else sample.estado()
        estados[estado] += 1
        pair = None
        if estado == 'valido':
            if ultimo and not any(ultimo < b and sample.fecha >= a for a, b, _ in intervenciones):
                paso = (sample.fecha - ultimo).total_seconds()
            else:
                paso = 0
            if not CADENCIA / 2 <= paso <= CADENCIA * 1.5:
                segmento += 1
            pair = Par(sample, calibration.aplicar(sample.ph, sample.temperatura), segmento)
            pares.append(pair)
            ultimo = sample.fecha
        else:
            ultimo = None
        if motivo:
            tramos[motivo] += 1
        audit.append((sample, pair, estado, motivo))
    if not pares:
        raise ValueError(f'{config["trial"]} carece de pares físicos válidos en esta copia.')
    observacion = fin if rangos else min(fin, audit[-1][0].fecha + timedelta(seconds=1))
    return dict(config=config, inicio=inicio, fin=fin, observacion=observacion, audit=audit,
                pares=pares, estados=estados, tramos=tramos, intervenciones=intervenciones,
                estadisticos=estadisticos(pares), diferencias=magnitud(pares),
                ciclos=ciclos(pares, inicio, observacion), cambios=cambios(pares, umbral))


def correlacion(x, y):
    if len(x) < 2 or min(x) == max(x) or min(y) == max(y):
        return None
    return st.correlation(x, y)


def rangos_medios(values):
    orden = sorted(range(len(values)), key=values.__getitem__)
    rangos = [0.] * len(orden)
    left = 0
    while left < len(orden):
        right = left + 1
        while right < len(orden) and values[orden[right]] == values[orden[left]]:
            right += 1
        for index in orden[left:right]:
            rangos[index] = (left + 1 + right) / 2
        left = right
    return rangos


def spearman(x, y):
    return correlacion(rangos_medios(x), rangos_medios(y))


def estadisticos(pares):
    temperatura = [p.medicion.temperatura for p in pares]
    sets = ([p.medicion.ph for p in pares], [p.compensado for p in pares])
    return [dict(n=len(values), media=st.mean(values), mediana=st.median(values),
                 minimo=min(values), maximo=max(values), rango=max(values)-min(values),
                 desv=st.stdev(values) if len(values) > 1 else None,
                 dentro=100*sum(6.5 <= p <= 8.5 for p in values)/len(values),
                 pearson=correlacion(temperatura, values), spearman=spearman(temperatura, values))
            for values in sets]


def magnitud(pares):
    diferencias = [p.diferencia for p in pares]
    abs_diff = list(map(abs, diferencias))
    return dict(media=st.mean(diferencias), absoluta_media=st.mean(abs_diff), maximo=max(abs_diff),
                p95=st.quantiles(abs_diff, n=20, method='inclusive')[-1] if len(abs_diff)>1 else abs_diff[0])


def tendencia(t, values):
    if len(t) < 2 or min(t) == max(t):
        return None
    return st.linear_regression(t, values).slope


def ciclos(pares, inicio, observacion):
    left = inicio
    while left < observacion:
        right = min(left + DIA, observacion)
        validos = [p for p in pares if left <= p.medicion.fecha < right]
        times = [(p.medicion.fecha-left).total_seconds()/HORAS for p in validos]
        ph = [p.medicion.ph for p in validos]
        atc = [p.compensado for p in validos]
        temp = [p.medicion.temperatura for p in validos]
        yield dict(ciclo=(left-inicio)//DIA+1, inicio_pet=left.isoformat(), fin_exclusivo_pet=right.isoformat(),
                   duracion_h=(right-left).total_seconds()/HORAS, n=len(validos),
                   original_media=st.mean(ph) if ph else None, atc_media=st.mean(atc) if atc else None,
                   original_rango=max(ph)-min(ph) if ph else None, atc_rango=max(atc)-min(atc) if atc else None,
                   original_inicio=ph[0] if ph else None, original_fin=ph[-1] if ph else None,
                   atc_inicio=atc[0] if atc else None, atc_fin=atc[-1] if atc else None,
                   original_tendencia_ph_h=tendencia(times, ph), atc_tendencia_ph_h=tendencia(times, atc),
                   temp_min=min(temp, default=None), temp_max=max(temp, default=None))
        left = right


def cambios(pares, umbral):
    pasos = []
    for a, b in pairwise(pares):
        if a.segmento != b.segmento:
            continue
        x, y = a.medicion, b.medicion
        pasos.append(dict(entre_segundos=(y.fecha-x.fecha).total_seconds(), inicio_pet=x.fecha.isoformat(),
                          fin_pet=y.fecha.isoformat(), entry_id_inicio=x.entrada, entry_id_fin=y.entrada,
                          delta_temperatura=y.temperatura-x.temperatura, delta_original=y.ph-x.ph,
                          delta_atc=b.compensado-a.compensado))
    temp = [r['delta_temperatura'] for r in pasos]
    original = [r['delta_original'] for r in pasos]
    atc = [r['delta_atc'] for r in pasos]
    return dict(n=len(pasos), pearson=(correlacion(temp, original), correlacion(temp, atc)),
                spearman=(spearman(temp, original), spearman(temp, atc)),
                umbral=umbral, eventos=[row for row in pasos if row['delta_original'] <= -umbral],
                peor=min(pasos, key=lambda row: row['delta_original'], default=None))


def exportar(path, columns, rows):
    with path.open('x', encoding='utf-8-sig', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(columns)
        writer.writerows(rows)


def exportar_ensayo(out, result, calibration):
    code = result['config']['trial']
    exportar(out/f'{code}_ATC.csv',
             ('ensayo','channel_id','entry_id','fecha_peru','ph_original','origen_ph','temperatura_c',
              'origen_temperatura','ph_atc_teorico','delta_ph','t_cal_c','ph_iso','estado','intervencion','segmento'),
             ((s.ensayo,s.canal,s.entrada,s.fecha.isoformat(),s.ph,s.origen_ph,s.temperatura,s.origen_temperatura,
               p.compensado if p else None,p.diferencia if p else None,calibration.temperatura,
               calibration.isopotencial,estado,motivo,p.segmento if p else None) for s,p,estado,motivo in result['audit']))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input_csv', type=Path)
    parser.add_argument('--output', required=True, type=Path, help='Nueva carpeta para tablas, figuras e informe.')
    parser.add_argument('--t-cal', type=float, default=25.)
    parser.add_argument('--ph-iso', type=float, default=7.)
    parser.add_argument('--cotejo-e02', type=Path, help='CSV histórico adicional para cotejar E02 por canal e ID.')
    parser.add_argument('--umbral-descenso', type=float, default=.1,
                        help='Magnitud exploratoria de un descenso entre dos pares sucesivos, en pH.')
    args = parser.parse_args()
    try:
        cal = Calibracion(args.t_cal, args.ph_iso)
        if not math.isfinite(args.umbral_descenso) or args.umbral_descenso <= 0:
            raise ValueError('Usa un umbral de descenso positivo y finito.')
        samples = leer_csv(args.input_csv)
        cotejo = None
        if args.cotejo_e02:
            local = [row for row in leer_csv(args.cotejo_e02) if row[0].ensayo=='E02']
            index = {(sample.canal, sample.entrada):(sample, res) for sample,res in samples}
            coincide = sum(index.get((sample.canal, sample.entrada))==(sample,res) for sample,res in local)
            cotejo = args.cotejo_e02.name, len(local), coincide
        e02 = json.loads((ROOT/'e02_tesis.json').read_text(encoding='utf-8'))
        e04 = next(cfg for cfg in json.loads((ROOT/'ensayos_iniciales.json').read_text(encoding='utf-8'))
                   if cfg['trial']=='E04')
        results = {cfg['trial']:preparar(samples,cfg,cal,args.umbral_descenso) for cfg in (e02,e04)}
        for result in results.values():
            result['ciclos'] = list(result['ciclos'])
        from atc_salidas import crear_salidas
        if args.output.exists():
            raise FileExistsError('Selecciona una carpeta de salida nueva.')
        args.output.parent.mkdir(parents=True, exist_ok=True)
        checksum = hashlib.sha256(args.input_csv.read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory(dir=args.output.parent) as directory:
            staging = Path(directory)/'atc'
            staging.mkdir()
            crear_salidas(staging, results, cal, args.input_csv.name, checksum, cotejo)
            staging.rename(args.output)
    except (OSError, ValueError) as error:
        parser.exit(1, f'ATC: {error}\n')


if __name__ == '__main__':
    main()
