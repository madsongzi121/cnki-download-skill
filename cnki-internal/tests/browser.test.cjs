// node --test tests/*.cjs (jsdom 26). No network or credentials needed.
const test=require('node:test'), assert=require('node:assert/strict');
const {JSDOM}=require('jsdom'), fs=require('node:fs'), path=require('node:path');
const script=fs.readFileSync(path.join(__dirname,'../assets/知网批量下载助手.user.js'),'utf8');
const url='https://kns.cnki.net/kns8s/defaultresult/index?kw=demo';
const wanted={title:'手部精细动作',author:'王某',journal:'包装工程',year:'2026',cnki:'BZGC2026001'};
const row='<table><tbody><tr><td class="name"><a class="fz14" href="/kcms/detail/1">手部精细动作</a></td>'+
    '<td class="author">王某，刘某</td><td class="source">包装工程</td><td class="date">2026-02-01</td>'+
    '<td class="operat"><a class="downloadlink" data-filename="BZGC2026001" href="/download/pdf" target="_blank" title="PDF下载">下载</a></td></tr></tbody></table>';
const detail='<div class="operate-btn"><a id="pdfDown" href="/download/file">PDF下载</a></div>';
const pdf=new Blob(['%PDF-1.7\n','_'.repeat(1300),'\n%%EOF']);
function setup(t,html=row){
    const dom=new JSDOM('<!doctype html><html lang="zh"><body>'+html+'</body></html>',{url,runScripts:'outside-only',pretendToBeVisual:true});
    const w=dom.window,d=w.document;
    t.after(()=>{w.endObserver?.();w.close()});
    const mem=new Map([['cnki_lang','zh']]),requests=[],queue=[],files=[],pops=[];
    w.HTMLElement.prototype.getClientRects=()=>[{}];
    w.HTMLElement.prototype.getBoundingClientRect=()=>({width:30,height:20,left:4,right:34,top:20,bottom:40});
    Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this.textContent}});
    w.GM_getValue=(k,v)=>mem.get(k)??v;
    w.GM_setValue=(k,v)=>mem.set(k,v);
    w.URL.createObjectURL=()=> 'blob:unit-test';w.URL.revokeObjectURL=()=>{};
    w.GM_openInTab=(url,opts)=>{const tab={url,opts};pops.push(tab);return tab;};
    w.GM_download=opts=>{files.push(opts);queueMicrotask(()=>opts.onload());};
    w.GM_xmlhttpRequest=opts=>{
        requests.push(opts);const value=queue.shift();
        if(value!=='hang')queueMicrotask(()=>{if(!value)return opts.onerror();
            opts.onload({status:200,finalUrl:opts.url,...(value instanceof Blob?{response:value}:
                typeof value==='string'?{responseText:value}:value)});});
        return {abort:()=>opts.onabort()};
    };
    w.alert=msg=>assert.fail(msg);
    w.eval(script.replace('// --- 启动逻辑 ---','window.page=cnkiPage;window.endObserver=()=>observer.disconnect();'));
    const get=id=>d.getElementById('cnki-'+id), items=()=>JSON.parse(w.sessionStorage.getItem('cnki_resume_data_v2'));
    function scan(){get('main-btn').click();get('scan').click()}
    const start=()=>get('start').onclick();
    return {w,d,get,items,requests,queue,files,pops,scan,start,mem};
}
const tick=()=>new Promise(res=>setImmediate(res));
test('A unique, matching record submits once. No click on duplicates, identity mismatch or off-site links.',t=>{
    const {w,d}=setup(t);
    const a=d.querySelector('a.downloadlink');let clicks=0;
    a.addEventListener('click',e=>{e.preventDefault();clicks++});
    assert.equal(w.page(wanted).status,'ready');
    assert.equal(w.page(wanted,'download').status,'submitted');assert.equal(a.target,'_blank');
    for(const k of ['title','journal','author','cnki'])assert.equal(w.page({...wanted,[k]:'other'},'download').status,'mismatch');
    a.href='https://cnki.net.example.org/pdf';assert.equal(w.page(wanted,'download').status,'no_pdf');
    a.href='/download/pdf';a.title='付费下载';assert.equal(w.page(wanted,'download').status,'access_denied');
    a.title='未登录';assert.equal(w.page(wanted,'download').status,'login_required');
    a.title='下载';d.body.insertAdjacentHTML('beforeend',row);
    assert.equal(w.page(wanted,'download').status,'mismatch');assert.equal(clicks,1);
});
test('An early online date and no identifier require the full citation check before download.',t=>{
    const {w,d}=setup(t);
    d.querySelector('.date').textContent='2025-02-06';
    d.querySelector('a.fz14').href='/kcms2/article/abstract?example=1';
    let clicks=0;d.addEventListener('click',e=>{e.preventDefault();clicks++});
    assert.equal(w.page({...wanted,cnki:''},'download').status,'details');
    assert.equal(w.page({...wanted,cnki:'',author:'wrong'},'detail').status,'mismatch');
    assert.equal(clicks,0);
});
test('Hidden validation widgets are ignored. A visible verification widget pauses all submissions.',t=>{
    const {w,d}=setup(t,row+'<section style="display:none"><div class="captcha-element"></div></section>');
    assert.equal(w.page(wanted).status,'ready');d.querySelector('section').style.display='block';
    assert.equal(w.page(wanted,'download').status,'captcha_required');
});
test('CNKI result with its shared order URL opens the matching article, never the untyped order link.',t=>{
    const {w,d}=setup(t);
    const title=d.querySelector('a.fz14'),file=d.querySelector('.downloadlink');
    title.href='/kcms2/article/abstract?x=123';file.href='https://bar.cnki.net/bar/download/order';file.title='下载';
    const clicks=[];
    d.addEventListener('click',e=>{clicks.push(e.target);e.preventDefault()});
    assert.equal(w.page(wanted).status,'details');
    assert.equal(w.page(wanted,'detail').status,'details');
    assert.deepEqual(clicks,[title]);
    file.title='未登录';assert.equal(w.page(wanted).status,'login_required');
    file.title='付费下载';assert.equal(w.page(wanted).status,'access_denied');
    assert.equal(clicks.length,1);
});
test('Only a matching article and the labelled official PDF button can submit. CAJ, other orders and payments stay untouched.',t=>{
    const {w,d}=setup(t,'<div class="doc-top"><a class="publication-name">包装工程 .</a> 2026</div>'+
        '<div class="wx-tit"><h1>手部精细动作</h1><div class="author">王某 1</div></div>'+
        '<a id="cajDown" href="https://bar.cnki.net/bar/download/order">CAJ下载</a>'+
        '<a id="pdfDown" href="https://bar.cnki.net/bar/download/order" target="_blank">PDF下载</a>');
    w.history.replaceState(null,'','/kcms2/article/abstract?key=1');
    const clicks=[];
    d.addEventListener('click',e=>{clicks.push(e.target.id);e.preventDefault()});
    assert.equal(w.page({...wanted,title:'wrong'},'download').status,'mismatch');
    assert.equal(w.page(wanted).status,'ready');assert.equal(w.page(wanted,'download').status,'submitted');
    const pdf=d.querySelector('#pdfDown');
    assert.equal(pdf.target,'_blank');
    pdf.href='https://bar.cnki.net/pay/order';assert.equal(w.page(wanted,'download').status,'access_denied');
    pdf.href='https://bar.cnki.net/bar/download/order';d.body.insertAdjacentHTML('beforeend','<div>确认购买</div>');
    assert.equal(w.page(wanted,'download').status,'access_denied');
    assert.deepEqual(clicks,['pdfDown']);
});
test('Scans deduplicate. Successful simulated download is silent and never overwrites. History skips the next attempt.',async t=>{
    const x=setup(t);x.scan();x.get('scan').click();assert.equal(x.items().length,1);
    x.queue.push(detail+'<div class="captcha-element" style="display:none"></div>',pdf);
    await x.start();assert.equal(x.items()[0].status,'done');assert.equal(x.pops.length,0);assert.equal(x.files.length,1);
    assert.equal(x.files[0].saveAs,false);assert.equal(x.files[0].conflictAction,'uniquify');
    x.d.querySelector('.cnki-item-check').checked=true;await x.start();
    assert.equal(x.items()[0].status,'exists');assert.equal(x.requests.length,2);
});
test('A manual sign-in closes, then the same record is rechecked before saving.',async t=>{
    const x=setup(t);x.scan();x.queue.push('<div>请先登录</div>',detail,pdf);
    const active=x.start();await tick();assert.equal(x.requests.length,1);assert.equal(x.pops.length,1);
    assert.equal(x.pops[0].opts.active,true);x.pops[0].onclose();await active;
    assert.equal(x.pops.length,1);assert.equal(x.requests.length,3);assert.equal(x.items()[0].status,'done');
});
test('A second gate ends the batch without a loop and without marking success.',async t=>{
    const x=setup(t);x.scan();x.queue.push('请完成以下验证','请完成以下验证');
    const active=x.start();await tick();x.get('resume').click();await active;
    assert.equal(x.items()[0].status,'wait');assert.equal(x.files.length,0);assert.equal(x.pops.length,1);
});
test('Stopping during a challenge leaves the record ready to resume.',async t=>{
    const x=setup(t);x.scan();x.queue.push(detail,new Blob(['<title>安全验证</title>请完成以下验证']));
    const active=x.start();await tick();assert.equal(x.pops.length,1);x.get('stop-pause').click();await active;
    assert.equal(x.requests.length,2);assert.equal(x.items()[0].status,'wait');assert.equal(x.files.length,0);
});
test('Cancelling an in-flight request cannot create a success entry.',async t=>{
    const x=setup(t);x.scan();x.queue.push('hang');
    const active=x.start();await tick();x.get('stop').click();await active;
    assert.equal(x.items()[0].status,'wait');assert.equal(x.files.length,0);
});
for(const [caseName,responses,state] of [
    ['payment prompt',['确认购买'],'pay'],
    ['checkout URL',[detail.replace('/download/file','/checkout')],'pay'],
    ['external URL',[detail.replace('/download/file','https://example.org/x')],'no_pdf'],
    ['unexpected redirect',[{responseText:detail,finalUrl:'https://example.org/'}],'pay'],
    ['HTML masquerading as PDF',[detail,new Blob(['<html>error</html>'])],'error'],
    ['truncated PDF',[detail,new Blob(['%PDF-1.7','x'.repeat(2048)])],'error']
])test(caseName,async t=>{
    const x=setup(t);x.scan();x.queue.push(...responses);await x.start();
    assert.equal(x.items()[0].status,state);assert.equal(x.files.length+x.pops.length,0);assert.ok(!x.mem.has('cnki_verified_downloads_v2'));
});

