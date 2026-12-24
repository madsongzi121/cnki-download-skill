"use strict";

// Read-only DOM probing expressions for CNKI pages.
// Strictly observational: NO captcha solving, NO stealth spoofing, NO DRM interaction.
// Hardened against real live CNKI DOM behaviors:
//   - Preloaded hidden Tencent captcha (#tcaptcha_transform_dy at y=-1000000, opacity:0)
//   - Hidden badge spans inside h1 (e.g. <span id="corr-video" style="display:none">附视频</span>)
//   - Dual h3.author blocks (#authorpart for authors with <sup>, second h3.author for institutions)
//   - Trailing dot on .top-tip a.publication-name ("装饰 .") + volume/issue/pages extraction
//   - Duplicate hidden/visible #pdfDown links

const VISIBILITY_HELPER = `
    const isTrulyVisible = (el) => {
      if (!el) return false;
      if (typeof el.checkVisibility === 'function') {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      if (r.bottom < -50 || r.right < -50) return false;
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const st = window.getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity || '1') === 0) return false;
        cur = cur.parentElement;
      }
      return true;
    };
    const detectVisibleVerify = () => {
      const verifySelectors = '[class*="verify-wrap"], [id*="verify"], [class*="captcha"], [id*="captcha"], .verifybox, .tc-captcha, #tcaptcha_transform_dy';
      const visibleEls = Array.from(document.querySelectorAll(verifySelectors)).filter(isTrulyVisible);
      if (visibleEls.length > 0) return true;
      const visibleFrames = Array.from(document.querySelectorAll('iframe[src*="captcha"], iframe[src*="verify"], .verify-modal, .captcha-modal')).filter(isTrulyVisible);
      return visibleFrames.length > 0;
    };
    const detectVisibleLoginModal = () => {
      const loginModalText = /账号登录[\\s\\S]{0,40}短信登录|登录即同意中国知网使用协议|请先登录|登录后下载|会话已过期|登录失效/;
      const candidates = Array.from(document.querySelectorAll('[class*="login"], [id*="login"], .ecp_login, .login-box, .login-panel, .layui-layer'));
      return candidates.some((el) => isTrulyVisible(el) && loginModalText.test(el.innerText || ''));
    };
`;

function getSearchPageStateExpression() {
  return `(() => {
    ${VISIBILITY_HELPER}
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const body = document.body ? (document.body.innerText || '') : '';
    const href = location.href || '';
    const hasVerify = detectVisibleVerify();
    const noData = /抱歉，暂无数据|暂无数据|未找到相关结果|没有找到相关结果|没有检索到|检索结果为\\s*0|共找到\\s*0/.test(body);
    const needsLogin = /login\\.cnki\\.net/i.test(href) || detectVisibleLoginModal() || /请先登录|登录后查看|会话已过期|登录失效/.test(body.slice(0, 1500));

    const parseIdFromUrl = (urlStr) => {
      if (!urlStr) return { database: '', filename: '' };
      try {
        const u = new URL(urlStr, location.origin);
        const db = (u.searchParams.get('DbName') || u.searchParams.get('dbname') || u.searchParams.get('dbcode') || '').trim();
        const fn = (u.searchParams.get('FileName') || u.searchParams.get('filename') || '').trim();
        return { database: db.toUpperCase(), filename: fn };
      } catch {
        return { database: '', filename: '' };
      }
    };

    const rows = Array.from(document.querySelectorAll('table tr')).slice(1).map((tr) => {
      const titleLink = tr.querySelector('td.name a.fz14') || tr.querySelector('td:nth-child(2) a');
      const title = titleLink ? clean(titleLink.textContent) : '';
      const author = tr.querySelector('td.author') ? clean(tr.querySelector('td.author').textContent) : '';
      const journal = tr.querySelector('td.source') ? clean(tr.querySelector('td.source').textContent).replace(/[.·。\\s]+$/, '') : '';
      const date = tr.querySelector('td.date') ? clean(tr.querySelector('td.date').textContent) : '';
      const dataType = tr.querySelector('td.data') ? clean(tr.querySelector('td.data').textContent) : '';
      const detailUrl = titleLink && titleLink.href ? titleLink.href : '';

      const idEl = tr.querySelector('[data-dbname][data-filename]');
      let database = idEl ? (idEl.getAttribute('data-dbname') || '').trim().toUpperCase() : '';
      let filename = idEl ? (idEl.getAttribute('data-filename') || '').trim() : '';
      if ((!database || !filename) && detailUrl) {
        const parsed = parseIdFromUrl(detailUrl);
        database = database || parsed.database;
        filename = filename || parsed.filename;
      }

      return {
        title,
        author,
        journal,
        date,
        dataType,
        database,
        filename,
        detailUrl,
      };
    }).filter((r) => r.title);

    const nextBtn = document.querySelector('#PageNext');
    const hasNextPage = Boolean(nextBtn && isTrulyVisible(nextBtn) && !nextBtn.hasAttribute('disabled') && !/disabled/i.test(nextBtn.className || ''));

    return {
      href,
      title: document.title || '',
      hasVerify,
      needsLogin,
      noData,
      hasNextPage,
      rows,
    };
  })()`;
}

