// Run this expression in Codex functions.exec. All network actions belong to T3's built-in browser.
(async function runCNKI({tools,dir,out,python='python3',tabId=null,afterManual=false,
    limit=Infinity,waitSeconds=900,allowPrompt=true,manualTimeoutSeconds=600,
    delayMs=4000,onEvent=()=>{}}) {
    const home='https://kns.cnki.net/kns8s/AdvSearch';
    const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const quote=s=>"'"+String(s).replace(/'/g,"'\\''")+"'";
    const manual=s=>s==='captcha_required'||s==='login_required';
    const domain=url=>typeof url==='string' && url.match(/^https:\/\/((?:[a-z0-9-]+\.)*cnki\.(?:net|com\.cn))(?:\/|$)/i)?.[1]?.toLowerCase();
    const own=s=>s?.tabId && (s.control?.ownedByCaller===true || s.control?.owner==='unclaimed');
    const freshFiles=(files,before)=>[...new Map(files.map(f=>[fingerprint(f),f])).values()]
        .filter(f=>!before.has(fingerprint(f))&&f.path&&f.sizeBytes>0);
    const fingerprint=f=>[f.completedAt,f.path,f.sizeBytes].join('|');
    if(!(limit===Infinity||Number.isSafeInteger(limit)&&limit>0) ||
        ![waitSeconds,manualTimeoutSeconds,delayMs].every(n=>Number.isFinite(n)&&n>=0))throw Error('下载范围或等待参数无效。');

    let lease=null, renewed=0, current=null, worker=null, profileId=null, core, observe;
    const completed=[], created=new Set(), keep=new Set();
    const stats={preflights:0,searches:0,submissions:0,prompts:0,loginPrompts:0,captchaPrompts:0,recovered:0};
    const event=(state,extra={})=>onEvent({state,code:current?.code??null,completed:completed.length,...extra});
    async function shell(cmd){
        let a=await tools.exec_command({cmd,max_output_tokens:32000,yield_time_ms:30000});
        let output=a.output;
        while(a.session_id!=null && typeof tools.write_stdin==='function'){
            a=await tools.write_stdin({session_id:a.session_id,chars:'',yield_time_ms:30000});
            output+=a.output;
        }
        if(a.exit_code!==0)throw Error('本地队列命令失败，请检查依赖和目录。');
        return output;
    }
    const read=file=>shell('cat '+quote(dir+'/'+file));
    async function queue(...args){
        const command=[python,'-B',dir+'/scripts/queue.py',...args,'--out',out];
        if(lease)command.push('--lease',lease);
        const stream=await shell(command.map(quote).join(' '));
        // pypdf warnings can precede the JSON in a PTY.
        const value=JSON.parse(stream.trim().split(/\r?\n/).at(-1));
        if(['stopped','lease_lost'].includes(value?.state))throw Object.assign(Error(value.state),{halt:value.state});
        renewed=Date.now();
        return value;
    }
    async function tick(force=false){
        if(force || Date.now()-renewed>=15000)await queue('heartbeat');
    }
    async function waitGap(){
        for(let left=Math.max(3000,delayMs);left>0;left-=5000){
            await sleep(Math.min(left,5000));
            await tick();
        }
    }
    async function mark(state,id=null,...args){
        const saved=await queue('mark','--code',current.code,'--state',state,...(id?['--tab',id]:[]),...args);
        current=saved;
    }
    async function result(state,extra={}){
        const summary=await queue('summary');
        return {state:state??(summary.remaining.length?'needs_review':'done'),code:current?.code??null,completed,stats,summary,...extra};
    }
    async function call(name,args={}){
        const f=tools['mcp__t3_code__'+(name==='close'?'t3_':'')+'preview_'+name];
        if(!f)throw Error('当前环境不支持内置浏览器 '+name);
        const r=await f(args);
        if(r.isError || (!r.structuredContent && name!=='close'))throw Error('内置浏览器 '+name+' 失败，请检查标签和下载记录。');
        return r.structuredContent;
    }
    const status=id=>call('status',id?{tabId:id}:{});
    const tab=(s,id)=>s.tabs?.find(t=>t.tabId===id) || (s.tabId===id?s:null);
    async function closeOwn(id){
        if(!created.has(id)||keep.has(id))return;
        const s=await status(id);
        if(s.tabId===id && own(s) && domain(s.url))await call('close',{tabId:id});
        created.delete(id);
    }
    async function inspect(id,command='check',s=null){
        s=s??await status(id);
        if(s.tabId!==id || !own(s))return {status:'manual_control'};
        if(s.loading || !s.url || s.url==='about:blank')return {status:'loading'};
        if(!domain(s.url))return {status:'unexpected_origin'};
        if(s.loadError)return {status:s.loadError.code===429?'rate_limited':'page_error'};
        if(s.visible && (command==='detail'||command==='download'))return {status:'manual_control'};
        const {title,author,journal,year,cnki,doi}=current;
        const arg=command==='session'||command==='gate'?'{}':JSON.stringify({title,author,journal,year,cnki,doi});
        const expression='(()=>{'+core+'\nreturn cnkiPage('+arg+','+JSON.stringify(command)+')})()';
        const r=await call('evaluate',{tabId:id,expression});
        return r.value??{status:command==='download'?'submitted':'loading'};
    }
    async function preflight(){
        await tick(true);
        const fresh=await call('open',{url:home,open:false,reuseExistingTab:false,...(profileId?{profileId}:{})});
        if(!fresh.tabId)return {status:'browser_unavailable'};
        worker=fresh.tabId;
        created.add(worker);
        profileId=tab(fresh,worker)?.profileId||profileId;
        stats.preflights++;
        // Poll the loaded page only. Never issue another navigation while the header hydrates.
        let r;
        for(let j=0;j<25;j++){
            r=await inspect(worker,'session');
            if(r.status==='institution_ready')return r;
            if(r.status!=='loading' && !(j<7 && ['session_unknown','login_required'].includes(r.status)))break;
            await sleep(800);
        }
        if(r.status==='session_unknown')return {status:'login_required',uncertain:true};
        return r;
    }
    async function reveal(id,why){
        const s=await status(id);
        if(s.tabId!==id || !domain(s.url))return false;
        profileId=tab(s,id)?.profileId||profileId;
        if(!own(s))return !!s.visible;
        // Show the institution chooser only. Do not submit a login or interact with a challenge.
        if(why==='login_required' && /^https:\/\/kns\.cnki\.net\/kns8s\//i.test(s.url)){
            const view=(await call('snapshot',{tabId:id})).accessibilityTree||'';
            if(!/IP\s*登录|校外访问|验证|验证码|captcha/i.test(view)){
                const line=view.split('\n').find(l=>/(?:button|link|generic|text) "?机构登录"?\s*\[ref=/.test(l));
                const ref=line?.match(/\[ref=([\w-]+)\]/)?.[1];
                if(ref)await call('act',{tabId:id,action:'click',locator:'aria-ref='+ref,timeoutMs:4000}).catch(()=>{});
            }
        }
        await call('open',{tabId:id,open:true});
        stats.prompts++;
        if(why==='login_required')stats.loginPrompts++;
        else stats.captchaPrompts++;
        return true;
    }
    async function receive(file){
        const host=domain(file.url);
        if(!host || !file.path || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes<=0 ||
            !Number.isFinite(Date.parse(file.completedAt)))return {status:'origin_rejected'};
        const saved=await queue('accept','--code',current.code,'--file',file.path,'--source','cnki',
            '--host',host,'--received',file.completedAt,'--bytes',file.sizeBytes);
        return {status:saved.status,saved:true};
    }
    // Only inspect receipts on the original task tabs. Never substitute the active tab.
    async function pendingFiles(id){
        if(!current.submittedAt)return [];
        const live=await status(), files=[];
        for(const t of new Set([id,current.pauseTab,current.submittedTab].filter(Boolean))){
            if(!tab(live,t))continue;
            const s=t===live.tabId?live:await status(t);
            if(s.tabId===t)files.push(...(s.downloads||[]));
        }
        return freshFiles(files,new Set()).filter(f=>domain(f.url)&&Date.parse(f.completedAt)>=Date.parse(current.submittedAt));
    }
    async function recover(id,wait=false){
        const until=Date.now()+(wait?Math.min(20,waitSeconds)*1000:0);
        do{
            const hits=await pendingFiles(id);
            if(hits.length>1)break;
            if(hits.length===1){
                const r=await receive(hits[0]);
                if(r.saved)stats.recovered++;
                return r;
            }
            if(Date.now()>=until)break;
            await sleep(1500);
            await tick();
        }while(true);
        return {status:'download_not_confirmed',tabId:id};
    }

    async function submit(){
        const id=worker, initial=await status(id);
        const before=new Set((initial.downloads||[]).map(fingerprint));
        const previous=new Set((initial.tabs||[]).map(t=>t.tabId));
        await mark('waiting_download',id);
        keep.add(id);
        // A navigation may destroy the JS context after a click. Treat it as a possible
        // submission until a browser receipt settles it. Clear only a proven non-click.
        let submit;
        try{submit=await inspect(id,'download')}catch{submit={status:'submitted'}}
        if(submit.status!=='submitted'){
            await mark('interrupted',null,'--unclicked');
            keep.delete(id);
            return submit;
        }
        stats.submissions++;
        let landing=id;
        const end=Date.now()+Math.max(1,waitSeconds)*1000;
        do{
            await sleep(Math.min(3000,Math.max(850,waitSeconds*20)));
            const a=await status(id);
            const children=(a.tabs||[]).filter(t=>!previous.has(t.tabId)&&t.owner!=='human'&&domain(t.url)&&
                (t.openerTabId===id || (!t.openerTabId && t.ownedByCaller && !t.visible &&
                    (!profileId || t.profileId===profileId) && /^https:\/\/bar\.cnki\.net\/bar\/download\//i.test(t.url))));
            if(children.length===1){
                landing=children[0].tabId;
                created.add(landing);keep.add(landing);
            }
            const b=landing===id?a:await status(landing);
            const files=freshFiles([...(a.downloads||[]),...(b.downloads||[])],before);
            if(files.length>1)break;
            if(files.length===1){
                const saved=await receive(files[0]);
                if(saved.saved){keep.delete(id);keep.delete(landing)}
                return {...saved,tabId:landing};
            }
            if(!own(b))return {status:'manual_control',tabId:landing};
            if(!b.loading){
                const scan=await inspect(landing,'gate',b);
                if(!['clear','loading'].includes(scan.status))return {...scan,tabId:landing};
            }
            await tick();
        }while(Date.now()<end);
        return {status:'download_not_confirmed',tabId:landing};
    }
    async function search(reused){
        const {code,title}=current;
        if(!title || title.length>450 || !/^[\w-]{1,60}$/.test(code))throw Error('不合规的题录');
        const url='https://kns.cnki.net/kns8s/defaultresult/index?kw='+encodeURIComponent('"'+title+'"');
        const s=await status(worker);
        if(s.tabId!==worker||!own(s)||s.visible)return {status:'manual_control'};
        if(!domain(s.url))return {status:'unexpected_origin'};
        if(reused){
            // A warning may arrive after the previous receipt during the inter-paper pause.
            const gate=await inspect(worker,'gate',s);
            if(gate.status!=='clear')return gate;
        }
        await tick(true);
        if(s.url!==url){
            stats.searches++;
            await call('navigate',{tabId:worker,url,readiness:'domContentLoaded'});
        }
        let r,following=false;
        for(let j=0;j<32;j++){
            r=await inspect(worker);
            if(r.status==='ready')return submit();
            if(r.status==='details'){
                if(!following){
                    following=true;
                    const follow=await inspect(worker,'detail').catch(()=>({status:'loading'}));
                    if(manual(follow.status)||follow.status==='rate_limited')return follow;
                }
            }else if(r.status!=='loading' && !(j<7 && ['not_found','mismatch','no_pdf','login_required'].includes(r.status)))return r;
            await sleep(800);
            await tick();
        }
        return {status:'page_timeout'};
    }
    async function handoff(gate,id,canWait,alreadyVisible){
        if(id)keep.add(id);
        if(!alreadyVisible)await mark(gate.status,id);
        const prompt={...gate,tabId:allowPrompt?id:null};
        if(!allowPrompt){
            if(!current.submittedAt)keep.delete(id);
            return prompt;
        }
        if(!id || (!alreadyVisible && !await reveal(id,gate.status)))return prompt;
        await event(gate.status,{tabId:id,uncertain:!!gate.uncertain});
        if(!canWait||manualTimeoutSeconds===0)return prompt;
        if(!observe)observe=eval(await read('scripts/resume.js'));
        const seen=await observe({tools,tabId:id,reason:gate.status,timeoutSeconds:manualTimeoutSeconds,
            tick,confirmed:!!(alreadyVisible&&afterManual),
            released:async()=>!!current.submittedAt && (await pendingFiles(id)).length>0});
        if(seen.state!=='recheck')return {...prompt,status:seen.state};
        await tick(true);
        await event('rechecking');
        return {status:'recheck'};
    }
    async function paper(prior){
        const prompted=new Set();
        const pendingId=current.pauseTab || (afterManual?tabId:null);
        let gate=null;
        if(current.submittedAt){
            const priorReceipt=await recover(pendingId);
            if(priorReceipt.saved||!manual(current.status))return priorReceipt;
        }
        if(manual(current.status) && pendingId && tab(prior,pendingId)){
            profileId=tab(prior,pendingId)?.profileId||profileId;
            gate={status:current.status,tabId:pendingId,previous:true};
        }
        if(current.submittedAt && !gate)return recover(pendingId,true);
        for(;;){
            if(!gate){
                const reused=!!worker;
                if(!worker){
                    const check=await preflight();
                    if(check.status!=='institution_ready')gate=check;
                }
                if(!gate)gate=await search(reused);
            }
            if(!manual(gate.status))return gate;
            const id=gate.tabId||worker;
            const answer=await handoff(gate,id,!prompted.has(gate.status),gate.previous);
            if(answer.status!=='recheck')return answer;
            prompted.add(gate.status);
            // Never reclaim or navigate a foreground tab after the user takes control.
            const oldWorker=worker;
            worker=null;
            if(current.submittedAt){
                const delivered=await recover(id,true);
                if(!delivered.saved)return delivered;
                if(oldWorker)keep.delete(oldWorker);
                keep.delete(id);
                return delivered;
            }
            keep.delete(id);
            await closeOwn(id).catch(()=>{});
            if(oldWorker && oldWorker!==id)await closeOwn(oldWorker).catch(()=>{});
            gate=null;
        }
    }

    const lock=await queue('begin');
    if(lock.state==='busy')return {state:'busy',completed,stats};
    if(!lock.lease)throw Error('队列无法锁定。');
    lease=lock.lease;
    try{
        current=await queue('next');
        if(!current)return await result();
        if(current.status==='rate_limited')return await result('rate_limited');
        const prior=await status();
        if(!prior.available)return await result('browser_unavailable');
        const payload=await read('assets/知网批量下载助手.user.js');
        core=payload.split('// CNKI_PAGE_BEGIN')[1]?.split('// CNKI_PAGE_END')[0];
        if(!core?.includes('function cnkiPage')||core.length>18000)throw Error('页面适配器缺失或损坏');
        let count=0;
        while(current){
            if(current.status==='rate_limited')return await result('rate_limited');
            if(count>=limit)return await result('batch_limit');
            if(count)await waitGap();
            const r=await paper(count?await status():prior);
            afterManual=false;
            const id=r.tabId||worker;
            if(manual(r.status))return await result(r.status,{tabId:r.tabId,exact:!!r.key&&r.key===current.cnki});
            if(r.status==='ok')completed.push(current.code);
            else if(['access_denied','not_found','mismatch','no_pdf','unsupported_format','invalid_file','review'].includes(r.status)){
                if(!r.saved)await mark(r.status);
            }else{
                if(['rate_limited','download_not_confirmed','origin_rejected'].includes(r.status))await mark(r.status,id);
                return await result(r.status,{tabId:id});
            }
            if(id && id!==worker)await closeOwn(id);
            count++;
            await event('progress',{status:r.status});
            current=await queue('next');
        }
        return await result();
    }catch(err){
        if(err.halt==='stopped')return await result('stopped');
        if(err.halt)return {state:err.halt,completed,stats,code:current?.code};
        throw err;
    }finally{
        for(const id of created)await closeOwn(id).catch(()=>{});
        await queue('end').catch(()=>{});
    }
})
