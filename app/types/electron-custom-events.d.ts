// Nomad's own app-wide and window events ('custom-…'), emitted with app.emit() and heard with app.on().
// Electron's typings list only its own events, so this lets those calls type-check.
declare namespace Electron {
  interface App {
    on(event: `custom-${string}`, listener: (...args: any[]) => void): this;
    once(event: `custom-${string}`, listener: (...args: any[]) => void): this;
    removeListener(event: `custom-${string}`, listener: (...args: any[]) => void): this;
  }
  interface BrowserWindow {
    once(event: `custom-${string}`, listener: (...args: any[]) => void): this;
  }
}
