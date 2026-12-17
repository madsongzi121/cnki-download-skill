"""RIS -> durable full-text queue. No network, no credentials or signed links."""
import argparse, collections, hashlib, json, os, re, sys, tempfile, unicodedata, subprocess
import secrets, time
from pathlib import Path
from urllib.parse import quote
from datetime import datetime, timezone

STATUS = {
    'pending':'待下载', 'login_required':'需机构登录', 'captcha_required':'需人工验证',
    'access_denied':'未获授权或需付费', 'not_found':'未找到', 'mismatch':'题录不符或不唯一',
    'no_pdf':'没有可确认的 PDF 入口', 'download_not_confirmed':'未确认新文件',
    'invalid_file':'下载内容不是完整 PDF', 'review':'文件待人工核对',
    'ok':'下载并核对通过', 'stale':'文件缺失或校验变化', 'interrupted':'中断待续',
    'unsupported_format':'知网原件为非 PDF 格式', 'waiting_download':'已提交，须先查下载记录',
    'origin_rejected':'下载来源无法确认为知网', 'rate_limited':'知网提示限流，整批已暂停'
}
OK={'ok'}
def official_host(host):
    return bool(isinstance(host,str) and re.fullmatch(r'(?:[a-z0-9-]+\.)*cnki\.(?:net|com\.cn)',host,re.I))
def valid_receipt(it):
    if it.get('source')!='cnki' or not official_host(it.get('downloadHost')):return False
    try:
        clock=datetime.fromisoformat(it['receivedAt'].replace('Z','+00:00'))
        return clock.tzinfo is not None and isinstance(it['receivedBytes'],int) and it['receivedBytes']>0
    except (KeyError,TypeError,ValueError,AttributeError):return False
READY={'pending','login_required','captcha_required','stale','interrupted'}
def stamp():return datetime.now(timezone.utc).isoformat(timespec='seconds')
def norm(s):return ''.join(x for x in unicodedata.normalize('NFKC',s).lower() if x.isalnum())
def shortname(s):return re.sub(r'[\\/:*?"<>|\x00-\x1f]','_',s)[:60].strip(' .')
def sha(f):
    h=hashlib.sha256()
    with f.open('rb') as src:
        for block in iter(lambda:src.read(1024*1024),b''):h.update(block)
    return h.hexdigest()
def atomic(f,txt):
    with tempfile.NamedTemporaryFile(mode='w',dir=f.parent,delete=False,encoding='utf8') as tmp:tmp.write(txt)
    os.replace(tmp.name,f)

def read_ris(file):
    by_key={};by_doi={};by_citation=collections.defaultdict(list)
    items=[];ids=set();row=collections.defaultdict(list)
    for line in file.read_text('utf-8-sig').splitlines():
        m=re.match(r'^([A-Z][A-Z0-9])\s+-\s?(.*)$',line)
        if not m:continue
        k,v=m.groups()
        if k!='ER':
            row[k].append(v.strip());continue
        fields=row;row=collections.defaultdict(list)
        def val(*keys):return next((fields[x][0] for x in keys if fields.get(x) and fields[x][0]),'')
        title=val('TI','T1');titlecode=norm(title)
        cn=re.search(r'(?:CJFDTotal-|知网编号\s*|filename=)([0-9A-Z_]{5,35})(?=\W|$)',' '.join(fields['UR']+fields['N1']),re.I)
        if not titlecode or not (cn or val('LA').lower() in ['zh','chi','zh-cn','zho','chinese','中文']):continue
        key=cn.group(1).upper() if cn else ''
        authors=fields['AU'] or fields['A1'];who=authors[0] if authors else ''
        year=re.search(r'(?:19|20)\d\d',val('PY','Y1'))
        yr=year.group(0) if year else ''
        journal=val('JO','JF','T2')
        doi=re.sub(r'^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)','',val('DO'),flags=re.I).strip()
        standard=doi.lower() if re.fullmatch(r'10\.\d{4,9}/\S+',doi) else ''
        citation=(titlecode,norm(who),norm(journal),yr)
        duplicate=(by_key.get(key) if key else None) or (by_doi.get(standard) if standard else None)
        if not duplicate:
            # Join a sparse RIS record to the richer one. Never guess between two conflicting IDs.
            compatible=[x for x in by_citation[citation]
                        if (all(citation) or (key==x['cnki'] and doi.lower()==x['doi'].lower())) and
                        (not key or not x['cnki'] or key==x['cnki']) and
                        (not doi or not x['doi'] or doi.lower()==x['doi'].lower())]
            if len(compatible)==1:duplicate=compatible[0]
        if duplicate:
            if not duplicate['cnki'] and key:duplicate['cnki']=key;by_key[key]=duplicate
            if not duplicate['doi'] and standard:duplicate['doi']=doi;by_doi[standard]=duplicate
            for k,v in [('author',who),('journal',journal),('year',yr)]:
                if not duplicate[k]:duplicate[k]=v
            continue
        code=val('ID')
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,36}',code) or code in ids:code='CN'+str(len(items)+1).zfill(3)
        while code in ids:code+='x'
        ids.add(code)
        item=dict(code=code,title=title,author=who,journal=journal,year=yr,cnki=key,doi=doi,
                  status='pending',url='https://kns.cnki.net/kns8s/defaultresult/index?kw='+quote('"'+title+'"',safe=''))
        items.append(item)
        if key:by_key[key]=item
        if standard:by_doi[standard]=item
        by_citation[citation].append(item)
    yield from items
