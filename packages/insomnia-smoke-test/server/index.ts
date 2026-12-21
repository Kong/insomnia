import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';
import type { Duplex } from 'node:stream';

import * as bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import express, { type Response } from 'express';
import { createHandler } from 'graphql-http/lib/use/http';

interface GitBackendService {
  type: string;
  cmd: string;
  args: string[];
  createStream(): Duplex;
}
// git-http-backend has no @types package; require+cast is the standard workaround
const backend = require('git-http-backend') as (
  url: string,
  cb: (err: Error | null, service: GitBackendService) => void,
) => NodeJS.ReadWriteStream;

import { basicAuthRouter } from './basic-auth';
import cloudSyncApi from './cloud-sync-api';
import githubApi from './github-api';
import gitlabApi from './gitlab-api';
import { schema } from './graphql';
import { startGRPCServer } from './grpc';
import grpcReflectionApi from './grpc-reflection-api';
import insomniaApi from './insomnia-api';
import { mtlsRouter } from './mtls';
import { oauthRoutes } from './oauth';
import simpleCrud from './simple-crud';
import { startSocketIOServer } from './socket-io';
import { startWebSocketServer } from './websocket';

const app = express();
app.use(cookieParser());
app.use((req, res, next) => {
  console.log(`${req.method} ${req.path} ${new Date().toISOString()}`);
  next();
});
const port = 4010;
const httpsPort = 4011;
const http2Port = 4012;
const grpcPort = 50_051;
const rawParser = bodyParser.raw({
  inflate: true,
  type: '*/*',
});

app.get('/pets/:id', (req, res) => {
  res.status(200).send({ id: req.params.id });
});

// Server-sent events: writes a couple of events and closes, so a test can assert the event-stream
// response pane without holding a connection open for the rest of the run.
app.get('/sse', (_req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  res.write('data: hello-from-sse-1\n\n');
  res.write('data: hello-from-sse-2\n\n');
  res.end();
});

// Gated SSE: the test releases each event through the control routes below, so it never sleeps and
// "not yet arrived" is decided by server state rather than by elapsed time. `req.on('close')` clears
// the slot so a failed test cannot leave a dangling subscription behind for the next one.
let gatedSse: Response | null = null;

app.get('/sse-gated', (req, res) => {
  // A second subscription would overwrite the slot and leave the previous response open forever.
  gatedSse?.end();
  gatedSse = res;
  // Both listeners are registered before the first byte is written: a client that disconnects early, or a
  // write that fails, must still free the slot, otherwise every later release would target a dead
  // response.
  const releaseSlot = () => {
    if (gatedSse === res) {
      gatedSse = null;
    }
  };
  req.on('close', releaseSlot);
  res.on('error', releaseSlot);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  res.write('data: gated-event-one\n\n');
});

// A released event is a constant frame looked up by name, so the value from the query string is only ever
// a key: nothing the request carries is written to the stream (the endpoint has no reflected input). The
// name travels as a query parameter because `express.json()` is mounted further down, so a JSON body would
// depend on middleware ordering.
const GATED_EVENT_FRAMES = new Map([
  ['gated-event-one', 'data: gated-event-one\n\n'],
  ['gated-event-two', 'data: gated-event-two\n\n'],
]);

app.post('/sse-gated/release', (req, res) => {
  const event = req.query.event;
  if (!gatedSse) {
    res.status(409).json({ ok: false, reason: 'no-open-stream' });
    return;
  }
  if (typeof event !== 'string' || event === '') {
    res.status(409).json({ ok: false, reason: 'missing-event' });
    return;
  }
  const frame = GATED_EVENT_FRAMES.get(event);
  if (!frame) {
    res.status(400).json({ ok: false, reason: 'invalid-event' });
    return;
  }
  gatedSse.write(frame);
  res.json({ ok: true });
});

app.post('/sse-gated/close', (_req, res) => {
  gatedSse?.end();
  gatedSse = null;
  res.json({ ok: true });
});

app.get('/large-json', (_req, res) => {
  const items = Array.from({ length: 100_000 }, (_, i) => ({
    id: i,
    name: `item-${i}`,
    value: 'x'.repeat(100),
  }));
  res.status(200).json({ items });
});

