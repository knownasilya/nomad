// Every session's requests go through the same checks: the ad blocker, the guards that keep web
// pages off nomad:// and the user's private drives, and the response and certificate tracking that
// site info reads. Personal uses Electron's default session, and every other Space (its tabs, its
// sidebar widgets, its Jobs' pages) has a session of its own, its partition. A request in a
// session with no handler is let through unchecked, so each session is set up as soon as it has a
// page: the pages open now, and each one made from here on, before it loads anything.
import { app, session, webContents as allWebContents } from 'electron';
import type { Session } from 'electron';

type BeforeRequestListener = Parameters<
  Session['webRequest']['onBeforeRequest']
>[0];
// Electron's listener, told which session the request is in.
type BeforeRequest = (
  details: Parameters<BeforeRequestListener>[0],
  callback: Parameters<BeforeRequestListener>[1],
  sess: Session,
) => void;
type Completed = Parameters<Session['webRequest']['onCompleted']>[0];
type VerifyCert = NonNullable<
  Parameters<Session['setCertificateVerifyProc']>[0]
>;

export interface RequestHooks {
  onBeforeRequest: BeforeRequest;
  onCompleted: Completed;
  verifyCertificate: VerifyCert;
}

var hooks: RequestHooks | null = null;
const guardedSessions = new WeakSet<Session>();

export function setup(h: RequestHooks) {
  hooks = h;
  guardSession(session.defaultSession);
  for (const wc of allWebContents.getAllWebContents()) guardSession(wc.session);
  app.on('web-contents-created', (_e, wc) => guardSession(wc.session));
}

/** Give `sess` the request hooks (idempotent: Electron keeps one listener of each, so it's set once). */
export function guardSession(sess: Session | undefined) {
  if (!hooks || !sess || guardedSessions.has(sess)) return;
  guardedSessions.add(sess);
  const { onBeforeRequest } = hooks;
  sess.webRequest.onBeforeRequest((details, cb) =>
    onBeforeRequest(details, cb, sess),
  );
  sess.webRequest.onCompleted(hooks.onCompleted);
  sess.setCertificateVerifyProc(hooks.verifyCertificate);
}
