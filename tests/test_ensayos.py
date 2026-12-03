import csv
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from analizar import analyze, parse_time
from ensayos import cargar


class EnsayosTest(unittest.TestCase):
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
