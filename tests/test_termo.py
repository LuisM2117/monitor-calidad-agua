import math
import os
import subprocess
import unittest

from analizar import extension_termica, parse_time
from ensayos import Clasificacion
from termo import CADENCIA, Estado, reconstruir, viscosidad

UTC = 1796332380


class TermoTest(unittest.TestCase):
    def test_72_horas_y_limites_de_ruido(self):
        for escenario,inicial in [('sedimentacion',7),('incorporacion',3)]:
            estado = Estado(u=inicial)
            muestras = []
            for t in range(0,72*3600+1,CADENCIA):
                orp,ntu,_,_ = estado.actualizar(UTC+t,7.1,25,escenario)
                horas = t/3600
                self.assertAlmostEqual(estado.k,.015*horas,places=11)
                self.assertLessEqual(abs(orp-(450+300*math.exp(-.015*horas))),2+1e-10)
                eq = 1.4 if inicial==7 else 7
                self.assertAlmostEqual(estado.u,eq+(inicial-eq)*math.exp(-.025*horas),places=10)
                self.assertLessEqual(abs(ntu-estado.u),.05+1e-12)
                muestras.append((orp,ntu))
            self.assertGreater(muestras[0][0],650)
            self.assertLess(muestras[-1][0],650)
            self.assertEqual(muestras[0][1]>5,inicial==7)
            self.assertEqual(muestras[-1][1]<5,inicial==7)

    def test_temperaturas_del_inicio_y_pausa(self):
        e = Estado()
        e.actualizar(UTC,7.1,15)
        e.actualizar(UTC+30,7.1,35)
        e.actualizar(UTC+60,7.1,30)
        self.assertAlmostEqual(e.k,.015*(.5+2)/120)
        u = 7
        for temp in (15,35):
            ks = .025*viscosidad(25)/viscosidad(temp)
            eq = .6+.02/ks
            u = eq+(u-eq)*math.exp(-ks/120)
        self.assertAlmostEqual(e.u,u)
        estado = e.k,e.u
        self.assertTrue(e.actualizar(UTC+120,7.1,None)[2])
        self.assertTrue(e.actualizar(UTC+150,7.1,25)[2])
        self.assertEqual((e.k,e.u),estado)

    def test_caida_y_nernst(self):
        e = Estado()
        orp,_,_,_ = e.actualizar(UTC,7.1,25)
        otra,_,_,_ = Estado().actualizar(UTC,7,25)
        self.assertAlmostEqual(otra-orp,100*2.303*8.314462618*298.15/96485.33212)
        for t,ph in [(30,6.3),(60,6.2)]:
            orp,ntu,_,revision = e.actualizar(UTC+t,ph,25)
            self.assertTrue(revision)
            self.assertIsNone(orp)
            self.assertIsNotNone(ntu)
        self.assertFalse(e.actualizar(UTC+90,6.25,25)[3])
        self.assertEqual(e.ph,6.25)

    def test_retro_termina_antes_del_primer_registro_fisico(self):
        rows = [
            {'fecha_peru':f'2026-12-03T16:13:{s:02}-05:00','entry_id':i,'channel_id':'3592424',
             'pH':7.1,'pH_origen':'REAL','Temperatura':25,'Temperatura_origen':'REAL',
             'ORP_origen':'SIM','Turbidez_origen':'SIM','termico_esp32':i==2}
            for i,s in enumerate([0,30,45,59])]
        retro,state = reconstruir(rows,parse_time)
        self.assertEqual([r['entry_id'] for r in retro],[0,1])
        self.assertEqual(state['utc'],int(parse_time(rows[1]['fecha_peru']).timestamp()))
        self.assertEqual(rows[2]['ORP_origen'],'SIM')
        rows[1]['termico_previo_usb'] = True
        retro,state = reconstruir(rows,parse_time)
        self.assertEqual([r['entry_id'] for r in retro],[0])

    def test_extension_96_horas_continua_estado_sin_cambiar_e02(self):
        from datetime import timedelta
        first = parse_time('2026-12-03T16:13:00-05:00')
        finish = first + timedelta(hours=72)
        rows = []
        for i in range(96*120):
            t = first + timedelta(seconds=i*30)
            rows.append({'_t':t,'fecha_peru':t.isoformat(),'entry_id':i+1,'channel_id':'3592424',
                         'pH':7.1,'pH_origen':'REAL','Temperatura':24+i%11/10,'Temperatura_origen':'REAL',
                         'ORP_origen':'SIM','Turbidez_origen':'SIM','status':'RES=RES-001',
                         'ensayo':'E02' if t<finish else 'ENS-001','reservorio':'R02' if t<finish else 'RES-001'})
        official,after = rows[:72*120],rows[72*120:]
        retro,state = reconstruir(official,parse_time)
        classification = Clasificacion([], '3592424')
        extended = extension_termica(rows,official,retro,state,finish,classification)
        all_values,_ = reconstruir(rows,parse_time)
        self.assertEqual(retro+extended,all_values)
        restarted,_ = reconstruir(after,parse_time)
        self.assertNotEqual(extended[0]['ORP_SIM_TERMO_RETRO'],restarted[0]['ORP_SIM_TERMO_RETRO'])
        after[3]['status'] = 'RES=RES-002'
        self.assertEqual(extension_termica(rows,official,retro,state,finish,classification),extended[:3])
        after[1]['termico_esp32'] = True
        self.assertEqual(extension_termica(rows,official,retro,state,finish,classification),extended[:1])

    @unittest.skipUnless(os.getenv('TERMO_CPP'),'requiere el ejecutable nativo de paridad')
    def test_paridad_cpp(self):
        datos = [(UTC+i*30,7.15+math.sin(i/100),22+5*math.cos(i/370)) for i in range(8641)]
        datos[2:9] = [(UTC+i*30,ph,t) for i,ph,t in [
            (2,None,30),(3,7,None),(4,7,25),(6,6.3,30),(7,6.29,29),(8,6.2,25),(9,7.1,27)]]
        def v(x):
            return 'nan' if x is None else str(x)
        for code,escenario in enumerate(('sedimentacion','incorporacion')):
            e = Estado(u=7 if code==0 else 3)
            output = subprocess.run([os.environ['TERMO_CPP']],check=True,capture_output=True,text=True,
                                    input=f'{code} 10\n'+'\n'.join(' '.join(map(v,row)) for row in datos)).stdout.splitlines()
            self.assertEqual(len(output),len(datos))
            for row,result in zip(datos,output):
                py = (*e.actualizar(*row,escenario,10),e.k,e.u)
                for a,b in zip(py,map(float,result.split())):
                    self.assertTrue(math.isnan(b) if a is None else math.isclose(a,b,abs_tol=2e-10))
