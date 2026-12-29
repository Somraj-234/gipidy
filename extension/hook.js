// Runs inside the ChatGPT page. It reads a copy of the answers the page receives and never changes them.
// The one thing it loads itself is the chat that is open, when the side panel asks for it.
(() => {
  const TAG = 'gipidy';
  const say = (data) => window.postMessage({ tag: TAG, at: Date.now(), ...data }, location.origin);
  let count = 0;

  const isAnswer = (path) => /\/conversation(\/|$)/.test(path);
  const isQuestion = (path) => /\/conversation(\/updates)?$/.test(path);
  const isSavedChat = (path) => /\/backend-(api|anon)\/(\w+\/)?conversations?\/[\w-]{20,}(\/|$)/.test(path);

  const readStream = async (id, response) => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      say({ kind: 'chunk', id, text: decoder.decode(value, { stream: true }) });
    }
  };

  const requestBody = async (input, init) => {
    if (typeof init?.body === 'string') return init.body;
    if (init?.body instanceof URLSearchParams || init?.body instanceof FormData) {
      return JSON.stringify(Object.fromEntries([...init.body].filter(([, v]) => typeof v === 'string')));
    }
    if (init?.body instanceof Blob) return init.body.text();
    if (init?.body instanceof ArrayBuffer || ArrayBuffer.isView(init?.body)) return new TextDecoder().decode(init.body);
    return '';
  };

  const watch = async (input, init, body, response) => {
    const { pathname } = new URL(response.url || (input.url ?? input), location.href);
    const type = response.headers.get('content-type') ?? '';
    const method = (init?.method ?? input.method ?? 'GET').toUpperCase();
    if (!response.ok && method === 'POST' && isQuestion(pathname)) say({ kind: 'refused', status: response.status });
    if (!response.ok || !response.body) return;

    if (method === 'GET' && isSavedChat(pathname) && type.includes('json')) {
      const text = await response.clone().text();
      if (/"(mapping|messages)"/.test(text)) say({ kind: 'saved', text });
    } else if (isAnswer(pathname) && /event-stream|ndjson/.test(type)) {
      const id = `${Date.now()}-${++count}`;
      const copy = response.clone();
      say({ kind: 'start', id, body: await body, path: pathname });
      try {
        await readStream(id, copy);
      } finally {
        say({ kind: 'end', id });
      }
    }
  };

  const realFetch = window.fetch;

  // ---------------- the open chat ----------------
  let pass = null; // what the page itself sends to show who is signed in; it stays in here
  const remember = (input, init) => {
    const headers = new Headers(init?.headers ?? input?.headers);
    if (!headers.has('authorization')) return;
    pass = Object.fromEntries(['authorization', 'chatgpt-account-id', 'oai-device-id', 'oai-language'].filter((k) => headers.has(k)).map((k) => [k, headers.get(k)]));
  };
  const load = async (path) => {
    const response = await realFetch(path, { headers: pass ?? {} });
    if (response.status === 429) throw new Error('ChatGPT asks to slow down. Try again later.');
    if (response.status === 401 || response.status === 403) throw new Error('ChatGPT did not give access. Sign in, reload the ChatGPT tab and try again.');
    if (!response.ok) throw new Error(`ChatGPT answered with error ${response.status}.`);
    return response.json();
  };
  const readChat = async (id) => {
    if (!pass) {
      const { accessToken } = await load('/api/auth/session');
      if (!accessToken) throw new Error('Sign in to ChatGPT first.');
      pass = { authorization: `Bearer ${accessToken}` };
    }
    const at = encodeURIComponent(id);
    const read = async (path) => JSON.stringify({ conversation_id: id, ...(await load(path)) });
    const problems = [];
    const attempt = (path) => read(path).catch((error) => void problems.push(error));
    const newer = (turns) => attempt(`/backend-api/conversations/${at}?num_turns=${turns}&include_has_versions=true&include_model_switcher_metadata=false`);
    const list = (await newer(100)) ?? (await newer(10)); // 10 is what the page itself asks for
    // The older address has the whole chat, but not always its search words.
    const whole = !list || JSON.parse(list).page_info?.has_previous_page ? await attempt(`/backend-api/conversation/${at}`) : null;
    const texts = [whole, list].filter(Boolean);
    if (!texts.length) throw problems[0];
    return texts;
  };
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window || data?.tag !== `${TAG}-do`) return;
    readChat(data.id).then((texts) => say({ kind: 'chat', id: data.id, texts }), (error) => say({ kind: 'chat', id: data.id, error: error.message }));
  });

  // ---------------- what the page asks for ----------------
  window.fetch = function fetch(input, init) {
    // A Request can be read only once, so its copy is made before the page uses it.
    let body = Promise.resolve('');
    try {
      const url = String(input?.url ?? input);
      if (/\/backend-api\//.test(url)) remember(input, init);
      if (/\/conversation/.test(url)) {
        const { pathname } = new URL(url, location.href);
        if (isQuestion(pathname) && /^post$/i.test(init?.method ?? input.method ?? '')) say({ kind: 'asking' });
        body = (input instanceof Request && !init?.body && input.method === 'POST' ? input.clone().text() : requestBody(input, init)).catch(() => '');
      }
    } catch {
      /* the page must work even when this does not */
    }
    const result = realFetch.apply(this, arguments);
    result.then((response) => watch(input, init, body, response)).catch(() => {});
    return result;
  };

  // Signed-in chats sometimes continue the answer over a socket.
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(Target, args, newTarget) {
      const socket = Reflect.construct(Target, args, newTarget);
      socket.addEventListener('message', ({ data }) => {
        if (typeof data === 'string' && data.includes('conversation')) say({ kind: 'socket', text: data });
      });
      return socket;
    },
  });
})();
