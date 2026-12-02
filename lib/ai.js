// AI 名片欄位辨識（看圖直接找出系統欄位）。順序：
// 1. Cloudflare Workers AI（免費）：每天免費 10,000 neurons。系統自己另外記帳，每天用到 AI_DAILY_NEURONS（預設 8,000）就停用，不會超出免費額度。
// 2. 付費 API（選用）：管理員在 Cloudflare 後台加了 ANTHROPIC_API_KEY（Claude）或 OPENAI_API_KEY 才會用；
//    有每日／每月花費上限（「資料與備份」可調整），到上限就不再呼叫。
// 3. 都不行：回報無法使用，前端改用瀏覽器本機辨識（Tesseract）。
import Anthropic from '@anthropic-ai/sdk';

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
// 付費 API 用量（台灣日期）：每家每天的次數與花費（美元）
export const AI_PAID_SCHEMA = `CREATE TABLE IF NOT EXISTS ai_paid (day TEXT NOT NULL, provider TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, provider))`;
export const SETTINGS_SCHEMA = `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '')`;

export function aiLimit(env) {
  const n = parseInt(env.AI_DAILY_NEURONS || '', 10);
  return Math.min(9500, n > 0 ? n : 8000); // 上限永遠低於免費額度 10,000
}
export async function aiStatus(db, env) {
  const u = await db.prepare('SELECT calls, neurons FROM ai_usage WHERE day = ?').bind(aiDay()).first();
  const limit = aiLimit(env), used = u ? u.neurons : 0;
  return { enabled: !!env.AI && env.AI_OFF !== '1', calls: u ? u.calls : 0, neurons: used, limit, left: Math.max(0, limit - used),
    paid: await paidStatus(db, env) };
}

// ---------- 付費 API（Claude、OpenAI） ----------
// 每百萬 tokens 的美元價格 [輸入, 輸出]；不在表上的模型以較高價格估算（寧可高估）
const PRICES = {
  'claude-haiku-5-5': [0.10, 0.50], 'claude-haiku-4-5': [1, 5], 'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10],
  'gpt-4.1-mini': [0.40, 1.60], 'gpt-4.1-nano': [0.10, 0.40], 'gpt-4o-mini': [0.15, 0.60], 'gpt-4.1': [2, 8], 'gpt-4o': [2.5, 10],
};
const PRICE_UNKNOWN = [5, 25];
const RESERVE_USD = 0.01; // 每次呼叫前預留的花費，確保不會超過上限
export const PROVIDERS = {
  claude: { name: 'Claude（Anthropic）', keyVar: 'ANTHROPIC_API_KEY', modelVar: 'ANTHROPIC_MODEL', model: 'claude-haiku-5-5' },
  openai: { name: 'OpenAI', keyVar: 'OPENAI_API_KEY', modelVar: 'OPENAI_MODEL', model: 'gpt-4.1-mini' },
};
const DEFAULT_PAID = { enabled: true, order: ['claude', 'openai'], daily_usd: 0.3, monthly_usd: 3 };
export const PAID_MAX = { daily_usd: 20, monthly_usd: 200 };
const taipeiDate = (t = Date.now()) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
const usdOf = (model, u) => { const [pi, po] = PRICES[model] || PRICE_UNKNOWN; return ((u.input || 0) * pi + (u.output || 0) * po) / 1e6; };

