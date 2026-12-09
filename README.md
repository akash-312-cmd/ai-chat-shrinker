# AI Chat Shrinker

A Chrome extension that folds long assistant replies on supported AI chat websites, making conversations easier to read and navigate.

## Download

**[Download the latest release](https://github.com/akash-312-cmd/ai-chat-shrinker/releases/latest)**

1. Open the latest release.
2. Scroll to the **Assets** section.
3. Download the file named `ai-chat-shrinker-cws-2.4.0.zip` (or the equivalent ZIP in a newer release).
4. Extract the downloaded ZIP.

**Note:** Download the named extension ZIP under Assets, not GitHub's automatically generated "Source code" ZIP.

## Features

- Fold or expand individual assistant replies.
- Collapse or expand all detected replies in a conversation.
- Remember folded replies separately for each conversation.
- Restore saved fold states after reloading the page.
- Support image-only and media-only assistant replies.
- Automatically fold older replies while keeping the newest reply expanded.
- Adjust the collapsed preview length.
- Enable or disable the floating quick-action bar.
- Enable or disable the extension on individual websites.

## Supported Websites

- ChatGPT
- Claude
- Gemini
- DeepSeek
- Perplexity

## Installation

AI Chat Shrinker is currently distributed through GitHub and requires manual installation.

1. Download and extract the latest extension ZIP.
2. Open Google Chrome.
3. Navigate to `chrome://extensions`.
4. Enable **Developer mode** using the toggle in the top-right corner.
5. Click **Load unpacked**.
6. Select the extracted folder containing `manifest.json`.
7. Open a supported AI chat website and start using the extension.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Alt + S` | Fold or expand hovered/latest reply |
| `Alt + C` | Collapse all replies |
| `Alt + E` | Expand all replies |

## Updating

1. Download the latest release ZIP.
2. Extract the new files.
3. Replace the files in your existing extension folder.
4. Open `chrome://extensions`.
5. Click **Reload** on AI Chat Shrinker.

Keep the existing extension installation and folder location when updating to help preserve saved preferences and fold states.

## Project Structure

```text
ai-chat-shrinker/
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── src/
│   ├── adapters.js
│   ├── content.js
│   └── styles.css
├── manifest.json
└── README.md
