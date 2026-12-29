// node --test
import assert from 'node:assert/strict';
import test from 'node:test';
import '../extension/parse.js';

const { Reader, fromSavedChat, fromFile, redact, cleanUrl } = globalThis.Gipidy;
const mark = (kind, ...args) => `\uE200${kind}\uE202${args.join('\uE202')}\uE201`;
const result = (n, url, title, snippet = '') => ({ type: 'search_result', url, title, snippet, pub_date: 1798156800, ref_id: { turn_index: 0, ref_type: 'search', ref_index: n } });
const groups = [{ type: 'search_result_group', domain: 'a.com', entries: [result(0, 'https://www.a.com/x?utm_source=chatgpt.com', 'Page A', 'About A'), result(1, 'https://b.com/', 'Page B')] }];
const message = (id, role, more) => ({ id, author: { role, name: more.name ?? null }, recipient: 'all', status: 'finished_successfully', content: { content_type: 'text', parts: [''] }, metadata: {}, ...more });

const signedIn = () => {
  const lines = [
    { p: '', o: 'add', v: { message: message('call', 'assistant', { recipient: 'web.run', status: 'in_progress', content: { content_type: 'code', text: '' } }), conversation_id: 'chat-1' }, c: 0 },
    { p: '/message/content/text', o: 'append', v: '{"search_query":[{"q":"open source video editor' },
    { v: ' claude code 2026"}]}' },
    { p: '', o: 'patch', v: [{ p: '/message/status', o: 'replace', v: 'finished_successfully' }] },
    { p: '', o: 'add', v: { message: message('tool', 'tool', { name: 'web.run', metadata: { search_result_groups: groups, reasoning_title: 'Searching 2 websites' } }) }, c: 1 },
    { p: '', o: 'add', v: { message: message('answer', 'assistant', { status: 'in_progress', metadata: { model_slug: 'gpt-6' } }) }, c: 2 },
    { p: '/message/content/parts/0', o: 'append', v: `## Best\nA is the best. ${mark('cite', 'turn0search0')}\n` },
    { v: 'B was not needed.' },
    { v: [{ p: '/message/status', o: 'replace', v: 'finished_successfully' }], o: 'patch', p: '' },
  ];
  return `event: delta_encoding\ndata: "v1"\n\n${lines.map((l) => `event: delta\ndata: ${JSON.stringify(l)}\n`).join('\n')}\ndata: [DONE]\n`;
};

test('signed in: small changes become a search, pages, ranks and citations', () => {
  const reader = new Reader({ id: 'q', question: 'best video editor?', startedAt: 0 });
  const text = signedIn();
  for (let i = 0; i < text.length; i += 7) reader.push(text.slice(i, i + 7), i); // cut at bad places on purpose
  reader.end(9999);
  const r = reader.result();
  assert.deepEqual(r.queries, ['open source video editor claude code 2026']);
  assert.equal(r.chatId, 'chat-1');
  assert.equal(r.searchCount, 1);
  assert.deepEqual(r.pages.map((p) => [p.url, p.state, p.search, p.rank, p.title]), [['https://www.a.com/x', 'cited', 1, 1, 'Page A'], ['https://b.com/', 'found', 1, 2, 'Page B']]);
  assert.deepEqual(r.passages.map((p) => [p.heading, p.text, p.cited]), [['Best', 'A is the best.', ['https://www.a.com/x']], ['Best', 'B was not needed.', []]]);
  assert.equal(r.signals.model_slug, 'gpt-6');
  assert.ok(!r.answer.includes('\uE200'));
});

test('signed out: searches come from the ref numbers, markers become names and links', () => {
  const answer = `Use ${mark('url', 'Tool', 'https://tool.dev/')}. ${mark('entity', '["software","Tool","A thing"]')}\n${mark('image_group', '{"query":["Tool screenshot"]}')}\nIt is free.\n${mark('cite', 'turn12search3', 'turn99search0', 'turn5search5')}`;
  const cite = (ref, url) => ({ componentName: 'Cite', state: { items: [{ url, title: `T ${ref}`, ref_id: ref }] } });
  const lines = [
    { type: 'reasoning', activity: { records: [{ sourceId: '1', text: 'Searching the web', toolIcons: ['https://www.google.com/s2/favicons?domain=www.seen.com&sz=128'] }] } },
    { type: 'content', mode: 'append', markdown: '', references: [{ modelDilV2: { fallbackMarkdown: answer, appData: { a: cite('turn12search3', 'https://one.com/'), b: cite('turn99search0', 'https://two.com/') } } }] },
  ];
  const [r] = fromFile(lines.map((l) => JSON.stringify(l)).join('\n'));
  assert.equal(r.searchCount, 2);
  assert.deepEqual(r.queries, []);
  assert.deepEqual(r.imageQueries, ['Tool screenshot']);
  assert.deepEqual(r.entities, [{ name: 'Tool', what: 'A thing' }]);
  assert.deepEqual(r.pages.map((p) => [p.domain, p.state, p.rank, p.sitesOnly]), [['one.com', 'cited', 4, false], ['two.com', 'cited', 1, false], ['tool.dev', 'linked', null, false], ['seen.com', 'found', null, true]]);
  assert.deepEqual(r.passages.at(-1).unknown, ['turn5search5']);
});

