// Offline T3 fixtures. No online requests and no local queue writes.
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const read=rel=>fs.readFileSync(path.join(__dirname,'..',rel),'utf8');
const run=eval(read('scripts/runner.js')), resume=eval(read('scripts/resume.js'));
const source=read('assets/知网批量下载助手.user.js');
const url='https://kns.cnki.net/kns8s/defaultresult/index?kw=%22example%22';
const record={title:'example',author:'Wang',journal:'Test',year:'2024',cnki:'TEST12345',code:'C02'};
const wrap=structuredContent=>({structuredContent});
function fixture(status,options={}){
    const calls=[],marks=[],queue=[];
    let state='pending',files=[],active=false;
    const statusView=()=>({available:true,loading:false,control:{ownedByCaller:true},tabId:active?'paper':null,url,downloads:files,tabs:active?[{tabId:'paper',url}]:[]});
    const t={
        exec_command:async({cmd})=>{
            if(cmd.startsWith('cat '))return {exit_code:0,output:source};
            let value=record;
            if(cmd.includes("'begin'"))value={state:'acquired',lease:'test'};
            if(cmd.includes("'mark'")){state=cmd.match(/'--state' '([^']+)'/)[1];marks.push(state);}
            if(cmd.includes("'summary'"))value={remaining:state==='ok'?[]:['C02']};
            if(cmd.includes("'accept'")){state='ok';value={...record,status:state};}
            if(cmd.includes("'next'")&&state==='ok')value=null;
            queue.push(cmd);
            return {exit_code:0,output:(cmd.includes("'accept'")?'Multiple definitions in dictionary\n':'')+JSON.stringify(value)};
        }
    };
    for(const n of ['status','open','close','snapshot','act','evaluate','navigate'])t['mcp__t3_code__'+(n==='close'?'t3_':'')+'preview_'+n]=async args=>{
        calls.push([n,args]);
        if(n==='open')active=true;
        if(n==='close')active=false;
        if(n==='snapshot')return wrap({accessibilityTree:'- button "机构登录" [ref=login]'});
        if(n==='evaluate'){
            if(args.expression.endsWith(',"session")})()'))return wrap({value:{status:'institution_ready'}});
            if(args.expression.includes(',"download")')){
                if(options.complete)files=[{path:'/tmp/example.pdf',sizeBytes:4567,url:options.url||'https://kns.cnki.net/file?token=unit-test',completedAt:'2026-01-01T00:00:00Z'}];
                return wrap({value:{status:'submitted'}});
            }
            if(args.expression.includes(',"gate")'))return wrap({value:{status:'clear'}});
            const stage=options.sequence?.shift()||status;
            return wrap({value:{status:stage,key:record.cnki}});
        }
        return wrap(statusView());
    };
    return {calls,marks,queue,go:(extra={})=>run({tools:t,dir:'/safe',out:'/out',limit:1,waitSeconds:1,manualTimeoutSeconds:0,...extra})};
}
test('Normal path stays hidden and admits a new file only through the queue checker.',async()=>{
    const x=fixture('ready',{complete:true}),r=await x.go();
    assert.equal(r.state,'done');assert.deepEqual(r.completed,['C02']);
    assert.deepEqual(x.calls.filter(a=>a[0]==='open').map(a=>a[1].open),[false]);
    assert.equal(x.calls.at(-1)[0],'close');
    const accepted=x.queue.find(cmd=>cmd.includes("'accept'"));
    assert.match(accepted,/'--host' 'kns\.cnki\.net'/);assert.match(accepted,/'--bytes' '4567'/);
    assert.ok(!x.queue.some(cmd=>cmd.includes('unit-test')));assert.deepEqual(x.marks,['waiting_download']);
});
test('An off-site receipt never enters the CNKI-only queue.',async()=>{
    const x=fixture('ready',{complete:true,url:'https://kns.cnki.net.example.org/paper.pdf'}),r=await x.go();
    assert.equal(r.state,'origin_rejected');
    assert.equal(x.queue.some(c=>c.includes("'accept'")),false);
    assert.deepEqual(x.marks,['waiting_download','origin_rejected']);
});
test('Transient empty results and not-logged labels before the session loads do not trigger a popup.',async()=>{
    const x=fixture('ready',{complete:true,sequence:['not_found','login_required','details','details','ready']});
    assert.equal((await x.go()).state,'done');
    assert.deepEqual(x.calls.filter(a=>a[0]==='open').map(a=>a[1].open),[false]);
    assert.equal(x.calls.filter(a=>a[0]==='evaluate'&&a[1].expression.includes(',"detail")')).length,1);
});
for(const gate of ['login_required','captcha_required'])test(gate+' exposes one tab, submits nothing and never acts on a challenge.',async()=>{
    const x=fixture(gate),r=await x.go();
    assert.equal(r.state,gate);assert.equal(r.exact,true);assert.equal(r.tabId,'paper');
    assert.deepEqual(x.calls.filter(a=>a[0]==='open').map(a=>a[1].open),[false,true]);
    assert.equal(x.calls.filter(a=>a[0]==='act').length,gate==='login_required'?1:0);
    assert.ok(!x.calls.some(a=>a[0]==='close'));assert.deepEqual(x.marks,[gate]);
});
test('Silent test cleans up its own hidden tab on a gate.',async()=>{
    const x=fixture('login_required'),r=await x.go({allowPrompt:false});
    assert.equal(r.tabId,null);assert.equal(x.calls.at(-1)[0],'close');
    assert.deepEqual(x.calls.filter(a=>a[0]==='open').map(a=>a[1].open),[false]);
});
test('Missing receipts are not counted. A second download is not triggered.',async()=>{
    const x=fixture('ready'),r=await x.go();
    assert.equal(r.state,'download_not_confirmed');assert.deepEqual(r.completed,[]);
    assert.deepEqual(x.marks,['waiting_download','download_not_confirmed']);
    assert.equal(x.calls.filter(a=>a[0]==='evaluate'&&a[1].expression.includes(',"download")')).length,1);
});
test('Passive sign-in observer can resume once after a sign-out control appears.',async()=>{
    let checks=0;
    const tools={mcp__t3_code__preview_status:async()=>wrap({available:true,tabId:'paper',url}),
        mcp__t3_code__preview_snapshot:async()=>wrap({accessibilityTree:checks++?'退出机构 我的CNKI':'机构登录 IP登录'})};
    const result=await resume({tools,tabId:'paper',reason:'login_required',timeoutSeconds:6,intervalMs:2000,run:async x=>x.afterManual});
    assert.equal(result,true);assert.equal(checks,2);
});
test('Timeout never counts as sign-in.',async()=>{
    const result=await resume({tools:{},tabId:'paper',reason:'login_required',timeoutSeconds:0,run:()=>assert.fail()});
    assert.equal(result.state,'login_required');
});
test('A simultaneous download limit in a human-owned tab never resumes the batch.',async()=>{
    const tools={mcp__t3_code__preview_status:async()=>wrap({available:true,tabId:'paper',url}),
        mcp__t3_code__preview_snapshot:async()=>wrap({accessibilityTree:'下载次数达到上限，请完成安全验证'})};
    const r=await resume({tools,tabId:'paper',reason:'captcha_required',run:()=>assert.fail()});
    assert.equal(r.state,'rate_limited');
});

