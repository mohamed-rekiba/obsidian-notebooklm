# NotebookLM for Obsidian

**What it is.** An Obsidian plugin that shows Gemini Notebook (Google's notebook site, first called NotebookLM) in a side panel, and sends your notes to a notebook as sources.

**Why it exists.** To ask Gemini about your notes, each note must be a source in a notebook. Without the plugin you copy each note, open the notebook, choose "Copied text", and paste. The plugin does those steps for you, from Obsidian.

**How to start.**

1. Copy `main.js`, `manifest.json`, and `styles.css` into `<your vault>/.obsidian/plugins/notebooklm/`.
2. In Obsidian, open Settings → Community plugins, and turn on **NotebookLM**.
3. Select the book icon in the ribbon. The panel opens Gemini Notebook. Sign in with your Google account.
4. Open a note, open the command palette, and run **NotebookLM: Send current note**.
5. Choose a notebook in the picker. The plugin adds the note as a source and shows "added 1 note".

**When to use it.** Use it when you keep study or research notes in Obsidian and want Gemini to answer from them. Do not use it for notes that must stay on your computer: a send gives the note's text to Google.

## Commands

| Command or menu item | What it does |
|---|---|
| **Open panel**, or the book icon in the ribbon | Opens the panel on Gemini Notebook. |
| **Send current note** | Sends the open note to a notebook that you choose in the picker. |
| **Send selection** | Sends the selected text. Its source title is the note name with "(selection)". |
| **Send to NotebookLM**, in the right-click menu of a note | Sends that note. |
| **Send N notes to NotebookLM**, in the right-click menu of several selected notes | Sends each note, one after another, to one notebook. |
| **Write diagnostics** | Writes `diagnostics.json` in the plugin folder, for a report when a send fails. |

The picker lists your notebooks, and **+ New notebook** at the top. Gemini Notebook names a new notebook itself.

## What a source looks like

The plugin adds each note as one "Copied text" source:

- The first line is `# <note name>`. Gemini Notebook uses it as the source title.
- The rest is the note's Markdown, without its frontmatter.
- Wiki links such as `[[Other note]]` stay as plain text. The plugin does not send linked notes or images.

## Privacy and network use

- The plugin opens only addresses on `https://notebook.google.com`. Inside the panel, Gemini Notebook and Google sign-in load their own Google pages, as in a browser.
- A note leaves your computer only when you send it. Gemini Notebook then stores it in your Google account.
- The panel keeps your sign-in in its own storage, apart from your normal browser.
- The plugin collects no usage data.
- `diagnostics.json` holds the panel's address, the page state, and the result of the last action. It holds no note text and no sign-in token.

## Limits

- Desktop only: the panel needs Electron, the program that runs Obsidian on a computer.
- The plugin drives Gemini Notebook's own pages. When Google changes those pages, a send can fail until the plugin is updated. Run **Write diagnostics** and read `diagnostics.json` to see which step failed.
- The plugin finds the buttons by their English labels, so Gemini Notebook must show English.
- In a batch, the first failed note stops the send. The notes before it stay added.
- Creating a notebook with **+ New notebook** is not tested yet.
- Tested with Obsidian 1.15.1 on macOS.

## How it works

The panel is an Electron webview, an embedded browser, with your sign-in. The plugin opens pages in it and runs small page functions inside the page: one reads your list of notebooks, the others fill the Copied text dialog and press **Insert**. [docs/architecture.md](docs/architecture.md) explains each part.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/plugin-container-dark.svg">
  <img alt="Container diagram for the NotebookLM plugin" src="docs/diagrams/plugin-container.svg">
</picture>

## Development

The plugin is one hand-written file, `main.js`, with no build step and no dependencies.

1. Edit `main.js`.
2. Copy `main.js`, `manifest.json`, and `styles.css` into the plugin folder of a test vault.
3. In Obsidian, run **Reload app without saving** from the command palette. Obsidian keeps the old code until it reloads the plugin.
4. Send a note to a test notebook.

To check a page function without adding a source, open `https://notebook.google.com` in a desktop browser and run the function in the browser's console. Stop before the step that presses **Insert**.

The diagrams are JSON specs in `docs/diagrams/src`, drawn as SVG with the Tollgate diagram skill.

The project has no automated tests.

## License

MIT. See [LICENSE](LICENSE).
