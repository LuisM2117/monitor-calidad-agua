import json
import math
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

from analizar import analyze, parse_time
from ensayos import cargar
from preparar_sitio import load_evidence
from simulacion import ORIGEN, reconstruir
from verificar import verify


INICIO = parse_time('2026-12-09T23:00:00-05:00')


def sample(seconds, entry=1, ph=7.1, temp=25):
    stamp = INICIO + timedelta(seconds=seconds)
    return {'_t':stamp,'channel_id':'3592424','entry_id':entry,'fecha_peru':stamp.isoformat(),
            'pH':ph,'pH_origen':'REAL','Temperatura':temp,'Temperatura_origen':'REAL',
            'ORP':None,'ORP_origen':'INVALIDO','Turbidez':None,'Turbidez_origen':'INVALIDO'}


class SimulacionTest(unittest.TestCase):
    def test_formulas_analiticas_y_cruces(self):
        rows = [sample(i*30,i) for i in range(8641)]
        values = list(reconstruir(rows,INICIO,30))
        self.assertEqual(values,list(reconstruir(rows,INICIO,30)))
        for i in (0,20,1000,4000,8640):
            hours=i/120
            self.assertAlmostEqual(values[i]['ORP'],450+300*math.exp(-.015*hours),places=9)
            self.assertAlmostEqual(values[i]['Turbidez'],1.4+5.6*math.exp(-.025*hours),places=9)
        for field,ref,hours in [('ORP',650,27.031),('Turbidez',5,17.673)]:
            i=next(i for i,p in enumerate(values) if p[field]<=ref)
            self.assertLess((i-1)/120,hours)
            self.assertGreaterEqual(i/120,hours)

    def test_cadencia_irregular_nulos_temperatura_y_ph(self):
        rows=[sample(6),sample(36,2,6.9,30),sample(61,3,None,28),
              sample(61,4,7.1,28),sample(95,5,7.1,None),sample(120,6),sample(220,7)]
        a,b,c,d,e,f,g=reconstruir(rows,INICIO,30)
        self.assertAlmostEqual(a['ORP'],450+300*math.exp(-.015*6/3600))
        self.assertGreater(b['ORP'],a['ORP'])
        self.assertIsNone(c['ORP'])
        self.assertEqual(c['Turbidez'],d['Turbidez'])
        self.assertIsNone(e['Turbidez'])
        self.assertEqual(f['intervalo_omitido_s'],25)
        self.assertEqual(g['intervalo_omitido_s'],100)
        self.assertEqual(f['Turbidez'],g['Turbidez'])
        self.assertEqual(f['ORP'],g['ORP'])

    def test_prefijo_del_ensayo_sidecar_y_exportaciones(self):
        feeds=[]
        for i in range(-1,8):
            r=sample(i*30+6,i+2)
            feeds.append(dict(entry_id=r['entry_id'],created_at=r['fecha_peru'],
                             field1=r['pH'],field2=622 if i in (-1,2) else None,field4=r['Temperatura'],
                             status='PH=REAL;ORP='+('SIM' if i in (-1,2) else 'INV')+';TEMP=REAL'))
        end=INICIO+timedelta(minutes=4)
        late=INICIO+timedelta(minutes=1)
        kwargs={'channel':'3592424','public':True,'trial_catalog':cargar(publicar=True)}
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)
            total=analyze(feeds,INICIO-timedelta(minutes=1),end,30,path/'all',**kwargs)
            part=analyze(feeds,late,end,30,path/'part',**kwargs)
            unavailable=analyze(feeds[4:],late,end,30,path/'late',**kwargs)
            self.assertNotIn('sim_modelo_python',unavailable)
            self.assertEqual(part['sim_modelo_python'],[r for r in total['sim_modelo_python']
                             if parse_time(r['fecha_peru'])>=late])
            self.assertEqual(part['mediciones'][0]['ORP'],622)
            self.assertIsNone(part['sim_modelo_python'][0]['ORP'])
            self.assertEqual(total['mediciones'][0]['ORP_origen'],'SIM')
            self.assertTrue(any(r['origen']==ORIGEN for r in part['series']))
            self.assertTrue(list((path/'part').glob('*SIM_MODELO_PYTHON.png')))
            self.assertEqual(verify(path/'part'),part)
            altered=path/'part'/'resumen_dashboard.json'
            part['sim_modelo_python'][0]['ORP']=700
            altered.write_text(json.dumps(part),encoding='utf-8')
            with self.assertRaises(ValueError):
                verify(path/'part')

    def test_evidencia_actual_y_anterior(self):
        evidence=load_evidence(Path(__file__).resolve().parents[1]/'evidencia_investigacion.json')
        current=[r for r in evidence if not r.get('historical')]
        self.assertEqual([r['id'] for r in current],[f'IVI{i}' for i in range(1,9)])
        self.assertEqual([r['result'] for r in current],
                         [.11047,.002408,'1,354–1,862','3,95 y 3,70',.792916,35.73,243.412,.033293])
        self.assertEqual(next(r['result'] for r in evidence if r.get('historical') and r['id']=='IVI1'),.03699)
