// AI 名片欄位辨識（Cloudflare Workers AI，看圖直接找出系統欄位）。
// 只用免費額度：Workers AI 每天免費 10,000 neurons。系統自己另外記帳，每天用到 AI_DAILY_NEURONS（預設 8,000）就停用，
// 改回瀏覽器本機辨識，確保不會超出免費額度產生費用。沒有綁定 AI 時一律回報「未啟用」，前端自動改用本機辨識。

export const AI_MODELS = ['@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/mistralai/mistral-small-3.1-24b-instruct'];
// 每百萬 tokens 的 neurons（Cloudflare 公告的換算；用來估算當天已用量，寧可高估）
const RATES = {
  '@cf/meta/llama-4-scout-17b-16e-instruct': [24545, 77273],
  '@cf/mistralai/mistral-small-3.1-24b-instruct': [31876, 50488],
};
const DEFAULT_RATE = [40000, 80000];
const IMAGE_TOKENS_GUESS = 2500, CALL_NEURONS_GUESS = 250; // 回應沒有用量資訊時的保守估計

export const AI_FIELDS = ['company', 'abbr', 'name', 'ename', 'title', 'dept', 'tel', 'mobile', 'email', 'line', 'addr'];
const PROMPT = `你是名片資料擷取助手。請仔細看這張名片圖片，找出下列欄位，只回傳一個 JSON 物件，不要任何說明文字。
欄位（找不到就給空字串，不可猜測或編造，文字照名片上寫的，中文用繁體）：
- company：公司全名（中文優先，例如「未來醫療股份有限公司」；只有英文就給英文）
- abbr：公司英文名稱或英文縮寫
- name：中文姓名（去掉中間空白）
- ename：英文姓名
- title：職稱（多個用「、」分隔）
- dept：部門
- tel：公司電話（含區碼與分機，多個用「；」分隔，不要放傳真）
- mobile：手機號碼
- email：Email（小寫）
- line：LINE ID
- addr：地址（中文地址優先）
- lines：名片上所有文字，由上到下、由左到右，每行一個字串的陣列
回傳格式：{"company":"","abbr":"","name":"","ename":"","title":"","dept":"","tel":"","mobile":"","email":"","line":"","addr":"","lines":[]}`;

// 以 UTC 日期記帳：Cloudflare 免費額度在 UTC 00:00（台灣早上 8 點）重置
export function aiDay(t = Date.now()) { return new Date(t).toISOString().slice(0, 10); }
export const AI_USAGE_SCHEMA = `CREATE TABLE IF NOT EXISTS ai_usage (day TEXT PRIMARY KEY, calls INTEGER NOT NULL DEFAULT 0,
  neurons INTEGER NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0)`;

export function aiLimit(env) {
  const n = parseInt(env.AI_DAILY_NEURONS || '', 10);
  return Math.min(9500, n > 0 ? n : 8000); // 上限永遠低於免費額度 10,000
}
export async function aiStatus(db, env) {
  const u = await db.prepare('SELECT calls, neurons FROM ai_usage WHERE day = ?').bind(aiDay()).first();
  const limit = aiLimit(env), used = u ? u.neurons : 0;
  return { enabled: !!env.AI && env.AI_OFF !== '1', calls: u ? u.calls : 0, neurons: used, limit, left: Math.max(0, limit - used) };
}

