import { startVoice } from './voice.js';

const $ = id => document.getElementById(id);
const state = { bots: [], conversations: new Map(), status: {}, task: null, file: null, voice: null };

async function api(path, body) {
  const headers = {};
  if (window.__TONY_WORKSPACE_SESSION) headers['X-Tony-Workspace-Session'] = window.__TONY_WORKSPACE_SESSION;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/' + path, {
    headers,
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function notice(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function run(action) {
  return async event => {
    event?.preventDefault();
    notice('');
    const button = event?.submitter || (event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null);
    if (button) button.disabled = true;
    try { await action(event); }
    catch (error) { notice(error.message); }
    finally { if (button) button.disabled = false; updateControls(); }
  };
}

function listItem(title, detail) {
  const item = document.createElement('li');
  const sub = document.createElement('small');
  sub.textContent = detail;
  item.append(title, sub);
  return item;
}

function populate(select, bots) {
  const previous = select.value;
  select.replaceChildren(...bots.map(bot => new Option(bot.name, bot.id)));
  if (!bots.length) select.append(new Option('No Bot connected', ''));
  if (bots.some(bot => bot.id === previous)) select.value = previous;
}

function updateControls() {
  $('send').disabled = Boolean(state.task) || !$('bot-select').value;
  $('stop').hidden = !state.task?.runId;
  $('bot-select').disabled = Boolean(state.task);
  $('browser').disabled = !state.bots.length;
  $('voice').disabled = !state.status.voice && !state.voice;
  $('bot-form').querySelector('button').disabled = !state.status.openbot;
  $('routine-form').querySelector('button').disabled = !state.bots.length;
  $('open-file').querySelector('button').disabled = !state.status.files;
}

async function refresh() {
  state.status = await api('status');
  $('mac-controls').hidden = !state.status.mac;
  if (state.status.mac) void refreshMac().catch(error => notice(error.message));
  $('connections').replaceChildren();
  for (const [key, label] of Object.entries({ openbot: 'OpenBot', voice: 'Gemini Live', files: 'Project folder' })) {
    const term = document.createElement('dt');
    const value = document.createElement('dd');
    term.textContent = label;
    value.textContent = state.status[key] ? 'Configured' : 'Setup required';
    $('connections').append(term, value);
  }
  const actions = await Promise.allSettled([
    state.status.openbot ? api('bots') : { bots: [] },
    state.status.openbot ? api('routines') : { routines: [] },
    refreshHistory()
  ]);
  state.bots = actions[0].value?.bots || [];
  populate($('bot-select'), state.bots);
  populate($('routine-bot'), state.bots);
  $('bot-list').replaceChildren(...(state.bots.length ? state.bots.map(bot => listItem(bot.name, bot.title || 'OpenBot')) : [listItem('No Bots to show', '')]));
  const routines = actions[1].value?.routines || [];
  $('routine-list').replaceChildren(...(routines.length ? routines.map(routine => listItem(routine.title || 'Routine', [routine.cron, routine.timezone].filter(Boolean).join(' · '))) : [listItem('No routines to show', '')]));
  const failures = actions.filter(result => result.status === 'rejected');
  if (failures.length) notice(failures.map(result => result.reason.message).join(' '));
}

async function refreshHistory() {
  const { edits } = state.status.files ? await api('history') : { edits: [] };
  const reversed = new Set(edits.map(edit => edit.undoOf).filter(Boolean));
  $('edit-list').replaceChildren(...edits.map(edit => {
    const item = listItem(edit.path, new Date(edit.timestamp).toLocaleString() + (edit.undoOf ? ' · Undo' : reversed.has(edit.id) ? ' · Undone' : ''));
    if (!edit.undoOf && !reversed.has(edit.id)) {
      const button = document.createElement('button');
      button.className = 'quiet';
      button.textContent = 'Undo edit';
      button.onclick = run(async () => {
        await api('files/undo', { id: edit.id });
        if (state.file?.path === edit.path) {
          state.file = null;
          $('save-file').hidden = true;
        }
        await refreshHistory();
        notice('Edit undone.');
      });
      item.append(button);
    }
    return item;
  }));
}

async function conversationFor(botId) {
  if (!state.conversations.has(botId)) {
    const promise = api('conversations', { botId }).then(result => result.conversation.id);
    state.conversations.set(botId, promise);
    promise.catch(() => state.conversations.delete(botId));
  }
  return state.conversations.get(botId);
}

function renderMessages(messages) {
  $('welcome').hidden = messages.length > 0;
  $('transcript').replaceChildren(...messages.map(message => {
    const card = document.createElement('div');
    const label = document.createElement('small');
    card.className = 'message';
    label.textContent = message.role === 'person' ? 'You' : 'OpenBot' + (message.status === 'completed' ? '' : ' · ' + message.status);
    card.append(label, message.text || message.reason || '');
    return card;
  }));
}

async function poll(task) {
  try {
    const { messages: newestFirst } = await api('transcript', task);
    const messages = [...newestFirst].reverse();
    if (state.task !== task) return;
    renderMessages(messages);
    const index = messages.findIndex(message => message.id === task.id);
    const replies = index < 0 ? [] : messages.slice(index + 1).filter(message => message.role === 'bot');
    if (replies.some(message => ['completed', 'failed', 'stopped'].includes(message.status))) {
      state.task = null;
      updateControls();
      return;
    }
    task.runId = replies.find(message => message.runId)?.runId;
    updateControls();
    if (replies.some(message => message.status === 'waiting')) notice('OpenBot is waiting. Check the original OpenBot desktop app for its approval or question.');
    setTimeout(() => poll(task), 1800);
  } catch (error) {
    if (state.task !== task) return;
    notice(error.message + ' Refreshing task status shortly.');
    setTimeout(() => poll(task), 5000);
  }
}

document.querySelectorAll('[data-view]').forEach(button => button.onclick = () => {
  document.querySelectorAll('[data-view]').forEach(tab => tab.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'page');
  document.querySelectorAll('.view').forEach(view => { view.hidden = view.id !== button.dataset.view; });
  $('view-title').textContent = button.textContent.trim().split(' ').slice(1).join(' ');
});
$('refresh').onclick = run(refresh);
$('bot-form').onsubmit = run(async event => {
  await api('bots', Object.fromEntries(new FormData(event.target)));
  event.target.reset();
  await refresh();
  notice('Bot created in OpenBot.');
});
const zone = $('routine-form').elements.timezone;
zone.value = Intl.DateTimeFormat().resolvedOptions().timeZone;
$('routine-form').onsubmit = run(async event => {
  const form = Object.fromEntries(new FormData(event.target));
  const conversationId = await conversationFor(form.botId);
  await api('routines', { ...form, conversationId });
  event.target.reset();
  zone.value = form.timezone;
  await refresh();
  notice('Routine created in OpenBot.');
});
$('chat-form').onsubmit = run(async () => {
  if (state.task) return;
  const botId = $('bot-select').value;
  const text = $('message').value.trim();
  if (!text) return;
  const conversationId = await conversationFor(botId);
  const task = { conversationId, botId, id: crypto.randomUUID() };
  await api('messages', { ...task, text });
  state.task = task;
  $('message').value = '';
  renderMessages([{ role: 'person', text }]);
  void poll(task);
});
$('stop').onclick = run(async () => {
  const task = state.task;
  if (task) {
    await api('stop', task);
    notice('Stop requested.');
  }
});
$('bot-select').onchange = run(async () => {
  const botId = $('bot-select').value;
  $('browser-detail').textContent = '';
  if (!state.conversations.has(botId)) return renderMessages([]);
  const conversationId = await state.conversations.get(botId);
  const { messages } = await api('transcript', { conversationId, botId });
  if ($('bot-select').value === botId) renderMessages([...messages].reverse());
});
$('browser').onclick = run(async () => {
  const result = await api('browser', { botId: $('bot-select').value });
  const browser = result.browser || result;
  const tabs = browser.tabs || [];
  $('browser-detail').textContent = tabs.length
    ? tabs.map(tab => tab.title || tab.url).join(' · ')
    : browser.status || 'OpenBot reported no open tabs.';
});
$('open-file').onsubmit = run(async event => {
  state.file = await api('files/read', { path: new FormData(event.target).get('path') });
  $('file-label').textContent = state.file.path;
  $('file-text').value = state.file.content;
  $('save-file').hidden = false;
});
$('save-file').onsubmit = run(async () => {
  const file = state.file;
  const content = $('file-text').value;
  const result = await api('files/save', { path: file.path, expected: file.content, content });
  if (state.file === file) file.content = content;
  await refreshHistory();
  notice(result.unchanged ? 'No changes to save.' : 'Edit saved. Undo is available in history.');
});
$('voice').onclick = run(async () => {
  if (state.voice) return state.voice();
  let caption;
  state.voice = await startVoice({
    credentials: () => api('voice/token', {}),
    async onMacRequest(text, signal) {
      if (signal.aborted || !navigator.onLine) return { state: 'unavailable' };
      const { task } = await api('mac/request', { text });
      if (task.state !== 'pending') {
        renderMac(task);
        return { state: task.state, message: task.detail };
      }
      const cancel = () => {
        void api('mac/cancel', { id: task.id }).then(({ task }) => renderMac(task)).catch(() => {});
      };
      if (signal.aborted || !navigator.onLine) {
        cancel();
        return { state: 'cancelled' };
      }
      signal.addEventListener('abort', cancel, { once: true });
      renderMac(task);
      return { state: 'pending', message: 'Awaiting the user’s approval in Jarvis. No action has run.' };
    },
    onState(message) {
      notice(message);
      const connected = message === 'Gemini Live connected.';
      if (!connected) state.voice = null;
      $('voice').textContent = connected ? 'Stop voice' : 'Start voice';
      updateControls();
    },
    onText(text) {
      if (!caption?.isConnected) {
        caption = document.createElement('p');
        caption.className = 'message';
        $('welcome').hidden = true;
        $('transcript').append(caption);
      }
      caption.append(text);
    }
  });
  $('voice').textContent = 'Stop voice';
});
let macTask, macTimer, macRevision = 0;
function renderMac(task) {
  macRevision++;
  clearTimeout(macTimer);
  macTask = task;
  $('mac-task').hidden = !task;
  $('mac-approve').hidden = $('mac-deny').hidden = task?.state !== 'pending';
  $('mac-approve').disabled = !navigator.onLine;
  $('mac-stop').hidden = !['starting', 'running', 'uncertain'].includes(task?.state);
  if (!task) { scheduleMacRefresh(3500); return; }
  $('mac-task-text').textContent = task.text;
  $('mac-task-status').textContent = [task.state === 'pending' ? 'Waiting for approval' : task.state, task.detail].filter(Boolean).join(' · ');
  scheduleMacRefresh(['pending', 'starting', 'running', 'stopping'].includes(task.state) ? 1400 : 3500);
}

function scheduleMacRefresh(delay) {
  if (!state.status.mac) return;
  macTimer = setTimeout(() => void refreshMac().catch(error => {
    $('mac-task-status').textContent = error.message;
    scheduleMacRefresh(5000);
  }), delay);
}

async function refreshMac() {
  const revision = macRevision;
  const { task } = await api('mac/task');
  if (revision === macRevision) renderMac(task);
}

$('mac-form').onsubmit = run(async event => {
  if (!navigator.onLine) throw new Error('Mac computer use is paused while offline.');
  const text = new FormData(event.target).get('text');
  const { task } = await api('mac/request', { text });
  renderMac(task);
  event.target.reset();
});
for (const [button, operation] of [['mac-approve', 'approve'], ['mac-deny', 'cancel'], ['mac-stop', 'stop']]) {
  $(button).onclick = run(async () => {
    if (operation === 'approve' && !navigator.onLine) throw new Error('Mac computer use is paused while offline.');
    const { task } = await api('mac/' + operation, { id: macTask.id });
    renderMac(task);
  });
}
window.addEventListener('offline', () => {
  renderMac(macTask);
  if (['starting', 'running', 'uncertain'].includes(macTask?.state)) {
    void api('mac/stop', { id: macTask.id }).then(({ task }) => renderMac(task)).catch(error => notice(error.message));
  }
});
window.addEventListener('online', () => renderMac(macTask));
void run(refresh)();
