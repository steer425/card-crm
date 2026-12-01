// 名片 OCR 結果 → 欄位猜測（純函式，可在瀏覽器與 Node 測試中使用）
(function (root) {
  'use strict';
  const TITLE_RE = /(董事長|副董事長|總經理|副總經理|副總裁|總裁|執行長|營運長|財務長|技術長|協理|經理|副理|襄理|主任|組長|課長|處長|部長|院長|副院長|所長|店長|廠長|專員|助理|秘書|特助|顧問|工程師|設計師|研究員|醫師|藥師|護理師|教授|講師|代表|負責人|業務|主管|總監|董事|監事|合夥人|律師|會計師|Manager|Director|President|CEO|CFO|COO|CTO|VP|Vice|Chairman|Engineer|Sales|Specialist|Assistant|Consultant|Officer|Head|Lead|Supervisor|Representative|Partner|Founder|Owner)/i;
  const COMPANY_RE = /(股份有限公司|有限公司|公司|\(股\)|（股）|集團|企業|醫院|診所|醫學中心|大學|學院|研究院|研究所|協會|學會|基金會|事務所|工作室|實業|科技|生技|國際|銀行|Co\.|Co,|Ltd|Inc\b|Corp|Corporation|Company|Group|Hospital|University|Technolog|International|Limited|LLC|GmbH)/i;
  const DEPT_RE = /(部|處|室|課|組|中心|事業部|Department|Dept|Division|Center|Office)$/i;
  const ADDR_RE = /(市|縣|區|鄉|鎮|路|街|大道|巷|弄|號|樓|Road|Rd\.|Street|St\.|Avenue|Ave\.|Floor|F\.|Dist|City|Taiwan|R\.O\.C)/i;
  const EMAIL_RE = /[A-Za-z0-9._%+-]+\s?@\s?[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  const URL_RE = /(https?:\/\/|www\.)[^\s]+/i;
  const MOBILE_RE = /(?:\+?886[\s-]?|0)9\d{2}[\s.-]?\d{3}[\s.-]?\d{3}/;
  const PHONE_RE = /(?:\+?886[\s-]?\(?\d{1,2}\)?|\(?0\d{1,2}\)?)[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?:\s*(?:#|ext\.?|分機)\s*\d{1,5})?/i;

  function normalizeLine(s) {
    return String(s || '')
      .replace(/[　\t]+/g, ' ')
      .replace(/[：﹕]/g, ':')
      .replace(/[（]/g, '(').replace(/[）]/g, ')')
      .replace(/\s+/g, ' ')
      .trim();
  }
  // 中文字之間 OCR 常插入空白：「王 小 明」→「王小明」
  function squeezeCjk(s) { return s.replace(/([一-鿿])\s+(?=[一-鿿])/g, '$1'); }
  const stripLabel = s => s.replace(/^(tel|t|phone|電話|office|o|mobile|mob|m|cell|手機|行動|fax|f|傳真|e-?mail|e|信箱|add|addr|address|地址|line(?:\s*id)?|web|網址)\s*[:.]?\s*/i, '').trim();

  // 回傳 [{ text, field }]；field 為建議欄位（'' 表示忽略）。fields 為整理好的欄位值。
  function guessFields(rawLines) {
    const lines = rawLines.map(normalizeLine).map(squeezeCjk).filter(l => l && l.replace(/[^\p{L}\p{N}]/gu, '').length >= 2);
    const out = lines.map(text => ({ text, field: '' }));
    const fields = {};
    const set = (k, v, i) => { if (!fields[k] && v) { fields[k] = v; if (i != null) out[i].field = k; return true; } return false; };

    out.forEach((o, i) => {
      const t = o.text;
      if (/^(fax|f|傳真)\s*[:.]?/i.test(t) && !MOBILE_RE.test(t)) { o.field = ''; o.skip = true; return; }
      const em = t.match(EMAIL_RE);
      if (em) { set('email', em[0].replace(/\s/g, '').toLowerCase(), i); return; }
      if (/^line\b/i.test(t) || /line\s*id/i.test(t)) { set('line', stripLabel(t), i); return; }
      if (URL_RE.test(t) && !ADDR_RE.test(t)) { o.skip = true; return; }
      const mo = t.match(MOBILE_RE);
      if (mo) { set('mobile', mo[0].replace(/\s+/g, '-'), i); }
      const rest = mo ? t.replace(mo[0], ' ') : t;
      const ph = rest.match(PHONE_RE);
      if (ph && /\d{6,}/.test(ph[0].replace(/\D/g, '')) && !/^(fax|f|傳真)/i.test(rest.trim())) { set('tel', ph[0].trim(), mo ? null : i); }
      if (mo || ph) o.skip = true;
    });

    out.forEach((o, i) => {
      if (o.field || o.skip) return;
      const t = o.text, cjk = (t.match(/[一-鿿]/g) || []).length;
      if (ADDR_RE.test(t) && /\d/.test(t) && t.length >= 8) { if (set('addr', stripLabel(t), i)) return; }
      if (COMPANY_RE.test(t) && t.length >= 4) {
        if (cjk >= 2) { if (set('company', t, i)) return; }
        else if (!fields.abbr && set('_company_en', t)) { o.field = ''; return; }
      }
      if (TITLE_RE.test(t) && t.length <= 30) {
        // 「業務部 經理」這種同行出現部門＋職稱
        const m = t.match(/^(.{2,12}?(?:事業部|部|處|室|課|組|中心))\s*(.+)$/);
        if (m && TITLE_RE.test(m[2])) { set('dept', m[1]); if (set('title', m[2], i)) return; }
        if (cjk || !fields.title) { if (set('title', t, i)) return; }
      }
      if (DEPT_RE.test(t) && cjk >= 2 && t.length <= 15) { if (set('dept', t, i)) return; }
    });

    // 姓名：2–4 個中文字的獨立行；英文名：1–3 個英文單字、無數字
    out.forEach((o, i) => {
      if (o.field || o.skip) return;
      const t = o.text;
      const zh = t.replace(/\s/g, '');
      if (/^[一-鿿]{2,4}$/.test(zh)) { if (set('name', zh, i)) return; }
      const m = t.match(/^([一-鿿]{2,4})\s+([A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,2})$/);
      if (m) { set('ename', m[2]); if (set('name', m[1], i)) return; }
      if (/^[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,2}$/.test(t) && !COMPANY_RE.test(t) && !TITLE_RE.test(t) && t.length <= 30) {
        if (set('ename', t, i)) return;
      }
    });
    delete fields._company_en;
    return { lines: out.map(o => ({ text: o.text, field: o.field })), fields };
  }

  const api = { guessFields, normalizeLine };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CardGuess = api;
})(typeof self !== 'undefined' ? self : this);
