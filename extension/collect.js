// Takes what hook.js reads, turns it into results and keeps them in the browser's own storage.
(() => {
  const { Reader, fromSavedChat, redact } = globalThis.Gipidy;
  const MOST = 1000; // answers kept
  const RAW = 5; // raw streams kept
  const readers = new Map();
  const timers = new Map();
  let latest = null;

  const alive = () => Boolean(chrome.runtime?.id); // false in a page that was open while the extension was updated

  const questionIn = (body) => {
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      return {};
    }
    const message = json.messages?.findLast?.((m) => m.author?.role === 'user') ?? json.messages?.at?.(-1);
    const parts = message?.content?.parts?.filter((p) => typeof p === 'string').join('\n');
    if (parts) return { id: message.id, question: parts };
    const text = ['prompt', 'message', 'text', 'input', 'query'].map((k) => json[k]).find((v) => typeof v === 'string' && v.trim());
    return { question: text ?? '' };
  };
  const questionOnPage = () => [...document.querySelectorAll('[data-message-author-role="user"]')].at(-1)?.innerText.trim() ?? '';

  const tidy = async () => {
    const all = await chrome.storage.local.get(null);
    const turns = Object.keys(all).filter((k) => k.startsWith('t:')).sort((a, b) => all[b].startedAt - all[a].startedAt);
    const raws = Object.keys(all).filter((k) => k.startsWith('raw:')).sort((a, b) => all[b].at - all[a].at);
    const old = [...turns.slice(MOST), ...raws.slice(RAW)];
    if (old.length) await chrome.storage.local.remove(old);
  };

  /** a chat that is opened again can know less, or more, than what was seen live: keep the best of both */
  const better = (a, b) => ({ ...a, ...b, title: b.title || a.title, snippet: b.snippet || a.snippet, published: b.published ?? a.published, search: b.search ?? a.search, rank: b.rank ?? a.rank, opened: a.opened || b.opened });
  const best = (old, now) => {
    if (!old) return now;
    const more = (key) => (now[key].length >= old[key].length ? now[key] : old[key]);
    // The side with an answer knows which pages were used; the other side can know more about them.
    const main = now.answer || !old.answer ? now : old;
    const other = main === now ? old : now;
    const extra = new Map(other.pages.map((p) => [p.url, p]));
    const pages = main.pages.map((p) => (extra.has(p.url) ? better(extra.get(p.url), p) : p));
    const have = new Set(pages.map((p) => p.url));
    pages.push(...other.pages.filter((p) => !have.has(p.url)));
    return {
      ...now,
      question: now.question || old.question,
      title: now.title || old.title,
      startedAt: old.startedAt,
      queries: [...new Set([...old.queries, ...now.queries])],
      imageQueries: [...new Set([...old.imageQueries, ...now.imageQueries])],
      pages,
      searches: more('searches'),
      passages: main.passages,
      answer: main.answer,
      steps: more('steps'),
      entities: more('entities'),
      signals: { ...old.signals, ...now.signals },
      searched: old.searched || now.searched,
      versions: Math.max(old.versions ?? 0, now.versions ?? 0),
      searchCount: Math.max(old.searchCount, now.searchCount),
    };
  };

  /** when the saved chat has no text for an answer, the page still shows it */
  const fromPage = (turn) => {
    if (turn.answer) return;
    const all = [...document.querySelectorAll('[data-message-author-role]')];
    const from = all.findIndex((e) => e.dataset.messageId === turn.id);
    if (from < 0) return;
    const next = all.findIndex((e, i) => i > from && e.dataset.messageAuthorRole === 'user');
    turn.answer = all.slice(from + 1, next < 0 ? all.length : next).map((e) => e.innerText).join('\n\n').trim();
  };
  const keepChat = async (text, all = false) => {
    const turns = fromSavedChat(JSON.parse(text)).filter((t) => all || t.searched || t.pages.length);
    turns.forEach(fromPage);
    const old = await chrome.storage.local.get(turns.map((t) => `t:${t.id}`));
    await chrome.storage.local.set(Object.fromEntries(turns.map((t) => [`t:${t.id}`, best(old[`t:${t.id}`], t)])));
    const last = turns.at(-1);
    if (all && last) await chrome.storage.local.set({ [`raw:chat:${last.chatId}`]: { at: Date.now(), text: redact(text) } });
    await tidy();
    return turns.length;
  };

  const save = async (id) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    const reader = readers.get(id);
    if (!reader || !alive()) return;
    const { turn } = reader;
    turn.question ||= questionOnPage();
    turn.chatId ??= /\/(?:c|uc)\/([\w-]{20,})/.exec(location.pathname)?.[1] ?? null;
    const result = reader.result();
    if (!result.queries.length && !result.pages.length && !result.answer) return;
    const data = { [`t:${turn.id}`]: result };
    if (!turn.live) data[`raw:${turn.id}`] = { at: Date.now(), text: redact(turn.raw) };
    await chrome.storage.local.set(data);
    if (!turn.live) await tidy();
  };
  const saveSoon = (id) => {
    if (!timers.has(id)) timers.set(id, setTimeout(() => save(id).catch(() => {}), 800));
  };

  const onSocket = (text) => {
    const reader = readers.get(latest);
    if (!reader) return;
    let found = false;
    const look = (value, depth = 0) => {
      if (depth > 12 || !value) return;
      if (typeof value === 'string') {
        if (/^\s*(event:|data:)/.test(value)) {
          reader.push(`${value}\n`);
          found = true;
        }
      } else if (typeof value === 'object') Object.values(value).forEach((v) => look(v, depth + 1));
    };
    try {
      look(JSON.parse(text));
    } catch {
      return;
    }
    if (found) saveSoon(latest);
  };

  // ---------------- work the side panel asks for ----------------
  const born = Math.random(); // tells a new page from the old one
  const now = { asked: false, refused: null, heard: 0, stopped: false, chat: null };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const until = async (test, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
      if (now.stopped) throw new Error('Stopped.');
      if (now.refused) throw new Error(now.refused === 429 ? 'You reached a ChatGPT limit. Continue later.' : `ChatGPT refused the question (${now.refused}). Look at its tab: it may ask you to sign in or to prove you are human.`);
      if (test()) return true;
    }
    return false;
  };
  const box = () => [...document.querySelectorAll('#prompt-textarea, textarea, [contenteditable="true"]')].find((e) => e.checkVisibility() && e.getBoundingClientRect().width > 100);
  const inBox = () => (box()?.value ?? box()?.innerText ?? '').trim();
  const sendButton = () => document.querySelector('[data-testid="send-button"], #composer-submit-button, [data-composer-submit]');

  const ask = async ({ question }) => {
    Object.assign(now, { asked: false, refused: null, stopped: false });
    const signIn = () => location.pathname.startsWith('/auth/');
    await until(() => box() || signIn(), 30_000);
    if (signIn()) throw new Error('Sign in to ChatGPT first, or turn off temporary chats.');
    if (!box()) throw new Error('ChatGPT did not show its text box. Look at its tab.');
    await until(() => false, 3000); // the box is there before the page listens to it
    for (let i = 0; i < 3 && !now.asked; i++) {
      const field = box();
      if (!field) break;
      // Never send twice: an empty box with the question on the page means it is on its way.
      if (!i || inBox() || !document.body.innerText.includes(question)) {
        field.focus();
        document.execCommand('selectAll');
        document.execCommand('insertText', false, question);
        await until(() => sendButton() && !sendButton().disabled, 3000);
        if (inBox() !== question) continue;
        if (sendButton()) sendButton().click();
        else field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
      }
      await until(() => now.asked, 15_000);
    }
    if (!now.asked) throw new Error('The question was not sent. Look at the ChatGPT tab.');
    const id = () => (latest !== now.before ? latest : null);
    const ended = () => id() && !readers.get(id())?.turn.live && !document.querySelector('[data-testid="stop-button"]') && Date.now() - now.heard > 2500;
    if (!(await until(ended, 300_000))) throw new Error('The answer took longer than 5 minutes.');
    const { turn } = readers.get(id());
    turn.question ||= question;
    if (!turn.answer()) turn.sourceAnswer = [...document.querySelectorAll('[data-message-author-role="assistant"]')].at(-1)?.innerText ?? '';
    await save(id());
    if (!turn.answer()) throw new Error('ChatGPT sent no answer. Look at its tab.');
    return {};
  };
  /** reads the chat that is open, with every question in it */
  const chat = async ({ id }) => {
    if (readers.get(latest)?.turn.live) return { busy: true }; // it is being read while it is written
    const texts = await new Promise((done, fail) => {
      now.chat = { id, done, fail };
      setTimeout(() => fail(new Error('ChatGPT did not send this chat. Reload its tab and try again.')), 30_000);
      window.postMessage({ tag: 'gipidy-do', id }, location.origin);
    });
    let answers = 0;
    for (const text of texts) answers = Math.max(answers, await keepChat(text, true));
    return { answers };
  };
  const stop = async () => {
    now.stopped = true;
    return {};
  };
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    const work = { ping: async () => ({ born, inChat: /\/(c|uc)\//.test(location.pathname) }), ask, chat, stop }[message.do];
    if (!work) return;
    work(message).then(reply, (error) => reply({ error: error.message }));
    return true; // the reply comes later
  });

  addEventListener('message', ({ source, origin, data }) => {
    if (source !== window || origin !== location.origin || data?.tag !== 'gipidy' || !alive()) return;
    const reader = readers.get(data.id);
    if (/^(chunk|end|socket)$/.test(data.kind)) now.heard = Date.now();
    if (data.kind === 'asking') {
      Object.assign(now, { asked: true, before: latest });
    } else if (data.kind === 'refused') {
      now.refused = data.status;
    } else if (data.kind === 'chat') {
      if (now.chat?.id === data.id) data.error ? now.chat.fail(new Error(data.error)) : now.chat.done(data.texts);
    } else if (data.kind === 'start') {
      const { id, question } = questionIn(data.body);
      latest = data.id;
      readers.set(data.id, new Reader({ id: id ?? data.id, question, startedAt: data.at }));
      for (const old of [...readers.keys()].slice(0, -4)) readers.delete(old);
    } else if (data.kind === 'chunk' && reader) {
      reader.push(data.text, data.at);
      saveSoon(data.id);
    } else if (data.kind === 'end' && reader) {
      reader.end(data.at);
      save(data.id).catch(() => {});
    } else if (data.kind === 'socket') {
      onSocket(data.text);
    } else if (data.kind === 'saved') {
      keepChat(data.text).catch(() => {});
    }
  });
})();
