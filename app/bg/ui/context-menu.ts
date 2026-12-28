import { app, Menu, clipboard, BrowserWindow, dialog } from 'electron';
import path from 'path';
import * as tabManager from './tabs/manager';
import * as modals from './subwindows/modals';
import { toggleShellInterface, getAddedWindowSettings } from './windows';
import { download } from './downloads';
import * as settingsDb from '../dbs/settings';
import { runDrivePropertiesFlow } from './util';
import { isHyperOrPearUrl } from '../../lib/urls';
import * as highlights from './highlights';
import * as passwords from './passwords';
import * as mods from './mods';
import * as saveToReader from './save-to-reader';
import * as terminal from './terminal';
import { parseItemLink } from '../../../shared/item-links.mjs';
import { defaultEngine } from '../../lib/search-engines';
import { canSaveToAssets } from '../../lib/download-card';

// NOTE
// subtle but important!!
// the menu instance needs to be kept in the global scope
// otherwise the JS GC will kick in and clean up the menu object
// which causes the context-menu to destroy prematurely
// see https://github.com/electron/electron/issues/19424
// -prf
var menuInstance;

export default function registerContextMenu() {
  // register the context menu on every created webContents
  app.on('web-contents-created', (e, webContents) => {
    webContents.on('context-menu', async (e, props) => {
      var menuItems = [];
      const { mediaFlags, editFlags } = props;
      const isHyperdrive = isHyperOrPearUrl(props.pageURL);
      const hasText = props.selectionText.trim().length > 0;
      const can = (type) => editFlags[`can${type}`] && hasText;
      const isMisspelled = props.misspelledWord;
      const spellingSuggestions = props.dictionarySuggestions;
      // get the focused window, ignore if not available (not in focus)
      // - fromWebContents(webContents) doesnt seem to work, maybe because webContents is often a webview?
      var targetWindow = BrowserWindow.getFocusedWindow();
      if (!targetWindow) {
        return;
      }
      var targetTab = tabManager.getActive(targetWindow);

      // The shell's own UI (the AI Sidebar, …) gets the same menu as a page, less what acts on a
      // page (panes, back/forward, print, …). Parts of the shell with their own menu (tabs, pins,
      // groups, the location bar) call preventDefault, so this never runs for them. A link here is
      // in an AI answer: it opens only as parseItemLink allows, like a click on it does.
      const isShell = props.pageURL == 'nomad://shell-window/';
      const linkURL = isShell ? parseItemLink(props.linkURL)?.url || '' : props.linkURL;
      if (isShell && !linkURL && !props.isEditable && !hasText) {
        return;
      }
      // a menu role acts on the focused webContents, which can be the tab's page and not the shell
      const edit = (role) => (isShell ? { click: () => webContents[role]() } : { role });
      if (props.pageURL.startsWith('nomad://modals')) {
        return modals.handleContextMenu(webContents, targetWindow, can, props);
      }

      // helper to call code on the element under the cursor
      const callOnElement = (js) =>
        webContents.executeJavaScript(`
        var el = document.elementFromPoint(${props.x}, ${props.y})
        new Promise(resolve => { ${js} })
      `);

      // helper to run a download prompt for media
      const downloadPrompt = (field: string, ext?: string) => async (item, win) => {
        var defaultPath = path.join(app.getPath('downloads'), path.basename(props[field]));
        if (ext && defaultPath.split('/').pop().indexOf('.') === -1) defaultPath += ext;
        var { filePath } = await dialog.showSaveDialog({
          title: `Save ${props.mediaType} as...`,
          defaultPath,
        });
        if (filePath) {
          download(win, webContents, props[field], { saveAs: filePath });
        }
      };

      // links
      if (linkURL) {
        menuItems.push({
          label: 'Open Link in New Tab',
          click: (item, win) =>
            tabManager.create(win, linkURL, {
              setActiveBySettings: true,
              adjacentActive: true,
            }),
        });
        menuItems.push({
          label: 'Copy Link Address',
          click: () => clipboard.writeText(linkURL),
        });
        menuItems.push({
          label: 'Save Link As...',
          click: isShell
            ? (item, win) => download(win, webContents, linkURL, {})
            : downloadPrompt('linkURL', '.html'),
        });
        if (!isShell && canSaveToAssets(linkURL)) {
          menuItems.push({
            label: 'Save Link to Assets',
            click: (item, win) => download(win, webContents, linkURL, { toAssets: true }),
          });
        }
        if (saveToReader.canSave(linkURL) && saveToReader.canSave(props.pageURL)) {
          menuItems.push({
            label: 'Save Link to Reader',
            click: () => saveToReader.saveLink(webContents, linkURL),
          });
        }
        menuItems.push({ type: 'separator' });
      }
      if (props.linkURL && !isShell) {
        menuItems.push({
          label: 'Open in Pane Right',
          click() {
            var pane = targetTab && targetTab.findPane(webContents);
            if (targetTab && pane) {
              let lastStack = targetTab.layout.stacks[targetTab.layout.stacks.length - 1];
              if (targetTab.layout.stacks.length > 1 && !lastStack.panes.find((p) => p === pane)) {
                // stack in the adjacent stack
                targetTab.createPane({
                  url: props.linkURL,
                  setActive: true,
                  after: lastStack.panes[lastStack.panes.length - 1],
                  splitDir: 'horz',
                });
              } else {
                // open in a new rightmost stack
                targetTab.createPane({
                  url: props.linkURL,
                  setActive: true,
                  after: pane,
                  splitDir: 'vert',
                });
              }
            }
          },
        });
        menuItems.push({
          label: 'Open in Pane Below',
          click() {
            var pane = targetTab && targetTab.findPane(webContents);
            if (targetTab && pane) {
              targetTab.createPane({
                url: props.linkURL,
                setActive: true,
                after: pane,
                splitDir: 'horz',
              });
            }
          },
        });
        menuItems.push({ type: 'separator' });
      }

      // images
      if (props.mediaType == 'image' && !isShell) {
        menuItems.push({
          label: 'Save Image As...',
          click: downloadPrompt('srcURL'),
        });
        if (canSaveToAssets(props.srcURL)) {
          menuItems.push({
            label: 'Save Image to Assets',
            click: (item, win) => download(win, webContents, props.srcURL, { toAssets: true }),
          });
        }
        menuItems.push({
          label: 'Copy Image',
          click: () => webContents.copyImageAt(props.x, props.y),
        });
        menuItems.push({
          label: 'Copy Image URL',
          click: () => clipboard.writeText(props.srcURL),
        });
        menuItems.push({
          label: 'Open Image in New Tab',
          click: (item, win) => tabManager.create(win, props.srcURL, { adjacentActive: true }),
        });
        menuItems.push({ type: 'separator' });
        menuItems.push({
          label: 'Open in Pane Right',
          click() {
            var pane = targetTab && targetTab.findPane(webContents);
            if (targetTab && pane) {
              targetTab.createPane({
                url: props.srcURL,
                setActive: true,
                after: pane,
                splitDir: 'vert',
              });
            }
          },
        });
        menuItems.push({
          label: 'Open in Pane Below',
          click() {
            var pane = targetTab && targetTab.findPane(webContents);
            if (targetTab && pane) {
              targetTab.createPane({
                url: props.srcURL,
                setActive: true,
                after: pane,
                splitDir: 'horz',
              });
            }
          },
        });
        menuItems.push({ type: 'separator' });
      }

      // videos and audios
      if ((props.mediaType == 'video' || props.mediaType == 'audio') && !isShell) {
        menuItems.push({
          label: 'Loop',
          type: 'checkbox',
          checked: mediaFlags.isLooping,
          click: () => callOnElement('el.loop = !el.loop'),
        });
        if (mediaFlags.hasAudio) {
          menuItems.push({
            label: 'Muted',
            type: 'checkbox',
            checked: mediaFlags.isMuted,
            click: () => callOnElement('el.muted = !el.muted'),
          });
        }
        if (mediaFlags.canToggleControls) {
          menuItems.push({
            label: 'Show Controls',
            type: 'checkbox',
            checked: mediaFlags.isControlsVisible,
            click: () => callOnElement('el.controls = !el.controls'),
          });
        }
        menuItems.push({ type: 'separator' });
      }

      // videos
      if (props.mediaType == 'video' && !isShell) {
        menuItems.push({
          label: 'Save Video As...',
          click: downloadPrompt('srcURL'),
        });
        if (canSaveToAssets(props.srcURL)) {
          menuItems.push({
            label: 'Save Video to Assets',
            click: (item, win) => download(win, webContents, props.srcURL, { toAssets: true }),
          });
        }
        menuItems.push({
          label: 'Copy Video URL',
          click: () => clipboard.writeText(props.srcURL),
        });
        menuItems.push({
          label: 'Open Video in New Tab',
          click: (item, win) => tabManager.create(win, props.srcURL, { adjacentActive: true }),
        });
        menuItems.push({ type: 'separator' });
      }

      // audios
      if (props.mediaType == 'audio' && !isShell) {
        menuItems.push({
          label: 'Save Audio As...',
          click: downloadPrompt('srcURL'),
        });
        if (canSaveToAssets(props.srcURL)) {
          menuItems.push({
            label: 'Save Audio to Assets',
            click: (item, win) => download(win, webContents, props.srcURL, { toAssets: true }),
          });
        }
        menuItems.push({
          label: 'Copy Audio URL',
          click: () => clipboard.writeText(props.srcURL),
        });
        menuItems.push({
          label: 'Open Audio in New Tab',
          click: (item, win) => tabManager.create(win, props.srcURL, { adjacentActive: true }),
        });
        menuItems.push({ type: 'separator' });
      }

      // spell check
      if (isMisspelled && props.isEditable) {
        menuItems.push({
          label: 'Add to dictionary',
          click: () => webContents.session.addWordToSpellCheckerDictionary(isMisspelled),
        });
        if (spellingSuggestions) {
          for (let i in spellingSuggestions) {
            menuItems.push({
              label: spellingSuggestions[i],
              click: (item) => webContents.replaceMisspelling(item.label),
            });
          }
        }
        menuItems.push({ type: 'separator' });
      }

      // highlights (./highlights.js): asks the page what the click was on
      const marks: { copyLink?: any; items: any[] } = isShell
        ? { items: [] }
        : await highlights.menuItems(webContents, props);

      // saved passwords in a sign-in form (./passwords.ts)
      const pwItems = isShell ? [] : await passwords.menuItems(webContents, props);
      if (pwItems.length) {
        menuItems.push(...pwItems);
        menuItems.push({ type: 'separator' });
      }

      // clipboard
      if (props.isEditable) {
        menuItems.push({ label: 'Cut', ...edit('cut'), enabled: can('Cut') });
        menuItems.push({ label: 'Copy', ...edit('copy'), enabled: can('Copy') });
        menuItems.push({
          label: 'Paste',
          ...edit('paste'),
          enabled: editFlags.canPaste,
        });
        menuItems.push({ type: 'separator' });
      } else if (hasText) {
        menuItems.push({ label: 'Copy', ...edit('copy'), enabled: can('Copy') });
        if (marks.copyLink) menuItems.push(marks.copyLink);
        menuItems.push({ type: 'separator' });
      }

      // highlights and their notes
      if (marks.items.length) {
        menuItems.push(...marks.items);
        menuItems.push({ type: 'separator' });
      }

      // web search
      if (hasText) {
        var searchPreviewStr = props.selectionText.substr(0, 30); // Trim search preview to keep it reasonably sized
        searchPreviewStr = searchPreviewStr.replace(/\s/gi, ' '); // Replace whitespace chars with space
        searchPreviewStr = searchPreviewStr.replace(/[\u061c\u200E\u200f\u202A-\u202E]+/g, ''); // Remove directional text control chars
        if (searchPreviewStr.length < props.selectionText.length) {
          // Add ellipsis if search preview was trimmed
          searchPreviewStr += '..."';
        } else {
          searchPreviewStr += '"';
        }
        // search_engines is per Space: the one the page is in, else the window's
        var searchSpaceId = targetTab?.spaceId || tabManager.getWindowActiveSpaceId(targetWindow);
        var searchEngine = defaultEngine(
          await settingsDb.getForSpace(searchSpaceId, 'search_engines').catch(() => null)
        );
        if (searchEngine) {
          var query = searchEngine.url + encodeURIComponent(props.selectionText.substr(0, 500)); // Limit query to prevent too long query error from DDG
          menuItems.push({
            label: 'Search ' + searchEngine.name + ' for "' + searchPreviewStr,
            click: (item, win) => tabManager.create(win, query, { adjacentActive: true }),
          });
          menuItems.push({ type: 'separator' });
        }
      }

      // the rest acts on a page: the shell ends with Inspect Element
      if (isShell) {
        menuItems.push(
          createMenuItem('inspect-element', { webContents, tab: targetTab, x: props.x, y: props.y })
        );
        menuInstance = Menu.buildFromTemplate(menuItems);
        menuInstance.popup({ window: targetWindow });
        return;
      }

      if (!props.linkURL && props.mediaType === 'none' && !hasText) {
        menuItems.push(createMenuItem('back', { webContents, tab: targetTab }));
        menuItems.push(createMenuItem('forward', { webContents, tab: targetTab }));
        menuItems.push(createMenuItem('reload', { webContents, tab: targetTab }));
        menuItems.push({ type: 'separator' });
        if (saveToReader.canSave(props.pageURL)) {
          menuItems.push({
            label: 'Save Page to Reader',
            click: () => saveToReader.saveWebContents(webContents),
          });
          menuItems.push({ type: 'separator' });
        }
      }

      if (getAddedWindowSettings(targetWindow).isShellInterfaceHidden) {
        menuItems.push({
          label: 'Restore Browser UI',
          click: function () {
            toggleShellInterface(targetWindow);
          },
        });
        menuItems.push({ type: 'separator' });
      }

      menuItems.push(createMenuItem('split-pane-vert', { webContents, tab: targetTab }));
      menuItems.push(createMenuItem('split-pane-horz', { webContents, tab: targetTab }));
      if (shouldShowMenuItem('move-pane', { tab: targetTab })) {
        menuItems.push(createMenuItem('move-pane', { webContents, tab: targetTab }));
      }
      menuItems.push(createMenuItem('close-pane', { webContents, tab: targetTab }));
      menuItems.push({ type: 'separator' });
      // mods (./mods.js): pick elements to hide on this site, starting from the click
      const modItems = mods.menuItems(webContents, props);
      if (modItems.length) {
        menuItems.push(...modItems);
        menuItems.push({ type: 'separator' });
      }
      menuItems.push({
        label: 'Export Page As...',
        click: downloadPrompt('pageURL', '.html'),
      });
      menuItems.push({
        label: 'Print...',
        click: () => webContents.print(),
      });
      menuItems.push({ type: 'separator' });

      if (isHyperdrive) {
        menuItems.push({
          label: 'Edit Page Source',
          click: async (item, win) => {
            if (targetTab)
              targetTab.createOrFocusPaneByOrigin({
                url: 'nomad://editor/',
                setActive: true,
              });
          },
        });
        menuItems.push({
          label: 'Explore Files',
          click: async (item, win) => {
            if (targetTab)
              targetTab.createOrFocusPaneByOrigin({
                url: 'nomad://explorer/',
                setActive: true,
              });
          },
        });
        // The drive terminal in this page's folder (./terminal.ts), attached to this pane.
        menuItems.push({
          label: 'Open in Terminal',
          click: async () => {
            if (!targetTab) return;
            const pane = targetTab.findPane(webContents);
            if (pane && targetTab.activePane !== pane) targetTab.setActivePane(pane);
            await terminal.openTerminal(targetTab, props.pageURL);
          },
        });
      }
      menuItems.push({ type: 'separator' });
      menuItems.push(
        createMenuItem('inspect-element', {
          webContents,
          tab: targetTab,
          x: props.x,
          y: props.y,
        })
      );

      // show menu
      menuInstance = Menu.buildFromTemplate(menuItems);
      menuInstance.popup({ window: targetWindow });
    });
  });
}

