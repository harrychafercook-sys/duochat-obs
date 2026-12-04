import { ApiError, requestJson } from './auth.js';

const eventSocket = 'wss://eventsub.wss.twitch.tv/ws';

export async function readTwitch(context) {
  const validate = () => context.authorized(async token => {
    const data = await requestJson('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: `OAuth ${token}` }, signal: context.signal
    });
    if (data.client_id !== context.credentials.clientId || !data.scopes?.includes('user:read:chat')) {
      throw new ApiError('Reconnect Twitch and grant chat reading permission.', 401);
    }
    return data;
  });
  const identity = await validate();
  const validationTimer = setInterval(() => {
    validate().catch(error => {
      if (error.status === 401 || error.reason === 'invalid_grant') context.fail(error);
    });
  }, 60 * 60 * 1000);

  try {
    await listen(context, identity);
  } finally {
    clearInterval(validationTimer);
  }
}

function listen(context, identity) {
  return new Promise((resolve, reject) => {
    const peers = new Set();
    let active;
    let next;
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      context.signal.removeEventListener('abort', abort);
      for (const peer of peers) {
        clearTimeout(peer.timer);
        peer.socket.close();
      }
      peers.clear();
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(context.signal.reason);

    function open(url, handoff = false) {
      const peer = { socket: new WebSocket(url), timeout: 12_000 };
      peers.add(peer);
      function armTimeout() {
        clearTimeout(peer.timer);
        peer.timer = setTimeout(() => finish(new Error('Twitch chat timed out.')), peer.timeout);
      }
      armTimeout();
      peer.socket.addEventListener('close', () => {
        clearTimeout(peer.timer);
        peers.delete(peer);
        if (peer === next || (peer === active && !next)) {
          finish(new Error('Twitch chat disconnected.'));
        }
      });
      peer.socket.addEventListener('message', async ({ data }) => {
        if (settled || (peer !== active && peer !== next)) return;
        armTimeout();
        try {
          const { metadata, payload } = JSON.parse(data);
          switch (metadata.message_type) {
            case 'session_welcome': {
              peer.timeout = (payload.session.keepalive_timeout_seconds || 10) * 1000 + 2000;
              armTimeout();
              if (handoff) {
                const previous = active;
                active = peer;
                next = undefined;
                clearTimeout(previous.timer);
                previous.socket.close();
              } else {
                await subscribe(context, identity.user_id, payload.session.id);
              }
              context.status('live', `Listening to @${identity.login}.`);
              break;
            }
            case 'session_reconnect': {
              if (next || peer !== active) break;
              const redirect = new URL(payload.session.reconnect_url);
              if (redirect.protocol !== 'wss:' || redirect.hostname !== 'eventsub.wss.twitch.tv') {
                throw new Error('Twitch sent an unexpected chat reconnect address.');
              }
              clearTimeout(peer.timer);
              next = open(redirect, true);
              break;
            }
            case 'notification':
              handleEvent(context, payload.subscription.type, payload.event);
              break;
            case 'revocation':
              throw new ApiError('Twitch revoked the chat subscription. Reconnect your account.', 401);
          }
        } catch (error) {
          finish(error);
        }
      });
      return peer;
    }

    context.signal.throwIfAborted();
    context.signal.addEventListener('abort', abort, { once: true });
    active = open(eventSocket);
  });
}

async function subscribe(context, userId, sessionId) {
  const types = ['message', 'message_delete', 'clear_user_messages', 'clear'];
  await Promise.all(types.map(type => context.authorized(token =>
    requestJson('https://api.twitch.tv/helix/eventsub/subscriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`, 'Client-Id': context.credentials.clientId,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        type: `channel.chat.${type}`, version: '1',
        condition: { broadcaster_user_id: userId, user_id: userId },
        transport: { method: 'websocket', session_id: sessionId }
      }),
      signal: context.signal
    }))));
}

function handleEvent(context, type, event) {
  switch (type) {
    case 'channel.chat.message':
      context.message({
        id: event.message_id, authorId: event.chatter_user_id,
        name: event.chatter_user_login, text: event.message?.text
      });
      break;
    case 'channel.chat.message_delete':
      context.remove(row => row.id === event.message_id);
      break;
    case 'channel.chat.clear_user_messages':
      context.remove(row => row.authorId === event.target_user_id);
      break;
    case 'channel.chat.clear':
      context.remove(() => true);
      break;
  }
}