test('search words that arrive after the message are kept', () => {
  const reader = new Reader({ id: 'q' });
  const send = (event) => reader.push(`data: ${JSON.stringify(event)}\n`, 0);
  send({ p: '', o: 'add', v: { message: message('a', 'assistant', { content: { content_type: 'text', parts: [''] }, metadata: { search_model_queries: { type: 'search_model_queries', queries: ['one'] } } }) }, c: 0 });
  send({ p: '/message/metadata/search_model_queries/queries', o: 'append', v: ['two'] });
  assert.deepEqual(reader.result().queries, ['one', 'two']);
});

test('a saved chat gives one result for each question', () => {
  const chain = [message('u1', 'user', { content: { content_type: 'text', parts: ['first?'] }, create_time: 1 }), message('a1', 'assistant', { content: { content_type: 'text', parts: ['From memory.'] }, create_time: 2 }), message('u2', 'user', { content: { content_type: 'text', parts: ['second?'] }, create_time: 3 }), message('t2', 'tool', { name: 'web.run', metadata: { search_result_groups: groups }, create_time: 4 }), message('a2', 'assistant', { content: { content_type: 'text', parts: ['See [A](https://a.com/x).'] }, metadata: { search_model_queries: { type: 'search_model_queries', queries: ['second thing'] } }, create_time: 5 })];
  const mapping = Object.fromEntries(chain.map((m, i) => [m.id, { id: m.id, message: m, parent: chain[i - 1]?.id }]));
  const [one, two] = fromSavedChat({ mapping, current_node: 'a2', conversation_id: 'c', title: 'T' });
  assert.deepEqual([one.question, one.searched, two.question, two.queries], ['first?', false, 'second?', ['second thing']]);
  assert.deepEqual(two.pages.map((p) => [p.url, p.state]), [['https://www.a.com/x', 'linked'], ['https://b.com/', 'found']]); // with and without www is one page
});

test('notes ChatGPT puts before the page text are removed', () => {
  const chat = (snippet) => ({ current_node: 'b', mapping: { a: { message: message('a', 'user', { content: { content_type: 'text', parts: ['q'] } }) }, b: { parent: 'a', message: message('b', 'tool', { name: 'web.run', metadata: { search_result_groups: [{ type: 'search_result_group', domain: 'a.com', entries: [result(0, 'https://a.com/x', 'X', snippet)] }] } }) } } });
  const clean = (snippet) => fromSavedChat(chat(snippet))[0].pages[0].snippet;
  assert.equal(clean('【turn1search7】 [wordlim: 200] Published: 4 weeks ago; Crawled: 2 days ago; Available data binding: turn1search7: WebRef[title, url] Real # text'), 'Real # text');
  assert.equal(clean('Total lines: 667'), '');
});

test('unsafe and secret things do not get through', () => {
  assert.equal(cleanUrl('javascript:alert(1)'), null);
  assert.ok(!/abc123|eyJ/.test(redact('{"resumeToken":"abc123","x":"eyJhbGciOiJFUzI1NiJ9.eyJhIjoxfQ.sig"}')));
  const reader = new Reader({ id: 'x' });
  reader.push('data: {"p":"/__proto__/bad","o":"add","v":1,"c":0}\n{broken\n');
  assert.equal({}.bad, undefined);
});

test('questions are filled with the product, and wait when a word is missing', async () => {
  await import('../extension/ask.js');
  const { fill, READY } = globalThis.GipidyAsk;
  const got = fill('# note\nBest {what}?\n{product} or {competitor}?\nFor {who}?\nBest {what}?\nPlain?', { product: 'P $& x', what: 'editor', competitor: 'A, B,', who: '' });
  assert.deepEqual(got, { questions: ['Best editor?', 'P $& x or A?', 'P $& x or B?', 'Plain?'], waiting: 1, missing: ['who'] });
  assert.equal(fill(READY, { product: 'P', site: 'p.com', what: 'w', who: 'h', job: 'j', competitor: 'A, B' }).questions.length, 12);
});

