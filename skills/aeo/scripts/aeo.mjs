#!/usr/bin/env node
// Asks ChatGPT questions in a real Chrome window and saves what it searched, found and named. No packages: Node 22 and Chrome.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELP = `node aeo.mjs ask <questions.txt> --brand "Name,site.com" [--out aeo-results] [--signed-in]
    asks every line as a new chat and writes one JSON file for each, and summary.json
node aeo.mjs read <file ...> --brand "Name,site.com" [--out aeo-results]
    the same from a JSON file of the Gipidy extension, or from a stream you copied yourself
    (DevTools, Network, "conversation", EventStream or Response)
node aeo.mjs sign-in
    opens the window, so you can sign in yourself. Then use --signed-in with ask`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- what a stream says ----------------
const parse = (line) => { const s = line.trim().replace(/^data:\s*/, ''); for (const t of [s, s.slice(0, s.lastIndexOf('}') + 1)]) try { return JSON.parse(t); } catch { /* not JSON, or cut off */ } return null; };
const clean = (url) => { try { const u = new URL(url); if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || /(^|\.)(openai|chatgpt|oaistatic)\.com$/.test(u.hostname)) return null; u.searchParams.delete('utm_source'); u.hash = ''; return u.href; } catch { return null; } };
export const read = (text) => {
  const queries = new Set(), images = new Set(), named = new Map(), pages = new Map(), domains = new Set(); let searched = false;
  const page = (url, title = '', snippet = '') => { const u = clean(url); if (!u) return; const old = pages.get(u) ?? {}; pages.set(u, { url: u, title: title || old.title || '', snippet: snippet || old.snippet || '' }); domains.add(new URL(u).hostname.replace(/^www\./, '')); };
  const texts = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(texts) : v && typeof v === 'object' ? texts(v.q ?? v.query ?? v.queries) : []);
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk); if (!o || typeof o !== 'object') return;
    const entity = o.event_name === 'chatgpt_entity_action';   // a product or company it names in the answer
    if (entity && o.query) named.set(o.query, o.extraParams?.disambiguation ?? '');
    for (const [k, v] of Object.entries(o)) {
      if (k === 'image_search_query') texts(v).forEach((q) => images.add(q));
      else if (!entity && /^(search_(model_)?quer(y|ies)|queries)$/.test(k)) texts(v).forEach((q) => queries.add(q));
      if (k === 'safe_urls' && Array.isArray(v)) v.forEach((u) => page(u));
      walk(v);
    }
    if (typeof o.url === 'string' && typeof o.title === 'string' && !o.image_search_query) page(o.url, o.title, typeof o.snippet === 'string' ? o.snippet : '');
  };
  for (const line of text.split(/\r?\n/)) {
    if (/"search_result_group"|Searching the web|Searched \d+ (web)?sites/.test(line)) searched = true;
    for (const [, d] of line.matchAll(/favicons\?domain=(?:https?(?::\/\/|%3A%2F%2F))?([\w-]+(?:\.[\w-]+)+)/gi)) domains.add(d.replace(/^www\./, ''));
    const j = parse(line); if (j) walk(j);
  }
  return { searched: searched || queries.size > 0, queries: [...queries], image_queries: [...images], named: [...named].map(([name, what]) => ({ name, what })), pages: [...pages.values()], domains: [...domains] };
};
/** a JSON file of the Gipidy extension: a list of answers. null when the file is something else */
export const fromGipidy = (text) => {
  let list; try { list = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return null; }
  if (!Array.isArray(list) || !list.every((t) => typeof t?.question === 'string' && Array.isArray(t.pages))) return null;
  return list.filter((t) => t.answer).sort((a, b) => a.startedAt - b.startedAt).map((t) => ({
    question: t.question, answer: t.answer, asked_at: new Date(t.startedAt).toISOString(), signed_in: t.format !== 'signed out',
    found: { searched: Boolean(t.searched), queries: t.queries ?? [], image_queries: t.imageQueries ?? [], named: t.entities ?? [],
      pages: t.pages.filter((p) => !p.sitesOnly && clean(p.url)).map(({ url, title, snippet, state, search, rank }) => ({ url, title: title ?? '', snippet: snippet ?? '', state, search, rank })), domains: [...new Set(t.pages.map((p) => p.domain))] },
  }));
};
const naming = (brand) => (s) => brand.some((b) => new RegExp(`(^|[^a-z0-9])${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`, 'i').test(s));
export const mine = (found, answer, brand) => {
  const has = naming(brand), pages = found.pages.filter((p) => has(`${p.url} ${p.title}`));
  return { in_answer: has(answer) || found.named.some((n) => has(n.name)), in_pages: pages.length > 0 || found.domains.some(has), ...(found.pages.some((p) => p.state) && { page_used: pages.some((p) => p.state !== 'found') }) };
};

// ---------------- Chrome ----------------
const PROFILE = path.join(os.homedir(), '.aeo', 'chrome');
const chrome = () => [...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, 'Google/Chrome/Application/chrome.exe')), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].find((f) => fs.existsSync(f)) ?? fail('Google Chrome was not found.');
const fail = (why) => { console.error(why); process.exit(1); };
const open = (...args) => { fs.mkdirSync(PROFILE, { recursive: true }); return spawn(chrome(), [`--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', ...args], { stdio: 'ignore' }); };
const connect = async () => {
  const file = path.join(PROFILE, 'DevToolsActivePort'); fs.rmSync(file, { force: true }); open('--remote-debugging-port=0', 'about:blank');
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await wait(100); if (!fs.existsSync(file)) fail('Chrome did not start. Close the AEO Chrome window if it is still open, and try again.');
  const base = `http://127.0.0.1:${fs.readFileSync(file, 'utf8').split('\n')[0]}`; let tab; for (let i = 0; i < 50 && !tab; i++) { tab = (await (await fetch(`${base}/json`)).json()).find((t) => t.type === 'page'); if (!tab) await wait(100); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl), jobs = new Map(), heard = []; let id = 0; await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onclose = () => { for (const j of jobs.values()) j.no(new Error('The Chrome window was closed.')); jobs.clear(); };
  ws.onmessage = ({ data }) => { const m = JSON.parse(data), j = jobs.get(m.id); if (j) { jobs.delete(m.id); m.error ? j.no(new Error(m.error.message)) : j.ok(m.result); } else for (const h of heard) h(m); };
  const send = (method, params = {}) => new Promise((ok, no) => { if (ws.readyState !== 1) return no(new Error('The Chrome window was closed.')); jobs.set(++id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
  return { send, on: (f) => heard.push(f), run: async (code) => (await send('Runtime.evaluate', { expression: code, returnByValue: true, awaitPromise: true })).result.value };
};
const BOX = `[...document.querySelectorAll('#prompt-textarea,textarea,[contenteditable="true"]')].find((e) => e.checkVisibility() && e.getBoundingClientRect().width > 100)`;
const ask = async (tab, seen, question, signedIn) => {
  await tab.send('Page.navigate', { url: `https://chatgpt.com/${signedIn ? '?temporary-chat=true' : ''}` });   // a temporary chat knows nothing about the person
  for (let i = 0; !(await tab.run(`Boolean(${BOX})`).catch(() => false)); i++) { if (i > 60) throw new Error(`ChatGPT did not show its text box. The page says: ${(await tab.run('document.body.innerText')).slice(0, 200)}`); await wait(500); }
  await wait(3500); seen.clear();
  for (let i = 0; i < 3 && ![...seen.values()].some((s) => s.stream) && !(await tab.run(`document.body.innerText.includes(${JSON.stringify(question)})`)); i++) {   // the box is there before the page listens to it, so look if the question was really sent
    await tab.run(`(() => { const e = ${BOX}; e.focus(); if ('value' in e) e.select(); else getSelection().selectAllChildren(e); })()`); await tab.send('Input.insertText', { text: question }); await wait(600);
    for (const type of ['keyDown', 'keyUp']) await tab.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    for (let n = 0; n < 24 && ![...seen.values()].some((s) => s.stream); n++) await wait(500);   // the page checks the visitor before it sends: give it time
  }
  const from = Date.now(), streams = () => [...seen.values()].filter((s) => s.stream); let last = '', same = 0;
  while (Date.now() - from < 150_000) {   // ready: every stream is closed and the page no longer grows
    await wait(1500); const now = await tab.run('document.body.innerText'); same = now === last ? same + 1 : 0; last = now;
    if (!streams().length && Date.now() - from > 25_000) throw new Error(`ChatGPT did not answer. It may ask you to prove you are human, or the free limit is reached. The page says: ${now.slice(-300)}`);
    if (same >= 3 && streams().length && streams().every((s) => s.done)) break;
  }
  let text = ''; for (const [id, s] of seen) if (s.done) { const b = await tab.send('Network.getResponseBody', { requestId: id }).catch(() => null); if (b) text += `${b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body}\n`; }
  const at = last.lastIndexOf(question); return { text, answer: (at < 0 ? last : last.slice(at + question.length)).trim() };
};

// ---------------- the commands ----------------
const main = async () => {
  const [cmd, ...rest] = process.argv.slice(2), value = (n, d) => { const i = rest.indexOf(`--${n}`); return i < 0 ? d : rest.splice(i, 2)[1] ?? d; };
  const brand = value('brand', '').split(',').map((s) => s.trim()).filter(Boolean), out = path.resolve(value('out', 'aeo-results')), i = rest.indexOf('--signed-in'), signedIn = i >= 0; if (signedIn) rest.splice(i, 1);
  if (cmd === 'sign-in') { open('https://chatgpt.com/'); console.log('Sign in in the window that opened, then close that window.'); return; }
  if (!['ask', 'read'].includes(cmd) || !rest.length || !brand.length) fail(HELP);
  const all = [], save = (question, found, answer, { asked_at = new Date().toISOString(), signed_in = signedIn } = {}) => {
    const one = { question, asked_at, signed_in, mine: mine(found, answer, brand), ...found, answer }; all.push(one);
    fs.writeFileSync(path.join(out, `${String(all.length).padStart(2, '0')}-${question.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50)}.json`), `${JSON.stringify(one, null, 2)}\n`);
    console.log(`${one.mine.in_answer ? 'NAMED ' : one.mine.page_used ? 'linked' : one.mine.in_pages ? 'found ' : 'absent'}  ${question}\n        names: ${found.named.map((n) => n.name).join(', ') || '-'}\n        queries: ${found.queries.join(' | ') || (found.searched ? '(it searched, the stream does not show the words)' : '(no web search)')}`);
  };
  if (cmd === 'read') { fs.mkdirSync(out, { recursive: true }); 
    for (const f of rest) {
      if (/\.csv$/i.test(f)) fail(`${f}: a CSV file has no answers in it. Save the JSON file instead.`);
      const text = fs.readFileSync(f, 'utf8'), answers = fromGipidy(text);
      if (answers) for (const a of answers) save(a.question, a.found, a.answer, a); else save(path.basename(f, path.extname(f)), read(text), '');
    }
    if (!all.length) fail('There is no finished answer in this file.');
  } else {
    const questions = fs.readFileSync(rest[0], 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')); fs.mkdirSync(out, { recursive: true });
    const tab = await connect(), seen = new Map(); await tab.send('Network.enable', { maxTotalBufferSize: 1e8, maxResourceBufferSize: 5e7 });
    tab.on(({ method, params: p }) => {
      if (method === 'Network.responseReceived' && /\/conversation(\/|\?|$)/.test(p.response.url) && /event-stream|json/.test(p.response.mimeType)) seen.set(p.requestId, { stream: /event-stream|ndjson/.test(p.response.mimeType), done: false });
      if (/^Network\.loading(Finished|Failed)$/.test(method) && seen.has(p.requestId)) seen.get(p.requestId).done = true;
    });
    try { for (const [n, q] of questions.entries()) { if (n) await wait(6000 + Math.random() * 4000); const a = await ask(tab, seen, q, signedIn); save(q, read(a.text), a.answer); } } catch (e) { console.error(`Stopped after ${all.length} of ${questions.length} questions. ${e.message}`); process.exitCode = 1; }
    await tab.send('Browser.close').catch(() => undefined);
  }
  if (!all.length) return;
  const count = (lists) => Object.entries(lists.flat().reduce((c, x) => ({ ...c, [x]: (c[x] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).map(([name, questions]) => ({ name, questions }));
  const strangers = all.filter((a) => !naming(brand)(a.question));   // a question with the name in it says nothing about being found
  const summary = { brand, asked: all.length, named_in: all.filter((a) => a.mine.in_answer).length, without_your_name: { asked: strangers.length, named_in: strangers.filter((a) => a.mine.in_answer).length }, found_in: all.filter((a) => a.mine.in_pages).length, searched: all.filter((a) => a.searched).length, names: count(all.map((a) => a.named.map((n) => n.name))), domains: count(all.map((a) => a.domains)), queries: count(all.map((a) => a.queries)) };
  fs.writeFileSync(path.join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`); console.log(`\nNamed in ${summary.named_in} of ${summary.asked} answers, and in ${summary.without_your_name.named_in} of ${strangers.length} to questions without the name. Everything is in ${out}`);
};
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) { await main(); if (process.argv[2] === 'ask') process.exit(); }
