/*
 * NotebookLM for Obsidian.
 *
 * Shows Gemini Notebook (notebook.google.com) in a side panel and adds notes
 * to a notebook as "Copied text" sources. Hand-written: no build step.
 *
 * Security rules for this file:
 * - The panel loads only URLs that start with ORIGIN.
 * - Code sent to the page is a function from this file. Each argument goes
 *   through JSON.stringify. No string is ever spliced into code.
 * - Text from the site is shown only as text, never as HTML.
 */
'use strict';

const obsidian = require('obsidian');
const { Plugin, ItemView, FuzzySuggestModal, Notice, TFile } = obsidian;

const ORIGIN = 'https://notebook.google.com';
const VIEW_TYPE = 'notebooklm-view';
const PARTITION = 'persist:notebooklm'; // Keeps the Google sign-in between restarts.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Below this width in CSS pixels, Gemini Notebook shows a narrow layout with
// tabs. A side panel is usually that narrow. Full screen makes the page wide,
// so the site switches layout and rebuilds the video player, and Chromium
// ends full screen because the full-screen element left the page. The panel
// therefore zooms the page out to stay in the wide layout, where full screen
// works as on the website. Taken from the site's "(max-width: 1050px)" rule.
const WIDE_LAYOUT_MIN = 1050;
const MIN_ZOOM = 0.7; // Below this, text is too small: the panel keeps 100%.
const NOTEBOOK_PATH = /^\/notebook\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

// Added to the panel's page on each load. Inside Obsidian (Chromium 150) the
// site's dialogs and menus draw behind the page and without a background.
const PANEL_CSS = `
.cdk-overlay-container { z-index: 2147483000 !important; }
body.dark-theme .mat-mdc-dialog-surface,
body.dark-theme .mat-mdc-menu-panel,
body.dark-theme .mat-mdc-select-panel,
body.dark-theme .mat-mdc-autocomplete-panel,
body.dark-theme .mat-bottom-sheet-container { background-color: #1f1f1f !important; }
body:not(.dark-theme) .mat-mdc-dialog-surface,
body:not(.dark-theme) .mat-mdc-menu-panel,
body:not(.dark-theme) .mat-mdc-select-panel,
body:not(.dark-theme) .mat-mdc-autocomplete-panel,
body:not(.dark-theme) .mat-bottom-sheet-container { background-color: #ffffff !important; }
.mat-mdc-dialog-surface { border-radius: 28px !important; }
`;

/* ------------------------------------------------------------------------ */
/* Functions that run inside the page. Each must be self-contained.          */
/* ------------------------------------------------------------------------ */

function pageInfo() {
  const wiz = window.WIZ_global_data;
  return {
    host: location.host,
    path: location.pathname,
    readyState: document.readyState,
    signedIn: !!(wiz && wiz.SNlM0e), // Session token present. The value is never returned.
    dialogOpen: !!document.querySelector('mat-dialog-container, [role="dialog"]'),
    copiedTextButton: Array.from(document.querySelectorAll('mat-dialog-container button, [role="dialog"] button'))
      .some((b) => /copied text/i.test(b.textContent || '')),
    // The paste box only. The first dialog also has a textarea: the web search box.
    textBox: !!document.querySelector('textarea[aria-label="Pasted text"], textarea[placeholder="Paste text here"]'),
  };
}

