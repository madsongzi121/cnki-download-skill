// Offline end-to-end tests: a simulated T3 transport executes the real injected DOM
// adapter, queue CLI, PDF acceptance and manual observer in a disposable directory.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync,spawnSync}=require('node:child_process');
const {JSDOM}=require('jsdom');
const dir=path.resolve(__dirname,'..');
const python=process.env.CNKI_TEST_PYTHON||'python3';
const source=fs.readFileSync(path.join(dir,'scripts/runner.js'),'utf8');
const logged='<header><span class="org-name">测试大学</span> 退出机构</header>';
const guest='<header><a>机构登录</a> 我的CNKI 退出登录</header>';
const puzzle='<div role="dialog">请拖动滑块完成拼图</div>';
const choice='<div role="dialog">请依次点击图中的文字</div>';
const wrap=structuredContent=>({structuredContent});
function fixture(t,options={}){
    const out=fs.mkdtempSync(path.join(os.tmpdir(),"cnki 离线 ' "));
    const tabs=new Map(),log=[],events=[];
    let count=0,clicks=0,authorized=!options.login,requests=0,now=Date.now(),stopSent=false;
    const ris=path.join(out,'test.ris'),countPapers=options.papers||1;
    fs.writeFileSync(ris,Array.from({length:countPapers},(_,i)=>
        'TY  - JOUR\nID  - T'+i+'\nTI  - Pump '+i+'\nAU  - Wang\nJO  - Packaging\nPY  - 2026\nLA  - zh\nER  -\n').join(''));
    const cli=(...args)=>JSON.parse(execFileSync(python,['-B',path.join(dir,'scripts/queue.py'),...args,'--out',out],{encoding:'utf8'}));
    cli('init','--ris',ris);
    execFileSync(python,['-B','-c',"import sys,pathlib;from queue_test import make_pdf; [make_pdf(pathlib.Path(sys.argv[1])/(str(i)+'.pdf'),title='Pump '+str(i)) for i in range(int(sys.argv[2]))]",out,String(countPapers)],{cwd:__dirname});
    t.after(()=>{for(const a of tabs.values())a.dom?.window.close();fs.rmSync(out,{force:true,recursive:true});});
    const fakeDate=class extends Date {static now(){return now}};
    const timer=(fn,ms)=>{now+=ms;return setImmediate(fn)};
    const run=Function('Date','setTimeout','return (\n'+source+'\n)')(fakeDate,timer);
    function page(a,html){
        a.dom?.window.close();
        a.dom=new JSDOM('<!doctype html><html><body>'+html+'</body></html>',{url:a.url,runScripts:'outside-only'});
        const w=a.dom.window;
        w.HTMLElement.prototype.getClientRects=()=>[{}];
        w.HTMLElement.prototype.getBoundingClientRect=()=>({width:30,height:20,left:4,right:34,top:20,bottom:40});
        Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this.textContent}});
        w.document.addEventListener('click',e=>{
            e.preventDefault();assert.equal(a.visible,false);assert.equal(a.human,false);
            assert.equal(e.target.className,'downloadlink');
            clicks++;
            log.push('submit:'+a.number);
            if(options.afterClick && clicks===1){
                w.document.body.insertAdjacentHTML('beforeend',choice);
            }else if(!options.noReceipt)deliver(a);
        });
    }
    function deliver(a){
        const p=path.join(out,a.number+'.pdf');
        a.downloads.push({path:p,sizeBytes:fs.statSync(p).size,url:'https://docdown.cnki.net/sample?token=private',completedAt:new Date(Date.now()+500).toISOString()});
    }
    function info(id){
        const a=tabs.get(id)||[...tabs.values()].at(-1);
        return {available:true,tabId:a?.id??null,url:a?.url,visible:a?.visible,loading:false,
            control:{owner:a?.human?'human':'agent',ownedByCaller:!!a&&!a.human},
            tabs:[...tabs.values()].map(x=>({tabId:x.id,url:x.url,profileId:'profile-test',owner:x.human?'human':'agent',visible:x.visible,loading:false})),
            downloads:a?.downloads||[]};
    }
    const tools={
        exec_command:async({cmd})=>{
            const s=spawnSync('/bin/sh',['-c',cmd],{encoding:'utf8'});
            assert.equal(s.status,0,s.stderr);
            return {exit_code:s.status,output:s.stdout};
        },
        mcp__t3_code__preview_status:async({tabId})=>wrap(info(tabId)),
        mcp__t3_code__preview_open:async args=>{
            if(args.open){
                const a=tabs.get(args.tabId);
                a.visible=true;log.push('show:'+a.id);
                return wrap(info(a.id));
            }
            assert.equal(args.open,false);assert.equal(args.reuseExistingTab,false);
            assert.equal(new URL(args.url).search,'');
            if([...tabs.values()].some(a=>a.human))assert.equal(args.profileId,'profile-test');
            const a={url:args.url,id:'tab'+(++count),human:false,visible:false,downloads:[]};
            tabs.set(a.id,a);log.push('hidden:'+a.id);
            page(a,options.front?.(count)??(authorized?logged:guest));
            return wrap(info(a.id));
        },
        mcp__t3_code__preview_navigate:async({tabId,url})=>{
            const a=tabs.get(tabId);
            assert.ok(authorized);assert.ok(a && !a.human && !a.visible);
            a.url=url;
            const title=JSON.parse(new URL(url).searchParams.get('kw'));
            a.number=Number(title.split(' ')[1]);log.push('query:'+a.number);
            const html=logged+'<table><tbody><tr><td class="name"><a href="/kcms2/article/abstract?test" class="fz14">'+title+'</a></td><td class="author">Wang</td><td class="source">Packaging</td><td class="date">2026</td><td><a class="downloadlink" href="/download/pdf">PDF下载</a></td></tr></tbody></table>';
            requests++;
            page(a,options.search?.(requests,html)??html);
            return wrap(info(a.id));
        },
        mcp__t3_code__preview_evaluate:async({tabId,expression})=>{
            const a=tabs.get(tabId);
            assert.ok(!a.human&&!a.visible);
            return wrap({value:a.dom.window.eval(expression)});
        },
        mcp__t3_code__preview_act:async({tabId,action,locator})=>{
            assert.equal(action,'click');assert.equal(locator,'aria-ref=org');
            log.push('chooser:'+tabId);return wrap(info(tabId));
        },
        mcp__t3_code__preview_snapshot:async({tabId})=>{
            const a=tabs.get(tabId);
            const note=a.human?a.note:'- button "机构登录" [ref=org]';
            if(a.nextNote){a.note=a.nextNote;a.nextNote=null}
            return wrap({accessibilityTree:note});
        },
        mcp__t3_code__t3_preview_close:async({tabId})=>{
            const a=tabs.get(tabId);
            // A captured failure should be visible even when the real driver treats cleanup as best effort.
            log.push((a.human?'closed-user:':'close:')+tabId);
            a.dom.window.close();tabs.delete(tabId);
            return wrap({});
        }
    };
    const onEvent=e=>{
        events.push(e);
        if(e.state==='progress' && options.stopAt===e.completed && !stopSent){stopSent=true;cli('stop')}
        if(e.state==='progress' && options.lateWarning){
            const a=[...tabs.values()].find(t=>!t.human);
            if(a)page(a,'<div role="alert">下载次数达到上限，请完成安全验证</div>'+puzzle);
        }
        if(!e.tabId)return;
        const a=tabs.get(e.tabId);
        a.human=true;
        a.note=e.state==='login_required'?'- link "机构登录"\n- button "IP登录"':'- text "请按顺序点选图片"';
        if(options.stall)return;
        if(e.state==='login_required')authorized=true;
        a.nextNote='- link "退出机构"\n- link "高级检索"';
        if(options.afterClick && !options.noReceipt && e.state==='captcha_required')deliver(a);
    };
    return {go:(opts={})=>run({tools,python,dir,out,onEvent,manualTimeoutSeconds:7,waitSeconds:1,...opts}),cli,deliver,
        log,events,tabs,items:()=>JSON.parse(fs.readFileSync(path.join(out,'queue.json'))).items};
}

