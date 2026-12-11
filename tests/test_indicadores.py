"""Pruebas de indicadores y de la ruta de importación del dashboard."""
import csv
from datetime import timedelta
import json
from pathlib import Path
import statistics
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from analizar import FIELDS, analyze, parse_time, read_archive, summarize
from indicadores import calcular, cobertura
from verificar import verify


INICIO = parse_time('2026-11-26 00:00:00')
PASO = timedelta(seconds=30)
GRUPO = ('E', 'R')
PH = (*GRUPO, 'pH', 'pH', 'REAL')
ORP = (*GRUPO, 'ORP', 'mV', 'SIM')
TEMP = (*GRUPO, 'Temperatura', '°C', 'REAL')


def periodos(tiempos, grupos, start, end, ventanas=(), horario=()):
    return calcular(grupos, {GRUPO: tiempos}, FIELDS, start, end, 30, horario, [], ventanas)['periodos']


def serie(periodo, clave):
    return periodo['parametros'][clave[2]]['origenes'][clave[4]]


class IndicadoresTest(unittest.TestCase):
    def test_cadencia_de_40_s_en_periodo_de_una_hora(self):
        fin = INICIO + timedelta(hours=1)
        tiempos = [INICIO + timedelta(seconds=s) for s in range(20, 3600, 40)]
        calidad, _ = cobertura(tiempos, INICIO, fin, INICIO, fin, 30)
        self.assertEqual(calidad['instantes_distintos'], 90)
        self.assertEqual(calidad['instantes_esperados_en_consulta_aprox'], 120)
        self.assertEqual(calidad['instantes_minimos_en_consulta'], 120)
        self.assertEqual(calidad['faltantes_estimados'], 30)
        self.assertAlmostEqual(calidad['cobertura_temporal_pct'], 74.72, places=2)
        self.assertEqual(calidad['estado_periodo'], 'incompleto')
        self.assertEqual(calidad['motivos_periodo_incompleto'], ['conteo_insuficiente'])

    def test_tolerancia_por_fase_en_ventana_no_multiplo_de_cadencia(self):
        fin = INICIO + timedelta(seconds=95)
        tiempos = [INICIO + timedelta(seconds=s) for s in (29, 59, 89)]
        calidad, _ = cobertura(tiempos, INICIO, fin, INICIO, fin, 30)
        self.assertEqual(calidad['instantes_esperados_en_consulta_aprox'], 4)
        self.assertEqual(calidad['instantes_minimos_en_consulta'], 3)
        self.assertEqual(calidad['faltantes_estimados'], 0)
        self.assertEqual(calidad['estado_periodo'], 'completo')

    def test_cobertura_separa_huecos_de_tiempo_fuera_de_consulta(self):
        fin = INICIO + timedelta(hours=1)
        desde = INICIO + timedelta(seconds=600)
        hasta = INICIO + timedelta(seconds=1200)
        tiempos = [desde + timedelta(seconds=s) for s in range(0, 600, 30)]
        calidad, _ = cobertura(tiempos, INICIO, fin, desde, hasta, 30)
        self.assertEqual(calidad['duracion_en_consulta_s'], 600)
        self.assertEqual(calidad['duracion_fuera_consulta_s'], 3000)
        self.assertEqual(calidad['instantes_esperados_aprox'], 120)
        self.assertEqual(calidad['instantes_esperados_en_consulta_aprox'], 20)
        self.assertEqual(calidad['faltantes_estimados'], 0)
        self.assertEqual(calidad['estado_periodo'], 'incompleto')
        self.assertEqual(calidad['motivos_periodo_incompleto'], ['fuera_de_consulta'])
        calidad, _ = cobertura(tiempos[:5] + tiempos[6:], INICIO, fin, desde, hasta, 30)
        self.assertEqual(calidad['faltantes_estimados'], 1)
        self.assertIn('huecos_internos', calidad['motivos_periodo_incompleto'])

    def test_cobertura_no_atribuye_registros_al_tiempo_no_consultado(self):
        fin = INICIO + timedelta(hours=1)
        corte = INICIO + timedelta(seconds=45)
        calidad, _ = cobertura([INICIO, INICIO + PASO], INICIO, fin, INICIO, corte, 30)
        self.assertAlmostEqual(calidad['cobertura_temporal_pct'], 100 * 45 / 3600)
        calidad, _ = cobertura([], corte, fin, INICIO, corte, 30)
        self.assertEqual(calidad['duracion_en_consulta_s'], 0)
        self.assertEqual(calidad['faltantes_estimados'], 0)
        self.assertEqual(calidad['motivos_periodo_incompleto'], ['fuera_de_consulta', 'sin_datos'])

    def test_dia_completo_y_ventanas_moviles(self):
        tiempos = [INICIO + i * PASO for i in range(3000)]
        fin = INICIO + len(tiempos) * PASO
        grupos = {
            ORP: list(zip(tiempos, (-i / 2 for i in range(len(tiempos))))),
            TEMP: list(zip(tiempos, (25 + i % 4 for i in range(len(tiempos))))),
        }
        data = periodos(tiempos, grupos, INICIO, fin)
        diario = [p for p in data if p['tipo'] == 'diario']
        primera_hora = next(p for p in data if p['tipo'] == 'horario')
        movil = [p for p in data if p['tipo'] == 'movil_24h']
        for p, n in [(primera_hora, 120), (diario[0], 2880), (movil[-1], 2880)]:
            self.assertEqual(serie(p, TEMP)['IVD5'], {'valor_C': 3, 'estado': 'completo'})
            self.assertEqual(serie(p, ORP)['IVD6'], {'valor_mV_h': -60, 'estado': 'completo'})
            self.assertEqual(serie(p, TEMP)['n_validos'], n)
            self.assertAlmostEqual(p['IVI8']['frecuencia_efectiva_Hz'], 1 / 30)
        self.assertEqual(diario[0]['fin_exclusivo'], '2026-11-27T00:00:00-05:00')
        self.assertEqual(diario[1]['IVI8']['filas_registradas'], 120)
        self.assertEqual(serie(diario[1], TEMP)['IVD5']['estado'], 'incompleto')
        self.assertNotEqual(diario[0]['inicio'], movil[-1]['inicio'])
        self.assertEqual(movil[-1]['inicio'], '2026-11-26T01:00:00-05:00')
        self.assertIn('fuera_de_consulta', movil[0]['IVI8']['cobertura']['motivos_periodo_incompleto'])

    def test_huecos_temporales_y_lecturas_invalidas(self):
        tiempos = [INICIO + timedelta(seconds=s) for s in (0, 30, 60, 125)]
        grupos = {ORP: [(tiempos[0], 100), (tiempos[-1], 140)],
                  TEMP: [(t, 25) for t in tiempos]}
        datos = periodos(tiempos, grupos, INICIO, INICIO + timedelta(seconds=150))
        hora = next(p for p in datos if p['tipo'] == 'horario')
        orp = serie(hora, ORP)
        self.assertEqual(orp['IVD6'], {'valor_mV_h': None, 'estado': 'discontinuidad_interna'})
        self.assertEqual(orp['cobertura']['huecos_mayores_umbral'], 1)
        self.assertEqual(orp['cobertura']['intervalo_max_s'], 125)
        self.assertEqual(hora['parametros']['ORP']['filas_sin_lectura_valida'], 2)
        registro = datos[0]['IVI8']
        self.assertAlmostEqual(registro['frecuencia_efectiva_Hz'], 3 / 125)
        self.assertEqual(registro['intervalo_mediano_s'], 30)
        self.assertEqual(registro['cobertura']['faltantes_estimados'], 1)
        self.assertAlmostEqual(registro['cobertura']['cobertura_temporal_pct'], 100 * 115 / 150)
        self.assertEqual(hora['parametros']['pH']['cobertura_sin_datos']['cobertura_temporal_pct'], 0)

    def test_tasa_incompleta_sin_ventana_final(self):
        tiempos = [INICIO + timedelta(seconds=s) for s in (0, 32, 67)]
        datos = periodos(tiempos, {ORP: list(zip(tiempos, [10, -3, 20]))},
                         INICIO, INICIO + timedelta(seconds=70))
        hora = next(p for p in datos if p['tipo'] == 'horario')
        result = serie(hora, ORP)['IVD6']
        self.assertIsNone(result['valor_mV_h'])
        self.assertEqual(result['estado'], 'extremos_sin_cobertura')

    def test_marcas_coincidentes_y_unico_instante(self):
        tiempos = [INICIO, INICIO, INICIO + PASO]
        grupos = {ORP: list(zip(tiempos, [10, 20, 3]))}
        data = periodos(tiempos, grupos, INICIO, INICIO + 2 * PASO,
                        [('Un instante', INICIO, INICIO + PASO)])
        self.assertEqual(serie(data[1], ORP)['IVD6']['estado'], 'marcas_coincidentes')
        self.assertEqual(data[0]['IVI8']['filas_con_timestamp_coincidente'], 1)
        self.assertEqual(data[0]['IVI8']['frecuencia_efectiva_Hz'], 1 / 30)
        self.assertIsNone(data[-1]['IVI8']['frecuencia_efectiva_Hz'])

    def test_dispersion_en_ventanas_y_procedencias_separadas(self):
        tiempos = [INICIO + i * PASO for i in range(5)]
        real = [(tiempos[0], 2), (tiempos[1], 4), (tiempos[3], 20)]
        sim = (*GRUPO, 'pH', 'pH', 'SIM')
        grupos = {PH: real, sim: [(tiempos[2], 99)]}
        resumen = {**summarize(real), 'periodo_inicio_peru': INICIO.isoformat(),
                   'ensayo': 'E', 'reservorio': 'R', 'variable': 'pH', 'origen': 'REAL'}
        condiciones = [('Banco estable declarado', INICIO, INICIO + 3 * PASO),
                       ('Sin muestras', INICIO + 6 * PASO, INICIO + 8 * PASO)]
        data = periodos(tiempos, grupos, INICIO, INICIO + 8 * PASO, condiciones, [resumen])
        self.assertEqual(serie(data[1], PH)['desviacion_estandar_serie'], resumen['desv_est'])
        self.assertEqual(data[-2]['condicion_declarada'], condiciones[0][0])
        self.assertAlmostEqual(serie(data[-2], PH)['desviacion_estandar_serie'], 2 ** 0.5)
        self.assertIsNone(serie(data[-2], sim)['desviacion_estandar_serie'])
        self.assertEqual(serie(data[-2], PH)['n_validos'], 2)
        self.assertIsNone(serie(data[-1], PH)['desviacion_estandar_serie'])
        self.assertEqual(data[-1]['IVI8']['cobertura']['estado_periodo'], 'incompleto')

    def test_hora_vacia_entre_registros(self):
        fin = INICIO + timedelta(hours=3)
        data = periodos([INICIO, fin - PASO], {}, INICIO, fin)
        horas = [p for p in data if p['tipo'] == 'horario']
        self.assertEqual(len(horas), 3)
        self.assertEqual(horas[1]['IVI8']['cobertura']['motivos_periodo_incompleto'], ['sin_datos'])

    def test_entrada_csv_y_salida_del_analizador(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            path = folder / 'feeds.csv'
            with path.open('w', encoding='utf-8', newline='') as stream:
                writer = csv.writer(stream)
                writer.writerows([
                    ('created_at', 'entry_id', 'field1', 'field2', 'field3', 'field4', 'status'),
                    ('2026-11-27 05:00:00 UTC', 3, 7, 100, 'NaN', 20, 'TEMP=ESP'),
                    ('2026-11-27 04:59:30', 2, 6, 90, 1, 22, ''),
                    ('2026-11-27T04:59:00Z', 1, 5, 80, 1, 20, ''),
                    ('2026-11-27T04:59:00Z', 1, 5, 80, 1, 20, ''),
                    ('invalid', 4, 1, 1, 1, 1, ''),
                ])
            feeds = read_archive(path, prototype_origins=True)
            self.assertEqual(len(feeds), 4)
            self.assertIn('TEMP=ESP', feeds[0]['status'])
            self.assertNotIn('PH=REAL', read_archive(path)[0]['status'])
            inicio = parse_time('2026-11-26 23:59:00')
            fin = inicio + 3 * PASO
            analyze(feeds, inicio, fin, 30, folder, 'test', public=True, archived=True,
                    stability_windows=[('Etiqueta privada', inicio, fin)], assumed_origins=True)
            data = verify(folder)
            self.assertEqual([r['entry_id'] for r in data['mediciones']], [1, 2, 3])
            self.assertEqual(data['mediciones'][2]['Temperatura_origen'], 'INVALIDO')
            summary = {r['variable']: r for r in data['global']}
            self.assertEqual(summary['pH']['desv_est'], statistics.stdev([5, 6, 7]))
            self.assertEqual(summary['Temperatura']['desv_est'], statistics.stdev([20, 22]))
            section = json.loads((folder / 'resumen_dashboard.json').read_text(encoding='utf-8'))
            section = section['indicadores_investigacion']
            self.assertEqual(section['version'], 4)
            self.assertEqual(section['regla_csv_sin_etiqueta'], 'procedencia_del_prototipo')
            self.assertEqual(section['periodos'][0]['parametros']['Temperatura']['filas_sin_lectura_valida'], 1)
            self.assertEqual(section['periodos'][-1]['condicion_declarada'], 'C01')
            dias = [p['inicio'] for p in section['periodos'] if p['tipo'] == 'diario']
            self.assertEqual(dias, ['2026-11-26T00:00:00-05:00', '2026-11-27T00:00:00-05:00'])


if __name__ == '__main__':
    unittest.main()
