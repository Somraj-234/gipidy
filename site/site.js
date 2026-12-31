// The page works without this file. It moves the mascot and makes the demo panel react.
const $ = (id) => document.getElementById(id);
const all = (query, from = document) => [...from.querySelectorAll(query)];
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const wide = matchMedia('(min-width: 960px)');

/** starts a CSS animation again */
const replay = (el, name) => {
  el.classList.remove(name);
  void el.offsetWidth;
  el.classList.add(name);
};

// ---------------- mascot ----------------
const gips = all('.gip');
const perch = document.querySelector('.perch');
const seen = new IntersectionObserver((entries) => entries.forEach((e) => e.target.classList.toggle('seen', e.isIntersecting)));
gips.forEach((g) => seen.observe(g));

/** all visible eyes look at a place on the screen */
const look = (x, y) => {
  if (calm.matches) return;
  const spots = gips.filter((g) => g.matches('.seen')).map((g) => [g, g.getBoundingClientRect()]);
  for (const [g, box] of spots) {
    const dx = x - (box.left + box.width / 2);
    const dy = y - (box.top + box.height * 0.47);
    const far = Math.hypot(dx, dy) || 1;
    const move = Math.min(18, far / 6);
    g.style.setProperty('--x', `${(dx / far) * move}px`);
    g.style.setProperty('--y', `${(dy / far) * move}px`);
  }
};
const lookAt = (el) => {
  const box = el.getBoundingClientRect();
  look(box.left + box.width / 2, box.top + box.height / 2);
};
let frame = 0;
let bored = 0;
addEventListener('pointermove', (e) => {
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; look(e.clientX, e.clientY); });
  clearTimeout(bored);
  bored = setTimeout(() => gips.forEach((g) => ['--x', '--y'].forEach((v) => g.style.removeProperty(v))), 2500); // back to cross-eyed
}, { passive: true });

/** the lens goes over each item and shows what ChatGPT did with it; a newer call stops an older one */
const WORDS = { cited: 'Cited', linked: 'Linked', found: 'Not used' };
const runs = new WeakMap();
const inspect = async (gip, items, size = 0.8) => {
  if (calm.matches) return items.forEach((i) => i.classList.remove('unread'));
  const run = {};
  runs.set(gip, run);
  const lens = gip.querySelector('.lens');
  const word = gip.querySelector('.word');
  for (const item of items) {
    const target = item.querySelector('.state');
    const box = target.getBoundingClientRect();
    const to = new DOMPoint(box.left + box.width / 2, box.top + box.height / 2).matrixTransform(lens.parentNode.getScreenCTM().inverse());
    gip.classList.add('away');
    gip.classList.remove('reading');
    lens.style.transform = `translate(${to.x - 326}px, ${to.y - 240}px) scale(${size})`;
    lookAt(target);
    await wait(560);
    if (runs.get(gip) !== run) return;
    word.textContent = WORDS[item.dataset.state];
    word.setAttribute('class', `word ${item.dataset.state}`);
    gip.classList.add('reading');
    item.classList.remove('unread');
    await wait(620);
    if (runs.get(gip) !== run) return;
  }
  home(gip);
};
const home = (gip) => {
  runs.delete(gip);
  gip.querySelector('.lens').style.transform = '';
  gip.classList.remove('away', 'reading');
};

const LINES = ['Blep.', 'That tickles.', 'I was reading.', 'Still free.', 'Found you. Cited.'];
const SHY = ['I saw nothing.', 'Not looking.', 'Your chats? What chats?'];
gips.forEach((gip) => {
  const bubble = gip.querySelector('.bubble');
  const shy = gip.matches('.shy');
  let n = 0;
  let timer = 0;
  gip.querySelector('.poke').addEventListener('click', () => {
    const lines = shy ? SHY : LINES;
    bubble.textContent = lines[n++ % lines.length];
    replay(gip, 'blep');
    if (shy) gip.classList.add('awake');
    clearTimeout(timer);
    timer = setTimeout(() => { bubble.textContent = ''; gip.classList.remove('awake'); }, 1800);
  });
});

// ---------------- sound ----------------
const sound = new Audio('assets/gipidy.mp3');
sound.preload = 'auto';
all('.hero .btn, .poke').forEach((b) => b.addEventListener('click', () => { // "Add to Chrome" at the top, and every mascot
  sound.currentTime = 0; // a fast second click starts it again
  sound.play().catch(() => {}); // the page is fine without it
}));