test('IP chooser comes before any query. On approval a new same-profile background worker handles the entire list.',async t=>{
    const x=fixture(t,{login:true,papers:2});
    const r=await x.go();
    assert.equal(r.state,'done');
    assert.equal(r.stats.submissions,2);
    assert.equal(r.stats.loginPrompts,1);assert.equal(r.stats.captchaPrompts,0);
    assert.deepEqual(x.log,['hidden:tab1','chooser:tab1','show:tab1','hidden:tab2','query:0','submit:0','query:1','submit:1','close:tab2']);
    assert.equal(x.items().every(i=>i.status==='ok'&&i.pages===2),true);
    assert.doesNotMatch(JSON.stringify([x.items(),x.events,r]),/private|测试大学|org-name/);
    const prior=x.log.length;
    assert.equal((await x.go()).state,'done');assert.equal(x.log.length,prior);
});
test('No implicit 12 or 20 paper cap. One authenticated worker performs a whole queue.',async t=>{
    const x=fixture(t,{papers:21});
    const r=await x.go();
    assert.equal(r.state,'done');assert.equal(r.stats.preflights,1);
    assert.equal(r.stats.searches,21);assert.equal(r.stats.prompts,0);assert.equal(r.stats.submissions,21);
    assert.equal(r.completed.length,21);assert.equal(x.tabs.size,0);
});
test('No sign-in or an unknown session means no search. Timeout releases the driver, not the task.',async t=>{
    const x=fixture(t,{front:()=>'<header>我的CNKI 退出登录</header>',stall:true});
    assert.equal((await x.go()).state,'login_required');
    assert.equal(x.log.filter(l=>l.startsWith('query')).length,0);
    assert.equal(x.items()[0].status,'login_required');
    assert.equal(x.cli('stop').state,'idle');
    assert.equal((await x.go()).state,'login_required');
    assert.equal(x.log.filter(l=>l.startsWith('show')).length,1);
});
test('A stale login in the middle of a batch rechecks access and retries only the unsubmitted paper.',async t=>{
    const x=fixture(t,{papers:2,search:(n,html)=>n===2?guest:html});
    const r=await x.go();
    assert.equal(r.state,'done');assert.equal(r.stats.preflights,2);assert.equal(r.stats.prompts,1);
    assert.deepEqual(x.log.filter(l=>/submit|query/.test(l)),['query:0','submit:0','query:1','query:1','submit:1']);
});
test('A puzzle before a click waits for the user. No interaction with the challenge itself.',async t=>{
    const x=fixture(t,{search:(n,html)=>n===1?html+puzzle:html});
    const r=await x.go();
    assert.equal(r.state,'done');assert.equal(r.stats.prompts,1);assert.equal(r.stats.submissions,1);
    assert.ok(!x.log.some(l=>/chooser|closed-user/.test(l)));
});
test('A post-click verification releasing the file accepts just that receipt without a second submission.',async t=>{
    const x=fixture(t,{afterClick:true});
    const r=await x.go();
    assert.equal(r.state,'done');assert.equal(r.stats.submissions,1);assert.equal(r.stats.recovered,1);
    assert.equal(r.stats.captchaPrompts,1);assert.equal(r.stats.loginPrompts,0);
    assert.equal(r.stats.searches,1);assert.equal(x.items()[0].status,'ok');
    assert.ok(!x.log.some(l=>/chooser|closed-user/.test(l)));
});
test('Uncertain receipt blocks resubmission after a restart.',async t=>{
    const x=fixture(t,{afterClick:true,noReceipt:true,papers:2});
    for(let i=0;i<2;i++)assert.equal((await x.go()).state,'download_not_confirmed');
    assert.equal(x.log.filter(l=>l.startsWith('submit')).length,1);
    assert.equal(x.items()[1].status,'pending');
});
test('Site limit halts the full queue and never triggers a retry or another tab.',async t=>{
    const x=fixture(t,{papers:2,search:()=>'<div role="dialog">下载过于频繁</div>'});
    for(let i=0;i<2;i++)assert.equal((await x.go()).state,'rate_limited');
    assert.deepEqual(x.log,['hidden:tab1','query:0','close:tab1']);
    assert.deepEqual(x.items().map(i=>i.status),['rate_limited','pending']);
});
test('A cooperative stop and restart preserve the last file and do not repeat its query.',async t=>{
    const x=fixture(t,{papers:2,stopAt:1});
    assert.equal((await x.go()).state,'stopped');
    assert.deepEqual(x.items().map(i=>i.status),['ok','pending']);
    assert.equal((await x.go()).state,'done');
    assert.deepEqual(x.log.filter(l=>l.startsWith('submit')),['submit:0','submit:1']);
});
test('Concurrent runners on one queue return busy before opening a tab.',async t=>{
    const x=fixture(t);
    const token=x.cli('begin').lease;
    assert.equal((await x.go()).state,'busy');assert.equal(x.tabs.size,0);
    x.cli('end','--lease',token);
});
test('A late limit appearing after a receipt stops the next query.',async t=>{
    const x=fixture(t,{papers:2,lateWarning:true});
    const r=await x.go();
    assert.equal(r.state,'rate_limited');assert.equal(r.stats.searches,1);assert.equal(r.stats.submissions,1);
    assert.equal(r.stats.captchaPrompts,0);
    assert.deepEqual(x.items().map(i=>i.status),['ok','rate_limited']);
});
test('A late file after manual timeout is recovered from its tab without another query.',async t=>{
    const x=fixture(t,{afterClick:true,stall:true});
    assert.equal((await x.go()).state,'captcha_required');
    const a=x.tabs.get('tab1');x.deliver(a);
    const r=await x.go({afterManual:true});
    assert.equal(r.state,'done');assert.equal(r.stats.recovered,1);
    assert.equal(r.stats.searches,0);assert.equal(r.stats.submissions,0);
    assert.equal(x.log.filter(l=>l.startsWith('submit')).length,1);
});
test('An unresolved authorization check cannot release work even after a success-looking snapshot.',async t=>{
    const x=fixture(t,{front:()=>'<header><a>退出</a><a>机构登录</a></header><div role="dialog">请选择机构<span class="org-name">模拟大学</span></div>'});
    const r=await x.go();
    assert.equal(r.state,'login_required');assert.equal(r.stats.searches,0);
    assert.equal(r.stats.preflights,2);assert.equal(r.stats.submissions,0);
});
