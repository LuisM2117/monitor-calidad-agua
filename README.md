# Monitor de calidad del agua

Analizador y dashboard del prototipo ESP32 de la Universidad Nacional de Ingeniería del Perú. El canal 3592424 registra pH filtrado y temperatura medidos. El historial también contiene ORP y turbidez simulados por el firmware. En E04, Python deriva ambos parámetros como un escenario sintético a partir de las mediciones físicas y las marcas de adquisición.

## Análisis local

Desde esta carpeta, con Python 3.10 o superior, instala las dependencias dentro de un entorno virtual.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-site.txt
.\.venv\Scripts\python.exe analizar.py
```

El menú ofrece 30 minutos, 1 hora, 6 horas, 24 horas, 7 días o fechas exactas. Introduce la Read API Key en el diálogo oculto de la consola. También puedes inyectarla mediante la variable de entorno `THINGSPEAK_READ_API_KEY`. El resultado incluye informe HTML, gráficas PNG, CSV y JSON.

```powershell
.\.venv\Scripts\python.exe analizar.py --non-interactive --hours 6
.\.venv\Scripts\python.exe analizar.py --non-interactive --start "2026-11-26 13:00:00" --end "2026-11-26 14:00:00"
.\.venv\Scripts\python.exe preparar_sitio.py --input-csv datos_limpios.csv --output vista
python -m http.server 8000 --bind localhost --directory vista
```

Abre [el dashboard local](http://localhost:8000). Para construirlo con una descarga nueva, usa `preparar_sitio.py --hours 168 --output vista_nueva` con la variable de entorno configurada. Cada construcción escribe en una carpeta nueva. Plotly se sirve junto al sitio.

## Interpretación y exportación

Los intervalos incluyen el inicio y excluyen el fin. Las fechas sin zona horaria se interpretan en hora de Perú (UTC−5). El promedio, los extremos y sus horas se calculan por ensayo, reservorio, variable y procedencia. En caso de empate se informa la primera hora del extremo. Las etiquetas desconocidas se mantienen separadas. Los valores inválidos se conservan en el historial y se excluyen de los estadísticos.

En Gráficas, el periodo rápido termina al final de la consulta publicada. Puede seleccionarse un intervalo exacto, ampliar una variable, arrastrar para hacer zoom, elegir la mano para desplazarse y descargar el PNG o los datos del intervalo visible. Resumen general toma la última lectura válida de cada parámetro y tabula la vista seleccionada por procedencia. El reloj de la última transmisión y el de la última generación son independientes.

El selector de continuidad se aplica a las cuatro gráficas y a sus vistas ampliadas. **Continuidad real** es el modo inicial. Conserva los cortes por lecturas nulas o inválidas, por cambios de procedencia y por separaciones mayores a 1,5 veces el intervalo nominal (45 s con muestras de 30 s). **Línea conectada** indica con un tramo gris discontinuo la falta de mediciones válidas entre dos lecturas consecutivas de la misma procedencia. La leyenda distingue **REAL** (círculos), **SIM** (rombos) y **Sin datos**. Los tramos son visuales y el CSV conserva las filas originales, incluidas las marcadas como inválidas.

La continuidad se estima entre mensajes sucesivos del mismo grupo. Para separaciones mayores que 1,5 intervalos nominales, se redondea el cociente separación/intervalo al entero más cercano y se descuenta el mensaje recibido. La suma aproxima las transmisiones omitidas. Un hueco puede deberse a adquisición, enlace o indisponibilidad de la estación. Los resultados describen las lecturas del prototipo.

## GitHub Actions y Pages

Una pestaña visible comprueba la publicación al volver a ella y cada minuto. Resumen general y Estado del sistema incorporan los datos nuevos automáticamente. Si estás consultando una gráfica, indicadores o el historial, aparece **Ver datos actualizados** para que puedas terminar la consulta antes de cambiar de publicación. ThingSpeak recibe las transmisiones entre ejecuciones de GitHub.

1. En **Settings → Secrets and variables → Actions → Repository secrets**, crea o comprueba el nombre `THINGSPEAK_READ_API_KEY`. Usa la clave de lectura del canal.
2. En **Settings → Pages → Build and deployment → Source**, elige **GitHub Actions**.
3. Con el workflow en la rama predeterminada, abre **Actions → Actualizar monitor de agua → Run workflow**. El trabajo `analizar` reconstruye y comprueba el historial de los canales configurados. El trabajo `publicar` requiere que el anterior finalice correctamente. Si falla un canal o la descarga del histórico queda vacía, se conserva el sitio publicado. Los canales nuevos todavía vacíos aparecen en el selector cuando se configura el control remoto o el catálogo privado.
4. Cloudflare Workers solicita la ejecución en `main` cada 15 minutos con el cron `8,23,38,53 * * * *`. En **Actions → Actualizar monitor de agua**, busca las ejecuciones tituladas **Programado externamente** con evento `workflow_dispatch`. Compara sus horas y confirma que `publicar` finalice correctamente. Para una ejecución manual, deja vacío el campo **Hora UTC de la ejecución programada**.

Cada ejecución consulta el historial por fecha de adquisición, desde 2010 por defecto. Si una consulta alcanza el límite de ThingSpeak, se divide en intervalos más pequeños. La identidad de una fila es `(channel_id, entry_id)`. Las estadísticas y las gráficas se construyen por canal y el CSV incluye ambos identificadores. Los registros que ThingSpeak recibe tarde aparecen en su fecha original cuando la API los devuelve. Los tramos históricos pueden reflejar la caché del canal.

**Último mensaje** indica la fecha de adquisición del grupo seleccionado. **Análisis exitoso** indica cuándo se generaron los datos. La hora real de publicación figura en el trabajo `publicar`. La pestaña visible comprueba si hay una publicación nueva cada minuto.

El artefacto de Pages contiene mediciones, tiempos y estadísticos. Los nombres de ensayos y reservorios se sustituyen por identificadores dentro de cada publicación y se excluye el texto libre de estado. El catálogo de Pages contiene IDs de canal, rutas y disponibilidad. Las claves de lectura se usan en el proceso privado de descarga.

## Gestión de ensayos y canales

Crea los canales desde ThingSpeak, con `field1` pH, `field2` ORP, `field3` turbidez y `field4` temperatura. Conserva el canal **3592424** y su clave de lectura. Para un ensayo definitivo, usa un identificador de hasta 11 caracteres y el canal que le corresponda.

**Control remoto.** El servicio en `control/` usa un Worker y un Durable Object SQLite separados del programador de Pages. Despliega con `npx wrangler deploy --config control/wrangler.jsonc` y configura por separado, con `wrangler secret put` y la misma opción `--config`, tres tokens aleatorios de al menos 32 caracteres. `ADMIN_TOKEN` abre el panel de ensayos, `DEVICE_TOKEN` permite al ESP32 recibir y confirmar la configuración y `PUBLISH_TOKEN` permite a Actions leer el catálogo de lectura. El Worker debe estar disponible por HTTPS. Configura el valor de `AGUA_CONTROL_URL` como variable del repositorio y el token de lectura del catálogo como secreto `AGUA_PUBLISH_TOKEN`. [Secretos de Workers](https://developers.cloudflare.com/workers/configuration/secrets/)

En el dashboard, **Gestionar ensayos** abre el panel alojado en el Worker. Elige **Captura con ESP32**, asigna un identificador único, nombre, canal y reservorio, y guarda el borrador. Para registrar un canal por primera vez, indica sus dos claves. Para reutilizar uno registrado, selecciónalo y deja ambas claves vacías. La duración inicial es 72 h. Puedes modificarla en borrador y ajustar el perfil sintético desde **Parámetros de simulación automática**. Los ensayos conservan su ID, canal y reservorio. Las credenciales de los canales anteriores permiten procesar registros tardíos.

Activa el control remoto en el firmware mediante una compilación inicial con URL, CA de confianza y token de dispositivo. En el panel selecciona el borrador, pulsa **Iniciar** y espera la confirmación de la revisión. La hora efectiva es la que informa el ESP32 al guardar el inicio. **Finalizar** solicita una terminación anticipada y espera confirmación. Llegado el fin previsto, el equipo deja de etiquetar muestras nuevas con ese ensayo aunque esté desconectado. La adquisición, LittleFS y el envío de los pendientes continúan. El panel muestra el estado, filtra los ensayos y exporta su catálogo privado. El Worker administra un ESP32 por instalación.

**Configuración local.** El cambio por USB usa los mismos metadatos y NVS. Para publicar los canales sin Worker, configura el secreto de Actions `THINGSPEAK_CHANNELS_JSON` como un objeto JSON que asocia cada Channel ID con su Read API Key. Conserva todos los canales que deban publicarse. En un equipo local, puedes pasar ese mismo catálogo como variable de entorno y ejecutar `python analizar.py --all-channels --hours 168 --non-interactive` o `python preparar_sitio.py --output vista_completa`. Para un CSV de un canal adicional, indica su origen con `--input-csv archivo.csv --channel ID`.

### Clasificación retrospectiva de E02

En **Gestionar ensayos → Nuevo ensayo**, elige **Clasificación retrospectiva** y guarda estos campos. Esta operación clasifica el historial y no envía una revisión al ESP32.

| Campo | Valor |
|---|---|
| Ensayo y reservorio | `E02` y `R02` |
| Canal | `3592424` |
| Inicio efectivo aproximado (Perú) | `2026-12-03 16:13:00` |
| Fin exclusivo previsto (Perú) | `2026-12-06 16:13:00` |
| Tipo y material | Bidón cilíndrico, plástico azul |
| Volumen | Pendiente de determinar |

Pages ya toma el intervalo inicial de `ensayos_iniciales.json`, incluso sin Worker. El intervalo guardado en el panel para el mismo ID lo reemplaza en el siguiente análisis. Vuelve a ejecutar Actions y selecciona el grupo **E02 / R02** del canal histórico. La aplicación clasifica por `created_at` y preserva `channel_id`, `entry_id` y los valores de origen. Mantén una exportación privada de ThingSpeak si necesitas el `status` original y los RID. La publicación reconstruye el historial completo de los canales configurados mientras ThingSpeak lo sirva. El sistema todavía carece de un archivo permanente independiente de ThingSpeak.

Para clasificar antes de desplegar el Worker, guarda esta lista en un archivo local `ensayos_privados.json`. Usa `--trials-file ensayos_privados.json` con el analizador. Si usas un CSV, debe conservar el `entry_id` del feed. Conserva el documento descriptivo privado por separado.

```json
[{"trial":"E02","reservoir":"R02","channel":"3592424","kind":"history","start":"2026-12-03T16:13:00-05:00","end":"2026-12-06T16:13:00-05:00"}]
```

Después de terminar el ensayo puedes descargarlo por HTTPS con la clave de lectura solicitada de forma oculta. Ejecuta desde `Dashboard_Web`.

```powershell
python analizar.py --channel 3592424 --trial E02 --start "2026-12-03 16:13:00" --end "2026-12-06 16:13:00" --trials-file ensayos_privados.json
```

Si una campaña continúa en otro canal, registra un ID de tramo distinto y documenta los límites, la interrupción, versión de firmware y método de simulación. El agrupamiento por canal es deliberado. En el análisis comparativo puedes asociar ambos tramos a la misma campaña, manteniendo la identidad del canal y las estimaciones separadas por origen y segmento. Durante E02 conserva el firmware y método actuales.

### Indicadores de investigación

El dashboard incluye VD y VI, periodos horarios, franjas de seis horas en Perú, ciclos de 24 h anclados al inicio declarado, días calendario, ensayo completo e intervalos personalizados. D2 informa amplitud y cambio neto por separado. Las tasas de ORP, pH y turbidez usan dos ventanas de cinco minutos y la distancia entre sus tiempos medios. La pendiente de regresión se indica por separado. El análisis pH–temperatura usa pares reales y puede exportarse con los indicadores.

La pestaña **Variable independiente (VI)** muestra IVI1–IVI8 y el historial de banco. IVI8 distingue la referencia de E02 de la frecuencia calculada para el periodo seleccionado. La variable dependiente usa IVD1–IVD8. El archivo `evidencia_investigacion.json` o la opción `--evidence-file` proporcionan `id`, `result`, `unit`, `method`, `origin` (REAL, SIM, TEORICO o AUTOMATIZADA) y `state`. Los campos opcionales `trial_source`, `details` y `historical` identifican el ensayo, las observaciones y la evidencia histórica. El contenido de este archivo se incluye en el sitio.

En **Estadísticos descriptivos**, la comparación de E02 y E04 usa intervalos de igual duración desde el inicio de cada ensayo. La disponibilidad usa oportunidades de registro ocupadas. La cobertura de análisis usa oportunidades con datos físicos elegibles. Los CSV conservan los mensajes adicionales con su identidad original.

### Simulación externa de E04

`ensayos_iniciales.json` habilita `"simulation": "tesis_v1"` para E04/R04 a partir del 9 de diciembre de 2026 a las 23:00 PET. El mismo campo activa el modelo para un ensayo de un catálogo local explícito. Python consulta desde el comienzo del ensayo cuando una descarga empieza después y aplica el recorte una vez integrado el estado. Para reanalizar un CSV, incluye la primera oportunidad nominal del ensayo.

El CSV `datos_limpios.csv` conserva los campos de origen. El CSV `sim_modelo_python.csv` contiene los resultados derivados por registro y el código `SIM_MODELO_PYTHON`. Consulta las fórmulas, la política de discontinuidades y el cotejo experimental en [ACTUALIZACION_DASHBOARD_TESIS.md](ACTUALIZACION_DASHBOARD_TESIS.md).

### Orden de despliegue

1. En ThingSpeak, crea un canal privado con pH, ORP, turbidez y temperatura en los campos 1 a 4. Conserva el canal 3592424 y exporta su respaldo privado.
2. En `Dashboard_Web`, ejecuta `npx.cmd wrangler@4.168.0 whoami` y `npx.cmd wrangler@4.168.0 deploy --config control/wrangler.jsonc --dry-run`. Con autorización, ejecuta el mismo despliegue sin `--dry-run`. Carga los tres secretos por separado con `npx.cmd wrangler@4.168.0 secret put NOMBRE --config control/wrangler.jsonc`. Comprueba que `/admin` abre y que el token de administración funciona.
3. En GitHub, conserva `THINGSPEAK_READ_API_KEY` para 3592424. Configura el secreto `AGUA_PUBLISH_TOKEN` con el valor de `PUBLISH_TOKEN` y la variable `AGUA_CONTROL_URL` con el origen HTTPS del nuevo Worker. El servicio de programación de Pages conserva su propia configuración.
4. Los commits que cambian las fuentes del sitio en `main` disparan Pages. En **Settings → Pages**, comprueba que el origen sea GitHub Actions. Tras configurar el Worker y sus variables, ejecuta **Actualizar monitor de agua → Run workflow** en `main`, con la hora programada vacía. Verifica las tareas **analizar** y **publicar** y abre el enlace **Gestionar ensayos**.
5. La clasificación histórica de E02 ya se aplica a Pages. Si necesitas ajustar sus fechas, registra el mismo ID en el panel y vuelve a publicar. Una vez concluida la medición física actual, instala la aplicación nueva siguiendo la guía del ESP32 y valida la captura, incluido `SIM_TERMO`, en un canal de prueba.

## Análisis retrospectivo de ATC

En la rama de análisis se puede reproducir la comparación de E02 y E04 con la
copia de `datos_limpios.csv` del canal 3592424. El comando trabaja sobre el CSV
local y requiere una carpeta de salida nueva. Aplica el corte oficial y las
exclusiones de E02 de `e02_tesis.json`. Para E04 usa los datos del ensayo
disponibles en el archivo hasta el cierre configurado.

```powershell
python atc.py datos_limpios.csv --output resultados_atc --t-cal 25 --ph-iso 7
```

La opción `--cotejo-e02` recibe otro `datos_limpios.csv` histórico para verificar
las filas de E02 que coinciden por identidad y contenido de los pares. El
informe, los CSV y las figuras PNG/SVG separan los valores registrados y los
valores derivados por el modelo ideal. No se necesita conexión con ThingSpeak.
