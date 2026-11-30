import { createApp } from './app.js';
import { verifyWorkerAccess } from './auth.js';
import assets from './web-assets.generated.js';

const webAssets = {
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (!Object.hasOwn(assets, path)) return new Response(null, { status: 404 });
    const { type, content } = assets[path];
    return new Response(content, { headers: { 'Content-Type': type } });
  },
};

export default {
  fetch(request, env, ctx) {
    const app = createApp(() => verifyWorkerAccess(env, ctx?.access));
    return app.fetch(request, { ...env, ASSETS: webAssets });
  },
};
