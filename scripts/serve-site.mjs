#!/usr/bin/env node
import { readFile, realpath, stat } from 'node:fs/promises';
/**
 * Tiny zero-dependency static server for previewing the project website locally.
 *
 *   npm run site:serve            # http://127.0.0.1:4173
 *   PORT=8080 npm run site:serve
 */
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(path.resolve(fileURLToPath(new URL('../site', import.meta.url))));
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
  } catch (_) {
    send(res, 400, 'Bad Request');
    return;
  }

  let candidate = path.resolve(root, `.${pathname}`);
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
    send(res, 403, 'Forbidden');
    return;
  }

  try {
    let info;
    try {
      info = await stat(candidate);
    } catch (_) {
      // Allow extensionless URLs like /index to resolve to /index.html.
      if (!path.extname(candidate)) {
        candidate = `${candidate}.html`;
        info = await stat(candidate);
      } else {
        throw _;
      }
    }
    if (info.isDirectory()) {
      candidate = path.join(candidate, 'index.html');
      info = await stat(candidate);
    }

    const resolved = await realpath(candidate).catch(() => candidate);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      send(res, 403, 'Forbidden');
      return;
    }

    const body = await readFile(resolved);
    const type = MIME[path.extname(resolved).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (_) {
    const notFound = await readFile(path.join(root, '404.html')).catch(() => Buffer.from('Not Found'));
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : notFound);
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Try: PORT=${port + 1} npm run site:serve`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log(`SpecFlow website preview: http://${host}:${port}`);
  console.log('Press Ctrl+C to stop.');
});
