// Voice on a TV: the TV's own speech recognizer (mobile/lib/tvEar.ts), with the parts of Dictation
// (fg/shell-window/dictation.ts) TV mode uses. It ends by itself when the talking stops.

import type { DictationHost, DictationState } from '../../../fg/shell-window/dictation';

const WHY: Record<string, string> = {
  network: 'This TV needs the internet to hear you. Check its connection.',
  busy: 'This TV’s microphone is in use.',
  permission: 'Nomad can’t use the microphone. Allow it in the TV’s settings, under Apps.',
  failed: 'This TV couldn’t hear you. You can press Speak on your phone’s Remote instead.',
};

export class Ear {
  state: DictationState = 'idle';
  level = 0;
  private ended: (() => void)[] = [];

  constructor(
    private host: DictationHost,
    private call: (name: string) => Promise<any>,
  ) {
    (window as any).__tvHeard = (e: any) => this.heard(e);
  }

  get active() {
    return this.state === 'listening' || this.state === 'finishing';
  }

  private heard(e: any) {
    if (this.state === 'idle') return;
    if (e.kind === 'ready') this.state = 'listening';
    else if (e.kind === 'level') this.level = e.level;
    else if (e.kind === 'words') this.host.write(e.text, e.text.length);
    else if (e.kind === 'end') return this.end(WHY[e.why] || '');
    this.host.changed();
  }

  private end(trouble: string) {
    this.state = 'idle';
    this.level = 0;
    for (const done of this.ended.splice(0)) done();
    this.host.changed();
    if (trouble) this.host.toast(trouble); // last, over what TV mode says of hearing nothing
  }

  start() {
    this.state = 'preparing';
    this.host.changed();
    this.call('listen').catch((err) => {
      this.end(err?.message || WHY.failed);
    });
  }

  stop(): Promise<void> {
    if (this.state !== 'listening') return Promise.resolve();
    this.state = 'finishing';
    this.host.changed();
    return new Promise((resolve) => {
      this.ended.push(resolve);
      void this.call('stopListening');
      setTimeout(() => this.state === 'finishing' && this.cancel(), 8000);
    });
  }

  cancel() {
    if (this.state === 'idle') return;
    void this.call('cancelListening');
    this.end('');
  }

  hint() {
    return this.state === 'listening' ? 'Listening…' : this.state === 'finishing' ? 'Finishing…' : null;
  }

  // Nothing to download, so none of these comes up.
  refresh() {}
  toggle() {}
  answerOffer(_yes: boolean) {}
  offerText() {
    return '';
  }
}
