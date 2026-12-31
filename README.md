![Gipidy: see what ChatGPT searched, and which pages it used](docs/banner.png)

# Gipidy

A free, open-source Chrome extension that shows ChatGPT's web search queries, the pages it found and which ones it cited. It helps you get your product into AI answers.

**[Add to Chrome](https://chromewebstore.google.com/detail/gipidy-aeo-insights-from/fdbgmpcghliclmdjijpdooljkeihpjka)** · [Website](https://www.gipidy.store/)

- **See its searches:** the exact search queries ChatGPT used. Copy them, or export CSV and JSON.
- **See its sources:** the pages it cited, linked or did not use.
- **See how you did:** add your site and check every answer.
- **Know what to do next:** clear steps and a ready prompt for your AI agent.

## Install

[Add Gipidy to Chrome](https://chromewebstore.google.com/detail/gipidy-aeo-insights-from/fdbgmpcghliclmdjijpdooljkeihpjka), reload ChatGPT and click the Gipidy button.

### From the code

1. Choose **Code → Download ZIP** on this page and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the **`extension`** folder inside `gipidy-main`.
4. Reload ChatGPT and click the Gipidy button.

> "Manifest file is missing"? You picked the outer folder. Pick `extension` inside it.

## Use

1. Ask ChatGPT something, or open an old chat.
2. Add your site and product name in the panel.
3. Open **What next** and follow the steps.

| Your result | What it means | What to do |
|---|---|---|
| Not found | ChatGPT did not see you | Use its search words on your page, if they are true for you |
| Found, but not used | It chose other pages | Compare your first lines with theirs |
| Named, without a source | It knows you, but shows no page | Write one clear page that answers the question |
| Cited or linked | It used your page | Keep that text, and test another question |

One chat can be chance. Test about 10 questions, and test them again after a week or two.

## AEO skill (optional)

Let Claude Code, Codex or another agent do the work with you:

```sh
npx skills add Somraj-234/gipidy -g
```

Then type `/aeo` in the folder of your site. It also works without the extension.

## Privacy

- Your chats and results stay in your browser. Nothing is sent to us or anyone else.
- Gipidy works only on `chatgpt.com`. It uses your sign-in to read the open chat, and does not save it.
- **All chats → Delete all** removes the saved answers. Removing the extension removes everything.

## Good to know

- Sign in to ChatGPT to see its search words. If they are missing, press **Read again**.
- **Ask** sends your questions to ChatGPT for you. OpenAI's terms do not allow automatic collecting of answers, so using it is your decision.

## Develop

Plain JavaScript, no build. Run the tests with `node --test`.

[MIT licence](LICENSE). Gipidy is not connected to OpenAI.
