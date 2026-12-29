// Ready questions, filled with the user's product, and the run that asks them one after another.
(function (root) {
  const MOST = 30; // questions in one run
  const READY = [
    'What is the best {what}?',
    'What is the best {what} for {who}?',
    'Is there a free {what} for {who}?',
    'How can I {job}?',
    'Which tool should I use to {job}?',
    'What are the best alternatives to {competitor}?',
    'What is {product}?',
    'Is {product} ({site}) a good {what}?',
    'How much does {product} cost, and what are its limits?',
    '{product} or {competitor}: which is better for {who}?',
  ].join('\n');

  /** puts the product into the questions; a line with {competitor} becomes one question for each of them */
  const fill = (text, product) => {
    const values = { ...product, competitor: String(product.competitor ?? '').split(',').map((s) => s.trim()).filter(Boolean) };
    const questions = new Set();
    const missing = new Set();
    let waiting = 0;
    for (const line of text.split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))) {
      const empty = [...line.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).filter((name) => !values[name]?.length);
      if (empty.length) {
        waiting += 1;
        empty.forEach((name) => missing.add(name));
        continue;
      }
      for (const competitor of line.includes('{competitor}') ? values.competitor : ['']) {
        questions.add(line.replace(/\{(\w+)\}/g, (_, name) => (name === 'competitor' ? competitor : values[name])));
      }
    }
    return { questions: [...questions], waiting, missing: [...missing] };
  };

  // ---------------- the browser part ----------------
  const HOME = 'https://chatgpt.com/';
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const send = async (tab, message) => {
    const answer = await chrome.tabs.sendMessage(tab, message);
    if (answer?.error) throw new Error(answer.error);
    return answer;
  };
  const ping = (tab) => send(tab, { do: 'ping' }).catch(() => null);
  /** waits until the tab shows a new page that listens */
  const ready = async (tab, old) => {
    for (let i = 0; i < 80; i++) {
      const page = await ping(tab);
      if (page && page.born !== old) return page.born;
      await wait(400);
    }
    throw new Error('ChatGPT did not open.');
  };
  /** the tab stays in front, because Chrome slows hidden pages down and the question would not be sent */
  const newTab = async (url) => {
    if (await chrome.tabs.getCurrent()) return (await chrome.windows.create({ url, width: 1000, height: 800 })).tabs[0].id;
    return (await chrome.tabs.create({ url, active: true })).id;
  };

  /** asks each question in a new chat; stops at the first problem, so it never works against a limit */
  const askAll = async (questions, { temporary, onStart, onDone, job }) => {
    const url = temporary ? `${HOME}?temporary-chat=true` : HOME;
    job.tab = await newTab(url);
    let born = await ready(job.tab);
    for (const [i, question] of questions.entries()) {
      if (i) {
        for (let left = 6000 + Math.random() * 4000; left > 0 && !job.stopped; left -= 250) await wait(250);
        if (job.stopped) return;
        await chrome.tabs.update(job.tab, { url });
        born = await ready(job.tab, born);
      }
      if (job.stopped) return;
      onStart(question, i);
      try {
        await send(job.tab, { do: 'ask', question });
      } catch (error) {
        // The page can reload itself while it starts. Ask again only when no chat was made.
        if (!/message channel|Receiving end/.test(error.message)) throw error;
        born = await ready(job.tab, born);
        if ((await ping(job.tab))?.inChat) throw error;
        await send(job.tab, { do: 'ask', question });
      }
      await onDone(question);
    }
  };

  root.GipidyAsk = { MOST, READY, fill, askAll, send };
})(globalThis);
