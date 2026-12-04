import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import grpc from '@grpc/grpc-js';
import loader from '@grpc/proto-loader';
import { ApiError, requestJson } from './auth.js';

const schema = loader.loadSync(fileURLToPath(new URL('./youtube-chat.proto', import.meta.url)));
const { V3DataLiveChatMessageService } = grpc.loadPackageDefinition(schema).youtube.api.v3;
const api = 'https://www.googleapis.com/youtube/v3/';

async function findBroadcast(context, token) {
  const video = context.settings.video;
  const params = video
    ? { id: video, part: 'snippet,liveStreamingDetails' }
    : { mine: 'true', part: 'snippet,status', broadcastType: 'all', maxResults: '50' };
  const options = { headers: { Authorization: `Bearer ${token}` }, signal: context.signal };
  let nextPageToken;
  // Most channels have their current broadcast on the first page. Bound idle discovery costs.
  for (let page = 0; page < 3; page++) {
    const query = new URLSearchParams(params);
    if (nextPageToken) query.set('pageToken', nextPageToken);
    const { items = [], nextPageToken: next } = await requestJson(
      `${api}${video ? 'videos' : 'liveBroadcasts'}?${query}`, options
    );
    if (video) {
      const item = items[0];
      const id = item?.liveStreamingDetails?.activeLiveChatId;
      return id ? { id, title: item.snippet?.title } : null;
    }
    const live = items.find(item => item.status?.lifeCycleStatus === 'live' && item.snippet?.liveChatId);
    if (live) return { id: live.snippet.liveChatId, title: live.snippet.title };
    if (!next) break;
    nextPageToken = next;
  }
  return null;
}

export async function readYouTube(context, connect = () =>
  new V3DataLiveChatMessageService('youtube.googleapis.com:443', grpc.credentials.createSsl())
) {
  const { signal } = context;
  let broadcast;
  while (!broadcast) {
    broadcast = await context.authorized(token => findBroadcast(context, token));
    if (broadcast) break;
    context.status('waiting', context.settings.video
      ? 'Waiting for live chat on the selected video.'
      : 'Waiting for a broadcast with live chat.');
    await delay(30_000, undefined, { signal });
  }

  const client = connect();
  const started = Date.now();
  let cursor;
  let ended = false;
  let retry = 2000;
  try {
    while (!ended) {
      try {
        const received = await context.authorized(token => {
          const headers = new grpc.Metadata();
          headers.set('authorization', `Bearer ${token}`);
          const call = client.streamList({
            liveChatId: broadcast.id, part: ['id', 'snippet', 'authorDetails'],
            ...(cursor ? { pageToken: cursor } : {})
          }, headers, { deadline: Date.now() + 30_000 });
          return receive(call, signal, response => {
            retry = 2000;
            context.status('live', broadcast.title ? `Listening to ${broadcast.title}.` : 'Listening to YouTube chat.');
            cursor = response.nextPageToken || cursor;
            ended ||= Boolean(response.offlineAt);
            for (const { id, snippet, authorDetails } of response.items ?? []) {
              if (snippet?.type === 4) ended = true; // Chat ended.
              if (![1, 15, 17].includes(snippet?.type)) continue;
              if (Date.parse(snippet.publishedAt) < started - 15_000) continue;
              context.message({
                id, name: authorDetails?.displayName,
                text: snippet.textMessageDetails?.messageText ?? snippet.displayMessage
              });
            }
          });
        });
        if (!ended) await delay(received ? 300 : 3000, undefined, { signal });
      } catch (error) {
        if (error.reason === 'chatEnded') break;
        if (signal.aborted || error.reason !== 'temporaryStreamError') throw error;
        context.status('retrying', `${error.message} Retrying in ${Math.round(retry / 1000)} seconds.`);
        await delay(retry, undefined, { signal });
        retry = Math.min(retry * 2, 120_000);
      }
    }
  } finally {
    client.close();
  }
  context.remove(() => true);
  context.status('waiting', 'Broadcast ended. Waiting for live chat.');
  await delay(30_000, undefined, { signal });
}

function receive(call, signal, onResponse) {
  return new Promise((resolve, reject) => {
    let received = false;
    const cancel = () => call.cancel();
    const cleanup = () => signal.removeEventListener('abort', cancel);
    call.on('data', response => {
      received = true;
      onResponse(response);
    });
    call.on('end', () => {
      cleanup();
      resolve(received);
    });
    call.on('error', error => {
      cleanup();
      if (signal.aborted) reject(signal.reason);
      else if (error.code === grpc.status.DEADLINE_EXCEEDED) resolve(received);
      else if (error.code === grpc.status.UNAUTHENTICATED) reject(new ApiError('YouTube login expired.', 401));
      else if (error.code === grpc.status.RESOURCE_EXHAUSTED) {
        reject(new ApiError('YouTube chat quota or rate limit reached.', 429));
      } else if ([grpc.status.NOT_FOUND, grpc.status.FAILED_PRECONDITION].includes(error.code)) {
        reject(new ApiError('The YouTube live chat is unavailable.', 404, 'chatEnded'));
      } else if ([grpc.status.UNAVAILABLE, grpc.status.INTERNAL, grpc.status.ABORTED].includes(error.code)) {
        reject(new ApiError('YouTube chat disconnected.', 503, 'temporaryStreamError'));
      } else if (error.code === grpc.status.PERMISSION_DENIED) {
        reject(new ApiError('YouTube denied chat access. Check the selected channel and the YouTube Data API setting.', 403));
      } else {
        reject(new Error(`YouTube chat could not connect (${grpc.status[error.code] || 'unknown error'}).`));
      }
    });
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}
