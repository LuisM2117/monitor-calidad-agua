import json
from hashlib import sha256
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from analizar import analyze, parse_time, read_archive
from canales import parse_catalog
from preparar_sitio import WEB_ASSETS, build_assets, build_live, revisar_publicacion


class CanalesTest(unittest.TestCase):
    def test_publicacion_referencia_hashes_reproducibles_y_migra_html_anterior(self):
        with tempfile.TemporaryDirectory() as folder, patch('preparar_sitio.get_plotlyjs',return_value='/* Plotly */'):
            root = Path(folder)
            source = root/'web'
            source.mkdir()
            (source/'index.html').write_text(' '.join(f'"{name}"' for name in WEB_ASSETS),encoding='utf-8')
            for name in WEB_ASSETS:
                (source/name).write_text(name,encoding='utf-8')
            renders = []
            for name in ['v1','v1-repeat','v2']:
                if name=='v2':
                    (source/'app.js').write_text('interfaz nueva',encoding='utf-8')
                target = root/name
                target.mkdir()
                build_assets(target,source)
                html = (target/'index.html').read_text(encoding='utf-8')
                paths = {p.name for p in (target/'assets').iterdir()}
                self.assertEqual(len(paths),len(WEB_ASSETS))
                for p in paths:
                    self.assertIn(f'"assets/{p}"',html)
                    self.assertIn(sha256((target/'assets'/p).read_bytes()).hexdigest()[:16],p)
                self.assertIn('location.replace(url)',(target/'app.js').read_text(encoding='utf-8'))
                renders.append(paths)
            self.assertEqual(renders[0],renders[1])
            self.assertEqual(len(renders[1]^renders[2]),2)
            self.assertTrue(all(name.startswith('app.') for name in renders[1]^renders[2]))

    def test_publicacion_con_ids_repetidos_y_canal_vacio(self):
        keys = {'3592424':'A'*16,'3600001':'B'*16,'3600002':'C'*16}
        args = SimpleNamespace(start=None,end='2026-12-04 12:00:00',hours=None,verify_latest=True)

        def download(channel,key,start,end,**kwargs):
            self.assertEqual(key, keys[channel])
            self.assertLess(start, parse_time('2026-11-01'))
            if channel == '3600002':
                return []
            sample = {'entry_id':1,'created_at':'2026-11-01T12:00:00-05:00',
                      'field1':'6.8' if channel=='3592424' else '7.2',
                      'status':'ENS=ENS-001;RES=RES-001;PH=REAL'}
            if channel == '3592424':
                return [sample,sample]
            return [sample,sample]

        def last(channel,key):
            return {'entry_id':2,'created_at':'2026-12-03T16:15:00-05:00',
                    'field1':'6.8','status':'PH=REAL'} if channel=='3592424' else {
                        'entry_id':1,'created_at':'2026-11-01T12:00:00-05:00','field1':'7.2'}

        with (
            tempfile.TemporaryDirectory() as folder,
            patch.dict(os.environ,{},clear=True),
            patch('preparar_sitio.catalog',return_value=keys),
            patch('preparar_sitio.download',download),
            patch('preparar_sitio.fetch_latest',side_effect=last) as latest,
        ):
            output = Path(folder)
            manifest,total,secrets = build_live(output,args)
            self.assertEqual(total,3)
            self.assertEqual(latest.call_count,2)
            self.assertFalse(manifest['channels'][2]['available'])
            for channel in manifest['channels'][:2]:
                location = output/channel['path']
                data = json.loads((location/'resumen_dashboard.json').read_text(encoding='utf-8'))
                self.assertEqual(data['mediciones'][0]['entry_id'],1)
                self.assertEqual(data['mediciones'][0]['channel_id'],channel['id'])
                if channel['id']=='3592424':
                    classified = data['mediciones'][1]
                    self.assertEqual((classified['ensayo'],classified['reservorio'],classified['entry_id']),('E02','R02',2))
                feed = read_archive(location/'datos_limpios.csv')
                with self.assertRaisesRegex(ValueError,'otro canal'):
                    analyze(feed,parse_time('2026-11-01'),parse_time('2026-11-02'),30,output/'err','1')
            revisar_publicacion((p for p in output.rglob('*') if p.is_file()),secrets)

    def test_catalogo_privado_rechaza_ids_no_canonicos(self):
        for channel in ('0','03592424','4294967296','3592424/feeds'):
            with self.subTest(channel=channel), self.assertRaises(ValueError):
                parse_catalog(json.dumps({channel:'A'*16}))


if __name__ == '__main__':
    unittest.main()
