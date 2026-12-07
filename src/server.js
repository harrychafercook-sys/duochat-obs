import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { ApiError, authorization, exchangeToken, platforms } from './auth.js';
import { createNameFilter } from './filter.js';
import { readTwitch } from './twitch.js';
import { readYouTube } from './youtube.js';

const assets = {
  '/': ['setup.html', 'text/html'],
  '/overlay': ['overlay.html', 'text/html'],
  '/setup.css': ['setup.css', 'text/css'],
  '/overlay.css': ['overlay.css', 'text/css'],
  '/setup.js': ['setup.js', 'text/javascript'],
  '/overlay.js': ['overlay.js', 'text/javascript'],
  '/brands/twitch-glitch.svg': ['brands/twitch-glitch.svg', 'image/svg+xml'],
  '/brands/youtube-icon.png': ['brands/youtube-icon.png', 'image/png']
};
const retention = 45_000;
const limits = { messages: 24, recentIds: 500, viewers: 32 };

export async function startApp({
  port = 45817,
  readers = { twitch: readTwitch, youtube: readYouTube },
  directory = join(process.env.LOCALAPPDATA || process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'DuoChat OBS')
} = {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'settings.json');
  let saved;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Could not read local settings at ${file}.`);
    saved = {};
  }
  const config = {
    twitch: saved.twitch ?? {}, youtube: saved.youtube ?? {},
    appearance: {
      fontSize: validFontSize(saved.appearance?.fontSize) ? saved.appearance.fontSize : 16,
      transparency: validTransparency(saved.appearance?.transparency) ? saved.appearance.transparency : 12
    },
    filter: saved.filter ?? { terms: [], hideYouTubeNames: false }
  };
  let blocksName = createNameFilter(config.filter.terms);
  const status = {};
  const controllers = {};
  const pending = {};
  const listeners = new Set();
  const seen = new Map();
  const csrf = randomBytes(24).toString('base64url');
  let messages = [];

  function save(key, value) {
    const temporary = file + '.tmp';
    writeFileSync(temporary, JSON.stringify({ ...config, [key]: value }, null, 2), { mode: 0o600 });
    renameSync(temporary, file);
    config[key] = value;
  }

  function publish() {
    messages = messages.filter(row => Date.now() - row.at < retention);
    const rows = messages.map(({ platform, name, text, at, key }) => ({
      platform, name: platform === 'youtube' && config.filter.hideYouTubeNames ? 'YouTube viewer' : name,
      text, at, key
    }));
    broadcast(`data: ${JSON.stringify(rows)}\n\n`);
  }

  function appearanceEvent() {
    return `event: appearance\ndata: ${JSON.stringify(config.appearance)}\n\n`;
  }

  function broadcast(event) {
    for (const listener of listeners) {
      if (listener.writableLength > 128_000) listener.destroy();
      else listener.write(event);
    }
  }

  function restart(platform, clear = false) {
    controllers[platform]?.abort();
    if (clear) {
      messages = messages.filter(row => row.platform !== platform);
      for (const key of seen.keys()) if (key.startsWith(platform + ':')) seen.delete(key);
      publish();
    }
    const settings = config[platform];
    if (!settings.token) {
      status[platform] = { state: 'idle', detail: settings.clientId ? 'Ready to connect.' : 'App registration required.' };
      return;
    }

    const controller = new AbortController();
    controllers[platform] = controller;
    const { signal } = controller;
    let refresh;
    const updateStatus = (state, detail) => {
      if (!signal.aborted) status[platform] = { state, detail };
    };
    function refreshToken(access) {
      signal.throwIfAborted();
      const previous = config[platform].token;
      if (previous.access !== access) return previous;
      if (!previous.refresh) throw new ApiError('Sign in again to restore access.', 401);
      refresh ??= exchangeToken(platform, settings, { grant_type: 'refresh_token', refresh_token: previous.refresh }, signal)
        .then(token => {
          signal.throwIfAborted();
          save(platform, { ...config[platform], token });
          return token;
        }).finally(() => { refresh = undefined; });
      return refresh;
    }
    const context = {
      credentials: settings, settings, signal, status: updateStatus,
      async authorized(call) {
        signal.throwIfAborted();
        let token = config[platform].token;
        if (platform === 'youtube' && token.expiresAt < Date.now() + 35_000) {
          token = await refreshToken(token.access);
        }
        try {
          return await call(token.access);
        } catch (error) {
          if (error.status !== 401) throw error;
          return call((await refreshToken(token.access)).access);
        }
      },
      fail(error) {
        updateStatus('error', `${error.message} Select Connect to sign in again.`);
        controller.abort();
      },
      message(row) {
        if (signal.aborted || typeof row.id !== 'string' || typeof row.text !== 'string' || !row.text.trim()) return;
        const key = `${platform}:${row.id}`;
        if (seen.has(key)) return;
        seen.set(key, true);
        if (seen.size > limits.recentIds) seen.delete(seen.keys().next().value);
        if (blocksName(row.name)) return;
        messages.push({
          platform, key, id: row.id, authorId: row.authorId, at: Date.now(),
          name: row.name.trim(), text: row.text.trim().slice(0, 500)
        });
        messages = messages.slice(-limits.messages);
        publish();
      },
      remove(predicate) {
        if (signal.aborted) return;
        messages = messages.filter(row => row.platform !== platform || !predicate(row));
        publish();
      }
    };

    updateStatus('connecting', 'Connecting…');
    void (async () => {
      let retry = 2000;
      while (!signal.aborted) {
        try {
          await readers[platform](context);
          retry = 2000;
        } catch (error) {
          if (signal.aborted) break;
          if (error.status === 401 || ['invalid_grant', 'invalid_client'].includes(error.reason)) {
            context.fail(error);
            break;
          }
          if (status[platform].state === 'live') retry = 2000;
          if ([403, 429].includes(error.status)) retry = Math.max(retry, 60_000);
          updateStatus('retrying', `${error.message} Retrying in ${Math.round(retry / 1000)} seconds.`);
          await delay(retry, undefined, { signal }).catch(() => {});
          retry = Math.min(retry * 2, 120_000);
        }
      }
    })();
  }

  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
    void route(req, res).catch(error => {
      if (res.headersSent) return res.destroy();
      if (!error.status) console.error('DuoChat could not process a local request:', error.code || error.name);
      send(res, { error: error.status ? error.message : 'Could not complete the local request. Check the launcher window.' }, error.status || 500);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  const origin = `http://127.0.0.1:${actualPort}`;
  const localhost = `localhost:${actualPort}`;
  const redirectUri = platform => `${platform === 'twitch' ? `http://${localhost}` : origin}/oauth/${platform}`;
  for (const platform of Object.keys(platforms)) restart(platform);
  const ping = setInterval(() => {
    for (const listener of listeners) {
      if (listener.writableLength > 128_000) listener.destroy();
      else listener.write(': keepalive\n\n');
    }
  }, 15_000);
  server.on('close', () => {
    clearInterval(ping);
    for (const controller of Object.values(controllers)) controller.abort();
  });

  async function route(req, res) {
    const path = new URL(req.url, origin).pathname;
    if (req.headers.host !== `127.0.0.1:${actualPort}` &&
        !(req.headers.host === localhost && path === '/oauth/twitch')) {
      return send(res, { error: 'Use the local DuoChat address.' }, 403);
    }
    const url = new URL(req.url, origin);
    if (req.method === 'GET' && Object.hasOwn(assets, path)) {
      const [asset, type] = assets[path];
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
      return res.end(readFileSync(new URL(`../public/${asset}`, import.meta.url)));
    }
    if (req.method === 'GET' && path === '/events') {
      if (listeners.size >= limits.viewers) return send(res, { error: 'Too many open overlays.' }, 503);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      listeners.add(res);
      res.on('close', () => listeners.delete(res));
      res.flushHeaders();
      res.write(appearanceEvent());
      return publish();
    }
    if (req.method === 'GET' && path === '/api/status') {
      return send(res, {
        csrf, status, filter: config.filter, appearance: config.appearance,
        twitch: { clientId: config.twitch.clientId || '', connected: Boolean(config.twitch.token) },
        youtube: {
          configured: Boolean(config.youtube.clientId), connected: Boolean(config.youtube.token),
          video: config.youtube.video || ''
        },
        overlayUrl: origin + '/overlay', twitchRedirect: redirectUri('twitch')
      });
    }
    const platform = path.split('/')[2];
    if (req.method === 'GET' && Object.hasOwn(platforms, platform) && path === `/oauth/${platform}`) {
      const attempt = pending[platform];
      if (!attempt || attempt.state !== url.searchParams.get('state') || Date.now() > attempt.expires) {
        return callbackPage(res, 'This sign-in has expired. Return to DuoChat and try again.');
      }
      const code = url.searchParams.get('code');
      if (!code || url.searchParams.has('error')) {
        delete pending[platform];
        status[platform] = { state: 'error', detail: 'Authorization canceled. Select Connect to try again.' };
        return callbackPage(res, 'Authorization canceled.');
      }
      if (attempt.exchanging) return callbackPage(res, 'Your sign-in is already being processed.');
      attempt.exchanging = true;
      try {
        const token = await exchangeToken(platform, config[platform], {
          grant_type: 'authorization_code', code, code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri
        });
        if (pending[platform] !== attempt) return callbackPage(res, 'This sign-in was replaced. Return to DuoChat.');
        save(platform, { ...config[platform], token });
        restart(platform, true);
        res.writeHead(303, { Location: origin + '/' });
        return res.end();
      } catch {
        if (pending[platform] === attempt) {
          status[platform] = { state: 'error', detail: 'Sign-in failed. Check your app credentials and try again.' };
        }
        return callbackPage(res, 'Sign-in failed. Check your app credentials and try again.');
      } finally {
        if (pending[platform] === attempt) delete pending[platform];
      }
    }
    if (req.method !== 'POST' || !path.startsWith('/api/')) return send(res, { error: 'Page not found.' }, 404);
    if (req.headers.origin !== origin || req.headers['x-duochat-csrf'] !== csrf) {
      return send(res, { error: 'Refresh DuoChat and try again.' }, 403);
    }
    const body = await parseBody(req);
    if (path === '/api/appearance') {
      const next = { ...config.appearance };
      if (Object.hasOwn(body, 'fontSize')) {
        if (!validFontSize(body.fontSize)) throw new ApiError('Enter a whole font size from 10 to 48 pixels.', 400);
        next.fontSize = body.fontSize;
      }
      if (Object.hasOwn(body, 'transparency')) {
        if (!validTransparency(body.transparency)) throw new ApiError('Enter a whole transparency percentage from 0 to 100.', 400);
        next.transparency = body.transparency;
      }
      save('appearance', next);
      broadcast(appearanceEvent());
      return send(res, { ok: true });
    }
    if (path === '/api/filter') {
      const terms = Array.isArray(body.terms)
        ? body.terms.filter(term => typeof term === 'string').map(term => term.trim()).filter(Boolean) : [];
      if (terms.length > 100 || terms.some(term => term.length > 80)) {
        throw new ApiError('Use up to 100 blocked terms, with up to 80 characters per term.', 400);
      }
      save('filter', { terms, hideYouTubeNames: body.hideYouTubeNames === true });
      blocksName = createNameFilter(terms);
      messages = messages.filter(row => !blocksName(row.name));
      publish();
      return send(res, { ok: true });
    }
    if (!Object.hasOwn(platforms, platform)) return send(res, { error: 'Unknown platform.' }, 404);
    if (path === `/api/${platform}/setup`) {
      const previous = config[platform];
      const clientId = field(body.clientId, 256) || previous.clientId;
      const clientSecret = platform === 'youtube' ? (field(body.clientSecret, 256) || previous.clientSecret) : '';
      if (!clientId || (platform === 'youtube' && !clientSecret)) {
        throw new ApiError('Enter the Twitch client ID or import the YouTube Desktop OAuth JSON.', 400);
      }
      const video = platform === 'youtube' ? videoId(field(body.video, 500)) : '';
      const credentialsChanged = previous.clientId !== clientId || (previous.clientSecret || '') !== clientSecret;
      const updated = { clientId, ...(platform === 'youtube' ? { clientSecret, video } : {}) };
      if (previous.token && !credentialsChanged) updated.token = previous.token;
      if (credentialsChanged || (previous.video || '') !== video) {
        save(platform, updated);
        delete pending[platform];
        restart(platform, true);
      }
      return send(res, { ok: true });
    }
    if (path === `/api/${platform}/connect`) {
      const settings = config[platform];
      if (!settings.clientId) throw new ApiError('Save your app registration first.', 400);
      const attempt = authorization(platform, settings, redirectUri(platform));
      pending[platform] = { ...attempt, expires: Date.now() + 10 * 60_000 };
      status[platform] = { state: 'connecting', detail: 'Finish sign-in in your browser.' };
      return send(res, { url: attempt.url.toString() });
    }
    if (path === `/api/${platform}/disconnect`) {
      const { token: discarded, ...settings } = config[platform];
      save(platform, settings);
      delete pending[platform];
      restart(platform, true);
      return send(res, { ok: true });
    }
    return send(res, { error: 'Page not found.' }, 404);
  }
  return { server, origin };
}

