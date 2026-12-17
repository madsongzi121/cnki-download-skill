// Observe only. A change here permits a fresh check, never a download by itself.
(async function resumeCNKI({tools,run,tabId,reason,timeoutSeconds=600,intervalMs=5000,
                            tick=async()=>{},released=()=>false,confirmed=false,...opts}) {
    if(!tabId || !['login_required','captcha_required'].includes(reason))throw Error('请选择等待登录或验证的任务标签。');
    const end=Date.now()+Math.max(0,timeoutSeconds)*1000;
    const prompt={state:reason,tabId};
    const recheck=()=>run?run({tools,tabId,afterManual:true,...opts}):{state:'recheck',tabId};
    let sawForm=false,sawChallenge=false;
    while(Date.now()<end){
        await tick();
        const r=(await tools.mcp__t3_code__preview_status({})).structuredContent;
        if(!r?.available)return prompt;
        const tab=r.tabs?.find(t=>t.tabId===tabId) || (r.tabId===tabId?r:null);
        if(!tab) return reason==='login_required'?recheck():prompt;
        if(!tab.loading && /^https:\/\/(?:[a-z0-9-]+\.)*cnki\.(?:net|com\.cn)\//i.test(tab.url)){
            const view=(await tools.mcp__t3_code__preview_snapshot({tabId})).structuredContent;
            if(view?.accessibilityTree){
                const text=view.accessibilityTree.split('\n')
                    .filter(l=>!/textbox|searchbox|\/url:|password/i.test(l)).join('\n');
                const challenge=/安全验证|拼图验证|滑块验证|拖动.{0,12}(?:拼图|滑块)|人机验证|请(?:按顺序|依次|按提示)(?:点击|点选)|验证码校验|请完成以下验证|请通过验证后|访问行为异常|captcha/i.test(text);
                const form=/IP\s*登录|校外访问|机构登录|请先登录|登录即同意|登录已失效/.test(text);
                const institution=/退出机构|机构已登录|机构登录成功|IP\s*(?:认证|登录)成功|已通过IP认证|机构退出|欢迎.{2,60}的朋友/.test(text);
                const controls=/总库|检索设置|高级检索|我的CNKI|PDF\s*下载|文献下载|退出机构|退出登录|机构已登录/.test(text);
                if(/(?:访问|请求|操作|下载|检索)(?:次数)?(?:过于|太|过)?频繁|下载(?:次数|数量|量)?(?:已达|达到|超出|超过).{0,8}(?:上限|限制|限额)|(?:限制|暂停)(?:当日|今日)?下载|请稍后再试|Too Many Requests|\b429\b/i.test(text))return {state:'rate_limited',tabId};
                if(!challenge){
                    if(reason==='login_required' && (institution || ((confirmed||sawForm) && !form && controls)))return recheck();
                    // An iframe can hide all challenge text from accessibility snapshots.
                    // The background article by itself is never evidence of completion.
                    if(reason==='captcha_required' && (((sawChallenge||confirmed) && (controls || form)) || await released(tabId)))return recheck();
                }
                if(challenge)sawChallenge=true;
                if(form || challenge)sawForm=true;
            }
        }
        await new Promise(resolve=>setTimeout(resolve,Math.min(Math.max(2000,intervalMs),Math.max(0,end-Date.now()))));
    }
    return prompt;
})
