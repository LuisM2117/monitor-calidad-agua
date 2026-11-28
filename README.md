# Monitor de calidad del agua

Analizador y dashboard del prototipo ESP32 de la Universidad Nacional de Ingeniería del Perú. El canal 3592424 transmite pH filtrado, ORP en mV, turbidez en NTU y temperatura en °C. El firmware declara la procedencia de cada campo. En el montaje actual, pH y temperatura provienen de sensores y ORP y turbidez de potenciómetros.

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

En Gráficas, el periodo rápido termina al final de la consulta publicada. Puede seleccionarse un intervalo exacto, ampliar una variable, arrastrar para hacer zoom, elegir la mano para desplazarse y descargar el PNG o los datos del intervalo visible. Las demás pestañas resumen el periodo completo del grupo. El reloj de la última transmisión y el de la última generación son independientes.

El selector de continuidad se aplica a las cuatro gráficas y a sus vistas ampliadas. **Continuidad real** es el modo inicial. Conserva los cortes por lecturas nulas o inválidas, por cambios de procedencia y por separaciones mayores a 1,5 veces el intervalo nominal (45 s con muestras de 30 s). **Línea conectada** indica con un tramo gris discontinuo la falta de mediciones válidas entre dos lecturas consecutivas de la misma procedencia. La leyenda distingue **REAL** (círculos), **SIM** (rombos) y **Sin datos**. Los tramos son visuales y el CSV conserva las filas originales, incluidas las marcadas como inválidas.

La continuidad se estima entre mensajes sucesivos del mismo grupo. Para separaciones mayores que 1,5 intervalos nominales, se redondea el cociente separación/intervalo al entero más cercano y se descuenta el mensaje recibido. La suma aproxima las transmisiones omitidas. Un hueco puede deberse a adquisición, enlace o indisponibilidad de la estación. Los resultados describen las lecturas del prototipo.

## GitHub Actions y Pages

Una pestaña visible comprueba la publicación al volver a ella y cada minuto. Resumen general y Estado del sistema incorporan los datos nuevos automáticamente. Si estás consultando una gráfica, indicadores o el historial, aparece **Ver datos actualizados** para que puedas terminar la consulta antes de cambiar de publicación. ThingSpeak recibe las transmisiones entre ejecuciones de GitHub.

1. En **Settings → Secrets and variables → Actions → Repository secrets**, crea o comprueba el nombre `THINGSPEAK_READ_API_KEY`. Usa la clave de lectura del canal.
2. En **Settings → Pages → Build and deployment → Source**, elige **GitHub Actions**.
3. Con el workflow en la rama predeterminada, abre **Actions → Actualizar monitor de agua → Run workflow**. El trabajo `analizar` descarga los últimos siete días, calcula las salidas, coteja los datos y revisa los archivos. El trabajo `publicar` requiere que el anterior finalice correctamente. Una descarga vacía o fallida impide reemplazar el sitio anterior.
4. Cloudflare Workers solicita la ejecución en `main` cada 15 minutos con el cron `8,23,38,53 * * * *`. En **Actions → Actualizar monitor de agua**, busca las ejecuciones tituladas **Programado externamente** con evento `workflow_dispatch`. Compara sus horas y confirma que `publicar` finalice correctamente. Para una ejecución manual, deja vacío el campo **Hora UTC de la ejecución programada**.

Cada ejecución vuelve a consultar siete días por fecha de adquisición. Si una consulta alcanza el límite de ThingSpeak, se divide en intervalos más pequeños. Los resultados se deduplican por ID y se ordenan por la fecha original. Los registros de Bulk-Write aparecen en su fecha de adquisición si todavía está dentro de la ventana y ThingSpeak ya los devuelve. Los tramos históricos pueden reflejar la caché del canal.

**Último mensaje** indica la fecha de adquisición del grupo seleccionado. **Análisis exitoso** indica cuándo se generaron los datos. La hora real de publicación figura en el trabajo `publicar`. La pestaña visible comprueba si hay una publicación nueva cada minuto.

Sólo se versionan las fuentes incluidas en la lista de `.gitignore`. El artefacto del sitio contiene mediciones, tiempos y estadísticos. Los nombres de ensayos y reservorios se sustituyen por identificadores asignados dentro de cada publicación y se excluye el texto libre de estado. La clave de lectura se utiliza sólo durante la descarga.