function validFontSize(value) {
  return Number.isInteger(value) && value >= 10 && value <= 48;
}

function validTransparency(value) {
  return Number.isInteger(value) && value >= 0 && value <= 100;
}

function send(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function callbackPage(res, message) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>DuoChat OBS</title><p>${message}</p><a href="http://${res.req.socket.localAddress}:${res.req.socket.localPort}/">Open DuoChat</a>`);
}

async function parseBody(req) {
  if (req.headers['content-type'] !== 'application/json') throw new ApiError('Expected JSON.', 415);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 32_768) throw new ApiError('Settings are too large.', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new ApiError('Invalid settings.', 400);
  }
}

function field(value, max) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.trim().length > max) throw new ApiError('Invalid setting.', 400);
  return value.trim();
}

function videoId(value) {
  if (!value || /^[\w-]{11}$/.test(value)) return value;
  try {
    const url = new URL(value);
    let id;
    if (url.hostname === 'youtu.be') id = url.pathname.split('/')[1];
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) {
      id = url.searchParams.get('v') || url.pathname.match(/^\/live\/([\w-]+)\/?$/)?.[1];
    }
    if (id && /^[\w-]{11}$/.test(id)) return id;
  } catch {
    // Report a single validation error for unsupported URLs and malformed IDs.
  }
  throw new ApiError('Enter a YouTube live video URL or its 11-character video ID.', 400);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { origin } = await startApp();
    console.log(`DuoChat OBS is running at ${origin}\nKeep this window open while using the overlay. Press Ctrl+C to stop.`);
    if (process.argv.includes('--open') && process.platform === 'win32') {
      const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', origin], { windowsHide: true, stdio: 'ignore' });
      browser.on('error', () => console.log(`Open ${origin} in your browser.`));
      browser.unref();
    }
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? 'DuoChat is already running or port 45817 is in use. Open http://127.0.0.1:45817.' : error.message);
    process.exitCode = 1;
  }
}
