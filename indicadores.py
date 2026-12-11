"""Indicadores temporales sobre las series válidas del analizador."""
from bisect import bisect_left
from collections import defaultdict
from datetime import timedelta
import math
import statistics


HORA = timedelta(hours=1)
DIA = timedelta(days=1)


def cobertura(tiempos, inicio, fin, consulta_inicio, consulta_fin, nominal):
    """Los tiempos están ordenados y son únicos."""
    duracion = (fin - inicio).total_seconds()
    inicio_consultado = max(inicio, consulta_inicio)
    fin_consultado = min(fin, consulta_fin)
    duracion_consultada = max(0, (fin_consultado - inicio_consultado).total_seconds())
    fuera_de_consulta = duracion - duracion_consultada
    esperados_consulta = math.ceil(duracion_consultada / nominal)
    # La fase de una cadencia regular puede variar el conteo entre piso y techo.
    minimo_consulta = math.floor(duracion_consultada / nominal)
    if tiempos:
        primero, ultimo = tiempos[0], tiempos[-1]
        inicial = (primero - inicio_consultado).total_seconds()
        final = (fin_consultado - ultimo).total_seconds()
        tramo = (ultimo - primero).total_seconds()
        saltos = [(b - a).total_seconds() for a, b in zip(tiempos, tiempos[1:])]
    else:
        primero = ultimo = inicial = final = tramo = None
        saltos = []
    max_salto = max(saltos, default=None)
    huecos = sum(s > 1.5 * nominal for s in saltos)
    cubierto = sum(min(s, nominal) for s in saltos)
    motivos = []
    if fuera_de_consulta:
        motivos.append('fuera_de_consulta')
    if not tiempos:
        motivos.append('sin_datos')
    else:
        cubierto += min(final, nominal)
        if inicial >= nominal or final > nominal:
            motivos.append('extremos_sin_cobertura')
        if huecos:
            motivos.append('huecos_internos')
        if len(tiempos) < minimo_consulta:
            motivos.append('conteo_insuficiente')
    return {
        'estado_periodo': 'incompleto' if motivos else 'completo',
        'motivos_periodo_incompleto': motivos,
        'primer_instante': primero.isoformat() if primero else None,
        'ultimo_instante': ultimo.isoformat() if ultimo else None,
        'tramo_observado_s': tramo,
        'duracion_periodo_s': duracion,
        'duracion_en_consulta_s': duracion_consultada,
        'duracion_fuera_consulta_s': fuera_de_consulta,
        'instantes_distintos': len(tiempos),
        'instantes_esperados_aprox': math.ceil(duracion / nominal),
        'instantes_esperados_en_consulta_aprox': esperados_consulta,
        'instantes_minimos_en_consulta': minimo_consulta,
        'faltantes_estimados': max(0, minimo_consulta - len(tiempos)),
        'cobertura_temporal_pct': 100 * cubierto / duracion,
        'distancia_inicio_s': inicial,
        'distancia_fin_s': final,
        'huecos_mayores_umbral': huecos,
        'intervalo_max_s': max_salto,
    }, saltos


def frecuencia(tiempos, inicio, fin, consulta_inicio, consulta_fin, nominal):
    unicos = list(dict.fromkeys(tiempos))
    calidad, saltos = cobertura(unicos, inicio, fin, consulta_inicio, consulta_fin, nominal)
    return {
        'filas_registradas': len(tiempos),
        'filas_con_timestamp_coincidente': len(tiempos) - len(unicos),
        'intervalo_mediano_s': statistics.median(saltos) if saltos else None,
        'frecuencia_efectiva_Hz': len(saltos) / calidad['tramo_observado_s'] if saltos else None,
        'cobertura': calidad,
    }


def tasa_extremos(tiempos,valores,inicio,fin,nominal):
    ventana=timedelta(minutes=5)
    if fin-inicio < 2*ventana:
        return None
    a,b=bisect_left(tiempos,inicio+ventana),bisect_left(tiempos,fin-ventana)
    segmentos=((tiempos[:a],valores[:a],inicio,inicio+ventana),
               (tiempos[b:],valores[b:],fin-ventana,fin))
    promedios=[]
    for stamps,datos,izq,der in segmentos:
        calidad,_=cobertura(list(dict.fromkeys(stamps)),izq,der,izq,der,nominal)
        if calidad['instantes_distintos']<2 or calidad['cobertura_temporal_pct']<50:
            return None
        promedios.append((statistics.mean((t-inicio).total_seconds() for t in stamps),statistics.mean(datos)))
    (t1,x1),(t2,x2)=promedios
    return (x2-x1)*3600/(t2-t1) if t2>t1 else None


def serie_temporal(nombre, tiempos, valores, inicio, fin, consulta_inicio, consulta_fin,
                   nominal, resumen, tipo):
    unicos = list(dict.fromkeys(tiempos))
    calidad, _ = cobertura(unicos, inicio, fin, consulta_inicio, consulta_fin, nominal)
    n = len(valores)
    resultado = {'n_validos': n, 'cobertura': calidad}
    if tipo != 'consulta':
        dispersion = None
        if n > 1:
            dispersion = resumen['desv_est'] if resumen else statistics.stdev(valores)
        resultado['desviacion_estandar_serie'] = dispersion
    calcular_vd = tipo in ('horario', 'diario', 'movil_24h','seleccionado','consulta')
    if calcular_vd and nombre == 'Temperatura':
        delta = None
        if n > 1:
            delta = resumen['rango'] if resumen else max(valores) - min(valores)
        resultado['IVD5'] = {
            'valor_C': delta,
            'estado': calidad['estado_periodo'] if delta is not None else 'muestras_insuficientes',
        }
    rates={'ORP':('IVD6','valor_mV_h'),'pH':('IVD7','valor_pH_h'),'Turbidez':('IVD8','valor_NTU_h')}
    if calcular_vd and nombre in rates:
        tasa = None
        if len(unicos) < 2:
            estado = 'muestras_insuficientes'
        elif n != len(unicos):
            estado = 'marcas_coincidentes'
        else:
            tasa = tasa_extremos(tiempos,valores,inicio,fin,nominal)
            estado = (calidad['estado_periodo'] if tasa is not None else
                      'discontinuidad_interna' if calidad['huecos_mayores_umbral'] else
                      'extremos_sin_cobertura')
        indicador,campo=rates[nombre]
        resultado[indicador] = {campo:tasa,'estado':estado}
    return resultado


