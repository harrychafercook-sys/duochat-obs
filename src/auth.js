import { createHash, randomBytes } from 'node:crypto';

export const platforms = {
  twitch: {
    authorize: 'https://id.twitch.tv/oauth2/authorize',
    token: 'https://id.twitch.tv/oauth2/token',
    scope: 'user:read:chat'
  },
  youtube: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/youtube.readonly'
  }
};

export class ApiError extends Error {
  constructor(message, status, reason) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

export async function requestJson(url, options = {}) {
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(12_000)])
    : AbortSignal.timeout(12_000);
  const response = await fetch(url, { ...options, signal, redirect: 'error' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = data.error?.errors?.[0]?.reason ??
      (typeof data.error === 'string' ? data.error : '');
    throw new ApiError(`Request failed (HTTP ${response.status}${reason ? `, ${reason}` : ''}).`,
      response.status, reason);
  }
  return data;
}

export function authorization(platform, credentials, redirectUri) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(platforms[platform].authorize);
  url.search = new URLSearchParams({
    client_id: credentials.clientId, redirect_uri: redirectUri, state,
    response_type: 'code', scope: platforms[platform].scope,
    code_challenge: challenge, code_challenge_method: 'S256',
    ...(platform === 'youtube' ? { access_type: 'offline', prompt: 'consent select_account' } : {})
  });
  return { url, state, verifier, redirectUri };
}

export async function exchangeToken(platform, credentials, fields, signal) {
  const data = await requestJson(platforms[platform].token, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: credentials.clientId,
      ...(platform === 'youtube' ? { client_secret: credentials.clientSecret } : {}),
      ...fields
    }),
    signal
  });
  if (!data.access_token || !Number.isFinite(data.expires_in)) {
    throw new Error('The provider did not return a usable access token.');
  }
  return {
    access: data.access_token,
    refresh: data.refresh_token || fields.refresh_token || '',
    expiresAt: Date.now() + data.expires_in * 1000
  };
}