export async function getPaidSettings(db) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'ai_paid'").first();
  let v = {}; try { v = r ? JSON.parse(r.value) : {}; } catch {}
  return cleanPaidSettings({ ...DEFAULT_PAID, ...v });
}
export function cleanPaidSettings(v) {
  const num = (x, max, d) => { const n = Number(x); return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.round(n * 100) / 100) : d; };
  const order = (Array.isArray(v.order) ? v.order : []).filter((p, i, a) => PROVIDERS[p] && a.indexOf(p) === i);
  for (const p of Object.keys(PROVIDERS)) if (!order.includes(p)) order.push(p);
  return { enabled: v.enabled !== false, order, daily_usd: num(v.daily_usd, PAID_MAX.daily_usd, DEFAULT_PAID.daily_usd),
    monthly_usd: num(v.monthly_usd, PAID_MAX.monthly_usd, DEFAULT_PAID.monthly_usd) };
}
export async function setPaidSettings(db, v) {
  const s = cleanPaidSettings(v);
  await db.prepare("INSERT INTO settings (key, value) VALUES ('ai_paid', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(s)).run();
  return s;
}
async function paidSpent(db) {
  const day = taipeiDate();
  const d = await db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd, COALESCE(SUM(calls), 0) AS calls FROM ai_paid WHERE day = ?').bind(day).first();
  const m = await db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd, COALESCE(SUM(calls), 0) AS calls FROM ai_paid WHERE day LIKE ?').bind(day.slice(0, 7) + '%').first();
  return { today: d.usd, todayCalls: d.calls, month: m.usd, monthCalls: m.calls };
}
export async function paidStatus(db, env) {
  const set = await getPaidSettings(db), sp = await paidSpent(db);
  const providers = set.order.map(id => ({ id, name: PROVIDERS[id].name, configured: !!env[PROVIDERS[id].keyVar], model: env[PROVIDERS[id].modelVar] || PROVIDERS[id].model }));
  return { ...set, providers, spent_today: Math.round(sp.today * 10000) / 10000, spent_month: Math.round(sp.month * 10000) / 10000,
    calls_today: sp.todayCalls, calls_month: sp.monthCalls };
}
async function addPaid(db, provider, usd, fail) {
  await db.prepare(`INSERT INTO ai_paid (day, provider, calls, usd, fails) VALUES (?,?,1,?,?)
    ON CONFLICT(day, provider) DO UPDATE SET calls = calls + 1, usd = usd + excluded.usd, fails = fails + excluded.fails`)
    .bind(taipeiDate(), provider, usd, fail ? 1 : 0).run();
}
async function callClaude(env, model, mime, data) {
  if (env.DEV_MODE === 'true' && /^mock/.test(env.ANTHROPIC_API_KEY)) return mockPaid(env.ANTHROPIC_API_KEY);
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 60000, ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}) });
  const req = { model, max_tokens: 4000,
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: mime, data } }, { type: 'text', text: PROMPT }] }] };
  if (!/4-5|3-/.test(model)) req.output_config = { effort: 'low' }; // 欄位擷取用 low 即可，省 tokens
  const r = await client.messages.create(req);
  const usage = { input: r.usage.input_tokens, output: r.usage.output_tokens };
  if (r.stop_reason === 'refusal') return { text: '', usage };
  return { text: r.content.filter(b => b.type === 'text').map(b => b.text).join(''), usage };
}
async function callOpenAI(env, model, mime, data) {
  if (env.DEV_MODE === 'true' && /^mock/.test(env.OPENAI_API_KEY)) return mockPaid(env.OPENAI_API_KEY);
  const res = await fetch((env.OPENAI_BASE_URL || 'https://api.openai.com/v1') + '/chat/completions', {
    method: 'POST', headers: { 'Authorization': 'Bearer ' + env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, max_completion_tokens: 1500, response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:${mime};base64,${data}`, detail: 'high' } }] }] }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error((j.error && j.error.message) || ('OpenAI ' + res.status)); e.status = res.status; throw e; }
  return { text: (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '',
    usage: { input: (j.usage && j.usage.prompt_tokens) || 0, output: (j.usage && j.usage.completion_tokens) || 0 } };
}
const CALLERS = { claude: callClaude, openai: callOpenAI };

// 依設定順序試付費 API。都沒設定或已到上限時回傳 null（附原因）
async function paidRead(db, env, bytes, mime) {
  const set = await getPaidSettings(db);
  const ready = set.order.filter(id => env[PROVIDERS[id].keyVar]);
  if (!set.enabled || !ready.length) return { skip: '' };
  let data = null, lastErr = null;
  for (const id of ready) {
    const sp = await paidSpent(db);
    if (sp.today + RESERVE_USD > set.daily_usd) return { skip: `付費 AI 今天的花費已達上限（US$${set.daily_usd}）` };
    if (sp.month + RESERVE_USD > set.monthly_usd) return { skip: `付費 AI 本月的花費已達上限（US$${set.monthly_usd}）` };
    const model = env[PROVIDERS[id].modelVar] || PROVIDERS[id].model;
    data ||= b64(bytes);
    try {
      const r = await CALLERS[id](env, model, mime, data);
      await addPaid(db, id, usdOf(model, r.usage), false);
      const o = parseAiJson(r.text);
      if (!o) { lastErr = new Error(PROVIDERS[id].name + ' 回應格式不正確'); continue; }
      return { ...normalizeAi(o), model, provider: id };
    } catch (e) {
      lastErr = e;
      await addPaid(db, id, 0, true).catch(() => {});
      console.warn('付費 AI 失敗', id, e && e.status, e && e.message);
    }
  }
  return { skip: '付費 AI 辨識失敗：' + String(lastErr && lastErr.message || lastErr).slice(0, 150) };
}
function mockPaid(key) {
  if (key === 'mockfail') throw Object.assign(new Error('mock paid failure'), { status: 500 });
  return { text: JSON.stringify({ company: '付費測試股份有限公司', name: '陳 大文', mobile: '0911-222-333', email: 'Chen@Paid.tw',
    lines: ['付費測試股份有限公司', '陳大文', '0911-222-333', 'chen@paid.tw'] }), usage: { input: 1600, output: 300 } };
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

// 辨識一張圖片。回傳 {fields, lines, model, provider}；免費額度用完時改用付費 API（有設定才用）；
// 都不能用時丟出 AiUnavailable（前端改用本機辨識）
export async function aiReadCard(db, env, bytes, mime = 'image/jpeg') {
  let freeErr;
  try { return { ...(await freeRead(db, env, bytes, mime)), provider: 'cloudflare' }; }
  catch (e) { if (!(e instanceof AiUnavailable)) throw e; freeErr = e; }
  const p = await paidRead(db, env, bytes, mime);
  if (p.fields) return p;
  if (p.skip) throw new AiUnavailable(p.skip + '，改用本機辨識', 'quota');
  throw freeErr;
}
async function freeRead(db, env, bytes, mime) {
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
