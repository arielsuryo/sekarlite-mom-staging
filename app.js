'use strict';

const byId = id => document.getElementById(id);
const endpoint = document.body.dataset.endpoint;
const state = { session: '', username: '', record: null, pending: null, busy: false, dirty: false };

function randomHex(bytes) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

function toHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function message(text, isError = false) {
  const field = byId('feedback');
  field.hidden = !text;
  field.textContent = text;
  field.dataset.error = String(isError);
}

function badge(id, text, pass = false) {
  const field = byId(id);
  field.textContent = text;
  field.dataset.pass = String(pass);
}

function sync() {
  const signedIn = Boolean(state.session);
  badge('connection-state', signedIn ? 'Connected' : 'Signed out', signedIn);
  badge('top-status', signedIn ? 'Connected' : 'Signed out', signedIn);
  badge('check-auth', signedIn ? 'Passed' : 'Pending', signedIn);
  byId('connection-detail').textContent = signedIn ? 'Signed in as ' + state.username : (endpoint
    ? 'Sign in with your SEKARLITE account.'
    : 'The staging Apps Script endpoint has not been configured.');
  byId('credentials').hidden = signedIn;
  byId('signin-fields').disabled = !endpoint || state.busy;
  byId('signout').hidden = !signedIn;
  byId('signout').disabled = state.busy;
  byId('draft-fields').disabled = !signedIn || state.busy;
  byId('draft-fields').hidden = !signedIn && Boolean(state.record);
  byId('draft-detail').textContent = !signedIn && state.record
    ? 'Sign in again to continue with this test draft.'
    : 'Use synthetic notes in this workspace.';
  byId('save').disabled = !state.record;
  byId('save').textContent = state.pending ? 'Retry save' : 'Save draft';
  byId('active-id').textContent = state.record ? state.record.id : 'Open the test meeting or start a draft.';
  badge('revision', signedIn && state.record?.revision ? 'Revision ' + state.record.revision : 'Unsaved');
}

function resetChecks() {
  badge('check-read', 'Pending');
  badge('check-save', 'Pending');
}

async function api(operation, payload = {}, token = state.session) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      credentials: 'omit',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      body: JSON.stringify({ ...payload, operation, session: token }),
      signal: AbortSignal.timeout(25000)
    });
  } catch (error) {
    throw new Error('The browser could not read the Apps Script response. Check the staging endpoint, redirect, or CORS policy.');
  }
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !type.toLowerCase().includes('application/json')) {
    throw new Error('Apps Script returned a non-API response. Check the /exec URL and deployment access.');
  }
  const result = await response.json();
  if (!result.ok) {
    throw Object.assign(new Error(result.message || 'Request failed.'), { code: result.code });
  }
  return result.data;
}

async function run(task) {
  if (state.busy) return;
  state.busy = true;
  sync();
  message('');
  try {
    await task();
  } catch (error) {
    if (error.code === 'AUTH') {
      state.session = '';
      resetChecks();
      message('Your session ended. Sign in again to continue with these edits.', true);
    } else {
      message(error.message, true);
    }
  } finally {
    state.busy = false;
    sync();
  }
}

function fields() {
  return { title: byId('title').value, notes: byId('notes').value };
}

function showRecord(record, values = record) {
  byId('title').value = values?.title ?? '';
  byId('notes').value = values?.notes ?? '';
  byId('meeting-id').value = record ? record.id : 'probe-seed';
  state.record = record;
  state.dirty = false;
  state.pending = null;
  sync();
}

function confirmReplace() {
  return !(state.dirty || state.pending) ||
    window.confirm('Replace the unsaved changes in this test draft?');
}

byId('credentials').addEventListener('submit', event => {
  event.preventDefault();
  if (!endpoint || state.busy || state.session) return;
  run(async () => {
    const passwordField = byId('password');
    const payload = { username: byId('username').value, password: passwordField.value };
    passwordField.value = '';
    const result = await api('login', payload);
    if (state.username && state.username !== result.username) showRecord(null);
    state.session = result.session;
    state.username = result.username;
    byId('username').value = result.username;
    message('Signed in.');
  });
});

byId('menu-toggle').addEventListener('click', event => {
  const button = event.currentTarget;
  button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') === 'false'));
});

byId('signout').addEventListener('click', () => {
  if (!confirmReplace()) return;
  const token = state.session;
  state.session = '';
  state.username = '';
  showRecord(null);
  resetChecks();
  run(async () => {
    try {
      await api('signout', {}, token);
      message('Signed out.');
    } catch (error) {
      message('Signed out in this tab. The server session will expire automatically.', true);
    }
  });
});

byId('load').addEventListener('click', () => {
  if (!confirmReplace()) return;
  run(async () => {
    const id = byId('meeting-id').value.trim();
    showRecord(await api('read', { id }));
    badge('check-read', 'Passed', true);
    message('Draft opened.');
  });
});

byId('meeting-id').addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    byId('load').click();
  }
});

byId('fresh').addEventListener('click', () => {
  if (confirmReplace()) {
    showRecord({ id: 'probe-' + randomHex(16), revision: 0, title: '', notes: '' });
    message('');
    byId('title').focus();
  }
});

for (const id of ['title', 'notes']) {
  byId(id).addEventListener('input', () => { state.dirty = true; });
}

byId('draft-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!state.record || !state.session) return;
  run(async () => {
    const current = fields();
    const pending = state.pending || { ...current, id: state.record.id,
      revision: state.record.revision, requestId: randomHex(16) };
    state.pending = pending;
    try {
      const saved = await api('save', pending);
      const hasNewerText = current.title !== pending.title || current.notes !== pending.notes;
      showRecord(saved, hasNewerText ? current : saved);
      state.dirty = hasNewerText;
      badge('check-save', 'Passed', true);
      message(hasNewerText ? 'Earlier save confirmed. Save again to record your newer edits.' : 'Draft saved.');
    } catch (error) {
      if (['CONFLICT', 'INPUT', 'RETRY', 'SCHEMA'].includes(error.code)) state.pending = null;
      throw error;
    }
  });
});

sync();
