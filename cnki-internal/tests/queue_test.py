"""Local checks for RIS selection, PDF identity and interrupted downloads."""
import importlib.util, json, subprocess, sys, tempfile, unittest
from unittest.mock import patch
from pathlib import Path
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject, DictionaryObject

SCRIPT=Path(__file__).resolve().parents[1]/'scripts'/'queue.py'
spec=importlib.util.spec_from_file_location('local_cnki_queue', SCRIPT)
q=importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
RIS="""TY  - JOUR
ID  - C01
TI  - Pump Head
AU  - Wang
JO  - Packaging
PY  - 2026
LA  - zh
UR  - https://www.cnki.com.cn/Article/CJFDTotal-TEST202601.htm
ER  -
"""
def make_pdf(path, title='Pump Head', author='Wang', pages=2):
    writer=PdfWriter()
    font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
    for idx in range(pages):
        p=writer.add_blank_page(width=550,height=760)
        p[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
        stream=DecodedStreamObject()
        stream.set_data(f'BT /F1 14 Tf 20 700 Td ({title} {author} {idx}) Tj ET'.encode())
        p[NameObject('/Contents')]=writer._add_object(stream)
    writer.write(str(path))

class TestQueue(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.ris=self.root/'test.ris'; self.src=self.root/'in.pdf'
        self.ris.write_text(RIS+RIS+RIS.replace('LA  - zh','LA  - en').replace('filename','notid').replace('CJFDTotal-','ignore-'),encoding='utf8')
        self.it=list(q.read_ris(self.ris))[0]
    def cli(self,*args,check=True):
        a=subprocess.run([sys.executable,str(SCRIPT),*args,'--out',str(self.root)],capture_output=True,text=True)
        if not check:return a.returncode
        self.assertEqual(a.returncode,0,a.stderr)
        return json.loads(a.stdout)
    def test_ris(self):
        self.assertEqual(len(list(q.read_ris(self.ris))),1)
        self.assertEqual(self.it['cnki'],'TEST202601')
        self.assertEqual(self.it['year'],'2026')
    def test_join_sparse_records_without_losing_conflicting_ids(self):
        bare=RIS.replace('CJFDTotal-','noid-')
        other=RIS.replace('TEST202601','TEST202602')
        self.ris.write_text(bare+RIS+other+RIS)
        items=list(q.read_ris(self.ris))
        self.assertEqual([i['cnki'] for i in items],['TEST202601','TEST202602'])
        self.assertEqual(len({i['code'] for i in items}),2)
    def test_doi_dedup_preserves_first_code(self):
        a=RIS.replace('ER  -','DO  - https://doi.org/10.1234/Test.44\nER  -')
        b=a.replace('https://doi.org/10.1234/Test.44','10.1234/test.44').replace('CJFDTotal-','noid-').replace('2026','2025').replace('C01','C02')
        self.ris.write_text(a+b)
        items=list(q.read_ris(self.ris))
        self.assertEqual([(x['code'],x['doi']) for x in items],[('C01','10.1234/Test.44')])
    def test_exclusive_lease_stop_reclaim(self):
        self.cli('init','--ris',str(self.ris))
        token=self.cli('begin')['lease']
        self.assertEqual(self.cli('begin')['state'],'busy')
        self.assertEqual(self.cli('retry','--code','C01')['state'],'busy')
        self.assertEqual(self.cli('heartbeat','--lease',token)['state'],'running')
        self.assertEqual(self.cli('end','--lease','other')['state'],'lease_lost')
        self.assertEqual(self.cli('stop')['state'],'stopping')
        self.assertEqual(self.cli('mark','--code','C01','--state','waiting_download','--lease',token)['state'],'stopped')
        self.assertEqual(self.cli('next','--lease',token)['state'],'stopped')
        self.assertEqual(self.cli('end','--lease',token)['state'],'released')
        self.assertEqual(self.cli('next')['status'],'pending')
        expired=self.cli('begin')['lease']
        (self.root/'.cnki-run.json').write_text(json.dumps(dict(lease=expired,until=0)))
        current=self.cli('begin')['lease']
        self.assertNotEqual(current,expired)
        self.assertEqual(self.cli('heartbeat','--lease',expired)['state'],'lease_lost')
        self.assertEqual(self.cli('end','--lease',current)['state'],'released')
    def test_durable_pending_receipt_and_known_nonclick(self):
        self.cli('init','--ris',str(self.ris))
        token=self.cli('begin')['lease']
        args=['mark','--code','C01','--lease',token,'--state']
        self.cli(*args,'waiting_download','--tab','t-1')
        self.assertNotEqual(self.cli(*args,'waiting_download',check=False),0)
        self.assertEqual(self.cli('next','--lease',token)['status'],'waiting_download')
        self.cli(*args,'interrupted','--unclicked')
        self.assertNotIn('submittedAt',self.cli('next','--lease',token))
        t=self.cli(*args,'waiting_download','--tab','t-1')['submittedAt']
        self.cli(*args,'captcha_required','--tab','t-2')
        self.cli('end','--lease',token)
        it=self.cli('next')
        self.assertEqual((it['submittedAt'],it['pauseTab'],it['submittedTab']),(t,'t-2','t-1'))
        make_pdf(self.src)
        self.assertNotIn('submittedTab',self.cli(*self.receive()))
    def test_idle_report_not_modified(self):
        self.cli('init','--ris',str(self.ris))
        before=(self.root/'queue.json').stat().st_mtime_ns
        lease=self.cli('begin')['lease']
        self.cli('summary','--lease',lease)
        self.cli('next','--lease',lease)
        self.cli('end','--lease',lease)
        self.assertEqual(before,(self.root/'queue.json').stat().st_mtime_ns)
    def receive(self,host='kns.cnki.net',size=None):
        return ('accept','--code','C01','--file',str(self.src),'--source','cnki','--host',host,
                '--bytes',str(self.src.stat().st_size if size is None else size),'--received','2026-12-16T12:33:09.321Z')
    def test_only_official_receipts(self):
        self.cli('init','--ris',str(self.ris))
        make_pdf(self.src)
        for bad in ['notcnki.net','cnki.net.example.org','kns.cnki.net:443','login@cnki.net','example.org']:
            self.assertNotEqual(self.cli(*self.receive(bad),check=False),0)
        self.assertNotEqual(self.cli(*self.receive(size=1),check=False),0)
        self.assertNotEqual(self.cli('accept','--code','C01','--file',str(self.src),'--source','cnki',check=False),0)
        self.assertNotEqual(self.cli('init','--ris',str(self.ris),'--existing',str(self.root),check=False),0)
        self.assertEqual(self.cli('summary')['remaining'],['C01'])
        self.assertFalse((self.root/'原文').exists())
    def test_no_legacy_queue_reuse(self):
        path=self.root/'queue.json'
        path.write_text(json.dumps({'version':1,'items':[self.it]}))
        content=path.read_bytes()
        self.assertNotEqual(self.cli('next',check=False),0)
        self.assertEqual(path.read_bytes(),content)
    def test_missing_receipt_excluded(self):
        self.cli('init','--ris',str(self.ris))
        make_pdf(self.src)
        rec=self.cli(*self.receive('x.cnki.com.cn'))
        self.assertEqual(rec['status'],'ok')
        self.assertEqual(rec['downloadHost'],'x.cnki.com.cn')
        path=self.root/'queue.json'
        v=json.loads(path.read_text())
        del v['items'][0]['downloadHost']
        path.write_text(json.dumps(v))
        self.assertEqual(self.cli('next')['status'],'stale')
    def test_bad_content(self):
        for content,expected in [(b'<form>please log in</form>','invalid_file'),(b'%PDF-1.6 damaged','invalid_file'),(b'CAJ123456','unsupported_format')]:
            self.src.write_bytes(content)
            self.assertEqual(q.check_pdf(self.src,self.it)[0],expected)
    def test_identity(self):
        for kwargs in [dict(title='Other Title'),dict(author='Lee'),dict(pages=1)]:
            make_pdf(self.src,**kwargs)
            self.assertEqual(q.check_pdf(self.src,self.it)[0],'review')
    def test_preserve_collision(self):
        make_pdf(self.src)
        (self.root/'原文').mkdir()
        original=self.root/'原文'/'C01_Pump Head.pdf'
        original.write_bytes(b'protected')
        q.publish_file(self.root,self.it,self.src)
        self.assertEqual(self.it['status'],'ok')
        self.assertEqual(original.read_bytes(),b'protected')
        self.assertTrue(self.it['file'].endswith('_2.pdf'))
        q.publish_file(self.root,self.it,self.src)
        self.assertEqual(len(list(original.parent.glob('*.pdf'))),2)
    def test_stale(self):
        make_pdf(self.src)
        q.publish_file(self.root,self.it,self.src)
        self.it.update(source='cnki',downloadHost='kns.cnki.net',receivedAt='2026-12-16T08:00:00Z',receivedBytes=self.src.stat().st_size)
        self.assertEqual(self.it['status'],'ok')
        (self.root/self.it['file']).write_bytes(b'changed')
        q.check_existing(self.root,[self.it])
        self.assertEqual(self.it['status'],'stale')
        self.assertNotIn('sha256',self.it)
    def test_resume_after_interruption(self):
        self.cli('init','--ris',str(self.ris))
        self.assertNotEqual(self.cli('mark','--code','C01','--state','ok',check=False),0)
        self.cli('mark','--code','C01','--state','login_required')
        self.assertEqual(self.cli('next')['code'],'C01')
        self.cli('mark','--code','C01','--state','waiting_download')
        self.assertIsNone(self.cli('next'))
        self.assertEqual(self.cli('summary')['remaining'],['C01'])
        make_pdf(self.src)
        saved=self.cli(*self.receive())
        self.assertEqual(saved['pages'],2)
        self.assertEqual(self.cli('summary')['remaining'],[])
        self.assertIsNone(self.cli('next'))
    def test_list_conflict(self):
        self.cli('init','--ris',str(self.ris))
        self.ris.write_text(RIS.replace('C01','C02'))
        self.assertNotEqual(self.cli('init','--ris',str(self.ris),check=False),0)
        self.assertEqual(self.cli('next')['code'],'C01')
    def test_review_keeps_file_and_wrong_hash_is_rejected(self):
        self.cli('init','--ris',str(self.ris))
        make_pdf(self.src,title='Different paper')
        reviewed=self.cli(*self.receive())
        self.assertEqual(reviewed['status'],'review')
        self.assertEqual(q.sha(self.root/reviewed['reviewFile']),q.sha(self.src))
        self.assertNotEqual(self.cli('confirm-visual','--code','C01','--sha256','wrong',check=False),0)
        self.assertEqual(self.cli('summary')['remaining'],['C01'])
    def test_local_scan_checks_reference_and_first_author(self):
        self.it['doi']='10.0000/test'
        writer=PdfWriter()
        for _ in range(2):writer.add_blank_page(width=100,height=150)
        writer.write(str(self.src))
        with patch.object(q,'ocr_page',return_value=q.norm('Pump Head Wang')):
            self.assertEqual(q.check_pdf(self.src,self.it)[0],'review')
        with patch.object(q,'ocr_page',return_value=q.norm('Pump Head Wang 10.0000/test')):
            self.assertEqual(q.check_pdf(self.src,self.it)[0],'ok')
            self.assertEqual(self.it['verification'],'ocr')

if __name__=='__main__':unittest.main()

