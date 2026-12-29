import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function parseEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) {
    return {};
  }
  const parsed: Record<string, string> = {};
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = stripped.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = stripped.slice(0, eqIndex).trim();
    let value = stripped.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

function loadDevEnv(rootDir: string): Record<string, string | undefined> {
  return {
    ...process.env,
    ...parseEnvFile(resolve(rootDir, '.dev.vars')),
    ...parseEnvFile(resolve(rootDir, '.env.local')),
  };
}

function avunorApiPlugin(): Plugin {
  return {
    name: 'avunor-api',
    configureServer(server) {
      const rootDir = server.config.root;
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) {
          return next();
        }

        try {
          const mergedEnv = loadDevEnv(rootDir);
          const [{ app }, { createVercelEnv }] = await Promise.all([
            server.ssrLoadModule('/src/server/index.ts'),
            server.ssrLoadModule('/src/server/lib/vercel-env.ts'),
          ]);

          const protoHeader = req.headers['x-forwarded-proto'];
          const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader || 'http';
          const host = req.headers.host || 'localhost:5173';
          const fullUrl = new URL(req.url, `${proto}://${host}`);

          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const item of value) {
                headers.append(key, item);
              }
            } else {
              headers.set(key, value);
            }
          }

          const method = (req.method || 'GET').toUpperCase();
          const hasBody = method !== 'GET' && method !== 'HEAD';
          const init: RequestInit & { duplex?: 'half' } = {
            method,
            headers,
            ...(hasBody
              ? {
                  body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
                  duplex: 'half' as const,
                }
              : {}),
          };

          const webRequest = new Request(fullUrl, init);
          const webResponse: Response = await app.fetch(
            webRequest,
            createVercelEnv(mergedEnv),
          );

          res.statusCode = webResponse.status;
          res.statusMessage = webResponse.statusText;

          const setCookies =
            typeof webResponse.headers.getSetCookie === 'function'
              ? webResponse.headers.getSetCookie()
              : [];
          if (setCookies.length > 0) {
            res.setHeader('set-cookie', setCookies);
          }

          webResponse.headers.forEach((value, key) => {
            if (key.toLowerCase() === 'set-cookie') return;
            res.setHeader(key, value);
          });

          if (!webResponse.body) {
            res.end();
            return;
          }

          res.flushHeaders();
          const reader = webResponse.body.getReader();
          const onClose = () => {
            reader.cancel().catch(() => {});
          };
          res.on('close', onClose);

          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!res.writableEnded) {
                res.write(value);
              }
            }
          } finally {
            res.off('close', onClose);
            if (!res.writableEnded) {
              res.end();
            }
          }
        } catch (err) {
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ error: 'Local API middleware error' }));
          }
          server.config.logger.error(
            `[avunor-api] ${err instanceof Error ? err.stack || err.message : String(err)}`,
          );
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), avunorApiPlugin()],
  resolve: {
    alias: {
      '@': '/src',
    },
  },
});
