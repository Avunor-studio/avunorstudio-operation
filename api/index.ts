import { app } from '../src/server/index.js';
import { createVercelEnv } from '../src/server/lib/vercel-env.js';

export default {
  fetch(request: Request): Response | Promise<Response> {
    return app.fetch(request, createVercelEnv());
  },
};
