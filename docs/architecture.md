# Architecture

The plugin runs code in two places. The plugin code runs in Obsidian, with full access to your computer. Page functions run inside the panel's web page, Gemini Notebook, with no access to your computer. The plugin code starts each page function and gets its result back. Nothing else crosses between the two.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/plugin-container-dark.svg">
  <img alt="Container diagram for the NotebookLM plugin" src="diagrams/plugin-container.svg">
</picture>

All code is in `main.js`, in four parts:

| Part | Lines in `main.js` | What it holds |
|---|---|---|
| Settings in code | `ORIGIN` to `PANEL_CSS` | The site address, the storage name for the sign-in, the notebook id pattern, the zoom limits, and CSS for the panel. |
| Page functions | `pageInfo` to `pageFillAndInsert` | Functions that run inside the page. |
| Helpers | `isPanelUrl`, `notebookUrl`, `stripFrontmatter` | Address checks and note text. |
| Obsidian parts | `NotebookView`, `NotebookPicker`, `NotebookLMPlugin` | The panel, the picker, and the commands. |

## The panel

`NotebookView` is the panel. It holds a webview, Electron's embedded browser, with these settings:

- `src` is `https://notebook.google.com/`.
- `partition` is `persist:notebooklm`. Electron keeps the sign-in in this storage between restarts, apart from your normal browser.
- `allowpopups` is on, because Google sign-in can open a popup.

Obsidian runs every webview sandboxed, without Node. So a page function can't reach your files, and the page can't send messages to the plugin. The plugin reads results only as the return values of page functions.

The panel has two methods for the rest of the plugin:

- `go(url)` loads an address. It refuses any address outside `https://notebook.google.com`. It ignores a failed load, because a redirect stops the first load. The callers check the page state after it.
- `run(fn, ...args)` runs a page function. It sends the function's source text, and passes each argument through `JSON.stringify`. It returns the function's result, and waits for it when the result is a promise. It throws when the page reloads while the function runs.

On each page load, the panel adds `PANEL_CSS` to the page. This CSS puts Gemini Notebook's dialogs and menus on top of the page, with a solid background. Without it, they draw behind the page text in Obsidian.

## Zoom and full screen

Gemini Notebook has two layouts. Below 1050 CSS pixels it shows a narrow layout with Sources, Chat and Studio tabs. At 1050 pixels and over it shows the wide layout, as in a normal browser window. When the page width crosses 1050 pixels, the site removes the video player and builds a new one, so the video loads again.

Full screen makes the page as wide as the screen. In the narrow layout this crosses 1050 pixels, so the site rebuilds the player during full screen. Chromium then ends full screen, because the full-screen element left the page.

So the panel keeps the page in the wide layout. `fitZoom` sets the page zoom to the panel width divided by 1080 (`WIDE_LAYOUT_MIN` plus a margin), at most 100%. A `ResizeObserver` calls it again each time the panel changes size. For a panel of 1029 pixels the zoom is about 95%. Full screen then stays in the wide layout, and the video keeps playing, as on the website. The plugin does not change full screen itself.

Below 70% zoom (`MIN_ZOOM`, a panel narrower than about 750 pixels) text gets too small, so the panel keeps 100% and the narrow layout. In that layout full screen ends at once. Make the panel wider to use full screen.

Full screen fills the Obsidian window, not the whole Mac screen.

## Page functions

A page function must hold all its code inside itself, because the panel receives only its source text. Each one is short, so that a page reload during the call is rare.

| Function | What it does | Changes the notebook |
|---|---|---|
| `pageInfo` | Returns the page state: the path, the sign-in, an open dialog, the "Copied text" button, the paste box. | No |
| `pageListNotebooks` | Calls Gemini Notebook's own list call, `wXbhsf`, and returns each notebook's id and title. | No |
| `pageClickNewNotebook` | Presses **New notebook**. | Yes |
| `pageClickCopiedText` | Presses **Copied text** in the Add sources dialog. | No |
| `pageFillAndInsert` | Puts the text in the paste box and presses **Insert**. | Yes |

`pageListNotebooks` finds the id and the title by their form, not by their place in the list: the id is the field that looks like a notebook id, and the title is the first other text. Google changed the order of these fields once.

The paste box is the textarea labeled "Pasted text". The Add sources dialog has another textarea, the web search box, so the plugin never takes the first textarea it finds.

## A send

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/add-source-sequence-dark.svg">
  <img alt="Send a note to a notebook" src="diagrams/add-source-sequence.svg">
</picture>

1. A command or a menu item gives `sendFiles` the notes, or gives `pickAndSend` the selection.
2. `sendFiles` reads each note and removes its frontmatter.
3. `pickAndSend` opens the panel, waits for the sign-in, runs `pageListNotebooks`, and shows the picker.
4. `sendTo` sets the busy flag, and `pickAndSend` refuses a new send while the flag is set. For **+ New notebook**, `sendTo` calls `createNotebook` first.
5. `sendTo` calls `addSource` for each note, with the text `# <note name>` and then the note.
6. `addSource` runs the steps below. It reads `pageInfo` between steps.

| Step | Waits up to | Retried |
|---|---|---|
| Load `/notebook/<id>?addSource=true`, which opens the Add sources dialog. | 30 s for the "Copied text" button | Yes: only `pageInfo` repeats |
| Press **Copied text**. | 10 s for the paste box | Yes: only `pageInfo` repeats |
| Fill the paste box and press **Insert**. | 5 s for **Insert** to turn on | No: a retry could add the note twice |
| Wait until the paste box closes. | 30 s | Yes: only `pageInfo` repeats |

Each step returns `{ ok, step, error }`. On a failure, `sendTo` shows a notice with the step and the error, and stops the batch.

## Diagnostics

`record` keeps the result of the last action. **Write diagnostics** writes `diagnostics.json` in the plugin folder with:

- the plugin version and Obsidian's API version,
- whether the panel is open, and its address,
- the result of `pageInfo`,
- the result of `pageListNotebooks`, as a count of notebooks or an error,
- the last action.

The file holds no note text and no sign-in token. Writing it runs the list call once.

## Security rules

- The plugin opens only addresses on `https://notebook.google.com`. `notebookUrl` accepts only an id in the notebook id form.
- `run` never joins strings into code. Each argument goes through `JSON.stringify`.
- Text from Gemini Notebook, such as a notebook title, is shown only as text. The plugin has no `innerHTML`.

## What the plugin depends on

These are parts of Gemini Notebook that Google does not document. When one changes, the step that uses it fails, and `diagnostics.json` shows which step.

| Dependency | Used by |
|---|---|
| The sign-in token `WIZ_global_data.SNlM0e` | `pageInfo`, `pageListNotebooks` |
| The list call `wXbhsf` on `/_/LabsTailwindUi/data/batchexecute` | `pageListNotebooks` |
| `?addSource=true` opens the Add sources dialog | `addSource` |
| The English labels "Copied text", "Insert", "New notebook" | the page functions |
| The paste box labeled "Pasted text" | `pageInfo`, `pageFillAndInsert` |
| A new notebook opens at `/notebook/<id>` | `createNotebook` |
| Angular Material class names in `PANEL_CSS` | the panel |
| The layout switch at `(max-width: 1050px)` | `WIDE_LAYOUT_MIN`, `fitZoom` |

## Tests

The project has no automated tests. The plugin code needs the Obsidian API, and the page functions need the live Gemini Notebook site.
