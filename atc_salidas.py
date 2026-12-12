"""Tablas, informe reproducible y figuras académicas del análisis ATC."""
from dataclasses import replace
from itertools import groupby

import matplotlib
matplotlib.use('Agg')
from matplotlib import pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.ticker import MaxNLocator

from atc import Calibracion, FUENTE_PUBLICA, HORAS, SENSIBILIDAD, estadisticos, exportar, exportar_ensayo, magnitud

ORIGINAL = '#143D60'
COMPENSADO = '#B44D17'
TEMPERATURA = '#316B66'
METRICAS = (
    ('n','Pares válidos'),('media','Media de pH'),('mediana','Mediana de pH'),
    ('minimo','Mínimo de pH'),('maximo','Máximo de pH'),('rango','Rango máximo–mínimo de pH'),
    ('desv','Desviación estándar muestral de pH'),('dentro','Lecturas entre 6,5 y 8,5 (%)'),
    ('pearson','Pearson pH–temperatura'),('spearman','Spearman pH–temperatura'),
)
DIFERENCIAS = (
    ('media','Diferencia media con signo'),('absoluta_media','Diferencia absoluta media'),
    ('maximo','Diferencia absoluta máxima'),('p95','Percentil 95 de la diferencia absoluta'),
)
CICLOS = ('ciclo','inicio_pet','fin_exclusivo_pet','duracion_h','n','original_media','atc_media',
          'original_rango','atc_rango','original_inicio','original_fin','atc_inicio','atc_fin',
          'original_tendencia_ph_h','atc_tendencia_ph_h','temp_min','temp_max')
EVENTOS = ('entre_segundos','inicio_pet','fin_pet','entry_id_inicio','entry_id_fin',
           'delta_temperatura','delta_original','delta_atc')


def fmt(value, digits=5):
    if value is None:
        return '—'
    if isinstance(value, str):
        return value
    if isinstance(value, int):
        return f'{value:,}'.replace(',', ' ')
    return f'{value:.{digits}f}'.replace('-', '−').replace('.', ',')


def hora(value):
    return value.strftime('%d/%m/%Y %H:%M:%S')


def tabla(headers, body):
    rows = ['| '+' | '.join(str(cell).replace('|', r'\|') for cell in row)+' |'
            for row in (headers,['---']*len(headers),*body)]
    return '\n'.join(rows)


def sensibilidad(results, cal):
    for code,result in results.items():
        for tcal in SENSIBILIDAD:
            calibracion = Calibracion(tcal, cal.isopotencial)
            pares = [replace(p,compensado=calibracion.aplicar(p.medicion.ph,p.medicion.temperatura))
                     for p in result['pares']]
            _, atc = estadisticos(pares)
            yield (code,tcal,cal.isopotencial,atc['n'],atc['media'],atc['rango'],atc['desv'],
                   atc['pearson'],atc['spearman'],*magnitud(pares).values())


def guardar(fig, folder, filename):
    for extension in ('png','svg'):
        fig.savefig(folder/f'{filename}.{extension}', dpi=320, facecolor='white', bbox_inches='tight', pad_inches=.15)
    plt.close(fig)


def eje_tiempo(ax, result):
    start = result['inicio']
    end = (result['observacion']-start).total_seconds()/HORAS
    ax.set_xlim(0,end)
    for desde,hasta,_ in result['intervenciones']:
        ax.axvspan((desde-start).total_seconds()/HORAS, (hasta-start).total_seconds()/HORAS,
                   facecolor='#E3E6EA', linewidth=0, zorder=0)
    for hour in range(24,int(end),24):
        ax.axvline(hour,color='#B8BFC5',linestyle=':',linewidth=.8,zorder=0)
    ax.xaxis.set_major_locator(MaxNLocator(8))
    ax.set_xlabel('Horas desde el inicio del ensayo')


