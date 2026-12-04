"""Prepara el estado SIM_TERMO de E02/R02 para traspasarlo al ESP32 por USB."""
import argparse
from datetime import datetime, timedelta
from getpass import getpass, GetPassWarning
import json
import os
from pathlib import Path
import warnings

from analizar import LIMA, download, medicion, parse_time, tags
from ensayos import cargar
from termo import es_fisico, reconstruir


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path, help='Archivo nuevo de estado, sin claves.')
    args = parser.parse_args()
    trial = next(r for r in cargar(publicar=True) if r['trial']=='E02')
    start, end = trial['start'], trial['end']
    now = datetime.now(LIMA)
    if not start < now < end:
        parser.error('E02 debe estar dentro de su ventana experimental para generar un traspaso.')
    key = os.getenv('THINGSPEAK_READ_API_KEY')
    if not key:
        with warnings.catch_warnings():
            warnings.simplefilter('error',GetPassWarning)
            try:
                key = getpass('Read API Key del canal 3592424: ')
            except (GetPassWarning, EOFError):
                parser.error('Usa una terminal que acepte la clave sin eco.')
    try:
        feeds = download(trial['channel'],key,start,min(now,end),fresh_tail=True)
    except (OSError, ValueError):
        parser.error('No se pudo descargar E02. Comprueba la clave y la conexión.')
    samples = [medicion(f,parse_time(f['created_at']),tags(f.get('status')),trial['channel']) for f in feeds]
    samples.sort(key=lambda r:(r['fecha_peru'],r['entry_id']))
    if any(map(es_fisico,samples)):
        parser.error('Hay registros SIM_TERMO del ESP32. Continúa con el estado persistido en la placa.')
    inicio = int(start.timestamp())
    retro, estado = reconstruir(samples,parse_time,inicio=inicio)
    if not retro or not any(row['ORP_SIM_TERMO_RETRO'] is not None for row in retro):
        parser.error('No hay entradas reales suficientes para reconstruir E02.')
    output = {'version':1,'trial':trial['trial'],'reservoir':trial['reservoir'],'channel':trial['channel'],
              'inicio':inicio,'fin':int(end.timestamp()),'escenario':'sedimentacion','semilla':1,
              'ultimo_entry_id':retro[-1]['entry_id'],'estado':estado}
    try:
        with args.output.open('x',encoding='utf-8') as stream:
            json.dump(output,stream,indent=2,allow_nan=False)
    except OSError:
        parser.error('No se pudo guardar el estado. Usa una ruta accesible para un archivo nuevo.')
    seconds = sum(row['intervalo_omitido_s'] for row in retro)
    revision = sum(row['pH_en_revision'] for row in retro)
    print(f"{len(retro)} entradas. Corte: {retro[-1]['fecha_peru']} · entry_id {output['ultimo_entry_id']}.")
    print(f'Intervalos omitidos: {timedelta(seconds=seconds)}. Muestras de pH en revisión: {revision}.')
    print(f"Estado de continuidad: K={estado['k']:.9f}, U={estado['u']:.9f} NTU.")


if __name__=='__main__':
    main()