app.get('/builds/check/*', (_req, res) => {
  res.status(200).send({
    url: 'https://github.com/Kong/insomnia/releases/download/core@2023.5.6/Insomnia.Core-2023.5.6.zip',
    name: '2099.1.0',
  });
});

async function echoHandler(req: any, res: any) {
  res.status(200).send({
    method: req.method,
    headers: req.headers,
    data: req.body.toString(),
    cookies: req.cookies,
  });
}

app.all('/echo', rawParser, echoHandler);

app.get('/sleep', (_req, res) => {
  res.status(200).send({ sleep: true });
});

app.get('/cookies', (_req, res) => {
  res
    .status(200)
    .header('content-type', 'text/plain')
    .cookie('insomnia-test-cookie', 'value123')
    .send(`${_req.headers['cookie']}`);
});

app.use('/file', express.static('fixtures/files'));
app.use('/auth/basic', basicAuthRouter);
app.use('/protected', mtlsRouter);
app.use(grpcReflectionApi);

githubApi(app);
gitlabApi(app);
insomniaApi(app);
simpleCrud(app);
cloudSyncApi(app);

app.get('/delay/seconds/:duration', (req, res) => {
  const delaySec = Number.parseInt(req.params.duration || '2');
  setTimeout(() => {
    res.send(`Delayed by ${delaySec} seconds`);
  }, delaySec * 1000);
});

oauthRoutes(port).then(router => app.use('/oidc', router));

app.get('/', (_req, res) => {
  res.status(200).send();
});

app.all('/graphqlTest', createHandler({ schema }));

app.use(express.json()); // Used to parse JSON bodies

// SSE routes
let subscribers: { id: string; response: express.Response }[] = [];
app.get('/events', (request, response) => {
  const headers = {
    'Content-Type': 'text/event-stream',
    'Connection': 'keep-alive',
    'Cache-Control': 'no-cache',
  };
  response.writeHead(200, headers);
  const subscriberId = crypto.randomUUID();
  const data = `data: ${JSON.stringify({ id: subscriberId })}\n\n`;
  response.write(data);
  const subscriber = {
    id: subscriberId,
    response,
  };
  subscribers.push(subscriber);
  setInterval(() => {
    // const id = subscriberId;
    const data = JSON.stringify({ message: 'Time: ' + new Date().toISOString().slice(11, 19) });
    // response.write('id: ' + id + '\n');
    response.write('data: ' + data + '\n\n');
  }, 1000);
  request.on('close', () => {
    console.log(`${subscriberId} Connection closed`);
    subscribers = subscribers.filter(sub => sub.id !== subscriberId);
  });
});
app.post('/send-event', (request, response) => {
  // Requires middleware to parse JSON body
  console.log('Received event', request.body);
  subscribers.forEach(subscriber => subscriber.response.write(`data: ${JSON.stringify(request.body)}\n\n`));
  response.json({ success: true });
});
// auto update endpoints, use INSOMNIA_UPDATES_URL=http://localhost:4010 npm run dev for testing
app.get('/builds/check/mac', (request, response) => {
  return response.json({
    url: 'https://github.com/Kong/insomnia/releases/download/core@11.6.1/Insomnia.Core-11.6.1.dmg',
    name: '11.6.1',
  });
});
app.get('/updates/win', (request, response) => {
  return response.json({
    url: 'https://github.com/Kong/insomnia/releases/download/core@11.6.1/Insomnia.Core-11.6.1.zip',
    name: '11.6.1',
  });
});
// mock endpoint for azure oauth config, used in external vault integration test
app.get('/v1/oauth/azure/config', (_req, res) => {
  res.status(200).send({
    clientID: 'test_client_id',
    clientRedirectURI: 'https://login.microsoftonline.com',
  });
});

const GIT_FIXTURE_ROOT = nodePath.join(__dirname, '../fixtures/git-repo');
let currentGitTmpDir: string | null = null;