function getDetailPageStateExpression() {
  return `(() => {
    ${VISIBILITY_HELPER}
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const stripSupText = (el) => {
      if (!el) return '';
      const clone = el.cloneNode(true);
      clone.querySelectorAll('sup, .type, [style*="display: none"], [style*="display:none"]').forEach((n) => n.remove());
      return clean(clone.textContent);
    };
    const body = document.body ? (document.body.innerText || '') : '';
    const href = location.href || '';

    const hasVerify = detectVisibleVerify();
    const needsLogin = /login\\.cnki\\.net/i.test(href) || detectVisibleLoginModal() || /请先登录|登录后下载|会话已过期|登录失效/.test(body.slice(0, 1500));
    const accessDenied = /无权限|未订购|暂无下载权限|需购买|机构未购买|不在授权范围/.test(body.slice(0, 3000));

    const titleEl = document.querySelector('.wx-tit h1') || document.querySelector('h1');
    const title = titleEl ? stripSupText(titleEl) : '';

    // CNKI puts authors in h3#authorpart (or first h3.author) and institutions in the second h3.author / .orgn
    const authorPart = document.querySelector('#authorpart') || document.querySelector('.wx-tit h3.author');
    const authors = authorPart
      ? Array.from(authorPart.querySelectorAll('a, span > a'))
          .map((a) => stripSupText(a).replace(/\\d+$/, '').trim())
          .filter((v, idx, arr) => v && arr.indexOf(v) === idx)
      : [];

    const orgContainers = Array.from(document.querySelectorAll('.wx-tit h3')).filter((h) => h !== authorPart);
    const orgEls = orgContainers.length
      ? orgContainers.flatMap((h) => Array.from(h.querySelectorAll('a')))
      : Array.from(document.querySelectorAll('.orgn a'));
    const institutions = orgEls
      .map((a) => clean(a.textContent).replace(/^\\d+[\\.、]\\s*/, '').trim())
      .filter((v, idx, arr) => v && arr.indexOf(v) === idx);

    const abstractEl = document.querySelector('#ChDivSummary, .abstract-text');
    const abstract = abstractEl ? clean(abstractEl.textContent) : '';

    const keywords = Array.from(document.querySelectorAll('p.keywords a, .keywords a'))
      .map((a) => clean(a.textContent).replace(/[;；]+$/, ''))
      .filter(Boolean);

    const pubLink = document.querySelector('.top-tip a.publication-name, .top-tip a, .sourinfo a');
    const journal = pubLink
      ? clean(pubLink.getAttribute('title') || pubLink.textContent).replace(/[.·。\\s]+$/, '')
      : '';

    const topTipText = document.querySelector('.top-tip') ? clean(document.querySelector('.top-tip').innerText) : '';
    let volume = '';
    let issue = '';
    let pages = '';
    const mVolIss = topTipText.match(/(?:19|20)\\d{2}\\s*,\\s*(\\d+)\\s*\\((\\d+)\\)/);
    const mIssOnly = topTipText.match(/(?:19|20)\\d{2}\\s*\\((\\d+)\\)/);
    if (mVolIss) {
      volume = mVolIss[1];
      issue = mVolIss[2];
    } else if (mIssOnly) {
      issue = mIssOnly[1];
    }
    const mPages = topTipText.match(/:\\s*(\\d+(?:\\s*[-+]\\s*\\d+)*)/);
    if (mPages) pages = mPages[1].replace(/\\s+/g, '');

    const fundEl = document.querySelector('p.funds');
    const fund = fundEl ? clean(fundEl.textContent) : '';

    let doi = '';
    for (const el of Array.from(document.querySelectorAll('li.top-space, .doc-top p, .brief p, .row'))) {
      const txt = clean(el.textContent);
      const m = txt.match(/DOI[:：]\\s*([^\\s;；]+)/i);
      if (m) { doi = m[1]; break; }
    }

    const links = Array.from(document.querySelectorAll('a'));
    const pickLink = (candidates) => candidates.find((a) => a && a.href && isTrulyVisible(a)) || candidates.find((a) => a && a.href) || null;
    const pdfCandidates = [
      ...Array.from(document.querySelectorAll('#pdfDown')),
      ...links.filter((a) => /dflag=pdfdown/i.test(a.getAttribute('href') || '') || /pdf\\s*下载/i.test(clean(a.textContent))),
    ];
    const cajCandidates = [
      ...Array.from(document.querySelectorAll('#cajDown')),
      ...links.filter((a) => /dflag=nhdown|dflag=cajdown/i.test(a.getAttribute('href') || '') || /caj\\s*下载/i.test(clean(a.textContent))),
    ];
    const pdfEl = pickLink(pdfCandidates);
    const cajEl = pickLink(cajCandidates);

    const pdfDownload = pdfEl ? { href: pdfEl.href, text: clean(pdfEl.textContent) } : null;
    const cajDownload = cajEl ? { href: cajEl.href, text: clean(cajEl.textContent) } : null;

    return {
      href,
      title,
      authors,
      institutions,
      abstract,
      keywords,
      journal,
      volume,
      issue,
      pages,
      fund,
      doi,
      hasVerify,
      needsLogin,
      accessDenied,
      pdfDownload,
      cajDownload,
    };
  })()`;
}

