import csv
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
import tempfile
import unittest

from analizar import parse_time
from atc import Calibracion, Medicion, leer_csv, preparar, rangos_medios, spearman

INICIO = parse_time('2026-12-03T16:13:00-05:00')


def med(ident, secs, ph=7.2, temp=25., op='REAL', ot='REAL'):
    return Medicion('E02','3592424',ident,INICIO+timedelta(seconds=secs),ph,temp,op,ot), 'R02'


class AtcTest(unittest.TestCase):
    def test_modelo_y_signo(self):
        c = Calibracion()
        self.assertEqual(c.aplicar(8.,25.),8.)
        self.assertEqual(c.aplicar(7.,35.),7.)
        self.assertLess(c.aplicar(8.,35.),8.)
        self.assertGreater(c.aplicar(6.,35.),6.)
        self.assertAlmostEqual(Calibracion(20.,6.8).aplicar(8.,35.),6.8+1.2*293.15/308.15)
        for setting in ((-273.15,7.),(float('inf'),7.),(25.,15.),(25.,float('nan'))):
            with self.assertRaises(ValueError):
                Calibracion(*setting)
        for ph,t in ((8.,-274.),(8.,float('nan')),(float('inf'),25.),(15.,25.)):
            with self.assertRaises(ValueError):
                c.aplicar(ph,t)

    def test_origenes_validez_corte_y_continuidad(self):
        muestras=[med(1,0),med(2,30,ph=7.1),med(3,60,ot='INVALIDO'),med(4,90),
                  med(5,120,ph=0),med(6,150),med(7,180),med(8,210,op='SIM'),
                  med(9,240),med(10,300),med(11,360),med(12,420)]
        end = INICIO+timedelta(seconds=420)
        cfg=dict(trial='E02', reservoir='R02', channel='3592424',start=INICIO.isoformat(),end=end.isoformat(),
                 entry_ranges=[[1,10],[12,12]],interventions=[dict(start=muestras[4][0].fecha.isoformat(),
                     end=muestras[5][0].fecha.isoformat(),label='Profundidad')])
        result=preparar(muestras,cfg,Calibracion(),.05)
        assert result
        self.assertEqual(result['estados'],dict(valido=7,intervencion=1,temperatura_invalida=1,ph_invalido=1))
        self.assertEqual(result['tramos']['Profundidad'],1)
        self.assertEqual(result['cambios']['n'],2)
        self.assertEqual(len(result['cambios']['eventos']),1)
        self.assertEqual(result['cambios']['eventos'][0]['entry_id_fin'],2)
        self.assertEqual(result['estadisticos'][0]['n'],result['estadisticos'][1]['n'])
        self.assertEqual(list(result['ciclos'])[0]['n'],7)

    def test_rangos_con_empates_y_sin_variacion(self):
        self.assertEqual(rangos_medios([3,1,1,2]),[4,1.5,1.5,3])
        self.assertAlmostEqual(spearman([1,1,2,3],[3,3,2,1]),-1.)
        self.assertIsNone(spearman([1,1],[1,2]))

    def test_identidades_repetidas_y_datos_faltantes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'datos.csv'
            columns=('ensayo','reservorio','channel_id','entry_id','fecha_peru','pH','pH_origen','Temperatura','Temperatura_origen')
            row=('E02','R02','3592424',1,INICIO.isoformat(),'7.2','REAL','','INVALIDO')
            with path.open('w',newline='') as f:
                csv.writer(f).writerows((columns,row,row))
            samples=leer_csv(path)
            self.assertEqual(len(samples),1)
            self.assertIsNone(samples[0][0].temperatura)
            with path.open('a',newline='') as f:
                csv.writer(f).writerow((*row[:-2],25,'REAL'))
            with self.assertRaisesRegex(ValueError,'contradictorio'):
                leer_csv(path)