// Create a fresh per-test copy of the git fixture repo
app.post('/v1/test-utils/git/setup', (_req, res) => {
  if (currentGitTmpDir && existsSync(currentGitTmpDir)) {
    rmSync(currentGitTmpDir, { recursive: true, force: true });
  }
  currentGitTmpDir = mkdtempSync(nodePath.join(tmpdir(), 'insomnia-git-'));
  cpSync(GIT_FIXTURE_ROOT, currentGitTmpDir, { recursive: true });
  res.json({ success: true });
});

// Remove the per-test copy
app.delete('/v1/test-utils/git/setup', (_req, res) => {
  if (currentGitTmpDir && existsSync(currentGitTmpDir)) {
    rmSync(currentGitTmpDir, { recursive: true, force: true });
  }
  currentGitTmpDir = null;
  res.json({ success: true });
});

// `git-http-backend` hands back bare command names (`git-receive-pack`), which
// on Windows are not on PATH — they live in the directory `git --exec-path`
// reports. Resolve them to absolute paths so the suite also runs there.
const gitExecPath = (() => {
  try {
    return execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
})();

const resolveGitService = (cmd: string) => {
  if (!gitExecPath) {
    return cmd;
  }
  const candidate = nodePath.join(gitExecPath, process.platform === 'win32' ? `${cmd}.exe` : cmd);
  return existsSync(candidate) ? candidate : cmd;
};

// Git smart HTTP server backed by git-http-backend — accepts real pushes.
// Falls back to the fixture root if no per-test dir is set up.
app.use('/git', (req, res) => {
  const root = currentGitTmpDir ?? GIT_FIXTURE_ROOT;
  // req.url has the '/git' prefix stripped by Express, e.g. '/git-server.git/info/refs?...'
  const repoPath = nodePath.join(root, req.url.split('?')[0].split('/')[1]);

  req.pipe(
    backend(req.url, (err, service) => {
      if (err) {
        res.status(500).end(err.message);
        return;
      }
      res.setHeader('content-type', service.type);
      const ps = spawn(resolveGitService(service.cmd), service.args.concat(repoPath), {
        env: { ...process.env, GIT_HTTP_EXPORT_ALL: '1' },
      });
      ps.stderr.on('data', d => console.error('[git]', String(d)));
      ps.stdout.pipe(service.createStream()).pipe(ps.stdin);
    }),
  ).pipe(res);
});

startWebSocketServer(
  app.listen(port, '::', () => {
    console.log(`Listening at http://localhost:${port}`);
    console.log(`Listening at http://127.0.0.1:${port}`);
    console.log(`Listening at http://[::1]:${port}`);
    console.log(`Listening at ws://localhost:${port}`);
  }),
);

startWebSocketServer(
  createServer(
    {
      cert: readFileSync(nodePath.join(__dirname, '../fixtures/certificates/localhost.pem')),
      key: readFileSync(nodePath.join(__dirname, '../fixtures/certificates/localhost-key.pem')),
      ca: readFileSync(nodePath.join(__dirname, '../fixtures/certificates/rootCA.pem')),
      requestCert: true,
      rejectUnauthorized: false,
    },
    app,
  ).listen(httpsPort, '::', () => {
    console.log(`Listening at https://localhost:${httpsPort}`);
    console.log(`Listening at https://127.0.0.1:${httpsPort}`);
    console.log(`Listening at https://[::1]:${httpsPort}`);
    console.log(`Listening at wss://localhost:${httpsPort}`);
  }),
);

// HTTP/2 only: ALPN advertises h2 alone, so a client built without HTTP/2
// support fails the handshake instead of falling back to HTTP/1.1. A plain
// handler is used on purpose: the Express app relies on the HTTP/1 compat
// layer, which throws on request bodies under node:http2. No client certificate
// is requested here; the mTLS server on 4011 owns that.
createSecureServer(
  {
    cert: readFileSync(nodePath.join(__dirname, '../fixtures/certificates/localhost.pem')),
    key: readFileSync(nodePath.join(__dirname, '../fixtures/certificates/localhost-key.pem')),
    allowHTTP1: false,
  },
  (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: '1', httpVersion: req.httpVersion }));
  },
).listen(http2Port, '::', () => {
  console.log(`Listening at https://localhost:${http2Port} (HTTP/2 only)`);
});

startSocketIOServer();

startGRPCServer(grpcPort);
