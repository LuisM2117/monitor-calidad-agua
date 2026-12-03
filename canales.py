"""Catálogo privado de lectura para el analizador y GitHub Actions."""
import json
import os
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

HISTORICO = '3592424'


def canal_valido(value):
    return isinstance(value, str) and re.fullmatch(r'[1-9][0-9]{0,9}', value) and int(value) <= 4294967295


def parse_catalog(raw):
    try:
        channels = json.loads(raw)
    except (ValueError, TypeError):
        raise ValueError('El catálogo privado debe ser un objeto JSON.') from None
    if not isinstance(channels, dict) or any(
        not canal_valido(channel) or not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9]{16}', key)
        for channel, key in channels.items()
    ):
        raise ValueError('El catálogo privado contiene un canal o una clave de lectura inválidos.')
    return channels


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def control_url():
    url = os.getenv('AGUA_CONTROL_URL', '').rstrip('/')
    if not url:
        return ''
    parts = urlsplit(url)
    if (parts.scheme != 'https' or not parts.hostname or parts.username or parts.password
            or parts.path or parts.query or parts.fragment):
        raise ValueError('Configura la URL HTTPS base del servicio de ensayos.')
    return url


def local_catalog():
    primary = os.getenv('THINGSPEAK_CHANNEL_ID') or HISTORICO
    legacy = (os.getenv('THINGSPEAK_READ_API_KEY') or os.getenv('THINGSPEAK_READ_KEY') or '').strip()
    channels = {primary:legacy} if legacy else {}
    channels.update(parse_catalog(os.getenv('THINGSPEAK_CHANNELS_JSON') or '{}'))
    return channels


def read_control(route):
    url = control_url()
    if not url:
        return None
    token = os.getenv('AGUA_PUBLISH_TOKEN', '')
    if len(token) < 32:
        raise ValueError('Falta el secreto de publicación del servicio de ensayos.')
    request = Request(url+route,headers={'Authorization':'Bearer '+token})
    try:
        with build_opener(NoRedirect()).open(request,timeout=20) as response:
            data = response.read(1048577)
        if len(data) > 1048576:
            raise ValueError()
        return json.loads(data)
    except (OSError, ValueError):
        raise ValueError('No se pudo obtener el catálogo privado de ensayos y canales.') from None


def catalog():
    channels = local_catalog()
    remote = read_control('/catalog')
    if remote is not None:
        channels.update(parse_catalog(json.dumps(remote)))
    return channels
