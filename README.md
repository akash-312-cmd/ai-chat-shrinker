# AI Chat Shrinker

A Chrome extension that folds long assistant replies on supported AI chat websites and remembers each conversation’s fold state.

## Features

- Fold or expand individual assistant replies.
- Collapse or expand detected replies in a conversation.
- Restore saved fold states after a reload.
- Keep fold states separate between conversations.
- Fold image-only and media-only assistant replies.

## Supported websites

- ChatGPT
- Claude
- Gemini
- DeepSeek
- Perplexity

## Install in Chrome

1. Download the latest extension ZIP from the repository’s **Releases** page.
2. Extract the ZIP to a folder on your computer.
3. Open `chrome://extensions` in Chrome.
4. Turn on **Developer mode**.
5. Click **Load unpacked**.
6. Select the extracted folder that contains `manifest.json`.

To update, download and extract the newer release, then use **Reload** on the extension card or load the updated folder. Keep your existing extension installation when possible so Chrome can retain its stored preferences.

## Project structure

- `manifest.json` — Chrome extension manifest.
- `src/` — content script, site adapters, and styles.
- `popup/` — extension popup interface.
- `icons/` — extension icons.

## Version

2.4.0