def series(ax, result, func, color, estilo='-', width=1.):
    xs, ys = [], []
    for _, grupo in groupby(result['pares'], key=lambda p:p.segmento):
        for p in grupo:
            xs.append((p.medicion.fecha-result['inicio']).total_seconds()/HORAS)
            ys.append(func(p))
        xs.append(float('nan'))
        ys.append(float('nan'))
    ax.plot(xs,ys,color=color,linestyle=estilo,linewidth=width)


def leyenda(ax, ubicacion='best'):
    ax.legend(handles=[Line2D([],[],color=ORIGINAL,label='pH original registrado'),
                       Line2D([],[],color=COMPENSADO,linestyle='--',label='pH derivado por ATC')],
              loc=ubicacion,frameon=True,facecolor='white',edgecolor='#D9E0E6',framealpha=.95)


def figuras(folder, results, cal):
    folder.mkdir()
    original = lambda p:p.medicion.ph
    compensado = lambda p:p.compensado
    estilo = {'font.family':'DejaVu Sans','font.size':10,'axes.spines.top':False,'axes.spines.right':False,
              'axes.edgecolor':'#475562','axes.labelcolor':'#202A36','text.color':'#202A36',
              'axes.titleweight':'bold','axes.titlelocation':'left','axes.grid':True,'axes.grid.axis':'y',
              'axes.axisbelow':True,'grid.color':'#E4E9EE','grid.linewidth':.65,'svg.fonttype':'none'}
    with plt.rc_context(estilo):
        for index,(code,result) in enumerate(results.items(),1):
            fig,ax=plt.subplots(figsize=(8.2,3.35),layout='constrained')
            series(ax,result,original,ORIGINAL,width=1.05)
            series(ax,result,compensado,COMPENSADO,'--',.85)
            eje_tiempo(ax,result)
            ax.set_title(f'{code} | pH registrado y compensación teórica')
            ax.set_ylabel('pH')
            leyenda(ax,'lower right' if code=='E02' else 'upper left')
            guardar(fig,folder,f'{index:02d}_{code.lower()}_superposicion')

        fig, axes=plt.subplots(2,1,figsize=(8.2,5.8),sharey=True,layout='constrained')
        maximo=max(r['diferencias']['maximo'] for r in results.values())
        limite=max(maximo*1.08, .001)
        for ax,(code,result) in zip(axes,results.items()):
            series(ax,result,lambda p:p.diferencia,COMPENSADO)
            eje_tiempo(ax,result)
            ax.axhline(0,color='#596775',linewidth=.65)
            ax.set(ylim=(-limite,limite),ylabel='ΔpH (ATC − original)')
            ax.set_title(code)
        fig.suptitle(f'Magnitud de la compensación térmica (Tcal = {cal.temperatura:g} °C, pHiso = {cal.isopotencial:g})')
        guardar(fig,folder,'03_diferencia_atc')

        fig, axes=plt.subplots(2,2,figsize=(10,5.6),sharex='col',layout='constrained')
        temperatures=[p.medicion.temperatura for r in results.values() for p in r['pares']]
        for column,(code,result) in enumerate(results.items()):
            ph,temp=axes[:,column]
            series(ph,result,original,ORIGINAL)
            series(temp,result,lambda p:p.medicion.temperatura,TEMPERATURA)
            for ax in (ph,temp):
                eje_tiempo(ax,result)
            ph.set(xlabel='',ylabel='pH original')
            ph.set_title(code)
            temp.set(ylabel='Temperatura (°C)',ylim=(min(temperatures)-.75,max(temperatures)+.75))
        fig.suptitle('Evolución del pH y la temperatura del agua')
        guardar(fig,folder,'04_ph_y_temperatura')

        fig, axes=plt.subplots(1,2,figsize=(9.7,3.9),sharex=True,layout='constrained')
        for ax,(code,result) in zip(axes,results.items()):
            pares=result['pares']
            t=[p.medicion.temperatura for p in pares]
            ax.scatter(t,[p.medicion.ph for p in pares],s=5,alpha=.33,c=ORIGINAL,edgecolors='none',rasterized=True)
            ax.scatter(t,[p.compensado for p in pares],s=6,alpha=.37,c=COMPENSADO,marker='+',linewidths=.45,rasterized=True)
            ax.set(xlabel='Temperatura (°C)',ylabel='pH')
            ax.set_title(code)
        fig.legend(handles=[Line2D([],[],color=ORIGINAL,marker='o',linestyle='',markersize=4,label='pH original'),
                            Line2D([],[],color=COMPENSADO,marker='+',linestyle='',markersize=5,label='pH derivado por ATC')],
                   loc='outside lower center',ncols=2,frameon=False)
        fig.suptitle('Dispersión de pH frente a temperatura')
        guardar(fig,folder,'05_dispersion')