def piso_hora(t):
    return t.replace(minute=0, second=0, microsecond=0)


def periodos(tiempos, inicio, fin, ventanas):
    yield 'consulta', inicio, fin, None
    for tipo, duracion, primero in (
        ('horario', HORA, piso_hora(tiempos[0])),
        ('diario', DIA, piso_hora(tiempos[0]).replace(hour=0)),
    ):
        comienzo = primero
        while comienzo <= tiempos[-1]:
            yield tipo, comienzo, comienzo + duracion, None
            comienzo += duracion
    corte = piso_hora(tiempos[0]) + HORA
    ultimo_corte = min(fin, piso_hora(tiempos[-1]) + HORA)
    while corte < ultimo_corte:
        yield 'movil_24h', corte - DIA, corte, None
        corte += HORA
    yield 'movil_24h', ultimo_corte - DIA, ultimo_corte, None
    if ultimo_corte < fin:
        yield 'movil_24h', fin - DIA, fin, None
    for nombre, desde, hasta in ventanas:
        yield 'seleccionado', desde, hasta, nombre


def calcular(grupos, grupos_registro, campos, inicio, fin, nominal, horario, diario, ventanas=()):
    """Los grupos y resúmenes provienen de la deduplicación del analizador."""
    res_por_periodo = {}
    for tipo, filas in (('horario', horario), ('diario', diario)):
        for fila in filas:
            clave = (tipo, fila['periodo_inicio_peru'], fila['ensayo'], fila['reservorio'],
                     fila['variable'], fila['origen'])
            res_por_periodo[clave] = fila

    series = defaultdict(dict)
    for (ensayo, reservorio, nombre, _, origen), puntos in grupos.items():
        tiempos, valores = map(list, zip(*puntos))
        series[ensayo, reservorio, nombre][origen] = tiempos, valores

    resultados = []
    for (ensayo, reservorio), tiempos in sorted(grupos_registro.items()):
        for tipo, desde, hasta, condicion in periodos(tiempos, inicio, fin, ventanas):
            primero, ultimo = bisect_left(tiempos, desde), bisect_left(tiempos, hasta)
            periodo = {
                'tipo': tipo,
                'inicio': desde.isoformat(),
                'fin_exclusivo': hasta.isoformat(),
                'IVI8': frecuencia(tiempos[primero:ultimo], desde, hasta, inicio, fin, nominal),
                'parametros': {},
            }
            if condicion is not None:
                periodo['condicion_declarada'] = condicion
            for _, nombre, unidad, _ in campos:
                por_origen = {}
                parametro = {'unidad': unidad, 'origenes': por_origen}
                for origen, (fechas, valores) in sorted(series[ensayo, reservorio, nombre].items()):
                    a, b = bisect_left(fechas, desde), bisect_left(fechas, hasta)
                    resumen = res_por_periodo.get((tipo, periodo['inicio'], ensayo, reservorio,
                                                  nombre, origen))
                    por_origen[origen] = serie_temporal(
                        nombre, fechas[a:b], valores[a:b], desde, hasta, inicio, fin, nominal,
                        resumen, tipo,
                    )
                parametro['filas_sin_lectura_valida'] = (
                    ultimo - primero - sum(serie['n_validos'] for serie in por_origen.values())
                )
                if not por_origen:
                    parametro['cobertura_sin_datos'], _ = cobertura([], desde, hasta, inicio, fin, nominal)
                periodo['parametros'][nombre] = parametro
            resultados.append({'ensayo': ensayo, 'reservorio': reservorio, **periodo})
    return {
        'version': 4,
        'zona_horaria': 'Perú (UTC−05:00)',
        'nominales_s': {'adquisicion': 2, 'refresco_OLED': 0.5, 'registro': nominal,
                        'actualizacion_web_programada': 900},
        'umbral_hueco_s': 1.5 * nominal,
        'IVI2_interpretacion': 'La desviación agrupada de VI combina varianzas internas de tramos controlados; la dispersión del agua se informa en VD.',
        'procedencia': {'REAL': 'Medición física declarada', 'SIM': 'Simulación histórica del prototipo',
                        'SIM_MANUAL':'Potenciómetros para diagnóstico','SIM_AUTO':'Modelo sintético reproducible',
                        'SIM_TERMO':'Escenario térmico sintético anterior',
                        'SIM_TERMO_ESP32':'Escenario térmico acumulado ejecutado en ESP32',
                        'SIM_MODELO_PYTHON':'Escenario sintético determinista de la tesis en Python',
                        'NO_IDENTIFICADO': 'Procedencia ausente o desconocida'},
        'pendientes': {
            'IVI1': 'Verificación independiente del DS18B20',
            'banco_2026_12_09': 'Cotejo documental de IVI1 a IVI7 con las secuencias originales de banco',
        },
        'periodos': resultados,
    }
