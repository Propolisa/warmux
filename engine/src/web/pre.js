// Linked with --pre-js (engine/CMakeLists.txt). Keeps the personal config and
// data dirs ($HOME/.config/wormux, $HOME/.local/share/wormux) in IndexedDB;
// web/bridge.cpp writes them back after each change (web::SyncConfig).
Module.preRun = [].concat(Module.preRun || [], () => {
  FS.mount(IDBFS, {}, "/home/web_user"); // $HOME
  addRunDependency('idbfs');
  FS.syncfs(true, (e) => {
    if (e) err('restoring the saved config failed', e);
    removeRunDependency('idbfs');
  });
});

// SDL takes the keys on window and prevents their default (no typing, no
// Backspace or Tab), so keys typed into the page's text fields stop before
// they reach it; Escape still closes the menus. Anywhere else, the game gets them.
if (typeof document !== 'undefined') {
  const typing = (e) => e.key !== 'Escape' && (e.target.isContentEditable || e.target.matches?.('input, textarea, select'));
  for (const type of ['keydown', 'keypress', 'keyup']) document.addEventListener(type, (e) => typing(e) && e.stopPropagation());
}
