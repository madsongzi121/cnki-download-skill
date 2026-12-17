// ==UserScript==
// @name         知网批量下载助手（知网官方渠道限定）
// @name:en      CNKI Batch Downloader (local resume edition)
// @namespace    local.cnki.download.resume
// @version      2.2.0
// @description  知网官方入口，T3 机构登录预检，后台串行下载，人工验证后复查，保留原件。
// @description:en Download selected papers in the background, pause for manual sign-in or verification, and preserve existing files.
// @author       HUST HuangZhenbin (v1.5.0), local modifications
// @license      MIT
// @match        https://kns.cnki.net/*
// @noframes
// @run-at       document-idle
// @connect      cnki.net
// @connect      cnki.com.cn
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        GM_openInTab
// ==/UserScript==
// Derived from https://greasyfork.org/scripts/560374 (MIT).
// Copyright (c) HUST HuangZhenbin
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

(function() {
    'use strict';

    // CNKI_PAGE_BEGIN
    // T3 runs the same small DOM adapter as the userscript. No GM APIs or session data cross this boundary.
    function cnkiLink(raw, base = location.href) {
        if (!raw) return '';
        try {
            const url = new URL(raw, base);
            if (url.protocol !== 'https:' || url.username || url.password || url.port ||
                !/^(?:[\w-]+\.)*cnki\.(?:net|com\.cn)$/i.test(url.hostname)) return '';
            return url.href;
        } catch { return ''; }
    }

    function onScreen(el) {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 ||
            r.top >= innerHeight || r.left >= innerWidth) return false;
        for (let p=el; p; p=p.parentElement) {
            const s = getComputedStyle(p);
            if (p.hidden || p.getAttribute('aria-hidden')==='true' || s.display === 'none' ||
                s.visibility === 'hidden' || s.visibility === 'collapse' || s.opacity === '0') return false;
        }
        return true;
    }

    function hasChallenge() {
        const widgets = '#tcaptcha_transform_dy, .tencent-captcha-dy__header-text, iframe[src*="captcha"], .slider-verify, .verify-bar, #captcha-element, .captcha-element';
        return Array.from(document.querySelectorAll(widgets)).some(onScreen);
    }

    // Read only visible account controls. Never infer institution access from a personal
    // account, the availability of a PDF, an author's affiliation or a cached flag.
    function institutionStatus() {
        const visible=sel=>Array.from(document.querySelectorAll(sel)).filter(el=>
            !el.closest('#cnki-overlay,tbody,.author,.list-item,.wx-tit,article,footer') && onScreen(el));
        const text=el=>Array.from(el.childNodes,n=>{
            if(n.nodeType===3)return n.nodeValue.replace(/\s+/g,'');
            if(n.nodeType!==1||n.matches('input,script,style,textarea,select,template,form')||!onScreen(n))return '';
            return text(n);
        }).join('\n');
        const accountArea='header,[role=banner],.header,#header,.head,.topbar,.top-bar,.top-menu,.user-info,.login-info,.user-box,.login-box,#login,.loginbar,.org-login,.institution-login,.org-info,.welcome,.top-login,.login-status';
        const chooser='dialog,[role=dialog],[role=listbox],[role=option],[aria-modal=true],.layui-layer,.modal,.suggest,.dropdown-menu,.org-list,form';
        const headers=visible(accountArea).filter(el=>!el.closest(chooser));
        const buttons=Array.from(document.querySelectorAll('a,button,[role=button]'))
            .filter(el=>/机构|IP|校外访问|欢迎/.test(el.textContent) && !el.closest('#cnki-overlay,main,tbody,article,footer') && onScreen(el))
            .map(text).filter(t=>t.length<65);
        // Never concatenate neighboring controls such as personal “退出” and “机构登录”.
        const labels=headers.map(text).filter(t=>t.length<1600).concat(buttons).flatMap(s=>s.split('\n')).filter(Boolean);
        if (labels.some(t=>/机构(?:账号|登录|授权)?(?:已过期|已失效|未登录)|未登录机构|未通过IP认证|IP认证失败|机构登录失败/.test(t)))return 'login_required';
        if (labels.some(t=>/^(?:请先|请|进入)?(?:机构登录|IP登录|登录机构)$/.test(t)))return 'login_required';
        if (labels.some(t=>/退出机构(?:登录)?|机构退出|机构已登录|机构登录成功|已通过IP认证|IP(?:登录|认证)成功|IP已登录|^已登录机构[：:]|欢迎.{2,60}的朋友/.test(t)))return 'institution_ready';
        // Some KNS headers show only the signed-in institution's name.
        const names=visible('#orgName,#orgname,.org-name,.orgName,.orgname,.institution-name,.institutionName,.org-user-name,.organization-name,.user-org,#institutionName,.org-info .name,.org-login .name,.institution-login .name');
        const named=names.some(el=>{
            if(!el.closest(accountArea)||el.closest(chooser)||el.closest('main,.result-list,.result-table-list'))return false;
            const name=text(el).replace(/\n/g,'');
            return name.length>=3 && name.length<=80 && !/选择|注册|登录|退出|切换|未认证|试用|^机构|请|游客|^个人/.test(name) &&
                /大学|学院|学校|图书馆|研究[所院]|科学院|医院|中心|有限公司/.test(name);
        });
        if (named) return 'institution_ready';
        return labels.some(t=>/机构登录|IP登录|校外访问|登录机构/.test(t))?'login_required':'session_unknown';
    }

    function serviceNotice(text) {
        if (/(?:访问|请求|操作|下载|检索)(?:次数)?(?:过于|太|过)?频繁|下载(?:次数|数量|量)?(?:已达|达到|超出|超过).{0,8}(?:上限|限制|限额)|(?:限制|暂停)(?:当日|今日)?下载|请稍后再试|Too Many Requests|^429\b/i.test(text))return 'rate_limited';
        if (/请(?:按顺序|依次|按提示)(?:点选|点击)|请(?:点选|点击图中|点击下图)|拖动.{0,12}(?:拼图|滑块)|安全验证|滑块验证|拼图验证|人机验证|请完成以下验证|请通过验证后|访问行为异常/.test(text))return 'captcha_required';
        return '';
    }

    function blockText(text) {
        if (/机构未订购|不在.{0,16}订购范围|无下载权限|暂无.{0,8}(?:下载|访问)权限|需付费|付费下载|立即购买|确认购买|余额不足|购买该文献|支付订单|支付金额|扣费确认/.test(text)) return 'access_denied';
        if (/请先登录|需登录|登录后(?:方可|才能|可)?(?:使用|阅读|下载|访问)|请登录后|登录已失效|未登录/.test(text)) return 'login_required';
        return '';
    }

    function pageGate() {
        const body = document.body;
        if (!body) return 'loading';
        const popups = [...document.querySelectorAll('dialog,[role=dialog],[role=alert],.layui-layer,.loginbox,.login-box,.login-form,.login-regist,.modal,.cz-alert,button,input[type=password]')]
            .filter(n => !n.closest('#cnki-overlay') && onScreen(n));
        const popupText = popups.map(n => n.innerText || '').join(' ');
        const listing=!!document.querySelector('td.name,.wx-tit h1,h1.title');
        const challenge=hasChallenge();
        const pageText=!listing||challenge?(body.innerText||'').slice(0,2600):'';
        const notice=serviceNotice([popupText,pageText,listing?'':document.title].join(' '));
        if (notice==='rate_limited')return notice;
        if (challenge)return 'captcha_required';
        if (notice) return notice;
        if (popups.some(n => n.matches('input[type=password]') || /^IP\s*登录/.test(n.textContent.trim()))) return 'login_required';
        const reason = blockText(popupText);
        if (reason) return reason;
        if (/(?:^|\.)login\.cnki\.net$/.test(location.hostname) || /\/(?:login|signin)(?:[/.]|$)/i.test(location.pathname)) return 'login_required';
        if (!listing)return blockText(pageText.replace(/个人(?:账号)?未登录/g,''));
        return '';
    }

    // The standard CNKI PDF button also goes through /bar/download/order.
    // Accept that route only on the explicit PDF control, after verifying the paper.
    function officialPDF(a,href) {
        return a?.id==='pdfDown' && /PDF\s*下载/i.test(a.textContent.trim()) &&
            /^https:\/\/bar\.cnki\.net\/bar\/download\/order(?:[?#]|$)/i.test(href);
    }
    function activateCNKI(a) {
        const old=a.getAttribute('target');
        try {a.target='_self';a.click()} finally {
            if(old===null)a.removeAttribute('target');else a.setAttribute('target',old);
        }
    }
    function cnkiPage(wanted, command='check') {
        if (!cnkiLink(location.href)) return {status:'unexpected_origin'};
        const gate = pageGate();
        if (gate) return {status:gate};
        if (command === 'gate') return {status:'clear'};
        if (command === 'session') return {status:institutionStatus()};
        if (location.hostname !== 'kns.cnki.net') return {status:'unexpected_origin'};
        if (institutionStatus()==='login_required') return {status:'login_required'};
        const norm = s => (s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
        if (/^\/kcms2?\/article\/abstract(?:\/|$)/i.test(location.pathname)) {
            const get=sel=>document.querySelector(sel)?.innerText?.trim()||'';
            const title=get('.wx-tit h1')||get('h1.title');
            const author=get('.wx-tit .author')||get('.author');
            const journal=get('.doc-top .publication-name')||get('.top-tip .publication-name');
            const pub=get('.doc-top')||get('.top-tip');
            if(!title || !author || !pub)return {status:'loading'};
            const sameDOI=!!wanted.doi&&document.body.innerText.toLowerCase().includes(wanted.doi.toLowerCase());
            if(norm(title)!==norm(wanted.title)||!wanted.author||!norm(author).includes(norm(wanted.author))||
              (!sameDOI&&(!wanted.journal||norm(wanted.journal)!==norm(journal)||!wanted.year||!pub.includes(String(wanted.year)))))return {status:'mismatch'};
            const b=[...document.querySelectorAll('a#pdfDown,.btn-dlpdf a')].find(n=>n.getClientRects().length && getComputedStyle(n).visibility!=='hidden');
            if(!b)return {status:'no_pdf'};
            const label=[b.title,b.className,b.getAttribute('aria-label'),b.textContent].join(' ');
            const why=blockText(label);
            if(why)return {status:why};
            if(/icon-notlogged/.test(label))return {status:'login_required'};
            if(/支付|购买|付费|扣费|收费|无权限|[¥￥]\s*\d/.test(label)||/确认付款|支付金额|确认购买|余额不足|立即购买|付费下载|扣费确认/.test(document.body.innerText))return {status:'access_denied'};
            const href=cnkiLink(b.getAttribute('href'));
            if(!href||!/PDF\s*下载/i.test(label))return {status:'no_pdf'};
            if(/\/(?:pay|payorder|purchase|buy|checkout|order)(?:[/.?#]|$)/i.test(href)&&!officialPDF(b,href))return {status:'access_denied'};
            if(command!=='download')return {status:'ready',detail:true};
            activateCNKI(b);
            return {status:'submitted'};
        }
        const rows = [...document.querySelectorAll('tbody tr,.list-item,div[class*="result-item"]')].filter(t=>!t.closest('#cnki-overlay'));
        const records = rows.map(tr => {
            const link = tr.querySelector('.name a.fz14,.name a[href*="kcms"],a.fz14,.title a[href*="kcms"]');
            const title = link?.textContent.trim();
            const read = sel=>tr.querySelector(sel)?.textContent.trim() || '';
            const carrier = tr.querySelector('[data-filename]');
            const key = carrier?.getAttribute('data-filename') || '';
            const author = read('.author'), journal = read('.source'), date = read('.date');
            return {tr,link,title,author,journal,date,key};
        }).filter(x=> x.title && cnkiLink(x.link.href));
        const matches = records.filter(x => {
            if (!norm(wanted.title) || norm(wanted.title)!==norm(x.title)) return false;
            if (wanted.cnki && x.key && wanted.cnki.toUpperCase() !== x.key.toUpperCase()) return false;
            if (wanted.author && !norm(x.author).includes(norm(wanted.author))) return false;
            if (wanted.journal && norm(wanted.journal)!==norm(x.journal)) return false;
            // The result list can show online-first dates. Only the detail page can
            // resolve a different publication year, after title/author/journal match.
            if (wanted.year && x.date && !x.date.includes(String(wanted.year)) && !(wanted.cnki&&x.key) &&
                !(wanted.author && wanted.journal && /^https:\/\/kns\.cnki\.net\/kcms2?\/article\/abstract(?:[/?#]|$)/i.test(x.link.href)))return false;
            return !!(wanted.cnki && x.key || (wanted.author && (wanted.journal || wanted.year && x.date)));
        });
        if (matches.length !== 1) {
            const empty=/共找到\s*0\s*条|未找到相关结果|暂无数据/.test(document.body.innerText || '');
            return {status:records.length?'mismatch':empty?'not_found':'loading',count:records.length};
        }
        const row = matches[0], a=row.tr.querySelector('a.downloadlink,a.icon-download,a#pdfDown,.btn-dlpdf a');
        const meta = {key:row.key,title:row.title};
        const needDetails=()=>{
            if(!/^https:\/\/kns\.cnki\.net\/kcms2?\/article\/abstract(?:[/?#]|$)/i.test(cnkiLink(row.link.href)))return {...meta,status:'no_pdf'};
            if(command==='detail')activateCNKI(row.link);
            return {...meta,status:'details'};
        };
        if (!a) return needDetails();
        const label=[a.className,a.title,a.getAttribute('aria-label'),a.textContent].join(' ');
        if (/icon-notlogged/.test(label) || blockText(label)==='login_required') return {...meta,status:'login_required'};
        if (blockText(label) || /icon-(?:pay|noauth)|购买|无权限|付费|收费|扣款|扣费|支付|[¥￥]\s*\d/i.test(label)) return {...meta,status:'access_denied'};
        const target=cnkiLink(a.getAttribute('href'));
        if (!target) return {...meta,status:'no_pdf'};
        if (/\/(?:pay|payorder|purchase|buy|checkout)(?:[/.?#]|$)/i.test(target))return {...meta,status:'access_denied'};
        if (wanted.year&&row.date&&!row.date.includes(String(wanted.year)))return needDetails();
        if (/\/(?:download\/)?order(?:[/.?#]|$)/i.test(target))return needDetails();
        if (!a.getClientRects().length || getComputedStyle(a).visibility==='hidden') return {...meta,status:'no_pdf'};
        if (command !== 'download') return {...meta,status:'ready'};
        activateCNKI(a);
        return {...meta,status:'submitted'};
    }
    // CNKI_PAGE_END

    // --- 1. 配置与状态 ---
    let useWebVPN = GM_getValue('useWebVPN', false);
    let namingMode = GM_getValue('namingMode', 'title');

    const defaultLang = navigator.language.includes('zh') ? 'zh' : 'en';
    let currentLang = GM_getValue('cnki_lang', defaultLang);

    const REQUEST_GAP_MS = 4000;
    const DEFAULT_FOLDER = "CNKI_Downloads";

    let isRunning = false;
    let lastCheckedIndex = null;

    const ROW_SELECTORS = ['tbody tr', '.list-item', 'div[class*="result-item"]', 'li[class*="result"]', '.result-table-list tr', '.result-table tbody tr'];
    const ROW_LINK_SELECTORS = ['.fz14', '.name a', '.wx-tit h1', 'a[href*="kcms"]', 'a[href*="detail"]', 'a[href*="DefaultResult"]'];

    // --- 2. 国际化文本字典 ---
    const i18n = {
        zh: {
            title: "📚 知网批量下载助手",
            version: "v2.2.0",
            guide_title: "使用配置检查：",
            guide_browser: "<b>浏览器设置：</b>请关闭“下载前询问位置”。",
            guide_tamper: "<b>权限：</b>请允许扩展访问“管理下载”权限。",
            guide_overwrite: "<b>去重：</b>同一题录已下载时跳过。同名文件另存，请勿同时启用原版。",
            mask_title: "等待登录或验证",
            mask_desc: "",
            btn_resume: "✅ 已完成，重新检查",
            btn_stop_task: "⏹ 停止任务",
            report_title: "📊 下载报告",
            report_retry: "🔄 重试失败项",
            report_close: "关闭",
            label_folder: "📂 保存子文件夹:",
            label_naming: "🏷️ 命名:",
            opt_title_only: "仅标题",
            opt_year_title: "年份_标题",
            opt_date_title: "日期_标题",
            label_vpn: "WebVPN模式",
            btn_scan: "🔍 1. 扫描本页",
            btn_start: "▶ 2. 开始下载",
            btn_verify: "🛠️ 手动验证",
            btn_clear: "🗑 清空",
            btn_reset_history: "🧹 清除历史",
            btn_export_csv: "📥 CSV",
            btn_export_bibtex: "📥 BibTeX",
            btn_export_ris: "📥 RIS",
            tip_shift: "💡 <b>提示：</b> 按住 Shift 可多选。保存路径为浏览器下载目录下的子文件夹。",
            th_no: "No.",
            th_title: "标题",
            th_author: "日期/作者",
            th_status: "状态",
            th_detail: "详情",
            status_wait: "待下载",
            status_done: "✔ 完成",
            status_error: "✘ 失败",
            status_pay: "💰 需授权或付费",
            status_nopdf: "⚪ 无PDF",
            status_exists: "🔁 已存在",
            status_running: "⟳ 解析中...",
            status_downloading: "⬇ 下载中...",
            status_skip: "⚠ 跳过",
            status_ready: "准备就绪",
            status_stopped: "🚫 已停止",
            status_limited: "知网提示访问受限，本批已暂停。请按网站提示处理。",
            status_scanned: "新增 {new} 条，共 {total} 条。",
            status_total: "列表共 {total} 条",
            status_finished: "✅ 任务完成",
            status_verifying: "🛡️ 正在验证...",
            alert_no_item: "未找到文献",
            alert_no_check: "请先勾选文献",
            alert_history_clear: "确定清除下载历史记录？",
            alert_history_done: "已清除。",
            report_success: "成功",
            report_fail: "失败",
            report_pay: "付费",
            report_nopdf: "无PDF",
            report_exists: "已存在",
            main_btn: "批量下载",
            err_captcha: "需验证",
            err_no_auth: "无权限",
            err_download_fail: "下载失败",
            cool_down: "冷却",
            detail_abstract: "摘要:",
            detail_keywords: "关键词:",
            detail_journal: "期刊:",
            detail_cited: "被引",
            detail_downloads: "下载"
        },
        en: {
            title: "📚 CNKI Batch Downloader",
            version: "v2.2.0",
            guide_title: "Config Check:",
            guide_browser: "<b>Browser:</b> Disable 'Ask where to save'.",
            guide_tamper: "<b>Tampermonkey:</b> Allow 'Manage Downloads'.",
            guide_overwrite: "<b>Duplicate:</b> Skip previous downloads. Keep both files on a name conflict.",
            mask_title: "Waiting for access",
            mask_desc: "",
            btn_resume: "✅ Check again",
            btn_stop_task: "⏹ Stop",
            report_title: "📊 Report",
            report_retry: "🔄 Retry",
            report_close: "Close",
            label_folder: "📂 Sub-folder:",
            label_naming: "🏷️ Name:",
            opt_title_only: "Title Only",
            opt_year_title: "Year_Title",
            opt_date_title: "Date_Title",
            label_vpn: "WebVPN",
            btn_scan: "🔍 1. Scan",
            btn_start: "▶ 2. Start",
            btn_verify: "🛠️ Verify",
            btn_clear: "🗑 Clear",
            btn_reset_history: "🧹 Reset History",
            btn_export_csv: "📥 CSV",
            btn_export_bibtex: "📥 BibTeX",
            btn_export_ris: "📥 RIS",
            tip_shift: "💡 <b>Tip:</b> Shift+Click to select multiple. Saves to sub-folder of browser downloads.",
            th_no: "No.",
            th_title: "Title",
            th_author: "Date/Author",
            th_status: "Status",
            th_detail: "Details",
            status_wait: "Waiting",
            status_done: "✔ Done",
            status_error: "✘ Failed",
            status_pay: "💰 Pay Req",
            status_nopdf: "⚪ No PDF",
            status_exists: "🔁 Exists",
            status_running: "⟳ Parsing...",
            status_downloading: "⬇ Downloading...",
            status_skip: "⚠ Skipped",
            status_ready: "Ready",
            status_stopped: "🚫 Stopped",
            status_limited: "CNKI requested a pause. Follow the site's instructions before resuming.",
            status_scanned: "Added {new}, Total {total}.",
            status_total: "Total {total}",
            status_finished: "✅ Finished",
            status_verifying: "🛡️ Waiting for access",
            alert_no_item: "No items found",
            alert_no_check: "Select items first",
            alert_history_clear: "Clear download history?",
            alert_history_done: "Cleared.",
            report_success: "Success",
            report_fail: "Failed",
            report_pay: "Pay",
            report_nopdf: "No PDF",
            report_exists: "Exists",
            main_btn: "Batch DL",
            err_captcha: "Captcha",
            err_no_auth: "No Auth",
            err_download_fail: "Failed",
            cool_down: "Cooling",
            detail_abstract: "Abstract:",
            detail_keywords: "Keywords:",
            detail_journal: "Journal:",
            detail_cited: "Cited",
            detail_downloads: "Downloads"
        }
    };

    function t(key) {
        return i18n[currentLang][key] || key;
    }

    function toggleLang() {
        currentLang = currentLang === 'zh' ? 'en' : 'zh';
        GM_setValue('cnki_lang', currentLang);
        const overlay = document.getElementById('cnki-overlay');
        if (overlay) overlay.remove();
        openDashboard();
    }

    // --- 3. CSS 注入 ---
    function injectStyle() {
        if (document.getElementById('cnki-style')) return;
        const style = document.createElement('style');
        style.id = 'cnki-style';
        style.textContent = `
    .cnki-ui-overlay { position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.5); backdrop-filter: blur(3px); z-index: 99999; display: flex; justify-content: center; align-items: center; }
    .cnki-ui-modal { background: #fff; width: 950px; height: 90vh; border-radius: 12px; box-shadow: 0 15px 40px rgba(0,0,0,0.25); display: flex; flex-direction: column; overflow: hidden; font-family: "Microsoft YaHei", sans-serif; animation: fadeIn 0.3s ease; position: relative;}
    @keyframes fadeIn { from { opacity: 0; transform: scale(0.95); } to { opacity: 1; transform: scale(1); } }
    .cnki-ui-header { padding: 15px 25px; border-bottom: 1px solid #eee; display: flex; justify-content: space-between; align-items: center; background: #f8f9fa; }
    .cnki-ui-title { font-size: 18px; font-weight: bold; color: #333; display: flex; align-items: center; gap: 8px; }
    .cnki-ui-close { cursor: pointer; border: none; background: none; font-size: 24px; color: #999; transition: color 0.2s; }
    .cnki-ui-close:hover { color: #333; }
    .cnki-lang-btn { font-size: 12px; background: #e0f2fe; color: #0284c7; border: 1px solid #bae6fd; padding: 2px 8px; border-radius: 4px; cursor: pointer; margin-right: 10px; }
    .cnki-config-guide { background: #fff1f2; border-bottom: 1px solid #fecdd3; padding: 12px 25px; font-size: 13px; color: #881337; line-height: 1.6; display: flex; gap: 10px; align-items: flex-start; }
    .cnki-ui-toolbar { padding: 15px 25px; border-bottom: 1px solid #eee; background: #fff; display: flex; flex-direction: column; gap: 12px; }
    .cnki-row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .cnki-ui-btn { padding: 8px 16px; border-radius: 6px; border: 1px solid #ddd; background: #fff; cursor: pointer; font-size: 13px; font-weight: 500; transition: all 0.2s; display: flex; align-items: center; gap: 5px; }
    .cnki-ui-btn:hover { background: #f3f4f6; transform: translateY(-1px); }
    .cnki-btn-primary { background: #3b82f6; color: #fff; border-color: #3b82f6; }
    .cnki-btn-primary:hover { background: #2563eb; }
    .cnki-btn-warn { background: #f59e0b; color: #fff; border-color: #f59e0b; }
    .cnki-btn-danger { background: #ef4444; color: #fff; border-color: #ef4444; }
    .cnki-btn-info { background: #0ea5e9; color: #fff; border-color: #0ea5e9; }
    .cnki-input-group { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #555; background: #f9fafb; padding: 5px 10px; border-radius: 6px; border: 1px solid #e5e7eb; }
    .cnki-input { padding: 4px 8px; border: 1px solid #ccc; border-radius: 4px; font-size: 13px; }
    .cnki-table-wrap { flex: 1; overflow-y: auto; padding: 0; background: #fdfdfd; }
    .cnki-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .cnki-table th { position: sticky; top: 0; background: #f1f5f9; padding: 12px 15px; text-align: left; color: #475569; font-weight: 600; border-bottom: 1px solid #e2e8f0; z-index: 10; }
    .cnki-table td { padding: 10px 15px; border-bottom: 1px solid #f1f5f9; color: #334155; vertical-align: middle; }
    .cnki-table tr:hover { background: #f8fafc; }
    .cnki-row-selected { background: #eff6ff !important; }
    .cnki-footer { padding: 10px 25px; border-top: 1px solid #eee; background: #f8f9fa; font-size: 12px; color: #666; display: flex; justify-content: space-between; align-items: center; }
    .cnki-pause-mask { position: absolute; top: 0; left: 0; width: 100%; height: 100%; background: rgba(255,255,255,0.95); z-index: 20; display: none; flex-direction: column; justify-content: center; align-items: center; gap: 20px; }
    .cnki-pause-box { background: white; padding: 30px; border-radius: 12px; box-shadow: 0 10px 25px rgba(0,0,0,0.1); border: 1px solid #eee; text-align: center; max-width: 450px; }
    .cnki-report-mask { position: absolute; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.6); z-index: 30; display: none; justify-content: center; align-items: center; }
    .cnki-report-box { background: white; width: 650px; max-height: 85%; border-radius: 12px; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.3); animation: fadeIn 0.2s ease; }
    .cnki-report-header { padding: 20px; background: #f0fdf4; border-bottom: 1px solid #dcfce7; }
    .cnki-report-header.has-error { background: #fef2f2; border-bottom: 1px solid #fee2e2; }
    .cnki-report-list { flex: 1; overflow-y: auto; padding: 20px; }
    .cnki-report-item { padding: 10px; border-bottom: 1px solid #eee; display: flex; justify-content: space-between; font-size: 13px; align-items: center; }
    .cnki-report-status-fail { color: #dc2626; font-weight: bold; background: #fef2f2; padding: 2px 6px; border-radius: 4px; font-size: 12px;}
    .cnki-report-btn { padding: 15px; text-align: right; border-top: 1px solid #eee; background: #fff; display: flex; justify-content: flex-end; gap: 10px;}
    .cnki-main-btn { position: fixed; bottom: 60px; right: 40px; padding: 12px 20px; border-radius: 50px; background: #3b82f6; color: white; border: none; box-shadow: 0 4px 15px rgba(59,130,246,0.4); cursor: pointer; z-index: 2147483647 !important; display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: bold; transition: all 0.2s; }
    .cnki-main-btn:hover { transform: translateY(-2px); background: #2563eb; }
    .cnki-status-wait { color: #94a3b8; }
    .cnki-status-run { color: #3b82f6; font-weight: bold; }
    .cnki-status-ok { color: #16a34a; font-weight: bold; }
    .cnki-status-err { color: #ef4444; font-weight: bold; }
    .cnki-status-pay { color: #f59e0b; font-weight: bold; }
    .cnki-status-nopdf { color: #6b7280; font-weight: bold; }
    .cnki-status-exists { color: #9ca3af; font-weight: bold; }
    `;
        document.head.appendChild(style);
    }

    // --- 4. 核心入口：智能驻守 ---
    function tryCreateButton() {
        if (document.getElementById('cnki-main-btn')) return;
        const currentURL = window.location.href;
        if (currentURL.includes('defaultresult') || currentURL.includes('advsearch') || currentURL.includes('search') || currentURL.includes('kns8s')) {
            const btn = document.createElement('button');
            btn.id = 'cnki-main-btn';
            btn.className = 'cnki-main-btn';
            btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> ${t('main_btn')}`;
            btn.title = t('title');
            btn.onclick = openDashboard;
            document.body.appendChild(btn);
        }
    }

    const observer = new MutationObserver(() => {
        tryCreateButton();
    });

    function startObserver() {
        const targetNode = document.body;
        if(targetNode) {
            observer.observe(targetNode, { childList: true, subtree: true });
        } else {
            setTimeout(startObserver, 500);
        }
    }

    // --- 5. UI 构建 ---
    function openDashboard() {
        if (document.getElementById('cnki-overlay')) return;
        const overlay = document.createElement('div');
        overlay.id = 'cnki-overlay';
        overlay.className = 'cnki-ui-overlay';
        overlay.innerHTML = `
            <div class="cnki-ui-modal">
                <div class="cnki-ui-header">
                    <div class="cnki-ui-title">
                        ${t('title')}
                        <span style="font-size:12px;font-weight:normal;color:#666;background:#f3f4f6;padding:2px 6px;border-radius:4px">${t('version')}</span>
                    </div>
                    <div>
                        <button class="cnki-lang-btn" id="cnki-lang-toggle">${currentLang === 'zh' ? '中 / En' : 'En / 中'}</button>
                        <button class="cnki-ui-close" id="cnki-close">×</button>
                    </div>
                </div>

                <div class="cnki-config-guide">
                    <div style="font-size:18px">⚠️</div>
                    <div>
                        <div style="font-weight:bold;margin-bottom:5px">${t('guide_title')}</div>
                        <ul style="margin:0;padding-left:20px">
                            <li>${t('guide_browser')}</li>
                            <li>${t('guide_tamper')}</li>
                            <li>${t('guide_overwrite')}</li>
                        </ul>
                    </div>
                </div>

                <div class="cnki-pause-mask" id="cnki-pause-mask">
                    <div class="cnki-pause-box">
                        <div style="font-size:48px;margin-bottom:10px">🛡️</div>
                        <h3 style="margin:0 0 10px 0;color:#333">${t('mask_title')}</h3>
                        <p style="color:#666;font-size:13px;margin-bottom:20px;line-height:1.6">
                            ${t('mask_desc')}
                        </p>
                        <div style="display:flex;gap:10px;justify-content:center">
                            <button class="cnki-ui-btn cnki-btn-primary" id="cnki-resume">${t('btn_resume')}</button>
                            <button class="cnki-ui-btn" id="cnki-stop-pause">${t('btn_stop_task')}</button>
                        </div>
                    </div>
                </div>

                <div class="cnki-report-mask" id="cnki-report-mask">
                    <div class="cnki-report-box">
                        <div class="cnki-report-header" id="cnki-report-header">
                            <h3 style="margin:0;font-size:18px">${t('report_title')}</h3>
                            <div id="cnki-report-summary" style="margin-top:10px;font-size:14px;line-height:1.6"></div>
                        </div>
                        <div class="cnki-report-list" id="cnki-report-list"></div>
                        <div class="cnki-report-btn">
                            <button class="cnki-ui-btn cnki-btn-primary" id="cnki-report-retry" style="display:none">${t('report_retry')}</button>
                            <button class="cnki-ui-btn" id="cnki-report-close">${t('report_close')}</button>
                        </div>
                    </div>
                </div>

                <div class="cnki-ui-toolbar">
                    <div class="cnki-row">
                        <div class="cnki-input-group">
                            <span>${t('label_folder')}</span>
                            <input type="text" id="cnki-folder" class="cnki-input" style="width:130px" value="${esc(GM_getValue('savedFolder', DEFAULT_FOLDER))}" placeholder="CNKI_Downloads">
                        </div>
                        <div class="cnki-input-group">
                            <span>${t('label_naming')}</span>
                            <select id="cnki-naming" class="cnki-input" style="width:140px">
                                <option value="title" ${namingMode==='title'?'selected':''}>${t('opt_title_only')}</option>
                                <option value="year_title" ${namingMode==='year_title'?'selected':''}>${t('opt_year_title')}</option>
                                <option value="date_title" ${namingMode==='date_title'?'selected':''}>${t('opt_date_title')}</option>
                            </select>
                        </div>
                        <div class="cnki-input-group">
                            <label style="cursor:pointer;display:flex;align-items:center;gap:5px"><input type="checkbox" id="cnki-webvpn" ${useWebVPN?'checked':''}> ${t('label_vpn')}</label>
                        </div>
                        <button class="cnki-ui-btn cnki-btn-info" id="cnki-reset-history" title="">${t('btn_reset_history')}</button>
                    </div>

                    <div class="cnki-row">
                        <button class="cnki-ui-btn cnki-btn-primary" id="cnki-scan">${t('btn_scan')}</button>
                        <button class="cnki-ui-btn cnki-btn-primary" id="cnki-start">${t('btn_start')}</button>
                        <button class="cnki-ui-btn cnki-btn-danger" id="cnki-stop" style="display:none">${t('btn_stop_task')}</button>
                        <button class="cnki-ui-btn cnki-btn-warn" id="cnki-verify">${t('btn_verify')}</button>
                        <button class="cnki-ui-btn" id="cnki-clear">${t('btn_clear')}</button>
                    </div>
                    <div class="cnki-row" style="font-size:12px">
                        <button class="cnki-ui-btn" id="cnki-export-csv" style="padding:4px 10px;font-size:12px">${t('btn_export_csv')}</button>
                        <button class="cnki-ui-btn" id="cnki-export-bibtex" style="padding:4px 10px;font-size:12px">${t('btn_export_bibtex')}</button>
                        <button class="cnki-ui-btn" id="cnki-export-ris" style="padding:4px 10px;font-size:12px">${t('btn_export_ris')}</button>
                    </div>
                    <div style="font-size:12px;color:#666;margin-top:5px">
                        ${t('tip_shift')}
                    </div>
                </div>

                <div class="cnki-table-wrap">
                    <table class="cnki-table">
                        <thead>
                            <tr>
                                <th style="width:40px"><input type="checkbox" id="cnki-check-all"></th>
                                <th style="width:50px">${t('th_no')}</th>
                                <th>${t('th_title')}</th>
                                <th style="width:150px">${t('th_author')}</th>
                                <th style="width:140px">${t('th_status')}</th>
                            </tr>
                        </thead>
                        <tbody id="cnki-tbody"></tbody>
                    </table>
                </div>

                <div class="cnki-footer">
                    <span id="cnki-status-text">${t('status_ready')}</span>
                    <div style="display:flex;gap:15px;align-items:center">
                        <a href="https://orcid.org/0000-0002-0628-0387" target="_blank" style="color:#a6ce39;text-decoration:none;font-size:11px">ORCID</a>
                        <a href="https://www.linkedin.com/in/zhenbin-huang/" target="_blank" style="color:#0a66c2;text-decoration:none;font-size:11px">LinkedIn</a>
                        <span style="color:#999">HUST HuangZhenbin</span>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        document.getElementById('cnki-close').onclick = () => overlay.remove();
        document.getElementById('cnki-lang-toggle').onclick = toggleLang;
        document.getElementById('cnki-scan').onclick = scanPage;
        document.getElementById('cnki-start').onclick = () => startBatchDownload(false);
        document.getElementById('cnki-stop').onclick = stopDownload;
        document.getElementById('cnki-clear').onclick = clearTable;
        document.getElementById('cnki-report-close').onclick = () => document.getElementById('cnki-report-mask').style.display = 'none';
        document.getElementById('cnki-report-retry').onclick = () => {
            document.getElementById('cnki-report-mask').style.display = 'none';
            startBatchDownload(true);
        };
        document.getElementById('cnki-verify').onclick = () => openVerificationWindow(null);
        document.getElementById('cnki-reset-history').onclick = () => {
            if(confirm(t('alert_history_clear'))) {
                GM_setValue('cnki_verified_downloads_v2', []);
                alert(t('alert_history_done'));
            }
        };
        document.getElementById('cnki-export-csv').onclick = exportCSV;
        document.getElementById('cnki-export-bibtex').onclick = exportBibTeX;
        document.getElementById('cnki-export-ris').onclick = exportRIS;

        document.getElementById('cnki-check-all').onclick = (e) => {
            document.querySelectorAll('.cnki-item-check').forEach(cb => {
                cb.checked = e.target.checked;
                toggleRowHighlight(cb);
            });
        };
        document.getElementById('cnki-webvpn').onchange = (e) => {
            useWebVPN = e.target.checked;
            GM_setValue('useWebVPN', useWebVPN);
        };
        document.getElementById('cnki-folder').onchange = (e) => {
            GM_setValue('savedFolder', e.target.value.trim());
        };
        document.getElementById('cnki-naming').onchange = (e) => {
            namingMode = e.target.value;
            GM_setValue('namingMode', namingMode);
        };
        renderTable();
    }

    function toggleRowHighlight(checkbox) {
        const tr = checkbox.closest('tr');
        if(checkbox.checked) tr.classList.add('cnki-row-selected');
        else tr.classList.remove('cnki-row-selected');
    }

    // --- 6. 数据导出功能 ---
    function csvEscape(val) {
        const v = String(val || '').replace(/^(\s*[=+@-])/, "'$1").replace(/"/g, '""');
        return `"${v}"`;
    }

    function getCheckedOrAll() {
        const checked = Array.from(document.querySelectorAll('.cnki-item-check:checked'));
        const data = JSON.parse(sessionStorage.getItem('cnki_resume_data_v2') || '[]');
        if (checked.length > 0) {
            const ids = new Set(checked.map(cb => parseInt(cb.value)));
            return data.filter(d => ids.has(d.id));
        }
        return data;
    }

    function publicRecord(p) {
        return 'https://kns.cnki.net/kns8s/defaultresult/index?kw='+encodeURIComponent('"'+p.title+'"');
    }

    function exportCSV() {
        const papers = getCheckedOrAll();
        if (!papers.length) { alert(t('alert_no_item')); return; }
        const header = ['Title','Author','Source','Year','Date','Database','Keywords','Abstract','Citations','Downloads','URL'].map(csvEscape).join(',');
        const rows = papers.map(p => [
            p.title, p.author, p.source, p.year || '', p.dateStr || '',
            p.database || '', p.keywords || '', (p.abstract || '').replace(/\n/g,' '), p.citeCount || '', p.downloadCount || '', publicRecord(p)
        ].map(csvEscape).join(','));
        const BOM = '\uFEFF';
        downloadAsFile(BOM + header + '\n' + rows.join('\n'), 'cnki_export.csv', 'text/csv;charset=utf-8');
    }

    function exportBibTeX() {
        const papers = getCheckedOrAll();
        if (!papers.length) { alert(t('alert_no_item')); return; }
        const entries = papers.map((p, i) => {
            const key = `cnki_${p.year || '0000'}_${i + 1}`;
            const type = (p.title || '').includes('硕士') || (p.title || '').includes('博士') ? 'phdthesis' : 'article';
            return `@${type}{${key},\n  title={${(p.title || '').replace(/[{}]/g, '')}},\n  author={${(p.author || '').replace(/等$/, '')}},\n  year={${p.year || ''}},\n  journal={${p.source || ''}},\n  url={${publicRecord(p)}}\n}`;
        });
        downloadAsFile(entries.join('\n\n'), 'cnki_export.bib', 'text/plain;charset=utf-8');
    }

    function exportRIS() {
        const papers = getCheckedOrAll();
        if (!papers.length) { alert(t('alert_no_item')); return; }
        const entries = papers.map(p => {
            const type = (p.title || '').includes('硕士') || (p.title || '').includes('博士') ? 'THES' : 'JOUR';
            const authors=(p.author || '').replace(/等$/, '').split(/[,，;；、]+/).map(x=>x.trim()).filter(x=>x && x!=='-').map(a=>'AU  - '+a);
            const lines=['TY  - '+type,'TI  - '+p.title,...authors,'PY  - '+(p.year||''),'JF  - '+(p.source||''),'UR  - '+publicRecord(p)];
            if (/[\u3400-\u9fff]/.test(p.title))lines.push('LA  - Chinese');
            if (/^[A-Za-z0-9_]{5,35}$/.test(p.key||''))lines.push('N1  - 知网编号 '+p.key);
            return [...lines.map(l=>l.replace(/[\r\n]+/g,' ')),'ER  - '].join('\n');
        });
        downloadAsFile(entries.join('\n\n'), 'cnki_export.ris', 'text/plain;charset=utf-8');
    }

    function downloadAsFile(content, filename, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click();
        setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1000);
    }

    // --- 7. 登录或安全验证时交给用户 ---

    const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const safePart = value => String(value||'').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^[.\s]+|[.\s]+$/g,'').slice(0,75);
    const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
    let cancelWaiting = null;
    let abortActive = null;
    let stopping = false;

    function openVerificationWindow(targetUrl) {
        const first = JSON.parse(sessionStorage.getItem('cnki_resume_data_v2')||'[]')[0];
        const url=cnkiLink(targetUrl || first?.detailUrl || location.href);
        if (!url) return null;
        // Only the human step opens a separate tab. Never send mouse events to a challenge.
        try { return GM_openInTab(url,{active:true,insert:true,setParent:true}); }
        catch { return null; }
    }

    function waitForUserVerification(url, reason) {
        return new Promise(resolve=>{
            const mask=document.getElementById('cnki-pause-mask');
            const message=mask.querySelector('p');
            const login = reason==='login_required';
            message.textContent=currentLang==='zh'?
                (login?'请在知网完成机构、IP 或个人登录。':'请本人在知网页面完成安全验证。')+
                '完成后关闭验证页，将重新检查当前论文。未打开时可点下方链接。':
                'Complete sign-in or the check on CNKI, then close that tab. The current paper will be checked again.';
            message.appendChild(document.createElement('br'));
            const link=document.createElement('a');
            link.href=cnkiLink(url) || 'https://kns.cnki.net/';link.target='_blank';link.rel='noopener noreferrer';
            link.textContent=currentLang==='zh'?'打开知网页面':'Open CNKI';
            message.appendChild(link);
            mask.style.display='flex';
            const resume=document.getElementById('cnki-resume'),stop=document.getElementById('cnki-stop-pause');
            const popup=openVerificationWindow(url);
            let done=false,timer;
            const finish=ok=>{
                if(done)return;
                done=true;clearTimeout(timer);
                if(popup)popup.onclose=null;
                resume.onclick=stop.onclick=null;cancelWaiting=null;mask.style.display='none';resolve(ok);
            };
            cancelWaiting=()=>finish(false);
            resume.onclick=()=>finish(true);stop.onclick=cancelWaiting;
            if(popup)popup.onclose=()=>finish(true);
            timer=setTimeout(cancelWaiting,15*60*1000);
        });
    }

    function responseGate(doc, url, status) {
        if (!cnkiLink(url))return 'access_denied';
        const copy = doc.body?.cloneNode(true);
        copy?.querySelectorAll('script,style,template,noscript,header,footer,[hidden],[aria-hidden=true]').forEach(n=>n.remove());
        copy?.querySelectorAll('[style]').forEach(n=>{if(n.style.display==='none'||n.style.visibility==='hidden'||n.style.opacity==='0')n.remove()});
        const text = (copy?.textContent||'').replace(/\s+/g,' ').slice(0,4000);
        const normal = copy?.querySelector('a#pdfDown[href],.btn-dlpdf a[href],.operate-btn a[href],#DownLoadParts a[href]');
        if (status===429 || serviceNotice(text)==='rate_limited')return 'rate_limited';
        if (/\/(?:verify|captcha)(?:[/.?]|$)/i.test(url) || serviceNotice(text)==='captcha_required' ||
            (!normal && (copy?.querySelector('.captcha-element,#captcha-element,iframe[src*="captcha"]') ||
             /拖动.{0,12}(拼图|滑块)|拼图校验|安全验证/.test(text+' '+doc.title)))) return 'captcha_required';
        if (status===401 || /^https:\/\/(?:passport|login)\.cnki\.net\//i.test(url) || /\/login(?:[/.?]|$)/i.test(url) ||
            (!normal && copy?.querySelector('input[type=password]')))return 'login_required';
        if (copy?.querySelector('a.icon-notlogged,#pdfDown[title*="未登录"]')) return 'login_required';
        return blockText(text) || (status===403?'access_denied':'');
    }

    function transfer(url, type) {
        return new Promise((resolve,reject)=>{
            if (!cnkiLink(url))return reject(Error('origin'));
            const clean=cb=>v=>{abortActive=null;cb(v)};
            const fail=clean(()=>reject(Error('request')));
            const r=GM_xmlhttpRequest({method:'GET',url,responseType:type,timeout:type==='blob'?300000:60000,
                onload:clean(resolve),onabort:fail,ontimeout:fail,onerror:fail});
            abortActive=()=>{try{r?.abort?.()}finally{fail()}};
        });
    }
    async function validateBlob(blob, status, url) {
        if (!blob || !cnkiLink(url))return 'error';
        const head=await blob.slice(0,8).text();
        if (!head.startsWith('%PDF-')){
            const body=await blob.slice(0,512000).text();
            const doc=new DOMParser().parseFromString(body,'text/html');
            return responseGate(doc,url,status) || 'error';
        }
        if(status!==200 || blob.size<1024 || !(await blob.slice(-8192).text()).includes('%%EOF'))return 'error';
        return 'pdf';
    }
    function storeDownload(blob,name) {
        return new Promise(resolve=>{
            const objectUrl=URL.createObjectURL(blob);
            let done=false;
            const finish=v=>{if(!done){done=true;clearTimeout(timer);URL.revokeObjectURL(objectUrl);resolve(v)}};
            const timer=setTimeout(()=>finish(false),120000);
            try { GM_download({url:objectUrl,name,saveAs:false,conflictAction:'uniquify',
                onload:()=>finish(true),onerror:()=>finish(false),ontimeout:()=>finish(false)}); }
            catch { finish(false); }
        });
    }

    function scanPage() {
        let rows = [];
        for (const sel of ROW_SELECTORS) {
            const els = Array.from(document.querySelectorAll(sel)).filter(r => r.style.display !== 'none' && r.innerText.trim() !== '');
            if (els.length > 0) { rows = els; break; }
        }
        if (rows.length === 0) {
            for (const sel of ROW_LINK_SELECTORS) {
                const links = Array.from(document.querySelectorAll(sel)).filter(l => l.href && !l.href.includes('javascript'));
                if (links.length > 0) {
                    rows = links.map(l => l.closest('tr') || l.closest('.list-item') || l.parentElement).filter(Boolean);
                    break;
                }
            }
        }

        if(rows.length === 0) {
            alert(t('alert_no_item'));
            return;
        }

        const currentData = JSON.parse(sessionStorage.getItem('cnki_resume_data_v2') || '[]');
        let newCount = 0;

        rows.forEach((row, index) => {
            let link = null;
            for (const sel of ROW_LINK_SELECTORS) {
                const l = row.querySelector(sel);
                if (l && l.href && !l.href.includes('javascript')) { link = l; break; }
            }
            if (!link) return;

            let detailUrl = link.href;
            if (!cnkiLink(detailUrl) || row.closest("#cnki-overlay")) return;

            if(useWebVPN) {
                const origin = window.location.origin;
                detailUrl = origin + detailUrl.replace(/^(https?:\/\/)?(www\.)?[^\/]+/, '');
            }

            const title = link.textContent.trim();
            const author = row.querySelector('.author')?.textContent.trim() || '-';
            const source = row.querySelector('.source')?.textContent.trim() || '-';

            let dateStr = '';
            let year = '';
            const dateNode = row.querySelector('.date') || row.querySelectorAll('td')[4];
            if (dateNode) {
                const text = dateNode.innerText.trim();
                const fullDateMatch = text.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
                if (fullDateMatch) {
                    const y = fullDateMatch[1];
                    const m = fullDateMatch[2].padStart(2, '0');
                    const d = fullDateMatch[3].padStart(2, '0');
                    dateStr = `${y}${m}${d}`;
                    year = y;
                } else {
                    const yearMatch = text.match(/\d{4}/);
                    if (yearMatch) {
                        year = yearMatch[0];
                        dateStr = year;
                    }
                }
            }

            const database = row.querySelector('.data')?.textContent.trim() || '';
            const keywords = row.querySelector('.keywords')?.textContent.trim() || '';
            const abstractText = row.querySelector('.abstract')?.textContent.trim() || '';
            const citeCount = row.querySelector('.col-cite')?.textContent.trim() || '';
            const downloadCount = row.querySelector('.col-download')?.textContent.trim() || '';

            const key=row.querySelector('[data-filename]')?.getAttribute('data-filename') || '';
            if(!currentData.some(d=>d.detailUrl===detailUrl || (key && key===d.key) ||
                (d.title===title && d.author===author && d.source===source && d.year===year))) {
                currentData.push({
                    id: Date.now() + index, key,
                    title, author, source,
                    year, dateStr, database, keywords,
                    abstract: abstractText, citeCount, downloadCount,
                    detailUrl, status: 'wait', errorMsg: ''
                });
                newCount++;
            }
        });

        sessionStorage.setItem('cnki_resume_data_v2', JSON.stringify(currentData));
        renderTable();
        updateStatusText(t('status_scanned').replace('{new}', newCount).replace('{total}', currentData.length));
    }

    function renderTable() {
        const tbody = document.getElementById('cnki-tbody');
        if(!tbody) return;
        tbody.innerHTML = '';
        const data = JSON.parse(sessionStorage.getItem('cnki_resume_data_v2') || '[]');

        data.forEach((raw, idx) => {
            if (!Number.isSafeInteger(raw.id) || !cnkiLink(raw.detailUrl))return;
            const item=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,typeof v==='string'?esc(v):v]));
            const tr = document.createElement('tr');
            let statusHtml = `<span class="cnki-status-wait">${t('status_wait')}</span>`;
            if(item.status === 'done') statusHtml = `<span class="cnki-status-ok">${t('status_done')}</span>`;
            if(item.status === 'error') statusHtml = `<span class="cnki-status-err">✘ ${item.errorMsg || t('status_error')}</span>`;
            if(item.status === 'pay') statusHtml = `<span class="cnki-status-pay">${t('status_pay')}</span>`;
            if(item.status === 'no_pdf') statusHtml = `<span class="cnki-status-nopdf">${t('status_nopdf')}</span>`;
            if(item.status === 'exists') statusHtml = `<span class="cnki-status-exists">${t('status_exists')}</span>`;
            if(item.status === 'running') statusHtml = `<span class="cnki-status-run">${t('status_running')}</span>`;
            if(item.status === 'downloading') statusHtml = `<span class="cnki-status-run">${t('status_downloading')}</span>`;

            const displayDate = item.dateStr && item.dateStr.length === 8
                ? `${item.dateStr.slice(0,4)}-${item.dateStr.slice(4,6)}-${item.dateStr.slice(6,8)}`
                : (item.year || '-');

            const detailParts = [];
            if (item.database) detailParts.push(`<span style="background:#e0f2fe;color:#0369a1;padding:0 4px;border-radius:2px;font-size:11px">${item.database}</span>`);
            if (item.citeCount) detailParts.push(`<span style="color:#0284c7" title="${t('detail_cited')}">📖${item.citeCount}</span>`);
            if (item.downloadCount) detailParts.push(`<span style="color:#059669" title="${t('detail_downloads')}">⬇${item.downloadCount}</span>`);

            const hasDetail = item.abstract || item.keywords;
            const detailHtml = hasDetail ? `
                <div class="cnki-detail-expand" style="display:none;margin-top:6px;padding:8px;background:#f9fafb;border-radius:6px;font-size:12px;line-height:1.6;color:#555">
                    ${item.abstract ? `<div><b>${t('detail_abstract')}</b> ${item.abstract}</div>` : ''}
                    ${item.keywords ? `<div style="margin-top:4px"><b>${t('detail_keywords')}</b> ${item.keywords}</div>` : ''}
                </div>
                <span class="cnki-detail-toggle" style="cursor:pointer;color:#3b82f6;font-size:11px;margin-left:4px">▸ 展开</span>
            ` : '';

            tr.innerHTML = `
                <td><input type="checkbox" class="cnki-item-check" value="${item.id}" ${item.status==='done' || item.status==='exists'?'':'checked'}></td>
                <td>${idx + 1}</td>
                <td>
                    <a href="${item.detailUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:#333;font-weight:bold" title="${item.title}">${item.title}</a>
                    ${detailHtml}
                </td>
                <td>
                    <div style="font-size:12px;color:#666">${item.author}</div>
                    <div style="font-size:12px;color:#999;margin-top:2px"><span style="background:#f3f4f6;padding:0 4px;border-radius:2px">${displayDate}</span> ${item.source}</div>
                    ${detailParts.length ? `<div style="margin-top:3px;display:flex;gap:6px;flex-wrap:wrap">${detailParts.join('')}</div>` : ''}
                </td>
                <td id="status-${item.id}">${statusHtml}</td>
            `;
            tbody.appendChild(tr);

            const checkbox = tr.querySelector('.cnki-item-check');
            checkbox.addEventListener('click', (e) => {
                toggleRowHighlight(checkbox);
                if (e.shiftKey && lastCheckedIndex !== null) {
                    const checks = Array.from(document.querySelectorAll('.cnki-item-check'));
                    const start = Math.min(idx, lastCheckedIndex);
                    const end = Math.max(idx, lastCheckedIndex);
                    for (let i = start; i <= end; i++) {
                        checks[i].checked = checkbox.checked;
                        toggleRowHighlight(checks[i]);
                    }
                }
                lastCheckedIndex = idx;
            });
            if(checkbox.checked) toggleRowHighlight(checkbox);

            const toggle = tr.querySelector('.cnki-detail-toggle');
            if (toggle) {
                toggle.addEventListener('click', () => {
                    const expand = tr.querySelector('.cnki-detail-expand');
                    if (expand.style.display === 'none') {
                        expand.style.display = 'block';
                        toggle.innerHTML = '▾ 收起';
                    } else {
                        expand.style.display = 'none';
                        toggle.innerHTML = '▸ 展开';
                    }
                });
            }
        });
        updateStatusText(t('status_total').replace('{total}', data.length));
    }

    function clearTable() { sessionStorage.removeItem('cnki_resume_data_v2'); renderTable(); }
    function updateStatusText(text) { const el = document.getElementById('cnki-status-text'); if(el) el.textContent = text; }
    function stopDownload() {
        if(!isRunning)return;
        stopping=true;
        cancelWaiting?.();
        abortActive?.();
        updateStatusText(t('status_stopped'));
    }

    function showFinalReport() {
        const data = JSON.parse(sessionStorage.getItem('cnki_resume_data_v2') || '[]');
        let totalSelected = 0, success = 0, failed = 0, pay = 0, nopdf = 0, exists = 0;
        const failedList = [];

        data.forEach(item => {
            if (item.status !== 'wait') {
                totalSelected++;
                if (item.status === 'done') success++;
                else if (item.status === 'exists') exists++;
                else if (item.status === 'pay') pay++;
                else if (item.status === 'no_pdf') nopdf++;
                else if (item.status === 'error') {
                    failed++;
                    failedList.push(item);
                }
            }
        });

        if (totalSelected === 0) return;

        const mask = document.getElementById('cnki-report-mask');
        const header = document.getElementById('cnki-report-header');
        const summary = document.getElementById('cnki-report-summary');
        const list = document.getElementById('cnki-report-list');
        const retryBtn = document.getElementById('cnki-report-retry');

        mask.style.display = 'flex';
        list.innerHTML = '';

        let reportHtml = `
            <div style="display:flex;justify-content:space-between;margin-bottom:5px;">
                <span>${t('report_success')}: <b style="color:#16a34a">${success}</b></span>
                <span>${t('report_exists')}: <b style="color:#6b7280">${exists}</b></span>
                <span>${t('report_pay')}: <b style="color:#d97706">${pay}</b></span>
                <span>${t('report_nopdf')}: <b style="color:#6b7280">${nopdf}</b></span>
                <span>${t('report_fail')}: <b style="color:#ef4444">${failed}</b></span>
            </div>
        `;

        if (failed > 0) {
            header.classList.add('has-error');
            reportHtml += `<div style="color:#666">请检查失败项:</div>`;
            summary.innerHTML = reportHtml;

            failedList.forEach((row, idx) => {
                const item={title:esc(row.title),errorMsg:esc(row.errorMsg)};
                const div = document.createElement('div');
                div.className = 'cnki-report-item';
                div.innerHTML = `
                    <div style="width:70%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${item.title}">${idx + 1}. ${item.title}</div>
                    <div class="cnki-report-status-fail">${item.errorMsg || t('status_error')}</div>
                `;
                list.appendChild(div);
            });
            retryBtn.style.display = 'inline-block';
        } else {
            header.classList.remove('has-error');
            summary.innerHTML = reportHtml;
            list.textContent=(pay || nopdf)?(currentLang==='zh'?'部分论文未下载，请查看状态。':'Some files were unavailable.'):t('status_finished');
            retryBtn.style.display = 'none';
        }
    }

    function updateStatus(id, status, text) {
        const cell = document.getElementById(`status-${id}`);
        if(cell) {
            let color = '#94a3b8';
            if(status.includes('run') || status.includes('download')) color = '#3b82f6';
            if(status === 'done') color = '#16a34a';
            if(status === 'error') color = '#ef4444';
            if(status === 'pay') color = '#f59e0b';
            if(status === 'no_pdf') color = '#6b7280';
            if(status === 'exists') color = '#6b7280';
            cell.innerHTML = `<span style="color:${color};font-weight:bold">${text || status}</span>`;
        }
    }

    function setRunning(on) {
        isRunning=on;
        for(const id of ['close','lang-toggle','clear','verify','scan','reset-history','folder','naming','check-all','webvpn']){
            const el=document.getElementById('cnki-'+id);
            if(el)el.disabled=on;
        }
        document.querySelectorAll('.cnki-item-check').forEach(el=>el.disabled=on);
        document.getElementById('cnki-start').style.display=on?'none':'inline-block';
        document.getElementById('cnki-stop').style.display=on?'inline-block':'none';
    }

    async function processSingleItem(item,folder) {
        const detail=cnkiLink(item.detailUrl);
        if (!detail) return 'error';
        const stem=safePart(item.title);
        if(!stem)return 'error';
        const prefix=namingMode==='year_title'?safePart(item.year):namingMode==='date_title'?safePart(item.dateStr):'';
        const name=[folder,(prefix?prefix+'_':'')+stem+'.pdf'].filter(Boolean).join('/');
        const key=JSON.stringify([name,item.title,item.author,item.source,item.year]);
        if (GM_getValue('cnki_verified_downloads_v2',[]).includes(key))return 'exists';
        const gate=pageGate();
        if(gate)return gate;
        updateStatus(item.id,'running',t('status_running'));
        const page=await transfer(detail,'text');
        if(stopping)return 'interrupted';
        const doc=new DOMParser().parseFromString(page.responseText||page.response||'','text/html');
        const landed=page.finalUrl || detail;
        const reason=responseGate(doc,landed,page.status);
        if(reason)return reason;
        if(page.status!==200)return 'error';
        const links=Array.from(doc.querySelectorAll('a#pdfDown[href],.btn-dlpdf a[href],.operate-btn a[href],#DownLoadParts a[href]'));
        const anchor=links.find(a=>a.id==='pdfDown' || /PDF|整本下载|whole/i.test(a.textContent));
        if(!anchor)return 'no_pdf';
        const label=[anchor.title,anchor.textContent,anchor.getAttribute('aria-label'),anchor.className].join(' ');
        if(blockText(label)==='login_required')return 'login_required';
        if(/收费|购买|付费|无权限|扣费|支付|[¥￥]\s*\d|icon-(?:pay|noauth)/.test(label))return 'access_denied';
        const pdf=cnkiLink(anchor.getAttribute('href'),landed);
        if(!pdf)return 'no_pdf';
        if(/\/(?:pay|payorder|purchase|buy|checkout|order)(?:[/.?#]|$)/i.test(pdf)&&!officialPDF(anchor,pdf))return 'access_denied';
        updateStatus(item.id,'downloading',t('status_downloading'));
        const response=await transfer(pdf,'blob');
        const state=await validateBlob(response.response,response.status,response.finalUrl||pdf);
        if(stopping)return 'interrupted';
        if(state!=='pdf')return state;
        if(!await storeDownload(response.response,name))return 'error';
        const history=GM_getValue('cnki_verified_downloads_v2',[]);
        if(!history.includes(key))GM_setValue('cnki_verified_downloads_v2',[...history,key]);
        return 'done';
    }

    async function startBatchDownload(isRetry=false) {
        if(isRunning)return;
        const data=JSON.parse(sessionStorage.getItem('cnki_resume_data_v2')||'[]');
        const checks=[...document.querySelectorAll('.cnki-item-check')];
        const items=data.filter(it=>isRetry?it.status==='error':checks.some(box=>box.checked && Number(box.value)===it.id));
        if(!items.length){updateStatusText(t('alert_no_check'));return;}
        const folder=document.getElementById('cnki-folder').value.split(/[\\/]/).map(safePart).filter(Boolean).join('/');
        const save=()=>sessionStorage.setItem('cnki_resume_data_v2',JSON.stringify(data));
        let limited=false;
        stopping=false;setRunning(true);
        try {
            for(const item of items) {
                if(stopping)break;
                let result='error';
                for(let attempt=0;attempt<2;attempt++){
                    try { result=await processSingleItem(item,folder); }
                    catch {result='error';}
                    if(result==='rate_limited'){limited=true;stopping=true;break;}
                    if(stopping || !['login_required','captcha_required'].includes(result))break;
                    item.status='wait';item.errorMsg='';save();
                    if(attempt===1){stopping=true;break;}
                    updateStatus(item.id,'running',t('status_verifying'));
                    if(!await waitForUserVerification(item.detailUrl,result)){stopping=true;break;}
                }
                if(stopping && result!=='done'){item.status='wait';save();break;}
                item.status=({'access_denied':'pay','no_pdf':'no_pdf','done':'done','exists':'exists'})[result]||'error';
                item.errorMsg=item.status==='error'?t('err_download_fail'):item.status==='pay'?t('err_no_auth'):'';
                save();
                const box=checks.find(x=>Number(x.value)===item.id);
                if(box && item.status!=='error')box.checked=false;
                const status=item.status==='no_pdf'?'nopdf':item.status;
                updateStatus(item.id,status,t('status_'+status));
                if(!stopping && item!==items[items.length-1])await sleep(REQUEST_GAP_MS);
            }
        } finally {
            setRunning(false);
            renderTable();
            updateStatusText(t(limited?'status_limited':stopping?'status_stopped':'status_finished'));
            if(!stopping)showFinalReport();
        }
    }

    // --- 启动逻辑 ---
    injectStyle();
    setInterval(tryCreateButton, 1000);
    tryCreateButton();
    startObserver();

})();
