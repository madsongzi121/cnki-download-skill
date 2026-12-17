// A single, user-requested browser drag between two accessible controls.
// This does not infer targets from images, read challenge IDs, replay requests or manufacture a passed state.
(async function assistDrag({tools,tabId,requested=false}) {
    const manual={state:'manual',tabId};
    if(requested!==true || !tabId)return manual;
    const status=(await tools.mcp__t3_code__preview_status({tabId})).structuredContent;
    if(!status?.available || status.tabId!==tabId || !status.visible || status.loading ||
       !status.control?.ownedByCaller || !/^https:\/\/kns\.cnki\.net\//i.test(status.url))return manual;
    const snap=async()=> (await tools.mcp__t3_code__preview_snapshot({tabId})).structuredContent?.accessibilityTree||'';
    const view=await snap();
    if(!view || /请本人|必须由本人|拼图|图形验证|短信验证码|输入密码|IP\s*登录|登录即同意|支付|购买/.test(view))return manual;
    const refs=re=>view.split('\n').filter(l=>re.test(l)&&!/\[disabled\]|\[hidden\]/.test(l))
        .map(l=>l.match(/\[ref=([A-Za-z0-9_-]+)\]/)?.[1]).filter(Boolean);
    const handle=refs(/- (?:slider|button) "(?:拖动滑块|向右滑动|滑块|拖动手柄)"/);
    const target=refs(/- (?:generic|button|group) "(?:滑动终点|滑块终点|拖到这里|滑动到这里|滑轨末端)"/);
    if(handle.length!==1 || target.length!==1 || handle[0]===target[0])return manual;
    const r=await tools.mcp__t3_code__preview_act({tabId,action:'drag',source:'aria-ref='+handle[0],target:'aria-ref='+target[0],timeoutMs:5000});
    if(!r || r.isError)return manual;
    const after=await snap();
    if(!after||/滑块|拼图|拖动手柄|验证失败|重试|向右滑动/.test(after))return manual;
    return {state:'recheck',tabId};
})