// ---------------- hero ----------------
const hero = document.querySelector('.gip.hero');
const cards = all('.card button');
cards.forEach((card) => {
  if (!calm.matches) card.classList.add('unread');
  const read = () => inspect(hero, [card], 0.85);
  card.addEventListener('click', read);
  card.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') read(); });
});
// Reads the three cards once. If the visitor interrupts, the rest is shown at the end.
wait(900).then(() => inspect(hero, cards.filter((c) => c.matches('.unread')), 0.85));
setTimeout(() => cards.forEach((c) => c.classList.remove('unread')), 6000);

// ---------------- features ----------------
const features = all('.feature');
const views = features.map((f) => f.querySelector('.view'));
const tabs = all('[role="tab"]');
const tour = document.querySelector('.tour');
// Each feature title opens its feature. Without JS they are plain titles and all are open.
const heads = features.map((f) => {
  const title = f.querySelector('h3');
  const button = document.createElement('button');
  button.type = 'button';
  button.append(...title.childNodes);
  title.append(button);
  return button;
});
let here = -1;

const enter = {
  pages: (view) => {
    const rows = all('.pages li:not([hidden])', view).slice(0, 4);
    if (view.dataset.done || calm.matches) return;
    view.dataset.done = 'yes';
    rows.forEach((r) => r.classList.add('unread'));
    wait(500).then(() => features[here].dataset.tab === 'pages' && inspect(perch, rows, wide.matches ? 0.75 : 0.7)).finally(() => rows.forEach((r) => r.classList.remove('unread')));
  },
  map: () => layMap(),
  next: () => replay(perch, 'blep'),
};
const activate = (i) => {
  if (i === here) return;
  here = i;
  const name = features[i].dataset.tab;
  features.forEach((f, k) => { f.classList.toggle('is-here', k === i); heads[k].setAttribute('aria-expanded', String(k === i)); });
  tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === i)); t.tabIndex = k === i ? 0 : -1; });
  if (wide.matches) {
    views.forEach((v, k) => { v.hidden = k !== i; });
    $('panel-view').scrollTop = 0;
    $('panel-foot').hidden = /ask|all/.test(name); // as in the real panel
  } else {
    views[i].append(perch);
    replay(perch, 'pop');
  }
  home(perch);
  perch.dataset.pose = name;
  replay(views[i], 'play');
  enter[name]?.(views[i]);
};
// The first view plays when the visitor gets there, not before.
new IntersectionObserver(([e], watch) => {
  if (!e.isIntersecting) return;
  watch.disconnect();
  replay(views[here], 'play');
}, { threshold: 0.2 }).observe(tour);

/** wide screens: one panel next to the list. Small screens: each view under its own text. */
const arrange = () => {
  const on = wide.matches;
  tour.classList.toggle('toured', on);
  $('stage').hidden = !on;
  views.forEach((view, i) => {
    (on ? $('panel-view') : features[i].querySelector('.fold-in')).append(view);
    view.hidden = false;
    if (on) { view.setAttribute('role', 'tabpanel'); view.setAttribute('aria-labelledby', tabs[i].id); view.tabIndex = 0; }
    else ['role', 'aria-labelledby', 'tabindex'].forEach((a) => view.removeAttribute(a));
  });
  if (on) $('stage').append(perch);
  const i = Math.max(here, 0);
  here = -1;
  activate(i);
};
wide.addEventListener('change', arrange);

heads.forEach((head, i) => head.addEventListener('click', () => {
  activate(i);
  // On a phone the feature above has closed, so this title can be off the screen now.
  if (!wide.matches) features[i].scrollIntoView({ block: 'start', behavior: 'instant' });
}));
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => activate(i));
  tab.addEventListener('keydown', ({ key }) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[key];
    if (!step) return;
    const next = (i + step + tabs.length) % tabs.length;
    activate(next);
    tabs[next].focus();
  });
});

