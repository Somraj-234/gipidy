// Turns ChatGPT's answer stream into: searches, pages, citations, steps and signals.
// It has no browser code, so the tests can run it in Node.
(function (root) {
  const MARKER = /\uE200([a-z_]+)\uE202([\s\S]*?)\uE201/g;
  const REF = /turn(\d+)([a-z_]+?)(\d+)/g;
  const SIGNAL = /^(model_slug|resolved_model_slug|requested_model_experience|turn_use_case|turn_mode|tool_invoked|tool_name|is_first_turn|plan_type|region|thinking_effort|reasoning_effort|search_\w*(decision|prob|source|score|type|count)\w*|sonic_\w*|\w*_search_prob|force_\w*search\w*|did_\w+|memory_\w+|serverTtfvtMs)$/;
  const SECRET = /"[\w-]*(token|secret|authorization|cookie)[\w-]*"\s*:\s*"[^"]*"/gi;
  const JWT = /eyJ[\w-]{10,}\.[\w-]+\.[\w-]+/g;

  const parseJson = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };

  /** the address without tracking; null when it is not a web page */
  const cleanUrl = (value) => {
    try {
      const url = new URL(value);
      if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return null;
      if (/(^|\.)(openai|oaistatic|oaiusercontent|chatgpt)\.com$/.test(url.hostname) && /image|static|files/.test(url.href)) return null;
      for (const key of [...url.searchParams.keys()]) {
        if (/^(utm_\w+|trk|sc_channel|gclid|fbclid)$/.test(key)) url.searchParams.delete(key);
      }
      url.hash = '';
      return url.href;
    } catch {
      return null;
    }
  };
  const domainOf = (url) => new URL(url).hostname.replace(/^www\./, '');
  const refsIn = (text) => [...new Set([...String(text).matchAll(REF)].map(([ref]) => ref))];
  const refName = (r) => (typeof r === 'string' ? r : r?.ref_type ? `turn${r.turn_index}${r.ref_type}${r.ref_index}` : null);
  const redact = (text) => text.replace(SECRET, (m) => `${m.slice(0, m.indexOf(':'))}:"[removed]"`).replace(JWT, '[removed]');

  /** the words of a message, in every shape seen so far: text, a list of texts, or a list of { text } */
  const textOf = (content) => {
    if (typeof content === 'string') return content;
    if (typeof content?.text === 'string') return content.text;
    return (content?.parts ?? []).map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
  };
  /** newer answers are written as a layout; ChatGPT keeps a plain copy with the source markers next to it */
  const answerOf = (m) => m.metadata?.model_dil_v2?.fallbackMarkdown || textOf(m.content);
  const unescape = (text) => text.replace(/\\(?=[^\w\s\\])/g, '');
  const NOT_ANSWER = /^(thoughts|reasoning_recap|code|execution_output|model_editable_context|user_editable_context|system_error|tether_\w+)$/;

  // ---------------- ChatGPT sends small changes to a message; this puts them together ----------------
  const put = (doc, path, op, value) => {
    const keys = path.split('/').slice(1).map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (keys.some((key) => /^(__proto__|constructor|prototype)$/.test(key))) return doc;
    if (!keys.length) {
      if (op === 'add' || op === 'replace') return value;
      return doc && value && typeof value === 'object' ? Object.assign(doc, value) : doc;
    }
    let at = doc;
    for (const key of keys.slice(0, -1)) {
      if (at == null || typeof at !== 'object') return doc;
      at = at[key] ??= {};
    }
    if (at == null || typeof at !== 'object') return doc;
    const last = keys.at(-1);
    const old = at[last];
    if (op === 'remove') Array.isArray(at) ? at.splice(Number(last), 1) : delete at[last];
    else if (op === 'truncate' && (typeof old === 'string' || Array.isArray(old))) at[last] = old.slice(0, value);
    else if (op === 'append' && typeof old === 'string') at[last] = old + value;
    else if (op === 'append' && Array.isArray(old)) at[last] = old.concat(value);
    else if (op === 'append' && old && typeof old === 'object') Object.assign(old, value);
    else at[last] = value;
    return doc;
  };

  // ---------------- one question and its answer ----------------
  class Turn {
    constructor({ id, question = '', startedAt = Date.now() } = {}) {
      Object.assign(this, { id, question, startedAt, endedAt: null, chatId: null, title: '', live: true, format: '' });
      this.messages = new Map();
      this.queries = new Map();
      this.imageQueries = new Set();
      this.pages = new Map();
      this.names = new Map(); // one address for a page with and without www
      this.refs = new Map(); // "turn0search3" -> address
      this.places = new Map(); // message and turn number -> the pages it lists, with their numbers
      this.scope = null; // the message that is being read
      this.parents = new Map();
      this.domains = new Set(); // sites it only shows an icon of
      this.entities = new Map();
      this.steps = [];
      this.signals = {};
      this.raw = '';
      this.hiddenSearches = new Set();
      this.pictures = new Set(); // pages a picture came from
      this.allowed = new Set(); // links ChatGPT marked as its own, so they are in the answer
    }

    /** the address this page is kept under */
    same(value) {
      const url = cleanUrl(value);
      if (!url) return null;
      const name = url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').toLowerCase();
      return this.names.get(name) ?? this.names.set(name, url).get(name);
    }

    step(kind, label, at, key = label) {
      if (!label || this.steps.some((s) => s.key === `${kind}:${key}`)) return;
      this.steps.push({ kind, label, at, key: `${kind}:${key}` });
    }

    query(text, at, { kind = 'web', round = null } = {}) {
      const q = typeof text === 'string' ? text.trim() : '';
      if (!q) return;
      if (kind === 'image') return void this.imageQueries.add(q);
      const old = this.queries.get(q);
      if (old) return void (old.round ??= round);
      this.queries.set(q, { q, round });
      this.step('search', q, at);
    }

    page(value, more = {}, ref = null, group = null) {
      const url = this.same(value);
      if (!url) return;
      const page = this.pages.get(url) ?? { url, domain: domainOf(url), title: '', snippet: '', published: null, refs: [], group: null };
      page.title = more.title && more.title.length > page.title.length ? more.title : page.title;
      page.snippet = more.snippet && more.snippet.length > page.snippet.length ? more.snippet : page.snippet;
      page.published ??= more.published ?? null;
      page.group ??= group;
      if (ref) {
        this.refs.set(ref, url);
        const [, number, , index] = /turn(\d+)([a-z_]+?)(\d+)/.exec(ref);
        const place = `${this.scope} ${number}`;
        if (this.scope) (this.places.get(place) ?? this.places.set(place, new Map()).get(place)).set(url, index);
        if (!page.refs.includes(ref)) page.refs.push(ref);
      }
      this.pages.set(url, page);
    }

    /** a call to the search tool: what it asked for, in the words of the model */
    call(text, at, group) {
      const call = parseJson(text);
      if (!call || typeof call !== 'object') {
        for (const [, q] of String(text).matchAll(/\bsearch\(\s*["'`]([^"'`]+)["'`]/g)) this.query(q, at, { round: group });
        return;
      }
      for (const [name, value] of Object.entries(call)) {
        for (const item of Array.isArray(value) ? value : [value]) {
          if (/^(search_query|search|query|queries)$/.test(name)) this.query(item?.q ?? item?.query ?? item, at, { round: group });
          else if (/^image_query$/.test(name)) this.query(item?.q ?? item, at, { kind: 'image' });
          else if (name === 'open' || name === 'click') this.step('open', `Opened ${this.refs.get(item?.ref_id) ?? item?.ref_id ?? 'a page'}`, at, JSON.stringify(item));
          else if (name === 'find') this.step('open', `Looked for “${item?.pattern ?? ''}” in a page`, at, JSON.stringify(item));
          else if (item && typeof item === 'object') this.step('tool', `Used ${name.replace(/_/g, ' ')}`, at, name + JSON.stringify(item));
        }
      }
    }

    /** goes through any part of the stream and keeps what it knows */
    walk(value, at, group = null, depth = 0) {
      if (!value || typeof value !== 'object' || depth > 40) return;
      if (Array.isArray(value)) return value.forEach((v) => this.walk(v, at, group, depth + 1));

      const entity = value.event_name === 'chatgpt_entity_action';
      if (entity && typeof value.query === 'string') this.entities.set(value.query, value.extraParams?.disambiguation ?? this.entities.get(value.query) ?? '');
      if (typeof value.url === 'string' && !value.image_search_query && !value.content_url) {
        const refs = [value.ref_id, value.refid, ...(Array.isArray(value.refs) ? value.refs : [])].map(refName).filter(Boolean);
        const seconds = value.pub_date ?? value.pub_timestamp;
        const more = {
          title: typeof value.title === 'string' && value.title !== domainFrom(value.url) ? value.title : '',
          snippet: typeof value.snippet === 'string' ? value.snippet : '',
          published: typeof seconds === 'number' ? seconds * 1000 : null,
        };
        if (typeof value.title === 'string') for (const ref of refs.length ? refs : [null]) this.page(value.url, more, ref, group);
      }
      for (const [key, v] of Object.entries(value)) {
        if (key === 'image_search_query') {
          this.query(v, at, { kind: 'image' });
          for (const [, url] of JSON.stringify(value).matchAll(/"(?:url|source_url|page_url|link)":"(https?:[^"]+)"/g)) if (cleanUrl(url)) this.pictures.add(this.same(url));
        }
        else if (!entity && /^(search_(model_)?quer(y|ies)|queries)$/.test(key)) {
          const list = Array.isArray(v) ? v : Array.isArray(v?.queries) ? v.queries : [v];
          for (const item of list) this.query(item?.q ?? item?.query ?? item, at, { round: group, kind: /image/.test(value.type) ? 'image' : 'web' });
        } else if (key === 'safe_urls' && Array.isArray(v)) {
          for (const u of v) {
            this.page(u);
            if (/[?&]utm_source=chatgpt\.com/.test(u) && cleanUrl(u)) this.allowed.add(this.same(u));
          }
        }
        else if (key === 'toolIcons' || key === 'tool_icons') this.icons(v);
        else if (SIGNAL.test(key) && v !== null && v !== '' && typeof v !== 'object') this.signals[key] = v;
        if (v && typeof v === 'object') this.walk(v, at, group, depth + 1);
      }
    }

    icons(list) {
      for (const icon of Array.isArray(list) ? list : []) {
        const domain = /[?&]domain=([^&]+)/.exec(String(icon))?.[1];
        const url = domain && cleanUrl(/^https?/i.test(decodeURIComponent(domain)) ? decodeURIComponent(domain) : `https://${domain}`);
        if (url) this.domains.add(domainOf(url));
      }
    }

    // ---- signed-in chats ----
    message(message, at) {
      if (!message?.id) return;
      this.messages.set(message.id, message);
      this.scope = message.id;
      this.parents.set(message.id, message.metadata?.parent_id ?? message.parent ?? null);
      const { role, name } = message.author ?? {};
      const { content = {}, metadata = {} } = message;
      const text = textOf(content);
      if (role === 'user' && text && !this.question) this.question = text;
      this.walk(metadata, at, role === 'tool' ? message.id : null);
      this.walk(content, at); // search words are not always in the metadata
      if (role === 'assistant' && /^(web|browser|bing)/.test(message.recipient ?? '') && message.status !== 'in_progress') this.call(text, at, null);
      if (role === 'tool' && /^(web|browser)/.test(name ?? '')) this.step('found', metadata.reasoning_title || 'Got search results', at, message.id);
      if (content.content_type === 'thoughts') for (const t of content.thoughts ?? []) if (t.finished !== false) this.step('think', t.summary, at);
      this.scope = null;
    }

    // ---- signed-out chats ----
    source(event, at) {
      if (event.type === 'control') {
        this.chatId ??= event.detail?.conversationId ?? null;
        if (event.detail?.kind === 'assistant-content-started') this.step('answer', 'Started to answer', at);
        this.walk(event.detail?.turnLatency, at);
      } else if (event.type === 'reasoning') {
        for (const item of event.activity?.records ?? event.status?.reasoning?.items ?? []) {
          if (/^Searching the web/.test(item.text)) this.hiddenSearches.add(item.sourceId ?? item.id);
          const opened = /^(Reading|Opening|Read) /.test(item.text);
          this.step(opened ? 'open' : /Searched/.test(item.text) ? 'found' : /Searching/.test(item.text) ? 'search' : 'think', item.text, at, item.sourceId ?? item.id);
        }
        this.walk(event, at);
      } else if (event.type === 'content') {
        const { references, dil, ...rest } = event;
        this.walk(rest, at);
        const parts = [dil, ...(references ?? []).map((r) => r.modelDilV2)].filter(Boolean);
        for (const part of parts) {
          if (typeof part.fallbackMarkdown === 'string' && part.fallbackMarkdown.length >= (this.sourceAnswer?.length ?? 0)) this.sourceAnswer = part.fallbackMarkdown;
          this.walk(part.appData, at);
        }
        if (event.markdown && event.mode === 'replace') this.sourceMarkdown = event.markdown;
        else if (event.markdown) this.sourceMarkdown = (this.sourceMarkdown ?? '') + event.markdown;
        for (const url of event.approvedUrls ?? []) this.page(url);
      }
    }

    answer() {
      if (this.sourceAnswer || this.sourceMarkdown) return this.sourceAnswer || this.sourceMarkdown;
      const said = [...this.messages.values()].filter((m) => m.author?.role === 'assistant' && !NOT_ANSWER.test(m.content?.content_type) && !m.metadata?.is_visually_hidden_from_conversation);
      const toUser = said.filter((m) => /^(all|user)?$/.test(m.recipient ?? '') && m.channel !== 'analysis' && m.channel !== 'commentary');
      const withSources = said.filter((m) => m.metadata?.content_references?.length);
      return [toUser, withSources].map((list) => list.map(answerOf).join('\n\n').trim()).find(Boolean) ?? '';
    }

    /** the answer in pieces, each with the pages it leans on */
    passages(answer) {
      const extra = new Map(); // marker text -> addresses, as ChatGPT resolved it
      const placed = new Set();
      this.loose = new Map(); // sources whose place in the answer is not known
      for (const m of this.messages.values()) {
        for (const ref of m.metadata?.content_references ?? []) {
          const urls = [...(ref.items ?? []), ...(ref.sources ?? []), ref].flatMap((i) => [i.url, ...(i.supporting_websites ?? []).map((s) => s.url)]).map((u) => this.same(u)).filter(Boolean);
          if (!urls.length || /image/.test(ref.type)) continue;
          const how = /footnote/.test(ref.type) || ref.items?.length ? 'cited' : 'linked';
          if (ref.matched_text?.trim()) extra.set(ref.matched_text, urls);
          for (const url of urls) if (this.loose.get(url) !== 'cited') this.loose.set(url, how);
        }
      }
      const list = [];
      let heading = '';
      let item = ''; // the bold line above, such as the name of a product in a list
      for (const line of answer.split('\n')) {
        const cited = new Set();
        const linked = new Set();
        const unknown = [];
        let plain = line.replace(MARKER, (all, kind, body) => {
          const args = body.split('\uE202');
          if (kind === 'image_group') {
            for (const q of [parseJson(body)?.query ?? []].flat()) this.query(q, null, { kind: 'image' });
            return '';
          }
          if (kind === 'entity') {
            const [, name, what] = parseJson(body) ?? [];
            if (name) this.entities.set(name, what || this.entities.get(name) || '');
            return name ?? '';
          }
          for (const ref of refsIn(body)) this.refs.has(ref) ? (kind === 'url' ? linked : cited).add(this.refs.get(ref)) : unknown.push(ref);
          for (const url of extra.get(all) ?? []) cited.add(url);
          if (kind !== 'url') return '';
          const url = this.same(args.at(-1));
          if (url) {
            this.page(url, {});
            linked.add(url);
          }
          return args[0];
        });
        plain = plain.replace(/\[([^\]]+)\]\((https?:[^)\s]+)[^)]*\)/g, (_, words, href) => {
          const url = this.same(href);
          if (url) {
            this.page(url, {});
            linked.add(url);
          }
          return words;
        });
        plain = unescape(plain);
        const isItem = /^(\d+\. )?\*\*[^*]+\*\*$/.test(plain.trim());
        const onlyLink = /^\s*(\uE200url\uE202[^\uE201]*\uE201|\[[^\]]+\]\([^)]+\))\s*$/.test(line);
        const isHeading = /^#{1,6} /.test(plain);
        plain = plain.replace(/^#{1,6} |^\s*[-*] |^>\s?/, '').replace(/\*\*|`/g, '').replace(/^\s*\|\s*|\s*\|\s*$/g, '').replace(/\s*\|\s*/g, /^\s*\|/.test(line) ? ', ' : ' | ').replace(/\s+/g, ' ').trim();
        const last = list.at(-1);
        if (!plain && (cited.size || linked.size || unknown.length) && last) {
          cited.forEach((u) => last.cited.add(u));
          linked.forEach((u) => last.linked.add(u));
          last.unknown.push(...unknown);
        } else if (isHeading && !cited.size) [heading, item] = [plain, ''];
        else if (plain && !/^[-*_]{3,}$/.test(plain)) list.push({ text: onlyLink && item ? `${item}: ${plain}` : plain, heading, cited, linked, unknown });
        if (isItem) item = plain;
      }
      for (const p of list) [...p.cited, ...p.linked].forEach((url) => placed.add(url));
      placed.forEach((url) => this.loose.delete(url));
      return list.map((p, i) => ({ ...p, id: i, cited: [...p.cited], linked: [...p.linked].filter((u) => !p.cited.has(u)) }));
    }

    /** everything, ready to show and to save */
    result() {
      const answer = this.answer();
      const passages = this.passages(answer);

      // A search has a big number of its own. While it writes, ChatGPT also uses 0, 1, 2 for the same pages, and again
      // for the second version of an answer. So a small number counts only inside its message, and is
      // matched to the big number that has the same pages in the same places.
      const rounds = new Map();
      const round = (key) => rounds.get(key) ?? rounds.set(key, { id: rounds.size + 1, groups: new Set(), pages: 0 }).get(key);
      const partsOf = (p) => p.refs.map((ref) => /turn(\d+)([a-z_]+?)(\d+)/.exec(ref)).filter(Boolean);
      const isBig = (part) => Number(part[1]) >= 1000;
      const bigOf = new Map(); // place or group -> the big number
      for (const [place, urls] of this.places) {
        const votes = new Map();
        for (const [url, index] of urls) for (const part of partsOf(this.pages.get(url)).filter(isBig)) if (part[3] === index) votes.set(part[1], (votes.get(part[1]) ?? 0) + 1);
        const [best] = [...votes].sort((a, b) => b[1] - a[1]);
        if (best) bigOf.set(place, best[0]);
      }
      const alias = new Map(); // small number -> the message with the results
      for (const p of this.pages.values()) {
        const parts = partsOf(p);
        if (p.group && !parts.some(isBig)) for (const part of parts) alias.set(part[1], p.group);
      }
      const uses = new Map();
      for (const p of passages) {
        p.cited.forEach((u) => uses.set(u, { cited: (uses.get(u)?.cited ?? 0) + 1, linked: uses.get(u)?.linked ?? 0 }));
        p.linked.forEach((u) => uses.set(u, { cited: uses.get(u)?.cited ?? 0, linked: (uses.get(u)?.linked ?? 0) + 1 }));
      }
      for (const [url, how] of this.loose) {
        this.page(url);
        if (!uses.has(url)) uses.set(url, { cited: 0, linked: 0, [how]: 1 });
      }
      if (!answer) for (const url of this.allowed) if (this.pages.has(url) && !uses.has(url)) uses.set(url, { cited: 0, linked: 1 });
      const pages = [...this.pages.values()].map((p) => {
        const parts = partsOf(p);
        const opened = parts.some((r) => /^(view|fetch|open|click)/.test(r[2]));
        const results = parts.filter((r) => !/^(view|fetch|open|click)/.test(r[2])); // opening a page is not a search
        const first = results.find(isBig) ?? results[0];
        const place = first && !isBig(first) && [...this.places].find(([name, urls]) => urls.has(p.url) && bigOf.has(name));
        const big = first && isBig(first) ? first[1] : place && bigOf.get(place[0]);
        const key = big ? `ref ${big}` : p.group ?? (first && (alias.get(first[1]) ?? `ref ${first[1]}`));
        const found = key ? round(key) : null;
        if (found) {
          found.pages += 1;
          if (p.group) found.groups.add(p.group);
        }
        const use = uses.get(p.url) ?? { cited: 0, linked: 0 };
        return {
          url: p.url,
          domain: p.domain,
          title: p.title,
          snippet: p.snippet.replace(/【[^】]*】|\[wordlim: \d+\]|(Published|Crawled): [^;]*;|Available data binding: \S+ WebRef\[[^\]]*\]|Total lines: \d+/g, '').replace(/^[\s#]+/, '').trim(),
          published: p.published,
          search: found?.id ?? null,
          rank: first?.[2] === 'search' ? Number(first[3]) + 1 : null,
          state: use.cited ? 'cited' : use.linked ? 'linked' : 'found',
          uses: use.cited + use.linked,
          opened,
          picture: !p.refs.length && !use.cited && !use.linked && this.pictures.has(p.url),
          sitesOnly: false,
        };
      });
      const known = new Set(pages.map((p) => p.domain));
      for (const domain of this.domains) {
        if (!known.has(domain)) pages.push({ url: `https://${domain}/`, domain, title: '', snippet: '', published: null, search: null, rank: null, state: 'found', uses: 0, opened: false, sitesOnly: true });
      }
      const order = { cited: 0, linked: 1, found: 2 };
      pages.sort((a, b) => order[a.state] - order[b.state] || (a.search ?? 99) - (b.search ?? 99) || (a.rank ?? 99) - (b.rank ?? 99));

      const queries = [...this.queries.values()].map(({ q }) => q);
      const searches = [...rounds.values()].map(({ id, pages: n, groups }) => {
        const from = new Set([...groups].flatMap((g) => [g, this.parents.get(g)])); // the words come in the message before the results
        return { id, pages: n, queries: [...this.queries.values()].filter((x) => x.round && from.has(x.round)).map((x) => x.q) };
      });
      const versions = [...this.messages.values()].filter((m) => m.author?.role === 'assistant' && m.end_turn === true && answerOf(m) && !m.metadata?.is_visually_hidden_from_conversation).length;
      const searched = queries.length > 0 || searches.length > 0 || this.hiddenSearches.size > 0 || this.domains.size > 0;
      return {
        id: this.id,
        chatId: this.chatId,
        title: this.title,
        question: this.question,
        startedAt: this.startedAt,
        endedAt: this.endedAt,
        live: this.live,
        format: this.format,
        searched,
        versions,
        searchCount: Math.max(searches.length, this.hiddenSearches.size, queries.length ? 1 : 0),
        queries,
        imageQueries: [...this.imageQueries],
        searches,
        pages,
        passages,
        entities: [...this.entities].map(([name, what]) => ({ name, what })),
        steps: this.steps.map(({ kind, label, at }) => ({ kind, label, after: at == null ? null : Math.max(0, at - this.startedAt) })),
        signals: this.signals,
        answer: unescape(answer.replace(MARKER, (all, kind, body) => (kind === 'url' ? body.split('\uE202')[0] : kind === 'entity' ? parseJson(body)?.[1] ?? '' : ''))).trim(),
      };
    }
  }
  const domainFrom = (url) => {
    const clean = cleanUrl(url);
    return clean ? domainOf(clean) : '';
  };

  // ---------------- reads a stream while it arrives ----------------
  class Reader {
    constructor(options = {}) {
      this.turn = new Turn(options);
      this.rest = '';
      this.docs = new Map();
      this.last = { p: '', o: 'add', c: 0 };
      this.keep = options.keepRaw !== false;
    }

    push(text, at = Date.now()) {
      if (this.keep && this.turn.raw.length < 8_000_000) this.turn.raw += text;
      const lines = (this.rest + text).split(/\r?\n/);
      this.rest = lines.pop();
      for (const line of lines) this.line(line, at);
    }

    end(at = Date.now()) {
      if (this.rest) this.line(this.rest, at);
      this.rest = '';
      this.turn.endedAt = at;
      this.turn.live = false;
    }

    line(line, at) {
      const text = line.trim().replace(/^data:\s*/, '');
      if (!text.startsWith('{')) return;
      const event = parseJson(text) ?? parseJson(text.slice(0, text.lastIndexOf('}') + 1));
      if (event) this.event(event, at);
    }

    event(event, at) {
      const { turn } = this;
      if (/^(control|reasoning|content|state|shared|end)$/.test(event.type) && !('v' in event)) {
        turn.format ||= 'signed out';
        return turn.source(event, at);
      }
      turn.format ||= 'signed in';
      turn.chatId ??= event.conversation_id ?? event.v?.conversation_id ?? null;
      if (event.message?.id) return turn.message(event.message, at); // the older format: whole messages
      if (event.type === 'title_generation') turn.title = event.title ?? '';
      if (!('v' in event)) return turn.walk(event, at);

      // Left out parts are the same as in the change before it.
      const change = { p: event.p ?? (event.v?.message ? '' : this.last.p), o: event.o ?? (event.v?.message ? 'add' : Array.isArray(event.v) && event.v[0]?.p !== undefined ? 'patch' : this.last.o), c: event.c ?? this.last.c };
      this.last = change;
      let doc = this.docs.get(change.c) ?? {};
      if (change.o === 'patch') for (const part of event.v) doc = put(doc, `${change.p}${part.p ?? ''}`, part.o ?? 'replace', part.v) ?? doc;
      else doc = put(doc, change.p, change.o, event.v) ?? doc;
      this.docs.set(change.c, doc);
      if (typeof event.v === 'object') turn.walk(Array.isArray(event.v) ? event.v.map((x) => x?.v) : event.v?.message ? null : event.v, at);
      // Letters of the answer come one by one; only other changes need a new look.
      if (doc.message && (change.o === 'add' || change.o === 'patch' || change.p.startsWith('/message/metadata'))) turn.message(doc.message, at);
    }

    result() {
      return this.turn.result();
    }
  }

  /** a saved chat, as ChatGPT loads it when you open or reload it: one result for each question */
  const fromSavedChat = (json) => {
    if (Array.isArray(json?.messages) && !json.mapping) { // the newer format: a plain list
      const list = json.messages.filter((m) => m?.id);
      const mapping = Object.fromEntries(list.map((m, i) => [m.id, { message: m, parent: list[i - 1]?.id }]));
      return fromSavedChat({ ...json, messages: undefined, mapping, current_node: list.at(-1)?.id });
    }
    const nodes = json?.mapping;
    if (!nodes) return [];
    const path = [];
    const seen = new Set();
    for (let id = json.current_node; id && nodes[id] && !seen.has(id); id = nodes[id].parent) {
      seen.add(id);
      if (nodes[id].message) path.unshift(nodes[id].message);
    }
    const turns = [];
    const turnOf = new Map(); // message -> the question it belongs to
    for (const message of path) {
      const at = message.create_time ? message.create_time * 1000 : null;
      const hidden = message.metadata?.is_visually_hidden_from_conversation;
      if (message.author?.role === 'user' && !hidden) {
        const turn = new Turn({ id: message.id, startedAt: at ?? Date.now() });
        Object.assign(turn, { chatId: json.conversation_id ?? null, title: json.title ?? '', format: 'saved chat', live: false });
        turns.push(turn);
      }
      const turn = turns.at(-1);
      if (!turn) continue;
      turnOf.set(message.id, turn);
      turn.message(message, at);
      if (at) turn.endedAt = Math.max(turn.endedAt ?? 0, at);
    }
    // Searches can hang beside the main line of the chat. They belong to the question above them.
    for (const [id, node] of Object.entries(nodes)) {
      if (!node?.message || seen.has(id) || node.message.author?.role === 'user') continue;
      let up = node.parent;
      const been = new Set();
      while (up && nodes[up] && !been.has(up) && !turnOf.has(nodes[up].message?.id) && nodes[up].message?.author?.role !== 'user') been.add(up), (up = nodes[up].parent);
      const { metadata, content } = node.message;
      turnOf.get(nodes[up]?.message?.id)?.walk({ metadata, content }, null, node.message.author?.role === 'tool' ? id : null);
    }
    const { mapping, ...rest } = json;
    turns.at(-1)?.walk(rest, null);
    return turns.map((t) => t.result());
  };

  /** a file the user saved: a stream or a whole chat */
  const fromFile = (text, name = 'Saved stream') => {
    const saved = parseJson(text);
    if (saved?.mapping || Array.isArray(saved?.messages)) return fromSavedChat(saved);
    const reader = new Reader({ id: `file-${Date.now()}`, startedAt: 0, keepRaw: false });
    reader.push(text, null);
    reader.end(null);
    const result = reader.result();
    return result.pages.length || result.answer || result.queries.length ? [{ ...result, startedAt: Date.now(), question: result.question || name }] : [];
  };

  root.Gipidy = { Reader, fromSavedChat, fromFile, redact, cleanUrl, domainOf };
})(globalThis);
