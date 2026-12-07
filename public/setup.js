const $ = id => document.getElementById(id);
if (new URLSearchParams(location.search).get('view') === 'appearance') {
  document.documentElement.classList.add('appearance-dock');
}
const notice = $('notice');
const transparency = $('card-transparency');
let csrf;
let noticeTimer;

function showTransparency() {
  $('card-transparency-value').value = transparency.value + '%';
}

function announce(message, error = false) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.dataset.error = error;
  notice.hidden = false;
  if (!error) noticeTimer = setTimeout(() => { notice.hidden = true; }, 4000);
}

async function post(path, data = {}) {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DuoChat-CSRF': csrf },
    body: JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

async function refresh(first = false) {
  const response = await fetch('/api/status');
  if (!response.ok) throw new Error('Could not load local settings.');
  const data = await response.json();
  csrf = data.csrf;
  $('overlay-url').value = data.overlayUrl;
  $('twitch-redirect').textContent = data.twitchRedirect;
  $('copy').disabled = false;
  if (first) {
    $('font-size').value = data.appearance.fontSize;
    transparency.value = data.appearance.transparency;
    transparency.disabled = false;
    showTransparency();
    $('twitch-client').value = data.twitch.clientId;
    $('youtube-video').value = data.youtube.video;
    $('terms').value = data.filter.terms.join('\n');
    $('hide-names').checked = data.filter.hideYouTubeNames;
    $('twitch-setup').open = !data.twitch.clientId;
    $('youtube-setup').open = !data.youtube.configured;
  }

  for (const platform of ['twitch', 'youtube']) {
    const { state, detail } = data.status[platform];
    const configured = platform === 'twitch' ? Boolean(data.twitch.clientId) : data.youtube.configured;
    const connected = data[platform].connected;
    $(platform + '-status').textContent = detail;
    $(platform + '-status').dataset.state = state;
    $(platform + '-connect').disabled = !configured;
    $(platform + '-connect').hidden = connected && state !== 'error';
    $(platform + '-disconnect').hidden = !connected;
  }
}

async function act(callback) {
  try {
    await callback();
    await refresh();
  } catch (error) {
    announce(error.message, true);
  }
}

for (const platform of ['twitch', 'youtube']) {
  $(platform + '-connect').onclick = async () => {
    // Use the system browser tab for OAuth so the provider can reuse the login session.
    const button = $(platform + '-connect');
    button.disabled = true;
    try {
      const { url } = await post(platform + '/connect');
      location.assign(url);
    } catch (error) {
      button.disabled = false;
      announce(error.message, true);
    }
  };
  $(platform + '-disconnect').onclick = () => act(async () => {
    await post(platform + '/disconnect');
    announce('Account disconnected.');
  });
}

$('twitch-form').onsubmit = event => {
  event.preventDefault();
  void act(async () => {
    await post('twitch/setup', { clientId: $('twitch-client').value });
    $('twitch-setup').open = false;
    announce('Twitch setup saved. Select Connect to sign in.');
  });
};

$('youtube-form').onsubmit = event => {
  event.preventDefault();
  void act(async () => {
    const file = $('youtube-json').files[0];
    let credentials = {};
    if (file) {
      let installed;
      try {
        if (file.size <= 16_384) ({ installed } = JSON.parse(await file.text()));
      } catch {
        throw new Error('Choose a valid Google Desktop OAuth JSON file.');
      }
      if (!installed?.client_id || !installed?.client_secret) throw new Error('Choose a Google Desktop OAuth JSON file.');
      credentials = { clientId: installed.client_id, clientSecret: installed.client_secret };
    }
    await post('youtube/setup', { ...credentials, video: $('youtube-video').value });
    $('youtube-json').value = '';
    $('youtube-setup').open = false;
    announce('YouTube setup saved.');
  });
};

$('appearance-form').onsubmit = event => {
  event.preventDefault();
  void act(async () => {
    await post('appearance', { fontSize: $('font-size').valueAsNumber });
    announce('Chat font size updated.');
  });
};

transparency.oninput = showTransparency;
transparency.onchange = () => act(async () => {
  await post('appearance', { transparency: transparency.valueAsNumber });
});

$('filter-form').onsubmit = event => {
  event.preventDefault();
  void act(async () => {
    await post('filter', { terms: $('terms').value.split('\n'), hideYouTubeNames: $('hide-names').checked });
    announce('Name filter saved.');
  });
};

$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('overlay-url').value);
    announce('Overlay URL copied.');
  } catch {
    $('overlay-url').select();
    announce('Copy the selected URL with Ctrl+C.');
  }
};

try {
  await refresh(true);
  let refreshing = false;
  setInterval(async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      await refresh();
    } catch {
      announce('DuoChat is disconnected. Start the launcher, then reload this page.', true);
    } finally {
      refreshing = false;
    }
  }, 2000);
} catch (error) {
  announce(error.message, true);
}
