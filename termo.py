"""Modelo discreto SIM_TERMO. Su contrato binario se verifica contra termo.h."""
import math
from dataclasses import asdict, dataclass

CADENCIA = 30
MAX_INTERVALO = 45
MASCARA = (1 << 32) - 1


def viscosidad(t):
    return 2.414e-5 * 10 ** (247.8 / (t + 133.15))


def ruido(utc, semilla):
    x = ((utc // CADENCIA ^ semilla) + 0x9e3779b9) & MASCARA
    x = ((x ^ (x >> 16)) * 0x7feb352d) & MASCARA
    x = ((x ^ (x >> 15)) * 0x846ca68b) & MASCARA
    return ((x ^ (x >> 16)) >> 8) * (2 / 16777215) - 1


def valida(v, a, b):
    return v is not None and math.isfinite(v) and a <= v <= b


@dataclass
class Estado:
    k: float = 0
    u: float = 7
    temperatura: float | None = None
    ph: float | None = None
    candidato: float | None = None
    utc: int = 0
    consecutivas: int = 0

    def actualizar(self, utc, ph, temp, escenario='sedimentacion', semilla=1):
        if not utc or utc <= self.utc:
            return None, None, False, False
        diferencia = utc - self.utc
        omitido = bool(self.utc and (diferencia > MAX_INTERVALO or not valida(self.temperatura, 0, 100)))
        if self.utc and not omitido:
            dt = diferencia / 3600
            self.k += .015 * 2 ** ((self.temperatura - 25) / 10) * dt
            ks = .025 * viscosidad(25) / viscosidad(self.temperatura)
            equilibrio = .6 + (.16 if escenario == 'incorporacion' else .02) / ks
            self.u = equilibrio + (self.u - equilibrio) * math.exp(-ks * dt)
        if self.utc and diferencia > MAX_INTERVALO:
            self.consecutivas = 0
        self.utc = utc
        self.temperatura = temp if valida(temp, 0, 100) else None
        observado = False
        if not valida(ph, 0, 14):
            self.consecutivas = 0
        elif self.ph is not None and ph < self.ph - .5:
            if not self.consecutivas or abs(ph - self.candidato) > .15:
                self.candidato, self.consecutivas = ph, 1
            else:
                self.consecutivas += 1
                if self.consecutivas == 3:
                    self.ph, self.consecutivas = ph, 0
            observado = self.consecutivas != 0
        else:
            self.ph, self.consecutivas = ph, 0
        orp = ntu = None
        if self.temperatura is not None:
            ntu = self.u + .05 * ruido(utc, semilla ^ 0x6729a071)
            if valida(ph, 0, 14) and not observado:
                sn = 1000 * 2.303 * 8.314462618 * (temp + 273.15) / 96485.33212
                orp = 450 + 300 * math.exp(-self.k) - sn * (ph - 7.1) + 2 * ruido(utc, semilla)
        return orp, ntu, omitido, observado


def reconstruir(rows, parse_time, escenario='sedimentacion', semilla=1, inicio=0, estado_anterior=None):
    estado = Estado(**estado_anterior) if estado_anterior else Estado(u=3 if escenario == 'incorporacion' else 7)
    retro = []
    for r in rows:
        if fin_retro(r):
            break
        anterior = estado.utc
        utc = int(parse_time(r['fecha_peru']).timestamp())
        orp,ntu,omitido,observado = estado.actualizar(
            utc,r['pH'] if r['pH_origen']=='REAL' else None,
            r['Temperatura'] if r['Temperatura_origen']=='REAL' else None,escenario,semilla)
        retro.append({k:r[k] for k in ('channel_id','entry_id','fecha_peru')} | {
            'ORP_SIM_TERMO_RETRO':orp,'Turbidez_SIM_TERMO_RETRO':ntu,
            'intervalo_omitido_s':utc-(anterior or inicio) if omitido or (not anterior and inicio) else 0,
            'pH_en_revision':observado,
        })
    return retro, asdict(estado)


def es_fisico(row):
    return row.get('termico_esp32') or 'SIM_TERMO_ESP32' in (row['ORP_origen'],row['Turbidez_origen'])


def fin_retro(row):
    return es_fisico(row) or row.get('termico_previo_usb')