function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
// 從模型回應取出 JSON（可能包在 ```json ... ``` 裡，或直接是物件）
export function parseAiJson(res) {
  let v = res && typeof res === 'object' && 'response' in res ? res.response : res;
  if (v && typeof v === 'object') return v;
  const t = String(v || '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
export function normalizeAi(o) {
  const f = {};
  if (!o || typeof o !== 'object') return { fields: f, lines: [] };
  for (const k of AI_FIELDS) {
    let v = Array.isArray(o[k]) ? o[k].join(k === 'tel' ? '；' : '、') : o[k];
    v = clean(v);
    if (/^(n\/?a|null|none|無|未提供|-)$/i.test(v)) v = '';
    if (k === 'email') v = v.replace(/\s/g, '').toLowerCase();
    if (k === 'name' && /[一-鿿]/.test(v)) v = v.replace(/\s/g, '');
    if (v) f[k] = v;
  }
  const lines = (Array.isArray(o.lines) ? o.lines : []).map(clean).filter(Boolean).slice(0, 60);
  return { fields: f, lines };
}
function neuronsOf(model, usage) {
  const [ri, ro] = RATES[model] || DEFAULT_RATE;
  if (!usage || !(usage.prompt_tokens || usage.completion_tokens)) return CALL_NEURONS_GUESS;
  return Math.ceil(((usage.prompt_tokens || IMAGE_TOKENS_GUESS) * ri + (usage.completion_tokens || 0) * ro) / 1e6);
}
async function addUsage(db, neurons, fail) {
  await db.prepare(`INSERT INTO ai_usage (day, calls, neurons, fails) VALUES (?,1,?,?)
    ON CONFLICT(day) DO UPDATE SET calls = calls + 1, neurons = neurons + excluded.neurons, fails = fails + excluded.fails`)
    .bind(aiDay(), neurons, fail ? 1 : 0).run();
}

export class AiUnavailable extends Error { constructor(msg, code) { super(msg); this.code = code; } }

// 辨識一張圖片。回傳 {fields, lines, model}；額度用完、未啟用或模型出錯時丟出 AiUnavailable（前端改用本機辨識）
export async function aiReadCard(db, env, bytes, mime = 'image/jpeg') {
  if (!env.AI || env.AI_OFF === '1') throw new AiUnavailable('AI 辨識未啟用', 'off');
  const st = await aiStatus(db, env);
  if (st.left < CALL_NEURONS_GUESS) throw new AiUnavailable('今天的免費 AI 辨識額度已用完，改用本機辨識（台灣時間明天早上 8 點重置）', 'quota');
  const models = env.AI_MODEL ? [env.AI_MODEL] : AI_MODELS;
  const url = `data:${mime};base64,${b64(bytes)}`;
  let lastErr = null;
  for (const model of models) {
    try {
      const res = await env.AI.run(model, {
        messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url } }] }],
        max_tokens: 900, temperature: 0,
      });
      await addUsage(db, neuronsOf(model, res && res.usage), false);
      const o = parseAiJson(res);
      if (!o) { lastErr = new Error('AI 回應格式不正確'); continue; }
      return { ...normalizeAi(o), model };
    } catch (e) {
      lastErr = e;
      const m = String(e && e.message || e);
      // 免費額度用完（Cloudflare 錯誤 4006）：當天不再呼叫
      if (/4006|daily free allocation|neurons/i.test(m)) {
        await db.prepare(`INSERT INTO ai_usage (day, neurons) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET neurons = MAX(neurons, excluded.neurons)`)
          .bind(aiDay(), aiLimit(env)).run();
        throw new AiUnavailable('今天的免費 AI 辨識額度已用完，改用本機辨識（台灣時間明天早上 8 點重置）', 'quota');
      }
      await addUsage(db, 0, true).catch(() => {});
    }
  }
  throw new AiUnavailable('AI 辨識暫時無法使用：' + String(lastErr && lastErr.message || lastErr).slice(0, 200), 'error');
}

// 正面為主、背面補空白欄位
export function mergeSides(front, back) {
  const fields = { ...(back ? back.fields : {}), ...(front ? front.fields : {}) };
  return { fields, lines: { front: front ? front.lines : [], back: back ? back.lines : [] } };
}

// 本機開發用的假 AI：AI_MOCK = '1' 回傳固定範例；'fail' 模擬錯誤；'quota' 模擬免費額度用完
export function mockAi(mode) {
  return {
    async run(model, input) {
      if (mode === 'fail') throw new Error('mock failure');
      if (mode === 'quota') throw new Error('4006: you have used up your daily free allocation of 10,000 neurons');
      const ok = input && input.messages && input.messages[0].content.some(c => c.type === 'image_url' && /^data:image\/(jpeg|png|webp);base64,/.test(c.image_url.url));
      if (!ok) throw new Error('mock: no image');
      return { response: '```json\n' + JSON.stringify({ company: '未來醫療股份有限公司', abbr: 'FutureMed', name: '王 小明', ename: 'Simon Wang', title: '經理',
        dept: '業務部', tel: '02-7733-7798#303', mobile: '0919-531-052', email: 'Simon@FutureMed.asia ', line: '', addr: '台北市信義區松仁路100號5樓', fax: '02-7733-7700',
        lines: ['未來醫療股份有限公司', '業務部 經理', '王小明', 'Simon Wang', 'T: 02-7733-7798#303', 'M: 0919-531-052', 'simon@futuremed.asia', '台北市信義區松仁路100號5樓'] }) + '\n```',
        usage: { prompt_tokens: 1800, completion_tokens: 220 } };
    },
  };
}
