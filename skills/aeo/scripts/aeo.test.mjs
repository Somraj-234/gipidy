// node --test aeo.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { fromGipidy, mine, read } from './aeo.mjs';
test('signed-in stream: queries and result groups, also in patches', () => {
  const r = read(['event: delta', 'data: {"v":{"message":{"metadata":{"search_model_queries":{"queries":["open source video editor claude code"]},"search_queries":[{"type":"search","q":"ai video editor"}]}}}}', 'data: {"v":[{"p":"/x","v":{"search_result_groups":[{"type":"search_result_group","domain":"a.com","entries":[{"type":"search_result","url":"https://www.a.com/x?utm_source=chatgpt.com","title":"A","snippet":"s"}]}]}}]}  5', 'data: [DONE]'].join('\n'));
  assert.deepEqual(r.queries, ['open source video editor claude code', 'ai video editor']); assert.deepEqual(r.pages, [{ url: 'https://www.a.com/x', title: 'A', snippet: 's' }]); assert.deepEqual(r.domains, ['a.com']); assert.equal(r.searched, true);
});
test('signed-out stream: names in the answer are not search queries', () => {
  const r = read('{"type":"content","x":{"event_name":"chatgpt_entity_action","query":"Kdenlive","extraParams":{"disambiguation":"editor"}},"icon":"https://www.google.com/s2/favicons?domain=www.b.com&sz=1"}');
  assert.deepEqual(r.queries, []); assert.deepEqual(r.named, [{ name: 'Kdenlive', what: 'editor' }]); assert.deepEqual(r.domains, ['b.com']);
});
test('a Gipidy file: answers with their pages and what happened to them; anything else is not one', () => {
  const page = (url, state) => ({ url, domain: new URL(url).hostname, title: '', snippet: '', state, search: 1, rank: 1 });
  const turn = { question: 'best editor?', answer: 'Use Other.', startedAt: 0, format: 'signed in', searched: true, queries: ['q'], imageQueries: [], entities: [{ name: 'Other', what: '' }], pages: [page('https://mine.dev/', 'found'), page('https://other.dev/', 'linked')] };
  const [a, ...rest] = fromGipidy(JSON.stringify([turn, { ...turn, answer: '' }]));
  assert.equal(rest.length, 0); assert.deepEqual(a.found.queries, ['q']); assert.equal(a.signed_in, true);
  assert.deepEqual(mine(a.found, a.answer, ['mine.dev']), { in_answer: false, in_pages: true, page_used: false });
  assert.deepEqual(mine(a.found, a.answer, ['Other', 'other.dev']), { in_answer: true, in_pages: true, page_used: true });
  assert.equal(fromGipidy('data: {"x":1}'), null); assert.equal(fromGipidy('{"messages":[]}'), null);
});