def ocr_page(f):
    swift=Path('/usr/bin/swift')
    script=Path(__file__).with_name('scan.swift')
    if sys.platform!='darwin' or not swift.exists() or not script.is_file():return ''
    try:
        run=subprocess.run([str(swift),str(script),str(f.resolve()),'1'],capture_output=True,timeout=22,check=True)
        return norm(run.stdout.decode('utf8',errors='ignore'))
    except (OSError,subprocess.SubprocessError):return ''
def check_pdf(f,it):
    from pypdf import PdfReader
    if not f.is_file() or f.is_symlink() or f.stat().st_size>180*1024*1024:return 'invalid_file',0
    with f.open('rb') as s:
        head=s.read(8)
        if head.startswith((b'CAJ',b'HN',b'KDH ')):return 'unsupported_format',0
        if not head.startswith(b'%PDF-'):return 'invalid_file',0
        s.seek(max(0,f.stat().st_size-8192))
        if b'%%EOF' not in s.read():return 'invalid_file',0
        s.seek(0)
        try:
            r=PdfReader(s)
            n=len(r.pages)
            if not n:return 'invalid_file',0
            if n>5000:return 'review',n
            first=norm(r.pages[0].extract_text() or '')
            method='text'
            if not first and n>=2:
                first=ocr_page(f)
                method='ocr'
                if not first:
                    first=norm(r.pages[1].extract_text() or '')
                    method='second_page'
            _=r.pages[-1].mediabox
        except Exception:return 'review',0
    author=norm(it.get('author',''))
    title=norm(it['title'])
    if not title or title not in first or (author and author not in first) or n<2:return 'review',n
    if method=='ocr' and it.get('doi') and norm(it['doi']) not in first:return 'review',n
    it['verification']=method
    return 'ok',n
def save_copy(root,it,src,subdir,ext='.pdf'):
    final=root/subdir
    if final.is_symlink():raise ValueError('文件目录不能是符号链接')
    final.mkdir(exist_ok=True)
    digest=sha(src)
    base=it['code']+'_'+shortname(it['title'])
    with tempfile.NamedTemporaryFile(dir=final,delete=False) as tmp:
        tmpfile=Path(tmp.name)
        with src.open('rb') as inp:
            for block in iter(lambda:inp.read(1024*1024),b''):tmp.write(block)
    try:
        if sha(tmpfile)!=digest:raise ValueError('文件复制期间发生变化')
        for idx in range(1000):
            target=final/(base+('' if idx==0 else '_'+str(idx+1))+ext)
            try:os.link(tmpfile,target);break
            except FileExistsError:
                if not target.is_symlink() and target.is_file() and sha(target)==digest:break
        else:raise ValueError('同名冲突过多')
    finally:tmpfile.unlink(missing_ok=True)
    return target.relative_to(root).as_posix(),digest
def publish_file(root,it,src):
    result,n=check_pdf(src,it)
    if result!='ok':
        it.update(status=result,pages=n)
        if result in ('review','unsupported_format'):
            ext='.pdf' if result=='review' else '.caj'
            hold,digest=save_copy(root,it,src,'待核对',ext)
            it.update(reviewFile=hold,reviewHash=digest)
        return
    rel,digest=save_copy(root,it,src,'原文')
    it.update(status='ok',pages=n,sha256=digest,file=rel,verifiedAt=stamp())
def check_existing(root,items):
    changed=False
    for it in items:
        if it['status'] not in OK:continue
        f=root/it['file']
        if not valid_receipt(it) or f.resolve().parent!=root/'原文' or f.is_symlink() or not f.is_file() or f.stat().st_size!=it['receivedBytes'] or sha(f)!=it['sha256']:
            changed=True
            it.update(status='stale')
            for field in ('file','sha256','verifiedAt','pages','submittedAt','submittedTab','pauseTab','source','downloadHost','receivedAt','receivedBytes'):it.pop(field,None)
    return changed
