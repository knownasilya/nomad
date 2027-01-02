import { fromEventStream, EventTargetFromStream } from './event-target';
import errors from 'beaker-error-constants';
import * as aiModule from './ai';
import capabilitiesManifest from '../manifests/external/capabilities';
import contactsManifest from '../manifests/external/contacts';
import markdownManifest from '../manifests/external/markdown';
import panesManifest from '../manifests/external/panes';
import peersocketsManifest from '../manifests/external/peersockets';
import objectsManifest from '../manifests/external/objects';
import schemasManifest from '../manifests/external/schemas';
import shellManifest from '../manifests/external/shell';
import { createInput } from '../../../../shared/page-input.mjs';
import { remotePads } from '../../../fg/webview-preload/phone-remote';
import sessionManifest from '../manifests/external/session';

const RPC_OPTS = { timeout: false, errors };

export const setup = function (rpc) {
  const capabilities = rpc.importAPI('capabilities', capabilitiesManifest, RPC_OPTS);
  const contacts = rpc.importAPI('contacts', contactsManifest, RPC_OPTS);
  const markdown = rpc.importAPI('markdown', markdownManifest, RPC_OPTS);
  const schemas = rpc.importAPI('schemas', schemasManifest, RPC_OPTS);
  const shell = rpc.importAPI('shell', shellManifest, RPC_OPTS);

  if (window.location.protocol !== 'nomad:') {
    delete shell.importFilesAndFolders;
    delete shell.importFilesDialog;
    delete shell.importFoldersDialog;
    delete shell.exportFilesDialog;
  }

  const peersocketsRPC = rpc.importAPI('peersockets', peersocketsManifest, RPC_OPTS);
  const peersockets = {
    join(topic) {
      var stream = peersocketsRPC.join(topic);
      var obj = fromEventStream(stream);
      obj.send = (peerId, msg) => {
        stream.write([peerId, msg]);
      };
      return obj;
    },
    watch() {
      return fromEventStream(peersocketsRPC.watch());
    },
  };

  // nomad.objects: durable objects in this page's own drive. get(name) gives a handle; 'change'
  // carries { version } and the page reads the state again.
  const objectsRPC = rpc.importAPI('objects', objectsManifest, RPC_OPTS);
  const objects = {
    get(name) {
      name = String(name);
      const handle: any = new EventTargetFromStream(() => objectsRPC.createEventStream(name), ['change']);
      handle.name = name;
      handle.read = () =>
        objectsRPC.read(name).then((r) => {
          if (!r.ready) throw new Error(r.error || 'The object isn’t ready');
          return r.state;
        });
      handle.call = (action, args) => objectsRPC.call(name, action, args);
      handle.info = () => objectsRPC.info(name);
      return handle;
    },
  };

  // nomad.session (ADR-0031): one Session per site, made only by the login prompt. 'change' carries
  // { session } (null once logged out).
  const sessionRPC = rpc.importAPI('session', sessionManifest, RPC_OPTS);
  const session: any = new EventTargetFromStream(sessionRPC.createEventStream, ['change']);
  session.requestLogin = (opts) => sessionRPC.requestLogin(opts);
  session.getCurrent = () => sessionRPC.getCurrent();
  session.revoke = () => sessionRPC.revoke();

  const panesRPC = rpc.importAPI('panes', panesManifest, RPC_OPTS);
  const panes: any = new EventTargetFromStream(panesRPC.createEventStream, [
    'pane-attached',
    'pane-detached',
    'pane-navigated',
  ]);
  panes.setAttachable = panesRPC.setAttachable;
  panes.getAttachedPane = panesRPC.getAttachedPane;
  panes.attachToLastActivePane = panesRPC.attachToLastActivePane;
  panes.create = panesRPC.create;
  panes.navigate = panesRPC.navigate;
  panes.focus = panesRPC.focus;
  panes.executeJavaScript = panesRPC.executeJavaScript;
  panes.injectCss = panesRPC.injectCss;
  panes.uninjectCss = panesRPC.uninjectCss;

  const _terminalCommands = [];
  const terminal = {
    getCommands() {
      return (_terminalCommands || []).slice().map((obj) => Object.assign({}, obj));
    },
    registerCommand(command) {
      if (!command || typeof command !== 'object') {
        throw new Error('Command must be an object');
      }
      if (!command.handle || typeof command.handle !== 'function') {
        throw new Error('Command must have a `handle` function');
      }
      if (!command.name || typeof command.name !== 'string') {
        throw new Error('Command must have a `name` string');
      }
      if (command.help && typeof command.help !== 'string') {
        throw new Error('The `help` attribute on a command must be a string');
      }
      if (command.usage && typeof command.usage !== 'string') {
        throw new Error('The `usage` attribute on a command must be a string');
      }
      if (command.options && !Array.isArray(command.options)) {
        throw new Error('The `options` attribute on a command must be an array');
      }

      let i = _terminalCommands.findIndex((c) => c.name === command.name);
      if (i !== -1) {
        throw new Error('A "' + command.name + '" command has already been registered');
      }

      _terminalCommands.push({
        handle: command.handle,
        name: command.name,
        help: command.help,
        usage: command.usage,
        options: command.options,
      });
    },
    unregisterCommand(name) {
      let i = _terminalCommands.findIndex((c) => c.name === name);
      if (i !== -1) _terminalCommands.splice(i, 1);
    },
  };

  return {
    ...aiModule.setup(rpc),
    capabilities,
    contacts,
    // nomad.input (ADR-0062): all in the page, but for the user's phone as a controller (ADR-0064).
    input: createInput(window, undefined, remotePads),
    markdown,
    panes,
    objects,
    peersockets,
    schemas,
    session,
    shell,
    terminal,
  };
};