export function shouldShowMenuItem(
  id: string,
  { tab, webContents }: { tab?: any; webContents?: any }
) {
  switch (id) {
    case 'move-pane':
      return !!tab && tab.panes.length > 1;
    default:
      return true;
  }
}

export function createMenuItem(
  id: string,
  { tab, webContents, x, y }: { tab?: any; webContents?: any; x?: number; y?: number }
) {
  switch (id) {
    case 'back':
      return {
        label: 'Back',
        enabled: webContents.navigationHistory.canGoBack(),
        click: () => webContents.navigationHistory.goBack(),
      };
    case 'forward':
      return {
        label: 'Forward',
        enabled: webContents.navigationHistory.canGoForward(),
        click: () => webContents.navigationHistory.goForward(),
      };
    case 'reload':
      return {
        label: 'Reload',
        click: () => webContents.reload(),
      };
    case 'split-pane-vert':
      return {
        label: 'Split Pane Vertically',
        click() {
          var pane = tab && tab.findPane(webContents);
          if (tab && pane) tab.splitPane(pane, 'vert');
        },
      };
    case 'split-pane-horz':
      return {
        label: 'Split Pane Horizontally',
        click() {
          var pane = tab && tab.findPane(webContents);
          if (tab && pane) tab.splitPane(pane, 'horz');
        },
      };
    case 'move-pane':
      return {
        type: 'submenu',
        label: 'Move Pane',
        submenu: [
          {
            label: 'To a New Tab',
            click() {
              var pane = tab && tab.findPane(webContents);
              if (tab && pane) {
                tab.detachPane(pane);
                tabManager.create(tab.browserWindow, null, {
                  setActive: true,
                  initialPanes: [pane],
                });
              }
            },
          },
          {
            type: 'separator',
          },
          {
            label: 'Up',
            click() {
              var pane = tab && tab.findPane(webContents);
              if (tab && pane) tab.movePane(pane, 'up');
            },
          },
          {
            label: 'Down',
            click() {
              var pane = tab && tab.findPane(webContents);
              if (tab && pane) tab.movePane(pane, 'down');
            },
          },
          {
            label: 'Left',
            click() {
              var pane = tab && tab.findPane(webContents);
              if (tab && pane) tab.movePane(pane, 'left');
            },
          },
          {
            label: 'Right',
            click() {
              var pane = tab && tab.findPane(webContents);
              if (tab && pane) tab.movePane(pane, 'right');
            },
          },
        ],
      };
    case 'close-pane':
      return {
        label: 'Close Pane',
        click() {
          var pane = tab && tab.findPane(webContents);
          if (tab && pane) tab.removePane(pane);
        },
      };
    case 'inspect-element':
      return {
        label: 'Inspect Element',
        click: (item) => {
          webContents.inspectElement(x, y);
          if (webContents.isDevToolsOpened()) {
            webContents.devToolsWebContents.focus();
          }
        },
      };
  }
}