function getClickPdfDownloadExpression({ sameTab = true } = {}) {
  return `(() => {
    ${VISIBILITY_HELPER}
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const links = Array.from(document.querySelectorAll('a'));
    const candidates = [
      ...Array.from(document.querySelectorAll('#pdfDown')),
      ...links.filter((a) => /dflag=pdfdown/i.test(a.getAttribute('href') || '') || /pdf\\s*下载/i.test(clean(a.textContent))),
    ];
    const pdfEl = candidates.find((a) => a && isTrulyVisible(a)) || candidates[0];
    if (!pdfEl) return { ok: false, reason: 'pdf_link_not_found' };
    if (pdfEl.getAttribute('disabled') !== null || /disabled/i.test(pdfEl.className || '')) {
      return { ok: false, reason: 'pdf_link_disabled' };
    }
    const useSameTab = ${JSON.stringify(Boolean(sameTab))};
    const origTarget = pdfEl.getAttribute('target');
    if (useSameTab) {
      pdfEl.setAttribute('target', '_self');
    }
    try {
      pdfEl.click();
    } finally {
      if (useSameTab) {
        if (origTarget !== null) pdfEl.setAttribute('target', origTarget);
        else pdfEl.removeAttribute('target');
      }
    }
    return { ok: true, href: pdfEl.href || '', text: clean(pdfEl.textContent), sameTab: useSameTab };
  })()`;
}

