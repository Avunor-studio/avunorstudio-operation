import { app } from '../src/server/index';
import { createVercelEnv } from '../src/server/lib/vercel-env';

export default {
  fetch(request: Request): Response | Promise<Response> {
    return app.fetch(request, createVercelEnv());
  },
};