def confirm_visual(root,it,args):
    """An explicit post-review receipt for a rendered scan. No automated callers."""
    from pypdf import PdfReader
    if not valid_receipt(it) or it['status']!='review' or not it.get('reviewFile'):raise ValueError('需要已留存且来源已确认的知网 PDF')
    f=root/it['reviewFile']
    if f.resolve().parent!=root/'待核对' or f.is_symlink():raise ValueError('复核路径不符')
    if not args.sha256 or args.sha256!=it['reviewHash'] or sha(f)!=args.sha256:raise ValueError('文件在复核期间有变化')
    for attr in ('title','author','doi'):
        if not it.get(attr) or norm(getattr(args,attr) or '')!=norm(it[attr]):raise ValueError('首页信息与题录不符')
    if not args.pages or args.pages<2 or args.pages!=it.get('pages') or len(PdfReader(f).pages)!=args.pages:raise ValueError('页数不符')
    rel,digest=save_copy(root,it,f,'原文')
    if digest!=args.sha256:raise ValueError('复制时散列变化')
    it.update(status='ok',verification='visual',sha256=digest,file=rel,verifiedAt=stamp())
def write_report(root,data):
    entries=data['items']
    data.update(updated=stamp(),counts=dict(collections.Counter(x['status'] for x in entries)))
    good=[i for i in entries if i['status'] in OK]
    lines=['# 中国知网官方渠道下载进度','',f"共 {len(entries)} 篇，已从知网下载并核对 {len(good)} 篇，尚缺 {len(entries)-len(good)} 篇。",'',
           '点题名打开知网检索。只有知网下载记录和本地 PDF 都核对通过的论文计入完成数。下载域名、时间、文件大小与 SHA-256 见 queue.json。其他渠道取得的文件不计入本表。','',
           '|编号|题名|刊年|当前状态|文件|下载域名|','|---|---|---|---|---|---|']
    for it in entries:
        link='['+str(it.get('pages',0))+' 页]('+quote(it.get('file',''))+')' if it['status'] in OK else ''
        if it['status'] in ('review','unsupported_format') and it.get('reviewFile'):link='[待核对文件]('+quote(it['reviewFile'])+')'
        if it['status'] in OK and it.get('verification')=='ocr':link+=' · 本机 OCR'
        if it['status'] in OK and it.get('verification')=='visual':link+=' · 人工核看'
        title=re.sub(r'[\[\]|<>]',' ',it['title'])
        host=it['downloadHost'] if valid_receipt(it) else ''
        lines.append(f"|{it['code']}|[{title}]({it['url']})|{it['year']}|{STATUS[it['status']]}|{link}|{host}|")
    atomic(root/'queue.json',json.dumps(data,ensure_ascii=False,indent=2)+'\n')
    atomic(root/'下载进度.md','\n'.join(lines)+'\n')
    atomic(root/'待下载题名.txt',''.join(i['title']+'\n' for i in entries if i['status'] not in OK))
def driver_lock(root,args):
    """Short commands hold flock. A renewable local lease spans the browser waits."""
    path=root/'.cnki-run.json'
    now=time.time()
    if path.is_symlink():raise ValueError('队列锁路径异常')
    active=json.loads(path.read_text()) if path.exists() else {}
    if active.get('until',0)<=now:active={}
    if args.op=='begin':
        if active:return {'state':'busy'}
        active={'lease':secrets.token_hex(16)}
    elif args.op=='stop':
        if not active:return {'state':'idle'}
        active['stop']=True
        atomic(path,json.dumps(active))
        return {'state':'stopping'}
    elif args.lease or args.op in ('heartbeat','end'):
        if not args.lease or active.get('lease')!=args.lease:return {'state':'lease_lost'}
        if args.op=='end':
            path.unlink()
            return {'state':'released'}
        if active.get('stop') and (args.op in ('heartbeat','next') or
                                   args.op=='mark' and args.state=='waiting_download'):
            return {'state':'stopped'}
    elif active and args.op not in ('summary','get','next'):
        return {'state':'busy'}
    else:return None
    active['until']=now+180
    atomic(path,json.dumps(active))
    if args.op=='begin':return {'state':'acquired','lease':active['lease']}
    if args.op=='heartbeat':return {'state':'running'}

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('op',choices=['init','next','mark','accept','summary','retry','get','confirm-visual',
                                  'begin','heartbeat','end','stop'])
    ap.add_argument('--lease')
    ap.add_argument('--tab')
    ap.add_argument('--unclicked',action='store_true')
    ap.add_argument('--source',choices=['cnki'])
    ap.add_argument('--host')
    ap.add_argument('--received')
    ap.add_argument('--bytes',type=int)
    for k in ['title','author','doi','sha256']:ap.add_argument('--'+k)
    ap.add_argument('--pages',type=int)
    for k in ['out','ris','code','file','state']:ap.add_argument('--'+k,required=k=='out')
    args=ap.parse_args()
    root=Path(args.out).resolve()
    root.mkdir(parents=True,exist_ok=True)
    # Serialize short read/modify/write transactions, even for simultaneous starts.
    if os.name=='posix':
        import fcntl
        fd=os.open(root,os.O_RDONLY)
        try:
            fcntl.flock(fd,fcntl.LOCK_EX)
            result=execute(root,args,ap)
        finally:os.close(fd)
    else:
        if args.op in ('begin','stop','heartbeat','end') or args.lease:ap.error('后台驱动需要 macOS 或 Linux 文件锁')
        result=execute(root,args,ap)
    print(json.dumps(result,ensure_ascii=False))