def informe(results, cal, source, sha, check, comparacion, magnitudes, escenarios, ciclos, asociaciones):
    e02,e04 = results.values()
    rdos = []
    for code,r in results.items():
        states = r['estados']
        n = len(r['pares'])
        rdos.append((code,len(r['audit']),states['intervencion'],len(r['audit'])-states['intervencion'],
                     len(r['audit'])-states['intervencion']-n,n))
    ultima = e04['audit'][-1][0]
    esperado = sum(b-a+1 for a,b in e02['config']['entry_ranges'])
    observado = len(e02['audit'])
    cotejo = (f'El respaldo parcial local `{check[0]}` aportó {fmt(check[1])} filas de E02. '
              f'Coincidieron {fmt(check[2])} por canal e ID, fecha, pH, temperatura y procedencias.'
              if check else 'El procesamiento usó el CSV indicado como insumo reproducible.')
    comparables = []
    extremos = []
    for code,result in results.items():
        original,atc = result['estadisticos']
        cambios=result['cambios']
        ranges = result['diferencias']
        comparables.append(
            f'**{code}.** El rango de pH pasó de {fmt(original["rango"],4)} a {fmt(atc["rango"],4)} y '
            f'la desviación estándar pasó de {fmt(original["desv"],5)} a {fmt(atc["desv"],5)}. '
            f'La diferencia absoluta media fue {fmt(ranges["absoluta_media"])} pH y la máxima '
            f'fue {fmt(ranges["maximo"])} pH. Pearson en niveles pasó de {fmt(original["pearson"],4)} '
            f'a {fmt(atc["pearson"],4)}.')
        if peor := cambios['peor']:
            extremos.append(
                f'| {code} | {fmt(len(cambios["eventos"]))} | {peor["fin_pet"][0:19].replace("T"," ")} | '
                f'{fmt(peor["entre_segundos"],0)} | {fmt(peor["delta_original"])} | '
                f'{fmt(peor["delta_atc"])} | {fmt(peor["delta_temperatura"],3)} |')
    temp = [p.medicion.temperatura for p in e02['pares']]
    cobertura = (ultima.fecha-e04['inicio']).total_seconds()/HORAS
    cal_text = f'{fmt(cal.temperatura,2)} °C y pHiso = {fmt(cal.isopotencial,2)}'
    base = f"""# Resultados de la compensación térmica teórica del pH

## Fuente y selección

Se congeló el archivo `{source}` con SHA‑256 `{sha}`. Para E04 se observaron {fmt(cobertura,2)} horas desde el inicio nominal del 9 de diciembre de 2026 a las 23:00 PET hasta la última marca disponible a las **{hora(ultima.fecha)} PET**, ID **{ultima.entrada}**. Esta fecha delimita el análisis presentado. [Exportación pública de GitHub Pages]({FUENTE_PUBLICA})

E02 sigue la ventana oficial del 3 de diciembre de 2026 a las 16:13 al 6 de diciembre a las 16:13 PET, con fin exclusivo. Se seleccionaron los rangos de IDs 12061–20533 y 20612–20621 registrados en `e02_tesis.json`. El corte documentado contiene {fmt(esperado)} mensajes y el archivo analizado aportó {fmt(observado)}. Las exclusiones preservan los dos intervalos documentados del 4 de diciembre, de 15:21 a 16:05 y de 19:56 a 22:11 PET. Los intervalos incluyen cambios de profundidad o verificaciones y la estabilización documentada. [Ejecución del corte histórico]({e02['config']['publication']})

{cotejo} La verificación del corte completo se hizo contra la copia procesada de Pages. No estaba disponible un volcado primario completo para contrastar las 72 horas fuera de esa publicación.

{tabla(('Ensayo','Mensajes del corte','Excluidos por intervención','Elegibles','Sin par físico válido','Pares analizados'), (tuple(map(fmt,row)) for row in rdos))}

Las dos intervenciones de E02 aportaron {' y '.join(fmt(v) for v in e02['tramos'].values())} exclusiones, respectivamente. {' '.join(f'La fila elegible {s.entrada} del {hora(s.fecha)} PET quedó fuera por temperatura inválida.' for s,p,estado,motivo in e02['audit'] if estado=='temperatura_invalida')} En E04 se conserva el inicio del registro. La evidencia disponible carece de una marca objetiva de fin de estabilización para definir un corte alternativo.

## Método

La calibración de adquisición fue `pH = −9,3185 × V_ADC + 21,8653`. A partir del pH registrado se estimó el efecto ideal de la temperatura sobre la pendiente.

**pH_ATC = pH_iso + (pH_original − pH_iso) × (T_cal + 273,15) / (T + 273,15)**

**ΔpH = pH_ATC − pH_original**

El escenario base supone **Tcal = {cal_text}**. El punto isopotencial y la temperatura efectiva de calibración requieren caracterización experimental. Cada par tiene marcas y procedencias comunes, pH físico finito de 0 a 14 y temperatura física finita de −55 a 125 °C, dominio del sensor. La comparación original/ATC usa exactamente esos mismos pares. Se calculó la desviación estándar muestral. Los límites de 6,5 y 8,5 son inclusivos. Se estimaron Pearson y Spearman con rangos medios para los empates. El percentil 95 usa interpolación lineal inclusiva. Las diferencias comparan dos series emparejadas sin un patrón instrumental independiente. [Principio de la compensación por pendiente de Nernst](https://www.horiba.com/ind/water-quality/support/technical-tips/bench-meters/automatic-temperature-compensation-in-ph-measurement/)

## Comparación de pH

{tabla(('Indicador','E02 original','E02 ATC','E04 original','E04 ATC'), ([label,*[fmt(v,3 if key=='dentro' else 5) for v in values]] for ((key,label),(_, *values)) in zip(METRICAS,comparacion)))}

## Magnitud de la compensación

{tabla(('Indicador (pH)','E02','E04'), ([label,fmt(v2),fmt(v4)] for label,v2,v4 in magnitudes))}

{chr(10).join(paragraph + chr(10) for paragraph in comparables)}

El intervalo térmico de los pares válidos de E02 fue {fmt(min(temp),3)} a {fmt(max(temp),3)} °C. En E02, la variación total y el mayor descenso persistieron tras aplicar la corrección ideal. E04 cubre un tramo parcial con menor rango de pH y menor dispersión que el corte de E02. Las ventanas equivalentes del primer ciclo pueden compararse en la tabla de 24 h.

## Sensibilidad a la temperatura supuesta de calibración

El pH isopotencial se mantuvo en {fmt(cal.isopotencial,2)} en los tres escenarios. El CSV de sensibilidad incluye además el rango, la desviación, Pearson y Spearman recalculados.

{tabla(('Ensayo','Tcal (°C)','Pares','Media de pH ATC','Δ media','Media de |Δ|','P95 de |Δ|','Máxima |Δ|'), ((code,fmt(tcal,0),fmt(n),fmt(media),fmt(delta),fmt(absmean),fmt(p95),fmt(maximo)) for code,tcal,_,n,media,_,_,_,_,delta,absmean,maximo,p95 in escenarios))}

El ajuste medio con signo cambia con el supuesto de Tcal. El rango ajustado de E02 permanece entre {fmt(min(row[5] for row in escenarios if row[0]=='E02'),4)} y {fmt(max(row[5] for row in escenarios if row[0]=='E02'),4)} pH en estos escenarios.

## Estabilidad temporal

Cada ciclo comienza a las 0, 24 o 48 horas transcurridas desde el inicio nominal del ensayo. Las pendientes se ajustan por mínimos cuadrados con el tiempo real y describen la tendencia lineal del ciclo en pH/h. Un descenso abrupto se marcó de forma exploratoria si el pH original bajó al menos {fmt(e02['cambios']['umbral'],2)} en una transición válida. Este umbral sirve para enumerar eventos y no excluye filas del análisis. Las primeras diferencias se calcularon entre registros sucesivos separados de 15 a 45 s, sin puentear datos inválidos ni intervenciones. El número de transiciones y las correlaciones se informan por separado.

{tabla(('Ensayo','Ciclo','Horas','Pares','Media original','Media ATC','Rango original','Rango ATC','Pend. original (pH/h)','Pend. ATC (pH/h)'), ((code,r['ciclo'],fmt(r['duracion_h'],3),fmt(r['n']),fmt(r['original_media'],4),fmt(r['atc_media'],4),fmt(r['original_rango'],4),fmt(r['atc_rango'],4),fmt(r['original_tendencia_ph_h']),fmt(r['atc_tendencia_ph_h'])) for code,r in ciclos))}

{tabla(('Ensayo','Transiciones','Pearson Δoriginal–ΔT','Pearson ΔATC–ΔT','Spearman Δoriginal–ΔT','Spearman ΔATC–ΔT'), ((code,fmt(n),*(fmt(v) for v in values)) for code,n,*values in asociaciones))}

| Ensayo | Descensos marcados | Hora PET del mayor descenso | Intervalo (s) | ΔpH original | ΔpH ATC | ΔT (°C) |
|---|---:|---|---:|---:|---:|---:|
{chr(10).join(extremos)}

En el primer ciclo de 24 h, el rango original fue {fmt(e02['ciclos'][0]['original_rango'],4)} pH en E02 y {fmt(e04['ciclos'][0]['original_rango'],4)} pH en E04. La tabla muestra el segundo ciclo de E04 hasta el corte disponible. La comparación temporal conserva el tramo inicial de cada ensayo que satisfizo los criterios del protocolo.

Los niveles describen asociación durante el ensayo y las primeras diferencias, asociación simultánea entre registros consecutivos. La propia fórmula ATC usa temperatura, lo que puede cambiar los coeficientes por construcción. Los registros pueden tener autocorrelación y el análisis carece de pruebas de causalidad. Las caídas y pendientes describen el comportamiento de la lectura y el estudio no contó con un pH independiente para establecer una deriva del electrodo.

## Figuras y datos

| Figura | PNG a 320 ppp | SVG |
|---|---|---|
| E02 original y ATC | [PNG](figuras/01_e02_superposicion.png) | [SVG](figuras/01_e02_superposicion.svg) |
| E04 original y ATC | [PNG](figuras/02_e04_superposicion.png) | [SVG](figuras/02_e04_superposicion.svg) |
| Diferencia ATC en escala común centrada en cero | [PNG](figuras/03_diferencia_atc.png) | [SVG](figuras/03_diferencia_atc.svg) |
| Evolución de pH y temperatura con tiempos alineados | [PNG](figuras/04_ph_y_temperatura.png) | [SVG](figuras/04_ph_y_temperatura.svg) |
| Dispersión de temperatura frente a pH | [PNG](figuras/05_dispersion.png) | [SVG](figuras/05_dispersion.svg) |

Las zonas sombreadas de E02 marcan las intervenciones excluidas. Las líneas se interrumpen donde falta continuidad. Las superposiciones y la dispersión usan la misma escala de pH para las dos series de cada ensayo. Los paneles de los dos ensayos tienen escalas de pH propias.

[Datos emparejados y auditoría E02](E02_ATC.csv) · [Datos emparejados y auditoría E04](E04_ATC.csv) · [Tabla comparativa](comparacion.csv) · [Magnitud](magnitud.csv) · [Sensibilidad](sensibilidad.csv) · [Ciclos](ciclos_24h.csv) · [Cambios sucesivos](cambios_sucesivos.csv) · [Descensos marcados](descensos.csv)

Cada CSV de ensayo conserva canal, ID, fecha y valores registrados. Las filas excluidas conservan su estado, con los campos derivados vacíos. Las cifras exportadas retienen su precisión de cálculo.

## Propuesta para el capítulo IV

> Se evaluó retrospectivamente la variación atribuible al ajuste ideal de la pendiente de Nernst con Tcal = {cal_text}. El análisis incluyó {fmt(len(e02['pares']))} pares de E02 y {fmt(len(e04['pares']))} pares del corte disponible de E04. Las diferencias absolutas medias fueron {fmt(e02['diferencias']['absoluta_media'])} y {fmt(e04['diferencias']['absoluta_media'])} pH, respectivamente. Los rangos de E02 fueron {fmt(e02['estadisticos'][0]['rango'],4)} pH en la serie registrada y {fmt(e02['estadisticos'][1]['rango'],4)} pH después del ajuste. La magnitud de la corrección fue insuficiente para explicar por sí sola la amplitud observada en E02. La serie de E04 presentó un rango de {fmt(e04['estadisticos'][0]['rango'],4)} pH en el corte analizado. Los resultados describen el efecto teórico de la pendiente y no constituyen una medida de exactitud.

## Limitaciones y explicaciones posibles

Los valores registrados constituyen la evidencia experimental. Los valores compensados son resultados derivados con un escenario ideal de pendiente. La temperatura del agua registrada se usó como aproximación a la temperatura en el bulbo. El ajuste deja fuera el offset electrónico, potencial de unión, deriva del electrodo y cambios de pH propios de la muestra. El intercambio de CO₂, otros cambios fisicoquímicos o un efecto de la posición del electrodo son explicaciones posibles que requieren verificación independiente. La comparación no estima la exactitud del sistema ni identifica la causa de los descensos. E04 debe volver a evaluarse con un corte de cierre si se dispone de él. [Influencia térmica en electrodos y muestras](https://www.metrohm.com/nb_no/discover/blog/2023/how-temperature-influences-the-ph-value.html)
"""
    return base