async function pageListNotebooks() {
  const wiz = window.WIZ_global_data;
  const at = wiz && wiz.SNlM0e;
  if (!at) return { ok: false, error: 'Not signed in: the page has no session token.' };
  const rpcId = 'wXbhsf';
  const body = new URLSearchParams({
    'f.req': JSON.stringify([[[rpcId, JSON.stringify([null, 1, null, [2]]), null, 'generic']]]),
    at,
  });
  const res = await fetch('/_/LabsTailwindUi/data/batchexecute?rpcids=' + rpcId + '&source-path=%2F&rt=c', {
    method: 'POST',
    body,
    credentials: 'include',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
  });
  if (!res.ok) return { ok: false, error: 'List call failed: HTTP ' + res.status };
  const text = await res.text();
  let payload = null;
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch (e) { continue; }
    if (!Array.isArray(row)) continue;
    for (const entry of row) {
      if (Array.isArray(entry) && entry[0] === 'wrb.fr' && entry[1] === rpcId && typeof entry[2] === 'string') {
        payload = entry[2];
      }
    }
  }
  if (!payload) return { ok: false, error: 'List call returned an unknown format.' };
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const data = JSON.parse(payload);
  const rows = Array.isArray(data) && Array.isArray(data[0]) ? data[0] : [];
  const notebooks = [];
  for (const nb of rows) {
    if (!Array.isArray(nb)) continue;
    // Find the fields by shape, not by position: the positions changed before.
    const id = nb.find((v) => typeof v === 'string' && uuid.test(v));
    const title = nb.find((v) => typeof v === 'string' && !uuid.test(v));
    if (id) notebooks.push({ id, title: title || 'Untitled notebook' });
  }
  return { ok: true, notebooks };
}

function pageClickNewNotebook() {
  const button = Array.from(document.querySelectorAll('button')).find((b) =>
    /new notebook/i.test(b.textContent || '') || b.getAttribute('aria-label') === 'Create notebook');
  if (!button) return false;
  button.click();
  return true;
}

// The add runs as short page calls. A long call fails when the page reloads
// or redirects while it runs. The plugin waits between the calls.

function pageClickCopiedText() {
  const button = Array.from(document.querySelectorAll('mat-dialog-container button, [role="dialog"] button'))
    .find((b) => /copied text/i.test(b.textContent || ''));
  if (!button) return false;
  button.click();
  return true;
}

async function pageFillAndInsert(text) {
  const dialog = 'mat-dialog-container, [role="dialog"]';
  const box = document.querySelector('textarea[aria-label="Pasted text"], textarea[placeholder="Paste text here"]');
  if (!box) return { ok: false, step: 'find the text box' };
  box.focus();
  // Set the value the way a paste does, so the page sees the change.
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, text);
  box.dispatchEvent(new Event('input', { bubbles: true }));
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const insert = Array.from(document.querySelectorAll(dialog + ' button'))
      .find((b) => (b.textContent || '').trim() === 'Insert' && !b.disabled);
    if (insert) {
      insert.click();
      return { ok: true };
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { ok: false, step: 'enable the "Insert" button' };
}

/* ------------------------------------------------------------------------ */
/* Helpers                                                                   */
/* ------------------------------------------------------------------------ */

function isPanelUrl(url) {
  return typeof url === 'string' && (url === ORIGIN || url.startsWith(ORIGIN + '/'));
}

function notebookUrl(id, addSource) {
  if (!UUID.test(id)) throw new Error('Not a notebook id.');
  return ORIGIN + '/notebook/' + id + (addSource ? '?addSource=true' : '');
}

function stripFrontmatter(content) {
  if (typeof obsidian.getFrontMatterInfo === 'function') {
    const info = obsidian.getFrontMatterInfo(content);
    return info.exists ? content.slice(info.contentStart) : content;
  }
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/);
  return match ? content.slice(match[0].length) : content;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------------ */
/* Panel                                                                     */
/* ------------------------------------------------------------------------ */

class NotebookView extends ItemView {
  constructor(leaf) {
    super(leaf);
    this.webview = null;
    this.ready = null;
    this.domReady = false;
    this.resizeObserver = null;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'NotebookLM'; }
  getIcon() { return 'book-open'; }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass('notebooklm-view');

    const bar = root.createDiv({ cls: 'notebooklm-toolbar' });
    bar.createEl('button', { text: 'Refresh' }).addEventListener('click', () => {
      if (this.webview) this.webview.reload();
    });
    bar.createEl('button', { text: 'Notebooks' }).addEventListener('click', () => {
      this.go(ORIGIN + '/').catch(() => {});
    });

