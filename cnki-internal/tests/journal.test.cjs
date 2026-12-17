const test=require('node:test'), assert=require('node:assert/strict');
const run=eval(require('node:fs').readFileSync(require('node:path').join(__dirname,'../scripts/journal.js'),'utf8'));
const doi='10.19554/j.cnki.1001-3563.2024.16.004',host='http://www.designartj.com';
const item={title:'示例论文',author:'张某',journal:'包装工程',article:host+'/CN/'+doi,doi,status:'pending'};
function make(props={},view=''){
    let submitted=false,opened=false,clicks=0,accepted=false,fields=[];
    const tools={exec_command:async({cmd})=>{
        if(cmd.includes("'accept'")){accepted=true;assert.ok(cmd.includes("'--source' 'journal'"))}
        return {exit_code:0,output:JSON.stringify(accepted?{...item,status:'ok',pages:8}:{...item,...props})};
    }};
    for(let name of ['status','open','act','snapshot'])tools['mcp__t3_code__preview_'+name]=async a=>{
        if(name==='open'){assert.equal(a.open,false);opened=true}
        if(name==='snapshot'){
            const s=fields.length>=2?view:('- textbox "标题 / 作者 / DOI" [ref=box]\n- button "" [ref=search]');
            return {structuredContent:{accessibilityTree:s}};
        }
        if(name==='act'){
            fields.push(a.locator);
            if(a.locator==='aria-ref=pdf'){submitted=true;clicks++}
        }
        return {structuredContent:{available:true,tabId:opened?'paper':null,url:host+'/CN/home',control:{ownedByCaller:true},
            downloads:submitted?[{path:'/test.pdf',url:host+'/CN/PDF/'+doi+'?temporary=1',sizeBytes:10250}]:[]}};
    };
    return {run:()=>run({tools,code:'C02',dir:'/test',out:'/tmp',waitSeconds:20}),counts:()=>({clicks,opened,accepted})};
}
test('Journal follows the visible public PDF link, then verifies the receipt without returning a signed URL.',async()=>{
    const f=make({},'共找到 1 条结果\n示例论文 张某 可下载全文\n- /url: '+host+'/CN/'+doi+'\n- link "PDF全文" [ref=pdf]');
    const r=await f.run();assert.equal(r.state,'ok');assert.equal(r.pages,8);
    assert.deepEqual(f.counts(),{clicks:1,opened:true,accepted:true});
    assert.equal(JSON.stringify(r).includes('temporary'),false);
});
test('A publisher title mismatch, pay notice or verification cannot cause a click.',async()=>{
    for(let line of ['作者错误','确认购买 张某','安全验证 张某']){
        const f=make({},'共找到 1 条结果\n示例论文 '+line+' 可下载全文\n- /url: '+host+'/CN/'+doi+'\n- link "PDF全文" [ref=pdf]');
        const r=await f.run();assert.ok(['review_metadata','manual_check'].includes(r.state));assert.equal(f.counts().clicks,0);
    }
});
test('A pending receipt, existing paper or foreign URL cannot start another transfer.',async()=>{
    for(let props of [{status:'waiting_download'},{status:'ok'},{article:'http://www.designartj.com.example.org/CN/'+doi}]){
        const f=make(props);await f.run();assert.equal(f.counts().opened,false);
    }
});
