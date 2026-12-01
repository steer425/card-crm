// Cloudflare Workers 入口：/api/* 交給後端，其餘由靜態資源（public/）提供。
import { handle } from '../lib/api.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return handle(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
