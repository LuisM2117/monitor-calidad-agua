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
3. Con el workflow en la rama predeterminada, abre **Actions → Actualizar monitor de agua → Run workflow**. El trabajo `analizar` reconstruye y comprueba el historial de los canales configurados. El trabajo `publicar` requiere que el anterior finalice correctamente. Si falla un canal o la descarga del histórico queda vacía, se conserva el sitio publicado. Los canales nuevos todavía vacíos aparecen en el selector cuando se configura el control remoto o el catálogo privado.
4. Cloudflare Workers solicita la ejecución en `main` cada 15 minutos con el cron `8,23,38,53 * * * *`. En **Actions → Actualizar monitor de agua**, busca las ejecuciones tituladas **Programado externamente** con evento `workflow_dispatch`. Compara sus horas y confirma que `publicar` finalice correctamente. Para una ejecución manual, deja vacío el campo **Hora UTC de la ejecución programada**.

Cada ejecución consulta el historial por fecha de adquisición, desde 2010 por defecto. Si una consulta alcanza el límite de ThingSpeak, se divide en intervalos más pequeños. La identidad de una fila es `(channel_id, entry_id)`. Las estadísticas y las gráficas se construyen por canal y el CSV incluye ambos identificadores. Los registros que ThingSpeak recibe tarde aparecen en su fecha original cuando la API los devuelve. Los tramos históricos pueden reflejar la caché del canal.

**Último mensaje** indica la fecha de adquisición del grupo seleccionado. **Análisis exitoso** indica cuándo se generaron los datos. La hora real de publicación figura en el trabajo `publicar`. La pestaña visible comprueba si hay una publicación nueva cada minuto.

El artefacto de Pages contiene mediciones, tiempos y estadísticos. Los nombres de ensayos y reservorios se sustituyen por identificadores dentro de cada publicación y se excluye el texto libre de estado. El catálogo de Pages contiene IDs de canal, rutas y disponibilidad. Las claves de lectura se usan en el proceso privado de descarga.

## Gestión de ensayos y canales

Crea los canales desde ThingSpeak, con `field1` pH, `field2` ORP, `field3` turbidez y `field4` temperatura. Conserva el canal **3592424** y su clave de lectura. Para un ensayo definitivo, usa un identificador de hasta 11 caracteres y el canal que le corresponda.

**Control remoto.** El servicio en `control/` usa un Worker y un Durable Object SQLite separados del programador de Pages. Despliega con `npx wrangler deploy --config control/wrangler.jsonc` y configura por separado, con `wrangler secret put` y la misma opción `--config`, tres tokens aleatorios de al menos 32 caracteres. `ADMIN_TOKEN` abre el panel de ensayos, `DEVICE_TOKEN` permite al ESP32 recibir y confirmar la configuración y `PUBLISH_TOKEN` permite a Actions leer el catálogo de lectura. El Worker debe estar disponible por HTTPS. Configura el valor de `AGUA_CONTROL_URL` como variable del repositorio y el token de lectura del catálogo como secreto `AGUA_PUBLISH_TOKEN`. [Secretos de Workers](https://developers.cloudflare.com/workers/configuration/secrets/)

En el dashboard, **Gestionar ensayos** abre el panel alojado en el Worker. Allí se ingresan las claves mediante campos protegidos. Para registrar un canal por primera vez, indica sus dos claves. Para reutilizar uno registrado, selecciónalo y deja ambas claves vacías. La asociación de un identificador de ensayo conserva su canal y reservorio. Si cambian, usa un ID de ensayo nuevo. Conserva también las credenciales de los canales anteriores para procesar registros tardíos.

Activa el control remoto en el firmware mediante una compilación inicial con URL, CA de confianza y token de dispositivo. Espera a que la revisión aparezca confirmada por el ESP32 antes de iniciar el ensayo. La confirmación indica que se guardaron y aplicaron el canal, el ensayo y el reservorio. El panel comprueba el acceso de lectura al registrar las claves. La primera confirmación de un lote verifica la escritura contra ThingSpeak. El servicio administra un ESP32 por instalación.

**Configuración local.** El cambio por USB usa los mismos metadatos y NVS. Para publicar los canales sin Worker, configura el secreto de Actions `THINGSPEAK_CHANNELS_JSON` como un objeto JSON que asocia cada Channel ID con su Read API Key. Conserva todos los canales que deban publicarse. En un equipo local, puedes pasar ese mismo catálogo como variable de entorno y ejecutar `python analizar.py --all-channels --hours 168 --non-interactive` o `python preparar_sitio.py --output vista_completa`. Para un CSV de un canal adicional, indica su origen con `--input-csv archivo.csv --channel ID`.
