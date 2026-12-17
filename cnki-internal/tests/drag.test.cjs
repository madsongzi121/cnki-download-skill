const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const assist=eval(fs.readFileSync(path.join(__dirname,'../scripts/drag.js'),'utf8'));
const plain='- slider "滑块" [ref=t3-handle]\n- group "滑轨末端" [ref=t3-end]';
function fixture(before,after,owner=true){
    const actions=[];
    let read=0;
    const tools={
        mcp__t3_code__preview_status:async()=>({structuredContent:{available:true,tabId:'one',visible:true,control:{ownedByCaller:owner},url:'https://kns.cnki.net/index'}}),
        mcp__t3_code__preview_snapshot:async()=>({structuredContent:{accessibilityTree:read++?after:before}}),
        mcp__t3_code__preview_act:async args=>{actions.push(args);return {structuredContent:{}}}
    };
    return {actions,go:(requested=true)=>assist({tools,tabId:'one',requested})};
}
test('One requested plain drag can only lead to a recheck, never to success.',async()=>{
    const f=fixture(plain,'- link "PDF下载"');
    assert.equal((await f.go()).state,'recheck');assert.equal(f.actions.length,1);
    assert.equal(f.actions[0].action,'drag');assert.equal(f.actions[0].source,'aria-ref=t3-handle');
});
test('No action without authorization, target, or control, or on a puzzle or sign-in.',async()=>{
    for(const [view,requested,owner] of [[plain,false,true],[plain,true,false],[plain.split('\n')[0],true,true],[plain+'\n拼图',true,true],[plain+'\nIP登录',true,true]]){
        const f=fixture(view,'',owner);assert.equal((await f.go(requested)).state,'manual');assert.equal(f.actions.length,0);
    }
});
test('A drag that changes nothing is not repeated.',async()=>{
    const f=fixture(plain,plain);
    assert.equal((await f.go()).state,'manual');assert.equal(f.actions.length,1);
});
