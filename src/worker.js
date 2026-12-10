// Cloudflare Workers 入口：/api/* 交給後端，/share/<連結名稱> 是公開的網頁名片，其餘由靜態資源（public/）提供。
import { handle, serveShare } from '../lib/api.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return handle(request, env, ctx);
    const m = url.pathname.match(/^\/share\/([A-Za-z0-9-]{1,40})\/?$/);
    if (m && request.method === 'GET') return serveShare(request, env, m[1].toLowerCase());
    return env.ASSETS.fetch(request);
  },
};
