const chat = document.getElementById('chat');
const elements = new Map();
const demo = new URLSearchParams(location.search).get('demo') === '1';
let rows = [];

function render() {
  const allowed = new Set();
  for (const row of rows) {
    if (!demo && Date.now() - row.at >= 45_000) continue;
    allowed.add(row.key);
    if (!elements.has(row.key)) {
      const article = document.createElement('div');
      article.className = 'message ' + row.platform;
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.setAttribute('role', 'img');
      badge.setAttribute('aria-label', row.platform === 'youtube' ? 'YouTube' : 'Twitch');
      if (row.platform === 'twitch') badge.textContent = 'T';
      const content = document.createElement('div');
      content.className = 'content';
      const name = document.createElement('bdi');
      name.className = 'name';
      const message = document.createElement('bdi');
      message.textContent = row.text;
      content.append(name, message);
      article.append(badge, content);
      chat.append(article);
      elements.set(row.key, { article, name });
    }
    elements.get(row.key).name.textContent = (row.platform === 'twitch' ? '@' : '') + row.name;
  }
  for (const [key, element] of elements) {
    if (allowed.has(key)) continue;
    element.article.remove();
    elements.delete(key);
  }
}

if (demo) {
  rows = [
    { key: 'demo-1', platform: 'twitch', name: 'pixelriver', text: 'Hey chat! 👋' },
    { key: 'demo-2', platform: 'youtube', name: 'Maya Park', text: 'Watching from YouTube. The stream looks great!' },
    { key: 'demo-3', platform: 'twitch', name: 'mooncactus', text: 'Good to see both chats together.' }
  ];
  render();
} else {
  const events = new EventSource('/events');
  events.onmessage = event => {
    rows = JSON.parse(event.data);
    render();
  };
  setInterval(render, 1000);
}
