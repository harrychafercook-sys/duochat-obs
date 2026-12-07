import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import grpc from '@grpc/grpc-js';
import loader from '@grpc/proto-loader';
import { createNameFilter } from '../src/filter.js';
import { startApp } from '../src/server.js';
import { readTwitch } from '../src/twitch.js';
import { readYouTube } from '../src/youtube.js';

test('display-name matching catches common obfuscation and keeps ordinary names', () => {
  const blocked = createNameFilter(['Spam Guy']);
  for (const name of ['Ｎ.Ｉ.Ｇ.Ｇ.Ｅ.Ｒ_42', 'n1gg3r', 'nіgger', 'spam-guy_3', 'WHITE*POWER', '']) {
    assert.equal(blocked(name), true, name);
  }
  for (const name of ['Maya Park', 'José', 'RaccoonFan', '觀看直播', 'Rebecca']) {
    assert.equal(blocked(name), false, name);
  }
});

test('OAuth, combined chat, filtering, moderation and disconnect work through the local server', {
  timeout: 15_000
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'duochat-test-'));
  const proto = loader.loadSync(fileURLToPath(new URL('../src/youtube-chat.proto', import.meta.url)));
  const { V3DataLiveChatMessageService: YouTube } = grpc.loadPackageDefinition(proto).youtube.api.v3;
  const grpcServer = new grpc.Server();
  const youtubeCalls = [];
  const grpcErrors = [];
  grpcServer.addService(YouTube.service, {
    streamList(call) {
      youtubeCalls.push({ params: call.request, token: call.metadata.get('authorization') });
      call.on('error', error => grpcErrors.push(error));
      if (call.request.pageToken) return;
      const textRow = (id, name, text) => ({
        id, snippet: { type: 1, publishedAt: new Date().toISOString(), textMessageDetails: { messageText: text } },
        authorDetails: { displayName: name }
      });
      call.write({
        nextPageToken: 'continuation',
        items: [textRow('yt-1', 'Maya Park', '<b>Hi!</b>'), textRow('yt-2', 'w h i t e p o w e r 9', 'Hidden')]
      });
      call.end();
    }
  });
  const grpcPort = await new Promise((resolve, reject) => {
    grpcServer.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(),
      (error, port) => error ? reject(error) : resolve(port));
  });
  t.after(() => grpcServer.forceShutdown());
  const sockets = [];
  const nativeSocket = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = nativeSocket; });
  globalThis.WebSocket = class Socket extends EventTarget {
    constructor(url) {
      super();
      this.url = String(url);
      sockets.push(this);
      setImmediate(() => this.push('session_welcome', { session: { id: 'test-session', keepalive_timeout_seconds: 10 } }));
    }
    push(type, payload) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ metadata: { message_type: type }, payload }) }));
    }
    chat(type, event) {
      this.push('notification', { subscription: { type: 'channel.chat.' + type }, event });
    }
    close() {
      this.closed = true;
      this.dispatchEvent(new Event('close'));
    }
  };
  const fetchLocal = globalThis.fetch;
  const exchanges = [];
  const subscriptions = [];
  t.mock.method(globalThis, 'fetch', async (url, config) => {
    if (url.startsWith('http://127.0.0.1:')) return fetchLocal(url, config);
    if (url.endsWith('/token')) {
      exchanges.push(config.body);
      const platform = url.includes('twitch') ? 'twitch' : 'youtube';
      return Response.json({ access_token: platform + '-access', refresh_token: 'keep-private', expires_in: 3600 });
    }
    if (url.endsWith('/validate')) {
      return Response.json({ client_id: 'twitch-app', login: 'streamer', user_id: '1', scopes: ['user:read:chat'] });
    }
    if (url.endsWith('/subscriptions')) {
      subscriptions.push(JSON.parse(config.body));
      return Response.json({});
    }
    if (url.includes('/liveBroadcasts?mine=true')) {
      return Response.json({ items: [{
        status: { lifeCycleStatus: 'live' }, snippet: { liveChatId: 'live-chat', title: 'Current live broadcast' }
      }] });
    }
    throw new Error('Unexpected provider request.');
  });
  let server;
  const streamController = new AbortController();
  try {
    const app = await startApp({
      port: 0, directory, readers: {
        twitch: readTwitch,
        youtube: context => readYouTube(context,
          () => new YouTube(`127.0.0.1:${grpcPort}`, grpc.credentials.createInsecure()))
      }
    });
    server = app.server;
    const local = (path, config) => fetchLocal(app.origin + path, config);
    const settings = () => local('/api/status').then(res => res.json());
    const { csrf } = await settings();
    const post = async (path, data = {}, key = csrf) => {
      const response = await local('/api/' + path, {
        method: 'POST', body: JSON.stringify(data),
        headers: { 'Content-Type': 'application/json', Origin: app.origin, 'X-DuoChat-CSRF': key }
      });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await post('filter', {}, 'invalid')).status, 403);
    assert.equal((await post('twitch/setup', { clientId: 'twitch-app' })).status, 200);
    assert.equal((await post('youtube/setup', { clientId: 'youtube-app', clientSecret: 'private' })).status, 200);

    for (const platform of ['twitch', 'youtube']) {
      const { body } = await post(platform + '/connect');
      const url = new URL(body.url);
      const state = url.searchParams.get('state');
      const bad = await local(`/oauth/${platform}?code=fake&state=wrong`);
      assert.match(await bad.text(), /expired/);
      assert.equal(exchanges.length, platform === 'twitch' ? 0 : 1);
      const good = await local(`/oauth/${platform}?code=fake&state=${state}`, { redirect: 'manual' });
      assert.equal(good.status, 303);
      assert.equal(exchanges.at(-1).get('redirect_uri'), url.searchParams.get('redirect_uri'));
      const verifier = exchanges.at(-1).get('code_verifier');
      assert.equal(createHash('sha256').update(verifier).digest('base64url'), url.searchParams.get('code_challenge'));
    }
    assert.equal(JSON.stringify(await settings()).includes('keep-private'), false);
    assert.equal(JSON.stringify(await settings()).includes('private'), false);
    assert.equal((await local('/overlay')).status, 200);
    assert.equal((await local('/overlay?demo=1')).status, 200);
    for (const [file, type] of [['twitch-glitch.svg', 'image/svg+xml'], ['youtube-icon.png', 'image/png']]) {
      const icon = await local('/brands/' + file);
      assert.equal(icon.status, 200);
      assert.equal(icon.headers.get('content-type').split(';')[0], type);
    }

    const stream = await local('/events', { signal: streamController.signal });
    let rows = [];
    let appearance;
    const events = (async () => {
      let buffered = '';
      for await (const text of stream.body.pipeThrough(new TextDecoderStream())) {
        buffered += text;
        const frames = buffered.split('\n\n');
        buffered = frames.pop();
        for (const frame of frames) {
          if (frame.startsWith('data: ')) rows = JSON.parse(frame.slice(6));
          if (frame.startsWith('event: appearance\ndata: ')) appearance = JSON.parse(frame.split('\ndata: ')[1]);
        }
      }
    })().catch(error => { if (!streamController.signal.aborted) throw error; });

    await until(() => subscriptions.length === 4 && rows.length === 1 && youtubeCalls.length === 2)
      .catch(async error => {
        t.diagnostic(JSON.stringify({ subscriptions: subscriptions.length, rows, youtubeCalls: youtubeCalls.length, status: (await settings()).status }));
        throw error;
      });
    assert.deepEqual(youtubeCalls[1], {
      params: { liveChatId: 'live-chat', pageToken: 'continuation', part: ['id', 'snippet', 'authorDetails'] },
      token: ['Bearer youtube-access']
    });
    assert.equal(grpcErrors.length, 0);
    assert.equal(rows[0].name, 'Maya Park');
    assert.equal(rows[0].text, '<b>Hi!</b>');
    assert.deepEqual(appearance, { fontSize: 16, transparency: 12 });
    assert.equal((await post('appearance', { fontSize: 49 })).status, 400);
    assert.equal((await post('appearance', { fontSize: 24 })).status, 200);
    await until(() => appearance?.fontSize === 24);
    assert.equal((await post('appearance', { transparency: -1 })).status, 400);
    assert.equal((await post('appearance', { transparency: 100 })).status, 200);
    await until(() => appearance?.transparency === 100);
    assert.equal(appearance.fontSize, 24);
    const msg = { chatter_user_id: '7', chatter_user_login: 'pixelriver', message_id: 'tw-1', message: { text: 'Hello!' } };
    sockets[0].chat('message', msg);
    sockets[0].chat('message', msg);
    await until(() => rows.length === 2);
    sockets[0].push('session_reconnect', { session: { reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?handoff=yes' } });
    await until(() => sockets.length === 2 && sockets[0].closed);
    sockets[1].chat('message_delete', { message_id: msg.message_id });
    await until(() => rows.length === 1);
    assert.equal(subscriptions.length, 4);
    assert.equal((await post('filter', { hideYouTubeNames: true })).status, 200);
    await until(() => rows[0]?.name === 'YouTube viewer');
    assert.equal((await post('filter', { terms: ['maya park'] })).status, 200);
    await until(() => rows.length === 0);
    assert.equal((await post('youtube/disconnect')).status, 200);
    const persisted = JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8'));
    assert.deepEqual(persisted.appearance, { fontSize: 24, transparency: 100 });
    assert.equal(persisted.youtube.token, undefined);
    assert.equal(persisted.twitch.token.access, 'twitch-access');
    streamController.abort();
    await events;
  } finally {
    streamController.abort();
    if (server) await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await rm(directory, { recursive: true, force: true });
  }
});

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await delay(25);
  }
  assert.fail('Timed out waiting for the expected local chat state.');
}