function getDownloadWaitStateExpression() {
  return `(() => {
    ${VISIBILITY_HELPER}
    const href = location.href || '';
    const body = document.body ? (document.body.innerText || '') : '';
    const hasVerify =
      /bar\\.cnki\\.net\\/bar\\/verify(?!\\/verifySuccess)/i.test(href) ||
      /verify\\.cnki\\.net|cnki\\.net\\/verify\\b|\\/captcha\\b/i.test(href) ||
      detectVisibleVerify() ||
      /拖动下方滑块|请完成安全验证|滑动验证|拼图验证/.test(body.slice(0, 1500));
    const needsLogin =
      /login\\.cnki\\.net|fsso\\.cnki\\.net|passport\\.cnki\\.net/i.test(href) ||
      detectVisibleLoginModal() ||
      (!/kcms2?\\/article\\/abstract/i.test(href) && /请先登录|登录后下载|账号登录|短信登录|机构登录|校外访问|统一身份认证|会话已过期|登录失效/.test(body.slice(0, 2000)));
    return { href, hasVerify, needsLogin };
  })()`;
}

function getManualClearCheckExpression() {
  return `(() => {
    ${VISIBILITY_HELPER}
    const href = location.href || '';
    const body = document.body ? (document.body.innerText || '') : '';
    const isVerifySuccess = /bar\\.cnki\\.net\\/bar\\/verify\\/verifySuccess/i.test(href);
    const hasVerify =
      !isVerifySuccess && (
        /bar\\.cnki\\.net\\/bar\\/verify(?!\\/verifySuccess)/i.test(href) ||
        /verify\\.cnki\\.net|cnki\\.net\\/verify\\b|\\/captcha\\b/i.test(href) ||
        detectVisibleVerify() ||
        /拖动下方滑块|请完成安全验证|滑动验证|拼图验证/.test(body.slice(0, 1500))
      );
    const needsLogin =
      /login\\.cnki\\.net|fsso\\.cnki\\.net|passport\\.cnki\\.net/i.test(href) ||
      detectVisibleLoginModal() ||
      (!/kcms2?\\/article\\/abstract/i.test(href) && /请先登录|登录后下载|账号登录|短信登录|统一身份认证|会话已过期|登录失效/.test(body.slice(0, 2000)));
    const userBadge = document.querySelector('.ecp_header_personalName_loginbg, .ecp_header_unitName_loginbg, #Ecp_header_user_name');
    const loginStatusEl = document.querySelector('.ecp_header_login_status');
    const statusText = loginStatusEl ? (loginStatusEl.innerText || '').trim() : '';
    const isLoggedIn = Boolean(
      (userBadge && isTrulyVisible(userBadge)) ||
      (statusText && !/机构登录|个人登录/.test(statusText) && statusText.length >= 2)
    );
    return { href, isVerifySuccess, hasVerify, needsLogin, isLoggedIn };
  })()`;
}

function getClickNextPageExpression() {
  return `(() => {
    const nextBtn = document.querySelector('#PageNext');
    if (!nextBtn) return false;
    if (nextBtn.hasAttribute('disabled') || /disabled/i.test(nextBtn.className || '')) return false;
    nextBtn.click();
    return true;
  })()`;
}

function getEnsureSortExpression(sortBy) {
  const idMap = {
    date: "PT",
    relevance: "FFD",
    cited: "CF",
    downloads: "DFR",
    composite: "ZH",
  };
  const targetId = idMap[sortBy] || "";
  if (!targetId) return `({ ok: true, changed: false })`;
  return `(() => {
    const el = document.getElementById(${JSON.stringify(targetId)});
    if (!el) return { ok: false, changed: false, reason: 'sort_button_not_found' };
    const cls = el.className || '';
    if (/\\bcur\\b/i.test(cls) && (!${JSON.stringify(targetId === "PT")} || /\\bDESC\\b/i.test(cls))) {
      return { ok: true, changed: false, cls };
    }
    el.click();
    return { ok: true, changed: true, cls };
  })()`;
}

module.exports = {
  getSearchPageStateExpression,
  getDetailPageStateExpression,
  getClickPdfDownloadExpression,
  getDownloadWaitStateExpression,
  getManualClearCheckExpression,
  getClickNextPageExpression,
  getEnsureSortExpression,
};