test('a saved chat: words beside the main line or in the content, an answer in another shape, picture sources', () => {
  const user = message('u', 'user', { content: { content_type: 'text', parts: ['q?'] } });
  const side = message('s', 'assistant', { recipient: 'web.run', content: { content_type: 'some_new_type', input: { queries: ['side words'] } } });
  const inside = message('i', 'assistant', { recipient: 'web.run', content: { content_type: 'other_new_type', call: { queries: ['content words'] } } });
  const found = message('t', 'tool', { name: 'web.run', metadata: { search_result_groups: [{ entries: [result(0, 'https://a.com/x', 'A'), result(1, 'https://b.com/', 'B')] }] } });
  const answer = (content) => message('a', 'assistant', { content, metadata: {
    safe_urls: ['https://a.com/x', 'https://a.com/x?utm_source=chatgpt.com', 'https://pic.com/p', 'https://b.com/'],
    content_references: [{ type: 'grouped_webpages', matched_text: 'not in the text', items: [{ title: 'A', url: 'https://a.com/x?utm_source=chatgpt.com' }] }, { type: 'image_group', images: [{ image_search_query: 'a picture', image_result: { url: 'https://pic.com/p' } }] }] } });
  const chat = (content) => fromSavedChat({ current_node: 'a', mapping: { u: { message: user }, s: { parent: 'u', message: side }, i: { parent: 'u', message: inside }, t: { parent: 'i', message: found }, a: { parent: 't', message: answer(content) } } })[0];
  for (const content of [{ content_type: 'new_text', parts: [{ text: 'Use A.' }] }, { content_type: 'text', parts: [] }]) {
    const turn = chat(content);
    assert.deepEqual(turn.queries.sort(), ['content words', 'side words']);
    assert.deepEqual(turn.imageQueries, ['a picture']);
    assert.deepEqual(turn.pages.map((p) => [p.domain, p.state, p.picture]), [['a.com', 'cited', false], ['b.com', 'found', false], ['pic.com', 'found', true]]);
  }
  assert.equal(chat({ content_type: 'new_text', parts: [{ text: 'Use A.' }] }).answer, 'Use A.');
});

test('the newer saved chat: a list of messages, and an answer written as a layout with a plain copy', () => {
  const [turn] = fromSavedChat({ conversation_id: 'c', title: 'T', messages: [
    message('u', 'user', { content: { content_type: 'text', parts: ['q?'] } }),
    message('w', 'tool', { name: 'web.run', metadata: { search_model_queries: { type: 'search_model_queries', queries: ['one', 'two'] } } }),
    message('t', 'tool', { name: 'web.run', metadata: { search_result_groups: [{ entries: [result(0, 'https://a.com/x', 'A'), result(1, 'https://b.com/', 'B')] }] } }),
    message('a', 'assistant', { content: { content_type: 'text', parts: ['<row><Entity value="Tool A"/><Link ref="turn0search1" title="Site"/></row>'] }, metadata: { model_dil_v2: { fallbackMarkdown: 'Pick one\\:\n\n**1\\. \uE200entity\uE202["software","Tool A","An editor"]\uE201**\n\n\uE200url\uE202Site\uE202turn0search1\uE201' } } }),
  ] });
  assert.deepEqual(turn.queries, ['one', 'two']);
  assert.deepEqual(turn.pages.map((p) => [p.domain, p.state, p.rank]), [['b.com', 'linked', 2], ['a.com', 'found', 1]]);
  assert.deepEqual(turn.passages.map((p) => p.text), ['Pick one:', '1. Tool A', '1. Tool A: Site']);
  assert.equal(turn.answer.includes('<row>'), false);
});

test('two versions of an answer: each search keeps its own words and pages, small numbers do not mix them', () => {
  const reader = new Reader({ id: 'q' });
  const big = (turn, n, url) => ({ ...result(n, url, url), ref_id: { turn_index: turn, ref_type: 'search', ref_index: n } });
  const add = (m, c) => reader.push(`data: ${JSON.stringify({ p: '', o: 'add', v: { message: m }, c })}\n`, 0);
  const version = (name, turn, own) => {
    add(message(`${name}-words`, 'tool', { name: 'web.run', metadata: { search_model_queries: { queries: [`words ${name}`] } } }), 1);
    add(message(`${name}-found`, 'tool', { name: 'web.run', metadata: { parent_id: `${name}-words`, search_result_groups: [{ entries: [big(turn, 0, own[0]), big(turn, 1, own[1])] }] } }), 2);
    add(message(`${name}-answer`, 'assistant', { end_turn: true, content: { content_type: 'text', parts: [`See \uE200url\uE202it\uE202turn${turn}search1\uE201`] }, metadata: { search_result_groups: [{ entries: own.map((url, n) => result(n, url, url)) }] } }), 3);
  };
  version('A', 5001, ['https://a0.com/', 'https://a1.com/', 'https://a2.com/']);
  version('B', 6002, ['https://b0.com/', 'https://b1.com/', 'https://b2.com/']);
  const turn = reader.result();
  assert.equal(turn.versions, 2);
  assert.deepEqual(turn.searches, [{ id: 1, pages: 3, queries: ['words A'] }, { id: 2, pages: 3, queries: ['words B'] }]);
  assert.deepEqual(turn.pages.map((p) => [p.domain, p.search, p.rank, p.state]), [['a1.com', 1, 2, 'linked'], ['b1.com', 2, 2, 'linked'], ['a0.com', 1, 1, 'found'], ['a2.com', 1, 3, 'found'], ['b0.com', 2, 1, 'found'], ['b2.com', 2, 3, 'found']]);
});
