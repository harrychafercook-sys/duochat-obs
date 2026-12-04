import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const appUrl = 'http://127.0.0.1:45817';
const source = { inputName: 'DuoChat OBS', url: appUrl + '/overlay' };

async function readObsConfig() {
  const base = process.platform === 'win32'
    ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  const path = process.env.DUOCHAT_OBS_CONFIG ||
    join(base, 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json');
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Could not read the OBS WebSocket settings.');
  }
}

function receive(socket, opcode, send) {
  return new Promise((resolve, reject) => {
    const onMessage = ({ data }) => {
      try {
        const message = JSON.parse(data);
        if (message.op === opcode) finish(undefined, message.d);
      } catch {
        finish(new Error('OBS WebSocket returned an invalid reply.'));
      }
    };
    const onClose = ({ code }) => finish(new Error(
      code === 4009 ? 'OBS WebSocket authentication failed. Check the local OBS WebSocket settings.' :
        'Could not connect to OBS WebSocket. Open OBS and enable the server in Tools → WebSocket Server Settings.'
    ));
    const onError = () => onClose({});
    const timeout = setTimeout(() => finish(new Error('Timed out waiting for OBS WebSocket.')), 5000);
    function finish(error, data) {
      clearTimeout(timeout);
      socket.removeEventListener('message', onMessage);
      socket.removeEventListener('close', onClose);
      socket.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve(data);
    }
    socket.addEventListener('message', onMessage);
    socket.addEventListener('close', onClose);
    socket.addEventListener('error', onError);
    if (send) {
      try {
        socket.send(JSON.stringify(send));
      } catch {
        onError();
      }
    }
  });
}

async function ensureCompanion() {
  const running = async () => {
    try {
      const response = await fetch(appUrl + '/api/status', { signal: AbortSignal.timeout(750) });
      return response.ok && (await response.json()).overlayUrl === source.url;
    } catch {
      return false;
    }
  };
  if (await running()) return;
  const entry = fileURLToPath(new URL('../src/server.js', import.meta.url));
  const child = spawn(process.execPath, [entry], { detached: true, stdio: 'ignore', windowsHide: true });
  let startFailed = false;
  child.on('error', () => { startFailed = true; });
  child.unref();
  for (let attempt = 0; attempt < 24 && !startFailed; attempt++) {
    await wait(250);
    if (await running()) return;
  }
  throw new Error('Could not start DuoChat. Run npm start to see the error and check that port 45817 is available.');
}

export async function addSource(call, requestedScene) {
  const { currentProgramSceneName, scenes } = await call('GetSceneList');
  const sceneName = requestedScene || currentProgramSceneName;
  if (!sceneName || !scenes.some(scene => scene.sceneName === sceneName)) {
    throw new Error('Select a scene in OBS or pass --scene followed by its exact name.');
  }
  const { inputName, url } = source;
  const { inputs } = await call('GetInputList');
  const existing = inputs.find(input => input.inputName === inputName);
  if (existing) {
    const { inputKind, inputSettings } = await call('GetInputSettings', { inputName });
    if (inputKind !== 'browser_source' || inputSettings.is_local_file === true || inputSettings.url !== url) {
      throw new Error('A different OBS source already uses the name DuoChat OBS. Choose a different name for that source before retrying.');
    }
    const { sceneItems } = await call('GetSceneItemList', { sceneName });
    if (sceneItems.some(item => item.sourceName === inputName)) return { sceneName, created: false };
    await call('CreateSceneItem', { sceneName, sourceName: inputName, sceneItemEnabled: true });
  } else {
    await call('CreateInput', {
      sceneName, inputName, inputKind: 'browser_source', sceneItemEnabled: true,
      inputSettings: { url, width: 460, height: 600, is_local_file: false }
    });
  }
  const { sceneItems } = await call('GetSceneItemList', { sceneName });
  if (!sceneItems.some(item => item.sourceName === inputName)) {
    throw new Error('OBS did not report the new source in the selected scene.');
  }
  return { sceneName, created: true };
}

async function install(requestedScene) {
  const config = await readObsConfig();
  const port = Number(process.env.DUOCHAT_OBS_PORT || config.server_port || 4455);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid OBS WebSocket port.');
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, 'obswebsocket.json');
  try {
    const { authentication } = await receive(socket, 0);
    const identify = { rpcVersion: 1, eventSubscriptions: 0 };
    if (authentication) {
      const password = process.env.DUOCHAT_OBS_PASSWORD || config.server_password;
      if (!password) throw new Error('OBS WebSocket requires a password. Check the local OBS WebSocket settings.');
      const hash = value => createHash('sha256').update(value).digest('base64');
      identify.authentication = hash(hash(password + authentication.salt) + authentication.challenge);
    }
    await receive(socket, 2, { op: 1, d: identify });
    const call = async (requestType, requestData) => {
      const requestId = randomUUID();
      const response = await receive(socket, 7, { op: 6, d: { requestType, requestId, requestData } });
      if (response.requestId !== requestId || !response.requestStatus.result) {
        throw new Error(`OBS could not complete ${requestType}. ${response.requestStatus.comment || ''}`.trim());
      }
      return response.responseData;
    };
    await ensureCompanion();
    const { sceneName, created } = await addSource(call, requestedScene);
    console.log(created ? `Added DuoChat OBS to "${sceneName}".` : `DuoChat OBS is already in "${sceneName}".`);
    console.log(`Account setup is at ${appUrl}. Use OBS scene controls to move or resize the source.`);
  } finally {
    socket.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values: { scene } } = parseArgs({ options: { scene: { type: 'string' } } });
    await install(scene);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
