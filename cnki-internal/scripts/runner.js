// Evaluate this expression inside Codex's functions.exec. No HTTP service or debugging port.
(async function runCNKI({tools,dir,out,python='python3',tabId=null,afterManual=false,
                         limit=20,waitSeconds=900,allowPrompt=true,delayMs=3000}) {
    const q = s => "'"+String(s).replace(/'/g,"'\\''")+"'";
    const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
    async function shell(cmd) {
        const a=await tools.exec_command({cmd, max_output_tokens:32000,yield_time_ms:30000});
        if(a.exit_code!==0)throw Error('本地队列命令未完成，请检查依赖和输出目录。');
        return a.output;
    }
    const queue = async (...args)=>{
        const stream=await shell([python,dir+'/scripts/queue.py',...args,'--out',out].map(q).join(' '));
        // PTY output may interleave pypdf warnings and the final JSON line.
        return JSON.parse(stream.trim().split(/\r?\n/).at(-1));
    };
    const payload=await shell('cat '+q(dir+'/assets/知网批量下载助手.user.js'));
    const core=payload.split('// CNKI_PAGE_BEGIN')[1]?.split('// CNKI_PAGE_END')[0];
    if(!core?.includes('function cnkiPage')||core.length>16000)throw Error('页面适配器缺失或损坏');
    const call=async(name,args={})=>{
        const f=tools['mcp__t3_code__'+(name==='close'?'t3_':'')+'preview_'+name];
        if(!f)throw Error('当前环境不支持内置浏览器 '+name);
        const res=await f(args);
        if(res.isError || !res.structuredContent)throw Error('内置浏览器 '+name+' 失败。请先核对当前页和下载记录。');
        return res.structuredContent;
    };
    const status=id=>call('status',id?{tabId:id}:{});
    const mine=s=>s.tabId && (s.control?.ownedByCaller===true || s.control?.owner==='unclaimed');
    const host=url=>typeof url==='string'&&url.match(/^https:\/\/((?:[a-z0-9-]+\.)*cnki\.(?:net|com\.cn))(?:\/|$)/i)?.[1]?.toLowerCase();
    const approved=url=>!!host(url);
    // Keep only the host and receipt metadata. The link itself may contain temporary credentials.
    async function receive(it,file) {
        const domain=host(file.url);
        if(!domain || !file.path || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes<=0 ||
            !Number.isFinite(Date.parse(file.completedAt)))return {status:'origin_rejected'};
        return queue('accept','--code',it.code,'--file',file.path,'--source','cnki',
            '--host',domain,'--received',file.completedAt,'--bytes',file.sizeBytes);
    }
    const pages=new Set();
    let current=null, opened=null, lastManual=null;
    const result=async (state,extra={})=>({state,code:current?.code??null,completed,summary:await queue('summary'),...extra});
    const completed=[];
    const mark=state=>queue('mark','--code',current.code,'--state',state);
    const checkedUrl=it=>{
        const url='https://kns.cnki.net/kns8s/defaultresult/index?kw='+encodeURIComponent('"'+it.title+'"');
        if (!it.title || it.title.length>450 || !/^[\w-]{1,60}$/.test(it.code))throw Error('不合规的题录');
        return url;
    };
    const inspect=async(id,it,command='check')=>{
        const s=await status(id);
        if (!mine(s))return {status:'manual_control'};
        if (s.loading)return {status:'loading'};
        if (!approved(s.url))return {status:'unexpected_origin'};
        const arg=JSON.stringify({title:it.title,author:it.author,journal:it.journal,year:it.year,cnki:it.cnki,doi:it.doi});
        const r=await call('evaluate',{tabId:id,expression:'(()=>{'+core+'\nreturn cnkiPage('+arg+','+JSON.stringify(command)+')})()'});
        return r.value??{status:'loading'};
    };
    async function reveal(id,why) {
        if(!allowPrompt)return;
        const s=await status(id);
        if(!mine(s) || !approved(s.url))return;
        if(why==='login_required'&&s.url?.startsWith('https://kns.cnki.net/kns8s/')){
            const a=(await call('snapshot',{tabId:id})).accessibilityTree||'';
            if(!/IP\s*登录|校外访问/.test(a)){
                const line=a.split('\n').find(l=>/机构登录/.test(l)&&l.includes('[ref='));
                const ref=line?.match(/\[ref=([^\]]+)\]/)?.[1];
                if(ref)await call('act',{tabId:id,action:'click',locator:'aria-ref='+ref,timeoutMs:4000});
            }
        }
        await call('open',{tabId:id,open:true});
    }
    async function closeOwn(id) {
        if(!pages.has(id))return;
        const s=await status(id);
        if(mine(s)&&approved(s.url)&&id!==lastManual)await call('close',{tabId:id});
        pages.delete(id);
    }
    const fp=d=>[d.completedAt,d.path,d.sizeBytes].join('|');
    async function tryDownload(id,it) {
        const initial=await status(id),before=new Set((initial.downloads??[]).map(fp));
        const previous=new Set((initial.tabs??[]).map(p=>p.tabId));
        await mark('waiting_download');
        let submit;
        try{submit=await inspect(id,it,'download')}catch{submit={status:'submitted'}}
        if(submit.status!=='submitted')return {...submit,tabId:id};
        const end=Date.now()+Math.max(1,waitSeconds)*1000;
        let landing=id;
        do {
            await sleep(Math.min(3000,Math.max(850,waitSeconds*20)));
            const a=await status(id);
            const children=(a.tabs||[]).filter(p=>!previous.has(p.tabId)&&p.owner!=='human'&&approved(p.url)&&
                (p.openerTabId===id||(!p.openerTabId&&!p.visible&&/^https:\/\/bar\.cnki\.net\/bar\/download\//i.test(p.url))));
            if(children.length===1){landing=children[0].tabId;pages.add(landing);}
            const b=landing===id?a:await status(landing);
            const files=[...new Map([...(a.downloads||[]),...(b.downloads||[])].map(d=>[fp(d),d])).values()]
                .filter(d=>!before.has(fp(d)) && d.path && d.sizeBytes>0);
            if(files.length>1)return {status:'download_not_confirmed',tabId:landing};
            if(files.length===1){
                const saved=await receive(it,files[0]);
                return {status:saved.status,tabId:landing};
            }
            if(!mine(b))return {status:'manual_control',tabId:landing};
            if(!b.loading){
                const scan=await inspect(landing,it,'gate');
                if(!['clear','loading'].includes(scan.status))return {...scan,tabId:landing};
            }
        }while(Date.now()<end);
        return {status:'download_not_confirmed',tabId:landing};
    }
    const prior=await status(afterManual?null:tabId);
    if(!prior.available)return result('browser_unavailable');
    // A human check may itself have released the pending file. Do not click again in that case.
    if(afterManual){
        current=await queue('next');
        if(current?.submittedAt){
            let downloadState=prior;
            if(tabId && prior.tabs?.some(t=>t.tabId===tabId))downloadState=await status(tabId);
            const hits=(downloadState.downloads||[]).filter(f=>f.path&&f.sizeBytes>0&&approved(f.url)&&
                Date.parse(f.completedAt)>=Date.parse(current.submittedAt));
            if(hits.length>1)return result('download_not_confirmed');
            if(hits.length===1){
                const saved=await receive(current,hits[0]);
                if(saved.status!=='ok')return result(saved.status);
                completed.push(current.code);
            }
        }
    }
    // A user-owned page is never navigated. A new background tab reuses the normal browser profile.
    const isDetail=url=>/^https:\/\/kns\.cnki\.net\/kcms2?\/article\/abstract(?:[/?#]|$)/i.test(url);
    if(tabId && !afterManual && prior.tabId===tabId && mine(prior) && (isDetail(prior.url)||/^https:\/\/kns\.cnki\.net\/kns8s\/defaultresult\/index\?/.test(prior.url))){
        opened=tabId;pages.add(opened);
    }
    try{
        for(let i=0;i<limit;i++){
            current=await queue('next');
            if(!current)return result((await queue('summary')).remaining.length?'needs_review':'done');
            const url=checkedUrl(current);
            if(!opened){
                const fresh=await call('open',{url,open:false,reuseExistingTab:false});
                if(!fresh.tabId)return result('browser_unavailable');
                opened=fresh.tabId;pages.add(opened);
            }else{
                const state=await status(opened);
                if(!mine(state))return result('manual_control',{tabId:opened});
                if(i>0 || (!isDetail(state.url)&&state.url!==url))await call('navigate',{tabId:opened,url,readiness:'domContentLoaded'});
            }
            let r,following=false;
            for(let j=0;j<32;j++){
                r=await inspect(opened,current);
                if(r.status==='details'){
                    if(!following){
                        following=true;
                        await inspect(opened,current,'detail').catch(()=>{});
                    }
                }else if(r.status!=='loading'&&!(j<7&&['not_found','mismatch','no_pdf','login_required'].includes(r.status)))break;
                await sleep(800);
            }
            if(r.status==='ready'){
                r=await tryDownload(opened,current);
            }
            const id=r.tabId||opened;
            if(['login_required','captcha_required'].includes(r.status)){
                await mark(r.status);
                lastManual=allowPrompt?id:null;
                if(allowPrompt)await reveal(id,r.status);
                return result(r.status,{tabId:lastManual,exact:r.key===current.cnki&&!!r.key});
            }
            if(r.status==='ok')completed.push(current.code);
            else if(['access_denied','not_found','mismatch','no_pdf','unsupported_format','invalid_file','review'].includes(r.status)){
                await mark(r.status);
            } else {
                if(['download_not_confirmed','origin_rejected'].includes(r.status))await mark(r.status);
                return result(r.status,{tabId:id});
            }
            if(id!==opened)await closeOwn(id);
            if(i+1<limit)await sleep(Math.max(2000,delayMs));
        }
        return result((await queue('summary')).remaining.length?'batch_limit':'done');
    }finally{
        for(const id of pages)if(id!==lastManual)await closeOwn(id).catch(()=>{});
    }
})

