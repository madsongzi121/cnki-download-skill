// T3 helper for the public Packaging Engineering journal. One paper per call, one request per paper.
// The publisher lists the design and engineering series on different sites.
(async function journalPaper({tools,dir,out,python='python3',code,tabId=null,waitSeconds=7200,intervalMs=15000}){
    if(!/^[A-Za-z0-9_-]{1,60}$/.test(code))throw Error('编号不合法');
    const quote=s=>"'"+String(s).replace(/'/g,"'\\''")+"'";
    const cli=async args=>{
        const r=await tools.exec_command({cmd:args.map(quote).join(' '),max_output_tokens:12000,yield_time_ms:30000});
        if(r.exit_code!==0)throw Error('本地文件处理未完成');
        return JSON.parse(r.output.trim().split('\n').at(-1));
    };
    const task=async (op,...args)=>cli([python,dir+'/scripts/queue.py',op,'--out',out,'--code',code,...args]);
    const item=await task('get');
    const end=Date.now()+1000*Math.max(1,waitSeconds);
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    const state=(v,extra={})=>({code,state:v,tabId,...extra});
    if(['ok','existing'].includes(item.status))return state('already_verified');
    const doi=item.doi||'';
    const domain=item.article?.split('/')[2];
    if(item.journal!=='包装工程'|| !/^10\.19554\/j\.cnki\.1001-3563\.\d{4}\.\d{2}\.\d{3}$/.test(doi) ||
       !['www.designartj.com','jslm.packjour.cn'].includes(domain) ||
       !['http://','https://'].some(p=>item.article===p+domain+'/CN/'+doi)||!item.author||!item.title)return state('ineligible');
    const home=item.article.split('/CN/')[0];
    const pdf=home+'/CN/PDF/'+doi;
    const call=async (n,opts)=>{
        const a=await tools['mcp__t3_code__'+(n==='close'?'t3_':'')+'preview_'+n](opts);
        if(a.isError||!a.structuredContent)throw Error('内置浏览器 '+n+' 失败，请核对本篇下载记录');
        return a.structuredContent;
    };
    const current=()=>call('status',tabId?{tabId}:{});
    const owns=r=>!!tabId&&r.tabId===tabId&&r.control?.ownedByCaller;
    const same=r=>typeof r.url==='string'&&r.url.startsWith(home+'/CN/');
    const snapshot=async()=>(await call('snapshot',{tabId})).accessibilityTree||'';
    const gate=s=>/安全验证|人机验证|验证码|请完成验证|请先登录|登录后下载|付费下载|确认购买|余额不足|支付订单|限制下载|操作过于频繁/.test(s);
    const norm=t=>(t||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
    const act=async (s,pattern,action='click',params={})=>{
        const lines=s.split('\n').filter(l=>pattern.test(l));
        const ref=lines.length===1&&lines[0].match(/\[ref=([\w-]+)\]/)?.[1];
        if(!ref)return false;
        await call('act',{action,tabId,locator:'aria-ref='+ref,timeoutMs:20000,...params});
        return true;
    };
    const mark=v=>task('mark','--state',v);
    const received=r=>(r.downloads||[]).filter(d=>d.url?.split(/[?#]/)[0]===pdf&&d.path&&d.sizeBytes>0);
    const accept=async file=>{
        const saved=await task('accept','--source','journal','--file',file.path);
        return state(saved.status,{pages:saved.pages,bytes:file.sizeBytes});
    };
    const prior=await current();
    if(!prior.available)return state('browser_unavailable');
    const pending=['waiting_download','download_not_confirmed'].includes(item.status);
    if(tabId){
        if(prior.tabId!==tabId||!same(prior))return state('wrong_tab');
        const hits=received(prior);
        if(hits.length)return accept(hits.at(-1));
        if(!pending)return state('review_previous_tab');
    }else{
        if(pending || !['pending','login_required','stale','interrupted'].includes(item.status))return state('review_previous_download');
        const page=await call('open',{url:domain==='www.designartj.com'?home+'/CN/home':item.article,open:false,reuseExistingTab:false});
        tabId=page.tabId;
        if(!tabId)return state('browser_unavailable');
        let s;
        for(let i=0;i<30;i++){
            const now=await current();
            if(!owns(now))return state('manual_control');
            if(now.loadError)return state('page_error');
            if(same(now)&&!now.loading){
                s=await snapshot();
                if(gate(s))return state('manual_check');
                const ready=domain==='www.designartj.com'?s.includes('textbox "标题 / 作者'):norm(s).includes(norm(item.title));
                if(ready)break;
                s=null;
            }
            await wait(1000);
        }
        if(!s)return state('page_timeout');
        if(domain==='www.designartj.com'){
            if(!await act(s,/textbox "标题 \/ 作者/,'type',{text:item.title,clear:true}))return state('search_field_unavailable');
            if(!await act(await snapshot(),/button ""/))return state('search_unavailable');
            for(let i=0;i<35;i++){
                await wait(1000);
                const now=await current();
                if(!owns(now))return state('manual_control');
                if(!same(now))return state('unexpected_origin');
                s=await snapshot();
                if(gate(s))return state('manual_check');
                if(s.includes('共找到') && s.includes('可下载全文') && s.includes('link "PDF全文"'))break;
            }
            const one=/共找到\s*1\s*条/.test(s)&&s.includes('可下载全文')&&s.includes('/CN/'+doi);
            if(!one||!norm(s).includes(norm(item.title))||!norm(s).includes(norm(item.author)))return state('review_metadata');
            if(!(await current()).control?.ownedByCaller)return state('manual_control');
            await mark('waiting_download');
            if(!await act(s,/link "PDF全文"/)){
                await mark('download_not_confirmed');return state('no_pdf');
            }
        }else{
            const info=(await call('evaluate',{tabId,expression:'(()=>({title:document.title,author:document.querySelector("meta[name=citation_author]")?.content,doi:document.querySelector("meta[name=citation_doi]")?.content,buttons:[...document.querySelectorAll("i.main_content_center_right_pdf_i[onclick]")].filter(n=>n.getBoundingClientRect().width>0 && /PDF.*KB/.test(n.parentElement.innerText)).length}))()'})).value;
            if(info?.doi!==doi||norm(info?.author)!==norm(item.author)||norm(info?.title)!==norm(item.title)||info.buttons!==1)return state('review_metadata');
            if(!(await current()).control?.ownedByCaller)return state('manual_control');
            await mark('waiting_download');
            await call('act',{tabId,action:'click',locator:'i.main_content_center_right_pdf_i[onclick]:visible',timeoutMs:7000});
        }
    }
    let idle=0;
    while(Date.now()<end){
        const now=await current(),hits=received(now);
        if(hits.length)return accept(hits.at(-1));
        if(!owns(now))return state('manual_control');
        if(now.dialog||!same(now))return state('manual_check');
        if(!now.loading){
            if(gate(await snapshot()))return state('manual_check');
            if(++idle>=5){await mark('download_not_confirmed');return state('download_not_confirmed')}
        }else idle=0;
        await wait(Math.min(Math.max(2000,intervalMs),Math.max(1,end-Date.now())));
    }
    return state('waiting_download');
})

