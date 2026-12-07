// Nomad's own app-wide and window events ('custom-…'), emitted with app.emit() and heard with app.on().
// Electron's typings list only its own events, so this lets those calls type-check.
declare namespace Electron {
  interface App {
    on(event: `custom-${string}`, listener: (...args: any[]) => void): this;
    once(event: `custom-${string}`, listener: (...args: any[]) => void): this;
    removeListener(event: `custom-${string}`, listener: (...args: any[]) => void): this;
  }
  interface BrowserWindow {
    on(event: `custom-${string}`, listener: (...args: any[]) => void): this;
    once(event: `custom-${string}`, listener: (...args: any[]) => void): this;
    removeListener(event: `custom-${string}`, listener: (...args: any[]) => void): this;
  }
}

// WebContents.destroy() is in Electron (it tears down a view's page at once, unlike close(), which
// runs beforeunload), but its typings leave it out. The views Nomad owns call it.
declare namespace Electron {
  interface WebContents {
    destroy(): void;
  }
}
