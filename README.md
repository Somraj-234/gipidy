# Gipidy: AEO insights from ChatGPT

A small Chrome extension that shows how ChatGPT found its answer: what it searched, which pages it found, which ones it used, and what you can do to be one of them.

<img src="docs/panel.png" width="400" alt="The What next tab: ChatGPT saw your page but chose others, with three steps, words to check and the sites it used" />

## Install

1. On this page choose **Code → Download ZIP** and unzip it into a folder you will keep.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked**, open the unzipped `gipidy-main` folder, and pick the **`extension`** folder inside it. If Chrome says "Manifest file is missing", you picked the outer folder.
4. Reload your ChatGPT tab and click the Gipidy button.

It should also work in other Chromium browsers with a side panel, version 116 or newer.

## Use

1. Ask ChatGPT something, or open an old chat. The panel reads that one chat.
2. Add your site and product name to see how you did.
3. Open **What next**, copy the prompt, and paste it into Claude Code, Codex or Cursor in the folder of your site.

| Tab | What it shows |
|---|---|
| Search | The words it searched, how you did, and what it did step by step |
| Pages | Every page it found: cited, linked or not used |
| Map | Which search led to which page, and to which part of the answer |
| What next | What to improve, and a ready prompt for your agent, with or without the AEO skill |
| Ask | Asks ChatGPT your own list of questions and keeps the results over time |
| All chats | The sites and names it uses most, over all saved answers |

## How to read the result

| You are | It means | Do this |
|---|---|---|
| Not found | ChatGPT never saw you | Use its search words in your title and first lines, and get listed on the sites it used |
| Found, but not used | It saw you and chose others | Compare your first lines with the pages it used |
| Named, without a source | It knows you, but shows no page | Write one clear page that answers the question |
| Cited or linked | It used your page | Leave that text alone, and test another question |

One chat can be chance. Ask about 10 questions, change one or two things, and ask them again after a week or two.

## AEO skill (optional)

[`skills/aeo`](skills/aeo/SKILL.md) lets Claude Code, Codex and other agents do the whole job: write the questions, read the results, find the cause, and suggest changes to your site.

```sh
npx skills add Somraj-234/gipidy -g
```

Then say `/aeo` or "improve our AEO" in the folder of your site. It suggests Gipidy to get the data, and it also works without it. Or press **Use the AEO skill** in **What next** and paste.

## Privacy

- Your data stays in your browser. The extension talks only to ChatGPT: no server, no tracking.
- It uses your ChatGPT sign-in only to read the open chat. It does not save it.
- **JSON** and **Raw** files hold your chat. Look at them before you share them.

## Good to know

- Signed-out chats do not include the search words. In a signed-in chat, press **Read again** if they are missing.
- **Ask** sends at most 30 questions in one run, and they count toward your ChatGPT limits. OpenAI's terms do not allow automatic collecting of answers, so using it is your decision.
- ChatGPT can change its format at any time. Then `extension/parse.js` needs an update.

## Develop

Plain JavaScript, no packages and no build. Run the tests with `node --test` (Node.js 22 or newer).

[MIT licence](LICENSE). The Open Runde font has its own [licence](extension/fonts/LICENSE.txt). Not connected to OpenAI.