def execute(root,args,ap):
    path=root/'queue.json'
    new=not path.exists()
    if not new:data=json.loads(path.read_text('utf8'))
    elif args.op=='init' and args.ris:data={'version':2,'channel':'cnki','risHash':sha(Path(args.ris)),'items':list(read_ris(Path(args.ris)))}
    else:ap.error('请先 init')
    if data.get('channel')!='cnki' or data.get('version')!=2:ap.error('请选择知网专用队列，其他来源的旧队列保持原样')
    entries=data['items']
    if not entries:ap.error('RIS 中没有中文或知网题录')
    if args.tab and not re.fullmatch(r'[-a-zA-Z0-9_:.]{1,160}',args.tab):ap.error('无效的标签标识')
    if args.op in ('heartbeat','end','stop'):return driver_lock(root,args)
    if args.op!='begin':
        guard=driver_lock(root,args)
        if guard is not None:return guard
    # At batch boundaries verify all previously saved files. Avoid rehashing the
    # entire library for every mark/accept/next in a single exclusive run.
    dirty=new
    if not args.lease or args.op=='summary':
        dirty=check_existing(root,entries) or dirty
    if args.op=='init':
        if data['risHash']!=sha(Path(args.ris)):ap.error('目录已有其他清单，请换目录')
    if args.op in ('accept','mark','retry','get','confirm-visual'):
        it=next((i for i in entries if i['code']==args.code),None)
        if not it:ap.error('编号不存在')
        if args.op!='get' and it['status'] not in OK:
            dirty=True
            if args.op=='accept':
                receipt=dict(source=args.source,downloadHost=args.host,receivedAt=args.received,receivedBytes=args.bytes)
                if not valid_receipt(receipt) or not args.file:ap.error('需要知网浏览器下载记录')
                src=Path(args.file)
                if not src.is_file() or src.is_symlink() or src.stat().st_size!=args.bytes:ap.error('文件与知网下载记录不一致')
                publish_file(root,it,src)
                it.update(receipt)
                it.pop('pauseTab',None)
                it.pop('submittedTab',None)
            elif args.op=='confirm-visual':confirm_visual(root,it,args)
            elif args.op=='retry':
                it['status']='pending'
                for field in ('submittedAt','submittedTab','pauseTab','source','downloadHost','receivedAt','receivedBytes','reviewFile','reviewHash','pages'):it.pop(field,None)
            elif args.state in STATUS and args.state not in OK:
                if args.unclicked:
                    if it['status']!='waiting_download' or args.state!='interrupted':ap.error('只能撤销已证明未点击的提交准备')
                    it.pop('submittedAt',None)
                    it.pop('submittedTab',None)
                    it.pop('pauseTab',None)
                if args.state=='waiting_download' and it.get('submittedAt'):ap.error('本条已提交，请先核对回执')
                if args.tab:it['pauseTab']=args.tab
                it['status']=args.state
                if args.state=='waiting_download':
                    it['submittedAt']=datetime.now(timezone.utc).isoformat(timespec='milliseconds')
                    if args.tab:it['submittedTab']=args.tab
            else:ap.error('只有校验文件才能标记成功')
    if dirty or 'counts' not in data or not (root/'下载进度.md').exists() or not (root/'待下载题名.txt').exists():
        write_report(root,data)
    if args.op=='begin':return driver_lock(root,args)
    if args.op=='next':
        if args.lease:
            paused=next((i for i in entries if i['status'] in ('rate_limited','waiting_download','download_not_confirmed','login_required','captcha_required')),None)
            if paused:return paused
        result=next((i for i in entries if i['status'] in READY),None)
    elif args.op in ('accept','mark','retry','get','confirm-visual'):result=it
    else:result={'counts':data['counts'],'total':len(entries),'remaining':[i['code'] for i in entries if i['status'] not in OK]}
    return result
if __name__=='__main__':main()

