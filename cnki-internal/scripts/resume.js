// Observe only the visible controls. Never read inputs, cookies or authentication codes.
(async function resumeCNKI({tools,run,tabId,reason,timeoutSeconds=120,intervalMs=5000,...opts}) {
    if(!tabId || !['login_required','captcha_required'].includes(reason))throw Error('请选择等待登录或验证的任务标签。');
    const end=Date.now()+Math.max(0,timeoutSeconds)*1000;
    const prompt={state:reason,tabId};
    let seen=false;
    while(Date.now()<end) {
        const r=(await tools.mcp__t3_code__preview_status({})).structuredContent;
        if(!r?.available)return prompt;
        const tab=r.tabs?.find(t=>t.tabId===tabId) || (r.tabId===tabId?r:null);
        if(!tab){
            if(!seen)return prompt;
            break; // A close only permits a fresh check. It never counts as success.
        }
        if(!tab.loading && /^https:\/\/(?:[a-z0-9-]+\.)*cnki\.(?:net|com\.cn)\//i.test(tab.url)){
            const view=(await tools.mcp__t3_code__preview_snapshot({tabId})).structuredContent;
            if(view?.accessibilityTree) {
                const visible=view.accessibilityTree.split('\n').filter(l=>!l.includes('textbox')&&!l.includes('/url:')).join('\n');
                const captcha=/安全验证|拼图验证|滑块验证|拖动.{0,10}拼图|人机验证/.test(visible);
                const login=/IP\s*登录|校外访问|机构登录|请先登录|登录即同意/.test(visible);
                const controls=/总库|检索设置|我的CNKI|PDF下载|退出登录|文献下载|退出机构|已登录/.test(visible);
                if(captcha || (reason==='login_required'&&login))seen=true;
                if(!captcha && controls && (reason==='captcha_required'?seen:(!login&&seen) || (/退出机构|机构已登录|登录成功/.test(visible)&&!/IP\s*登录/.test(visible))))break;
            }
        }
        await new Promise(resolve=>setTimeout(resolve,Math.min(Math.max(2000,intervalMs),Math.max(0,end-Date.now()))));
    }
    if(Date.now()>=end)return prompt;
    return run({tools,tabId,afterManual:true,...opts});
})

