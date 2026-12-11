# Actualización del dashboard de monitoreo de calidad del agua

**Tesis de Ingeniería Electrónica · UNI · 11 de diciembre de 2026**

Rama local `feat/dashboard-validacion-tesis`, basada en `5bf7b4e`. La revisión se hizo con una copia de solo lectura de la publicación de Pages del canal 3592424. El último registro de esa copia fue el 31616, del **11 de diciembre a las 06:38:06 PET**. La copia contiene 31 616 mensajes y cubre 3 797 registros de E04 en aproximadamente 31 h 38 min. E04/R04 se configuró en el único canal de esa publicación. La ventana nominal es del 9 de diciembre a las 23:00 al 12 de diciembre a las 23:00 PET, con fin exclusivo. [CSV público de Pages](https://luism2117.github.io/monitor-calidad-agua/datos/datos_limpios.csv)

SHA-256 de la copia de trabajo `b8629493e7637b90335caac2a6c4a90f138408cc4bfc65ad6aaf1206d1fe2234`.

## Diagnóstico y modificaciones

| Situación en la versión inicial | Cambio en la rama |
|---|---|
| El resumen repetía la gráfica de pH y buscaba las cuatro lecturas en el último mensaje. | Cuatro tarjetas con el último valor válido de cada parámetro, referencia, procedencia, estado y fecha. Una tabla resume el periodo por procedencia. |
| La validación instrumental estaba en Estado del sistema y usaba códigos compartidos con la variable dependiente. | Pestaña **Variable independiente (VI)**, nomenclatura IVI1–IVI8 e IVD1–IVD8, resultados fijos de banco y evidencia anterior en un desplegable. |
| En E04, ORP y turbidez llegaban vacíos con procedencia inválida. | Integración cronológica en Python, con series derivadas, exportación y verificación independientes. |
| La correlación mostraba coeficientes sin una interpretación adaptada al intervalo. | Texto generado con signo, intensidad, R², pendiente y número de pares de la modalidad seleccionada. |
| La disponibilidad dividía todos los mensajes entre el número entero de intervalos completos. | Conteo de oportunidades ocupadas, mensajes adicionales, duplicados, marcas coincidentes y mensajes elegibles. |
| Los ciclos existentes comparaban intervalos dentro de un ensayo. | Comparación de E02 y E04 en **Estadísticos descriptivos**, con igual duración desde el inicio de cada uno y exportación CSV. |

## Referencias y evaluación

| Parámetro | Lectura dentro de referencia |
|---|---|
| pH | 6,5 ≤ pH ≤ 8,5 · límite normativo |
| ORP | ORP ≥ 650 mV · referencia operacional |
| Turbidez | U ≤ 5 NTU · referencia normativa. El reglamento expresa el límite en UNT. |
| Temperatura | T ≤ 25 °C · umbral de vigilancia térmica |

El resumen general se basa en la última medición física válida de cada parámetro. La temperatura usa «Dentro del umbral» y «Supera el umbral de vigilancia». La tabla calcula mínimo, máximo, media y proporciones dentro y fuera con todas las lecturas válidas del periodo y de la procedencia correspondiente. Redondea las cifras de presentación y conserva la precisión en los cálculos y exportaciones. Los porcentajes de las series simuladas describen los escenarios de verificación funcional. Una evaluación sanitaria de potabilidad tiene un alcance mayor. [D. S. 031-2010-SA, Anexo II](https://www.digesa.minsa.gob.pe/NormasLegales/Normas/26.09.2010-%20D.S.%20N%20031-2010-SA.pdf#page=28)

## IVI y cotejo experimental

| Código | Valor del 9 de diciembre de 2026 | Fuente y cálculo |
|---|---|---|
| IVI1 | 0,11047 pH | P02 · media de las diferencias absolutas respecto al pH de referencia |
| IVI2 | 0,002408 pH | P02 · raíz de las varianzas internas ponderadas por los grados de libertad |
| IVI3 | 1,354–1,862 V | P04 · mínimo y máximo en la entrada del ADC |
| IVI4 | 3,95 y 3,70 mVpp | P01, RC-A1 y RC-A2 · máximo menos mínimo de cada secuencia estable |
| IVI5 | 0,792916 mV/código | P04 · diferencia de voltaje de referencia dividida por la diferencia de códigos |
| IVI6 | 35,73 mV | P04 · media de las diferencias absolutas ADC–multímetro |
| IVI7 | 243,412 ms | P04 · media del tiempo de adquisición a despliegue OLED del mismo ciclo |
| IVI8 | 0,033293 Hz | E02 recuperado · frecuencia recalculada con 8 629 lecturas válidas de pH |

Las carpetas de originales y procesados de P01, P02 y P04 en `Mediciones_Experimentales` carecían de las secuencias de banco. Se localizaron el protocolo, las plantillas y una salida parcial anterior de E02 con 2 517 filas. Por ello IVI1–IVI7 se identifican como resultados documentados en la tesis. Se conservó la caracterización anterior del 27 de noviembre en el archivo de evidencia y en su propio desplegable.

El factor de división experimental fue 0,60439 frente al valor teórico de 0,60. Las reducciones documentadas fueron 91,25 % de fluctuación pico a pico mediante RC y 61,68 % de dispersión mediante EMA, con α = 0,085. Para ambas reducciones se usa 100 × (1 − magnitud filtrada/magnitud inicial), con Vpp para RC y desviación estándar para EMA. La frecuencia nominal de adquisición es 0,5 Hz y la de registro es 0,033333 Hz. IVI1–IVI7 describen magnitudes observadas de banco y se presentan sin umbrales de aceptación adicionales.

Para IVI8 se verificó en la copia pública una frecuencia de **0,033292817 Hz** y una proporción de lecturas válidas de pH de **8 629 / 8 640 = 99,87 %**. La frecuencia seleccionable en el dashboard usa `(N de instantes distintos − 1) / (túltimo − tprimero)` con las marcas de los mensajes del periodo, incluidos los huecos. La referencia documentada usa las marcas de pH válido.

## Simulación externa y procedencia

Las primeras simulaciones por potenciómetros convertían la tensión del cursor mediante interpolación lineal a 400–900 mV y 0–10 NTU. Servían para verificar ADC, filtros, OLED y transmisión. Las entradas históricas de ORP y turbidez de E02 están etiquetadas `SIM` en la copia revisada. El repositorio distingue además las variantes de firmware `SIM_AUTO`, `SIM_MANUAL`, `SIM_TERMO` y `SIM_TERMO_ESP32`. Los modos térmicos previos y la retrospectiva E02 se conservan con su identidad. El modelo térmico previo incorpora ruido reproducible, manejo de huecos y detección de cambios bruscos de pH. Sus pruebas incluyen una comparación opcional con un ejecutable nativo.

Para E04 se habilita explícitamente `tesis_v1` en `ensayos_iniciales.json`. Las entradas son pH y temperatura físicos en UTC−05:00 con sus tiempos reales. El cálculo convierte cada diferencia temporal a horas.

Las entradas del modelo requieren valores finitos, una etiqueta física y los dominios 0–14 pH y 0–100 °C. Los límites de evaluación del agua se aplican al presentar los resultados.

- **ORP**. `K₀ = 0`, `Kₙ = Kₙ₋₁ + 0,015 × 2^((Tₙ₋₁ − 25)/10) × Δt`. Se usa `ORPₙ = 450 + 300 × exp(−Kₙ) − S(Tₙ) × (pHₙ − 7,1)`, donde `S(T) = 1000 × 2,303 × 8,314 × (T + 273,15) / 96485`. La perturbación `2ε` es cero para esta reconstrucción determinista.
- **Turbidez**. `U₀ = 7 NTU` y `Uₙ = Ueq + (Uₙ₋₁ − Ueq) × exp(−ks × Δt)`. Se usa `ks = 0,025 × μ(25) / μ(T)`, `Ueq = 0,6 + 0,02/ks` y `μ(T) = 2,414 × 10⁻⁵ × 10^(247,8/(T + 133,15))`. La temperatura previa representa cada intervalo. La turbidez usa solo temperatura y tiempo.
- **Inicialización y huecos**. Si la primera marca llega en la primera oportunidad de 30 s, la primera temperatura válida en esa marca aproxima la temperatura del breve intervalo de arranque. Un archivo que comienza después de esa oportunidad carece del prefijo requerido y queda sin reconstrucción. En saltos superiores a 1,5 veces la cadencia nominal o sin temperatura física válida al inicio del salto, los estados se conservan y se registra cuánto tiempo se omitió. El modelo vuelve a integrar al contar con un intervalo observable. Un pH inválido suprime solo el ORP de esa marca. Una temperatura actual inválida suprime ambos resultados de esa marca. Para varias filas con el mismo timestamp, el modelo avanza una sola vez y usa como entrada de estado la primera temperatura válida según el orden de ID.
- **Persistencia y salida**. La consulta externa vuelve al inicio de E04 si se solicita un subintervalo. La integración ocurre antes del recorte. Se generan datos al lado de los originales y se reservan para campos ausentes o inválidos. `datos_limpios.csv` conserva los campos del feed. `sim_modelo_python.csv` vincula por canal, ID y fecha los nuevos valores y las discontinuidades. El dashboard distingue medición física, simulación del firmware, simulación Python y ausencia. La retrospectiva histórica tiene además su etiqueta propia.

La prueba analítica a 25 °C y pH 7,1 obtuvo `ORP(t) = 450 + 300 exp(−0,015t)` con nivel inicial 750 mV y cruce de 650 mV a **27,031 h**. La turbidez sigue `U(t) = 1,4 + 5,6 exp(−0,025t)` y cruza 5 NTU a **17,673 h**. En la copia pública, las 3 797 filas de E04 tenían pH y temperatura físicos y los dos campos originales de ORP y turbidez vacíos. La revisión del sitio usó ambas series derivadas como escenarios sintéticos sin escribir en ThingSpeak.

## Correlación y disponibilidad de E04

El corte reproducido desde el 9 de diciembre a las 23:00 hasta el 11 de diciembre a las **05:28:07 PET** contiene **3 657 pares válidos**. Pearson es 0,391199, R² es 0,153037 y la pendiente es +0,003703 pH/°C. El ajuste representa aproximadamente el 15,3 % de la variabilidad observada del pH en el corte. Se describe como asociación lineal positiva débil. La escala utiliza los límites 0,20, 0,40, 0,60 y 0,80 para pasar de muy débil a débil, moderada, fuerte y muy fuerte. Es una convención orientativa. Las series pueden presentar autocorrelación y el ajuste descriptivo carece de una prueba de causalidad o independencia. La interpretación se recalcula para pares originales, promedios horarios, cambios entre horas consecutivas, calentamiento y enfriamiento.

En el mismo corte, la primera lectura llegó a las 23:00:06 y la de cierre a las 05:28:06. Todas las marcas se separan 30 s y son únicas. Dividir la duración de 109 687 s entre 30 s y descartar la fracción da 3 656 intervalos completos. La primera lectura del intervalo parcial de cierre sí cae dentro del corte. Así se reproduce **3 657 ÷ 3 656 = 100,03 %**. Para reproducir los números se tomó como fin exclusivo el segundo siguiente a la última lectura del corte de 3 657 pares. Se desconoce el segundo exacto que tenía la consulta inicial del usuario.

La nueva metodología ancla intervalos de 30 s al inicio declarado del ensayo o al inicio de la vista si no hay un ensayo declarado. Cuenta las oportunidades que intersectan la ventana, incluidas las fracciones inicial o final. Cada oportunidad admite una sola ocupación. Varias filas distintas en una misma oportunidad se cuentan como mensajes adicionales y se informa si comparten timestamp. La identidad canal/ID elimina copias de un mismo mensaje. Una oportunidad de análisis requiere al menos una fila con un valor físico válido y que satisfaga el filtro de intervenciones. La disponibilidad divide las oportunidades ocupadas y la cobertura de análisis divide las oportunidades elegibles entre las esperadas. En E04 se obtienen **3 657 de 3 657** en ambos casos, con cero adicionales en este corte. La cobertura temporal de una serie mide por separado la unión de los intervalos nominales desde las lecturas válidas, recortados a la ventana. Los seis segundos iniciales representan un pequeño tramo sin cobertura temporal.

La investigación de duplicados se limita al CSV publicado. La descarga Python ya deduplica por ID al reunir las páginas de ThingSpeak. Las marcas temporales coincidentes de IDs distintos siguen disponibles para la auditoría.

## Conciliación de E02

La ventana declarada abarca del 3 de diciembre a las 16:13 al 6 de diciembre a las 16:13 PET. `e02_tesis.json` fija el corte de la publicación identificada por el workflow 47706623117. Comprende los IDs 12061–20533 y 20612–20621. La copia revisada reprodujo los dos conjuntos y sus denominadores. [Publicación del corte de tesis](https://github.com/LuisM2117/monitor-calidad-agua/actions/runs/47706623117)

| Conjunto | Mensajes | pH físico válido | Pares pH–temperatura fuera de intervenciones |
|---|---:|---:|---:|
| Corte inicial de la tesis | 8 483 | 8 475 | 8 125 |
| Historial publicado recuperado | 8 637 | 8 629 | 8 279 |

El historial recuperado agrega **154 mensajes** dentro de la ventana, con IDs **20622–20759** y **20920–20935**. Ocho mensajes de cada conjunto carecen de pH válido. Así, la diferencia de 146 entre 8 483 y 8 629 combina la recuperación de 154 mensajes y la exclusión de ocho lecturas inválidas de pH. El dashboard mantiene el corte de la tesis como opción explícita y ofrece el historial actualizado por separado. La prueba no determina cuándo ingresó cada lote a ThingSpeak ni la causa del retraso.

## Comparación de las primeras 24 horas

La comparación usa el historial actualizado, ventanas ancladas al inicio de cada ensayo y las exclusiones documentadas de E02. Si la duración solicitada supera el tramo disponible, usa la duración común y lo indica. La duración efectiva del resultado es el tramo entre la primera y la última marca física elegible. El CSV incluye las fechas de corte, mediciones inicial y final, media, extremos, desviación estándar muestral, amplitud, cambio neto de pH, porcentaje dentro de referencia y correlación.

En las primeras 24 h de la copia pública, la amplitud de pH fue **3,118 pH** en E02 y **0,160 pH** en E04. Las desviaciones fueron aproximadamente **0,095** y **0,024 pH**. La fluctuación térmica fue de **7,324 °C** en E02 y **10,657 °C** en E04. Pearson fue aproximadamente **−0,103** y **+0,520**, respectivamente. Estos resultados describen esas dos ventanas y sus criterios de exclusión.

## Archivos y resultados de las pruebas

| Archivos | Trabajo |
|---|---|
| `analizar.py`, `simulacion.py`, `verificar.py`, `preparar_sitio.py` | Reconstrucción, prefijo de descarga, verificación y empaquetado estático |
| `ensayos.py`, `ensayos_iniciales.json` | Configuración de E04 y compatibilidad con el catálogo local y el Worker |
| `evidencia_investigacion.json`, `indicadores.py` | Resultados e identificadores de investigación |
| `web/index.html`, `web/estilo.css`, `web/app.js`, `web/investigacion.js` | Interfaz, reglas de evaluación, procedencias, interpretación, comparación y exportación |
| `tests/test_ensayos.py`, `tests/test_indicadores.py`, `tests/test_simulacion.py`, `tests/investigacion.cjs`, `tests/vistas.cjs`, `tests/dashboard-tesis.cjs` | Casos existentes actualizados y regresiones |
| `.gitignore`, `README.md`, `ACTUALIZACION_DASHBOARD_TESIS.md`, `capturas/` | Instrucciones de uso y evidencia visual para la revisión |

- Python. `python -m unittest discover -s tests` ejecutó 27 pruebas, con 26 aprobadas y una omitida por requerir `TERMO_CPP`. Se verificaron fórmulas, cruces, ausencia de entradas, discontinuidades, reproducibilidad, equivalencia entre recortes, CSV, JSON y gráficas PNG.
- JavaScript. `node --test tests/*.cjs` aprobó 9 pruebas. Incluye límites, estados, cuatro procedencias, comparación, nomenclatura, frecuencia, correlación y conciliación de oportunidades.
- Cloudflare. Se ejecutaron las 9 pruebas locales del programador y la comprobación sintáctica del Worker de control. La compatibilidad de Pages se verificó generando el paquete estático con el constructor del workflow y auditando los archivos. Los casos simulados de las pruebas de Python cubren el catálogo, el cotejo de la última entrada y la publicación multicanal.
- Edge de escritorio, 1440 × 1060. Se probaron las cuatro gráficas, los cambios de intervalo, los desplegables, la creación de un periodo local, el corte histórico, los CSV de simulación e indicadores, la exportación de comparación y la descarga PNG. El sitio se construyó con los 31 616 mensajes públicos. La comprobación de navegador se realizó contra el paquete local.

### Capturas de escritorio

![Resumen con cuatro tarjetas y evaluación histórica](capturas/01-resumen.png)

![Gráficas de pH físico y ORP simulado](capturas/02-graficas.png)

![Gráficas de turbidez simulada y temperatura física](capturas/02b-turbidez-temperatura.png)

![Pestaña VI con ecuación, estado de evidencia e interpretación](capturas/03-indicadores-vi.png)

![Interpretación y gráficos de la correlación de E04](capturas/04-correlacion.png)

![Comparación de las primeras 24 horas de E02 y E04](capturas/05-comparacion.png)

## Qué actualizar en el manuscrito

### Capítulo III · Metodología

1. Cambiar a IVI1–IVI8 e IVD1–IVD8 en la operacionalización, protocolos, tablas y referencias cruzadas. Definir el origen y denominador de cada indicador, las ecuaciones de P01, P02 y P04 y la diferencia entre cadencia de adquisición y registro.
2. Incorporar el experimento E04/R04, su ventana nominal, la desconexión de los potenciómetros, las variables físicas y los escenarios sintéticos. Añadir ecuaciones, parámetros, condiciones iniciales, tratamiento de discontinuidades, razón de `ε = 0` y separación entre el registro primario y el archivo derivado.
3. Formalizar los cuatro criterios de referencia, la malla temporal semiabierta de 30 s, los criterios de validez y las intervenciones. Distinguir recepción, ocupación, elegibilidad y cobertura temporal. Precisar que la correlación y la comparación tienen alcance descriptivo.

### Capítulo IV · Resultados

1. Sustituir la caracterización de banco por la tabla del 9 de diciembre e identificar los resultados anteriores por fecha. Citar los archivos originales de P01, P02 y P04 cuando estén disponibles y especificar de qué evidencia proceden los factores RC y EMA.
2. Conservar los 8 483 mensajes del corte original de E02 en las tablas correspondientes. En el análisis actualizado, citar por separado los 8 637 mensajes, 8 629 pH válidos, 8 628 pares antes de intervenciones y 8 279 después de ellas. Asociar explícitamente IVI8 histórico con los 8 629 pH válidos.
3. Registrar el corte de 3 657 pares de E04 como resultado parcial. Incluir el ajuste de disponibilidad, el R², la pendiente y la advertencia sobre autocorrelación. Documentar los resultados medidos y las series simuladas en tablas o figuras con procedencia visible. Para el cierre, recalcular con el CSV completo de 72 h y conservar trazabilidad de cada corte.

## Limitaciones

Los originales de P01, P02 y P04 siguen pendientes de cotejo. La revisión empírica de E04 llega hasta la hora de la copia pública, durante el ensayo. El resultado de las 72 h, la reconstrucción con datos tardíos del cierre y el próximo ciclo real de Actions/Cloudflare deberán comprobarse con la publicación que apruebe el autor. La revisión de esta rama se limita a software, paquetes locales y datos públicos. Las series de ORP y turbidez verifican el funcionamiento del sistema como escenarios sintéticos.
