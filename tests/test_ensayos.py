import csv
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from analizar import analyze, parse_time
from ensayos import cargar


class EnsayosTest(unittest.TestCase):
    def test_publicacion_arranca_con_E02_y_admite_edicion_del_panel(self):
        with patch('ensayos.read_control',return_value=None):
            item, e04 = cargar(remoto=True,publicar=True)
        self.assertEqual((item['trial'],item['reservoir'],item['channel']),('E02','R02','3592424'))
        self.assertEqual((item['end']-item['start']).total_seconds(),72*3600)
        self.assertEqual((e04['trial'],e04['simulation']),('E04','tesis_v1'))
        update = {**item,'start':'2026-12-03T16:14:00-05:00','end':item['end'].isoformat(),
                  'plannedEnd':item['plannedEnd'].isoformat()}
        with patch('ensayos.read_control',return_value=[update]):
            revised, _ = cargar(remoto=True,publicar=True)
        self.assertEqual(revised['start'].minute,14)

    def test_catalogo_worker_conserva_modelo_configurado(self):
        with patch('ensayos.read_control',return_value=None):
            e04 = cargar(remoto=True,publicar=True)[1]
        update = {k:v.isoformat() if hasattr(v,'isoformat') else v
                  for k,v in e04.items() if k!='simulation'}
        with patch('ensayos.read_control',return_value=[update]):
            self.assertEqual(cargar(remoto=True,publicar=True)[0]['simulation'],'tesis_v1')

    def test_ensayo_retrospectivo_estable_y_fin_exclusivo(self):
        item = dict(trial='E02',reservoir='R02',channel='3592424',kind='history',
                    start='2026-12-03T16:13:00-05:00',end='2026-12-06T16:13:00-05:00')
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            (path/'trials.json').write_text(json.dumps([item]),encoding='utf-8')
            times = [item['end'],item['start'],'2026-12-03T16:12:59-05:00']
            feeds = [dict(entry_id=i+1,created_at=t,field1=7,status='ENS=ENS-001;RES=RES-001;PH=REAL')
                     for i,t in enumerate(times)]
            analyze(feeds,parse_time('2026-12-03'),parse_time('2026-12-07'),30,path,'3592424',
                    public=True,trial_catalog=cargar(path/'trials.json'))
            with (path/'datos_limpios.csv').open(encoding='utf-8-sig',newline='') as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual([(r['entry_id'],r['ensayo']) for r in rows],[('3','E01'),('2','E02'),('1','E01')])