    // Set every attribute before the element is attached: Electron reads
    // `partition` only once.
    const webview = document.createElement('webview');
    webview.setAttribute('src', ORIGIN + '/');
    webview.setAttribute('partition', PARTITION);
    webview.setAttribute('allowpopups', ''); // Google sign-in can open a popup.
    webview.classList.add('notebooklm-webview');
    this.ready = new Promise((resolve) => webview.addEventListener('dom-ready', () => resolve(), { once: true }));
    webview.addEventListener('dom-ready', () => {
      webview.insertCSS(PANEL_CSS).catch(() => {});
      this.domReady = true;
      this.fitZoom();
    });
    root.appendChild(webview);
    this.webview = webview;

    // Refit when the panel is resized, also when the page enters or leaves
    // full screen. Both sizes then stay in the wide layout.
    this.resizeObserver = new ResizeObserver(() => this.fitZoom());
    this.resizeObserver.observe(webview);
  }

  async onClose() {
    if (this.resizeObserver) this.resizeObserver.disconnect();
    this.resizeObserver = null;
    this.webview = null;
  }

  // Zooms the page out so that it is wider than WIDE_LAYOUT_MIN CSS pixels,
  // the width of the site's wide layout. See WIDE_LAYOUT_MIN.
  fitZoom() {
    const webview = this.webview;
    if (!webview || !this.domReady || !webview.clientWidth) return;
    const zoom = Math.min(1, webview.clientWidth / (WIDE_LAYOUT_MIN + 30));
    const target = zoom >= MIN_ZOOM ? zoom : 1; // Too narrow: keep text readable.
    if (Math.abs(webview.getZoomFactor() - target) > 0.001) webview.setZoomFactor(target);
  }

  currentUrl() {
    try { return this.webview ? this.webview.getURL() : ''; } catch (e) { return ''; }
  }

  async go(url) {
    if (!isPanelUrl(url)) throw new Error('Blocked a URL outside ' + ORIGIN + '.');
    await this.ready;
    try {
      await this.webview.loadURL(url);
    } catch (e) {
      // A redirect aborts the first load (ERR_ABORTED). The callers check the
      // page state after this, so a failed load shows up there.
    }
  }

  async run(fn, ...args) {
    await this.ready;
    if (!this.webview) throw new Error('The NotebookLM panel is closed.');
    const code = '(' + fn.toString() + ')(' + args.map((a) => JSON.stringify(a)).join(', ') + ')';
    return this.webview.executeJavaScript(code);
  }
}

/* ------------------------------------------------------------------------ */
/* Notebook picker                                                           */
/* ------------------------------------------------------------------------ */

class NotebookPicker extends FuzzySuggestModal {
  constructor(app, choices, onPick) {
    super(app);
    this.choices = choices;
    this.onPick = onPick;
    this.setPlaceholder('Add to which notebook?');
  }

  getItems() { return this.choices; }
  getItemText(choice) { return choice.kind === 'new' ? '+ New notebook' : choice.title; }
  onChooseItem(choice) { this.onPick(choice); }
}

/* ------------------------------------------------------------------------ */
/* Plugin                                                                    */
/* ------------------------------------------------------------------------ */