/** one pressed button in a group */
const press = (buttons, onPress) => buttons.forEach((b) => b.addEventListener('click', () => {
  buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  onPress(b);
}));
press(all('.filter button'), (b) => {
  home(perch);
  all('.pages li').forEach((row) => {
    row.classList.remove('unread');
    row.hidden = b.dataset.kind !== 'all' && row.dataset.state !== b.dataset.kind;
  });
});
press(all('.results button'), (b) => {
  all('.step').forEach((s) => s.classList.toggle('is-on', s.dataset.result === b.dataset.result));
  replay($('view-next'), 'play');
  if (b.dataset.result === 'cited') replay(perch, 'blep');
});

all('[data-format]').forEach((a) => a.addEventListener('click', () => { $(`x-${a.dataset.format}`).checked = true; }));

// ---------------- map ----------------
const map = $('map-box');
const nodes = new Map(all('.node').map((n) => [n.dataset.id, n]));
const lines = [...nodes].flatMap(([a, n]) => (n.dataset.to ?? '').split(' ').filter(Boolean).map((b) => {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('pathLength', '1');
  path.classList.toggle('late', !/^s/.test(a));
  map.querySelector('svg').append(path);
  return { a, b, path };
}));
const layMap = () => {
  const box = map.getBoundingClientRect();
  if (!box.width) return;
  for (const { a, b, path } of lines) {
    const from = nodes.get(a).getBoundingClientRect();
    const to = nodes.get(b).getBoundingClientRect();
    if (!from.width || !to.width) { path.setAttribute('d', ''); continue; }
    const [x1, y1, x2, y2] = [from.right - box.left, from.top + from.height / 2 - box.top, to.left - box.left, to.top + to.height / 2 - box.top];
    const mid = (x1 + x2) / 2;
    path.setAttribute('d', `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`);
  }
};
let chosen = null;
const START = $('map-detail').textContent;
const pickNode = (id) => {
  chosen = id === chosen ? null : id;
  const ahead = new Set([chosen]);
  const back = new Set([chosen]);
  for (let i = 0; i < 2; i++) for (const { a, b } of lines) { if (ahead.has(a)) ahead.add(b); if (back.has(b)) back.add(a); }
  nodes.forEach((n, key) => {
    n.classList.toggle('is-on', ahead.has(key) || back.has(key));
    n.setAttribute('aria-pressed', String(key === chosen));
  });
  lines.forEach(({ a, b, path }) => {
    const on = (ahead.has(a) && ahead.has(b)) || (back.has(a) && back.has(b));
    path.classList.toggle('is-on', on);
    if (on) path.parentNode.append(path); // over the grey ones; it also draws itself again
  });
  map.classList.toggle('has-choice', chosen != null);
  $('map-detail').textContent = chosen ? nodes.get(chosen).dataset.detail : START;
  if (chosen) lookAt(nodes.get(chosen));
};
nodes.forEach((n, id) => n.addEventListener('click', () => pickNode(id)));
$('unused').addEventListener('change', (e) => {
  map.classList.toggle('has-unused', e.target.checked);
  if (!e.target.checked && nodes.get(chosen)?.matches('.is-unused')) pickNode(chosen);
  layMap();
});
new ResizeObserver(layMap).observe(map);

// ---------------- ask ----------------
$('ask-run').addEventListener('click', async ({ currentTarget: button }) => {
  const rows = all('.asked li');
  const say = (text) => { $('ask-status').textContent = text; };
  let good = 0;
  button.disabled = true;
  rows.forEach((r) => r.classList.add('waiting'));
  const count = () => { $('ask-lead').textContent = `You are in ${good} of 3 answers.`; $('ask-you').textContent = `In ${good} of 3`; };
  count();
  for (const [i, row] of rows.entries()) {
    say(`${i + 1} of ${rows.length}`);
    lookAt(row);
    await wait(calm.matches ? 300 : 1000);
    row.classList.remove('waiting');
    if (row.querySelector('.good')) { good += 1; replay(perch, 'blep'); }
    count();
  }
  say('Done. 3 questions asked.');
  button.disabled = false;
});

// ---------------- copy ----------------
$('copy-cmd').addEventListener('click', async ({ currentTarget: button }) => {
  try {
    await navigator.clipboard.writeText($('cmd').textContent);
    button.textContent = 'Copied';
  } catch {
    getSelection().selectAllChildren($('cmd'));
    button.textContent = 'Selected';
  }
  setTimeout(() => { button.textContent = 'Copy'; }, 1800);
});

arrange();
