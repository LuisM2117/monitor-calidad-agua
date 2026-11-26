"""Construye una carpeta estática verificada a partir de una descarga o un CSV histórico."""
import argparse
import ipaddress
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

from plotly.offline import get_plotlyjs
from verificar import verify

ROOT = Path(__file__).resolve().parent


def revisar_contenido(content, label, private=()):
    secrets = [value.strip().encode() for name in ('THINGSPEAK_READ_API_KEY','THINGSPEAK_READ_KEY')
               if (value:=os.getenv(name,'').strip())]
    forbidden = re.compile(rb'(?i)(?:[a-z]:[\\/]+users[\\/]|/home/runner[/]work/|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|(?:api_key|password|wifi_ssid|wifi_password|thingspeak_(?:read|write)(?:_api)?_key)\s*["\']?\s*[:=]\s*["\'][A-Za-z0-9_+./@!#%=-]{6,}["\'])')
    tokens = re.compile(rb'(?i)(?:gh[pousr]_[a-z0-9]{25,}|github_pat_[a-z0-9_]{30,}|[?&]api_key=[a-z0-9]{16}\b|\[(?:::1|f[cd][0-9a-f]{2}:[0-9a-f:]+|fe[89ab][0-9a-f]:[0-9a-f:]+)\])')
    if forbidden.search(content) or tokens.search(content) or any(secret in content for secret in (*secrets,*private)):
        raise ValueError('Posible credencial o ruta privada en '+label)
    for candidate in re.finditer(rb'(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])',content):
        try:
            address=ipaddress.IPv4Address(candidate[0].decode())
        except ValueError:
            continue
        if address.is_private or address.is_link_local or address.is_loopback:
            raise ValueError('Posible dirección local en '+label)


def revisar_publicacion(paths):
    for path in paths:
        revisar_contenido(path.read_bytes(),path.name)


def build():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,help='Destino nuevo de la versión verificada')
    parser.add_argument('--input-csv',type=Path)
    parser.add_argument('--hours',type=float)
    parser.add_argument('--start')
    parser.add_argument('--end')
    args=parser.parse_args()
    destination=(args.output or ROOT/'vistas'/datetime.now().strftime('%Y%m%d_%H%M%S_%f')).resolve()
    if destination.exists():
        parser.error('Selecciona una carpeta nueva. Cada versión conserva sus resultados.')
    destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        staging=Path(temp)/'sitio'
        data_dir=staging/'datos'
        command=[sys.executable,str(ROOT/'analizar.py'),'--non-interactive','--public-data','--output',str(data_dir)]
        for flag,value in [('input-csv',args.input_csv),('hours',args.hours),('start',args.start),('end',args.end)]:
            if value is not None:
                command.extend(('--'+flag,str(value)))
        if args.hours is None and not args.input_csv and not args.start:
            command.extend(('--hours','168'))
        subprocess.run(command,check=True)
        data=verify(data_dir)
        for name in ('index.html','estilo.css','app.js'):
            shutil.copyfile(ROOT/'web'/name,staging/name)
        (staging/'plotly.min.js').write_text(get_plotlyjs(),encoding='utf-8')
        revisar_publicacion(p for p in staging.rglob('*') if p.is_file())
        staging.rename(destination)
    print(f'Sitio verificado: {destination} ({data["registros"]} mensajes)')


if __name__=='__main__':
    try:
        build()
    except (OSError,ValueError,subprocess.CalledProcessError) as exc:
        sys.exit(f'No se generó la publicación: {exc}')