module.exports = class NotebookLMPlugin extends Plugin {
  async onload() {
    this.busy = false;
    this.lastAction = null;

    this.registerView(VIEW_TYPE, (leaf) => new NotebookView(leaf));
    this.addRibbonIcon('book-open', 'Open NotebookLM', () => { this.openView(); });

    this.addCommand({
      id: 'open',
      name: 'Open panel',
      callback: () => { this.openView(); },
    });

    this.addCommand({
      id: 'send-note',
      name: 'Send current note',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!(file instanceof TFile) || file.extension !== 'md') return false;
        if (!checking) this.sendFiles([file]);
        return true;
      },
    });

    this.addCommand({
      id: 'send-selection',
      name: 'Send selection',
      editorCheckCallback: (checking, editor, view) => {
        const text = editor.getSelection();
        if (!text) return false;
        if (!checking) {
          const name = view.file ? view.file.basename : 'Selection';
          this.pickAndSend([{ title: name + ' (selection)', text }]);
        }
        return true;
      },
    });

    this.addCommand({
      id: 'diagnostics',
      name: 'Write diagnostics',
      callback: () => { this.writeDiagnostics(); },
    });

    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (!(file instanceof TFile) || file.extension !== 'md') return;
      menu.addItem((item) => item
        .setTitle('Send to NotebookLM')
        .setIcon('book-open')
        .onClick(() => this.sendFiles([file])));
    }));

    this.registerEvent(this.app.workspace.on('files-menu', (menu, files) => {
      const notes = files.filter((f) => f instanceof TFile && f.extension === 'md');
      if (notes.length === 0) return;
      menu.addItem((item) => item
        .setTitle('Send ' + notes.length + ' notes to NotebookLM')
        .setIcon('book-open')
        .onClick(() => this.sendFiles(notes)));
    }));
  }

  findView() {
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    return leaf && leaf.view instanceof NotebookView ? leaf.view : null;
  }

  async openView() {
    const workspace = this.app.workspace;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) || workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
    if (typeof leaf.loadIfDeferred === 'function') await leaf.loadIfDeferred();
    return leaf.view;
  }

  record(action, result) {
    this.lastAction = Object.assign({ action, time: new Date().toISOString() }, result);
  }

  async sendFiles(files) {
    const items = [];
    for (const file of files) {
      const content = await this.app.vault.cachedRead(file);
      items.push({ title: file.basename, text: stripFrontmatter(content).trim() });
    }
    await this.pickAndSend(items);
  }

  // Reads the page state until `test` passes. A read fails while the page
  // loads; that is safe to retry because pageInfo changes nothing.
  async waitForPage(view, test, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try {
        const info = await view.run(pageInfo);
        if (test(info)) return info;
      } catch (e) { /* The page is still loading. */ }
      await sleep(400);
    }
    return null;
  }

  // Waits until the panel shows the site and the user is signed in.
  async waitForSignIn(view, ms) {
    if (!isPanelUrl(view.currentUrl())) await view.go(ORIGIN + '/');
    return !!(await this.waitForPage(view, (info) => info.signedIn, ms));
  }

  // Adds one source to an open notebook. Returns { ok, step, error }.
  async addSource(view, id, text) {
    await view.go(notebookUrl(id, true));
    const onNotebook = (info) => info.path.toLowerCase() === '/notebook/' + id.toLowerCase();
    if (!(await this.waitForPage(view, (info) => onNotebook(info) && info.copiedTextButton, 30000))) {
      return { ok: false, step: 'open the "Add sources" dialog' };
    }
    let clicked = false;
    try { clicked = await view.run(pageClickCopiedText); } catch (e) { /* Checked below. */ }
    if (!clicked || !(await this.waitForPage(view, (info) => onNotebook(info) && info.textBox, 10000))) {
      return { ok: false, step: 'open the "Copied text" box' };
    }
    // Not retried: if this call fails after the click, a retry could add the note twice.
    let result;
    try {
      result = await view.run(pageFillAndInsert, text);
    } catch (e) {
      return { ok: false, step: 'fill the text and press Insert', error: e.message };
    }
    if (!result.ok) return result;
    if (!(await this.waitForPage(view, (info) => !info.textBox, 30000))) {
      return { ok: false, step: 'wait for the source to be added' };
    }
    return { ok: true };
  }

  async pickAndSend(items) {
    if (this.busy) {
      new Notice('NotebookLM: a send is already running.');
      return;
    }
    const view = await this.openView();
    if (!(view instanceof NotebookView)) {
      new Notice('NotebookLM: could not open the panel.');
      return;
    }
    if (!(await this.waitForSignIn(view, 20000))) {
      this.record('list-notebooks', { ok: false, error: 'not signed in' });
      new Notice('NotebookLM: sign in to Gemini Notebook in the panel, then try again.');
      return;
    }
    let result;
    try {
      result = await view.run(pageListNotebooks);
    } catch (e) {
      result = { ok: false, error: e.message };
    }
    this.record('list-notebooks', { ok: result.ok, error: result.error, count: result.notebooks ? result.notebooks.length : 0 });
    if (!result.ok) {
      new Notice('NotebookLM: ' + result.error);
      return;
    }
    const choices = [{ kind: 'new' }].concat(result.notebooks.map((n) => ({ kind: 'notebook', id: n.id, title: n.title })));
    new NotebookPicker(this.app, choices, (choice) => { this.sendTo(view, choice, items); }).open();
  }

  async sendTo(view, choice, items) {
    this.busy = true;
    try {
      let id = choice.id;
      if (choice.kind === 'new') {
        id = await this.createNotebook(view);
        if (!id) return;
      }
      let added = 0;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        new Notice('NotebookLM: adding ' + (i + 1) + ' of ' + items.length + ': ' + item.title);
        const result = await this.addSource(view, id, '# ' + item.title + '\n\n' + item.text);
        this.record('add-source', { ok: result.ok, step: result.step, error: result.error, note: item.title });
        if (!result.ok) {
          new Notice('NotebookLM: could not add "' + item.title + '". Failed step: ' + result.step + '.'
            + (result.error ? ' Error: ' + result.error : ''), 15000);
          break;
        }
        added++;
      }
      if (added === items.length) {
        new Notice('NotebookLM: added ' + added + (added === 1 ? ' note.' : ' notes.'));
      } else if (added > 0) {
        new Notice('NotebookLM: added ' + added + ' of ' + items.length + ' notes.');
      }
    } finally {
      this.busy = false;
    }
  }

  async createNotebook(view) {
    await view.go(ORIGIN + '/');
    await this.waitForPage(view, (info) => info.signedIn && info.path === '/', 20000);
    let clicked = false;
    let error;
    const clickEnd = Date.now() + 20000;
    while (!clicked && Date.now() < clickEnd) {
      try {
        clicked = await view.run(pageClickNewNotebook);
      } catch (e) {
        // Stop if the failed call clicked anyway: a second click makes a second notebook.
        error = e.message;
        if (NOTEBOOK_PATH.test(new URL(view.currentUrl() || ORIGIN).pathname)) clicked = true;
      }
      if (!clicked) await sleep(400);
    }
    if (!clicked) {
      this.record('new-notebook', { ok: false, step: 'find the "New notebook" button', error });
      new Notice('NotebookLM: could not create a notebook. Failed step: find the "New notebook" button.', 10000);
      return null;
    }
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      let path = '';
      try { path = new URL(view.currentUrl()).pathname; } catch (e) { /* Not loaded yet. */ }
      const match = path.match(NOTEBOOK_PATH);
      if (match) {
        this.record('new-notebook', { ok: true });
        return match[1];
      }
      await sleep(300);
    }
    this.record('new-notebook', { ok: false, step: 'wait for the new notebook to open' });
    new Notice('NotebookLM: the new notebook did not open in time.', 10000);
    return null;
  }

  // Writes facts about the panel to diagnostics.json in the plugin folder.
  // It holds no note text and no session token.
  async writeDiagnostics() {
    const view = this.findView();
    const report = {
      time: new Date().toISOString(),
      pluginVersion: this.manifest.version,
      obsidianApi: obsidian.apiVersion,
      panelOpen: !!view,
      url: view ? view.currentUrl() : null,
      page: null,
      notebooks: null,
      lastAction: this.lastAction,
    };
    if (view) {
      try { report.page = await view.run(pageInfo); } catch (e) { report.page = { error: e.message }; }
      try {
        const list = await view.run(pageListNotebooks);
        report.notebooks = list.ok ? { ok: true, count: list.notebooks.length } : list;
      } catch (e) {
        report.notebooks = { ok: false, error: e.message };
      }
    }
    const path = this.manifest.dir + '/diagnostics.json';
    await this.app.vault.adapter.write(path, JSON.stringify(report, null, 2) + '\n');
    new Notice('NotebookLM: wrote ' + path);
  }
};