def crear_salidas(out, results, cal, source, sha, check):
    for result in results.values():
        exportar_ensayo(out,result,cal)
    originals = [stats for result in results.values() for stats in result['estadisticos']]
    comparacion = [(label,*(s[key] for s in originals)) for key,label in METRICAS]
    magnitudes = [(label,*(r['diferencias'][key] for r in results.values())) for key,label in DIFERENCIAS]
    escenarios = list(sensibilidad(results,cal))
    cycles = [(code,c) for code,r in results.items() for c in r['ciclos']]
    stats = [(code,d['n'],*d['pearson'],*d['spearman']) for code,r in results.items() for d in [r['cambios']]]
    exportar(out/'comparacion.csv',('Indicador','E02 original','E02 ATC','E04 original','E04 ATC'),comparacion)
    exportar(out/'magnitud.csv',('Indicador (pH)','E02','E04'),magnitudes)
    exportar(out/'sensibilidad.csv',('ensayo','t_cal_c','ph_iso','n','atc_media','atc_rango','atc_desv',
             'pearson','spearman','delta_media','delta_abs_media','delta_abs_max','delta_abs_p95'),escenarios)
    exportar(out/'ciclos_24h.csv',('ensayo',*CICLOS),((code,*(r[k] for k in CICLOS)) for code,r in cycles))
    exportar(out/'cambios_sucesivos.csv',('ensayo','transiciones','pearson_original','pearson_atc',
                                         'spearman_original','spearman_atc'),stats)
    exportar(out/'descensos.csv',('ensayo',*EVENTOS),
             ((code,*(d[key] for key in EVENTOS)) for code,r in results.items() for d in r['cambios']['eventos']))
    figuras(out/'figuras',results,cal)
    (out/'RESULTADOS_ATC.md').write_text(
        informe(results,cal,source,sha,check,comparacion,magnitudes,escenarios,cycles,stats),encoding='utf-8')
