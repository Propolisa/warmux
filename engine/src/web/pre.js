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

// SDL takes the keys on window and prevents their default (no typing, no Tab
// or Enter on the page's controls), so it only gets them while the page says
// the game has the keyboard (<html data-keys="page"> otherwise: menus, lobby,
// results), and never those typed into a text field. Escape always goes
// through: the page's menus close on it too.
if (typeof document !== 'undefined') {
  const forPage = (e) => e.key !== 'Escape' && (document.documentElement.dataset.keys === 'page'
    || e.target.isContentEditable || e.target.matches?.('input, textarea, select'));
  for (const type of ['keydown', 'keypress', 'keyup']) document.addEventListener(type, (e) => forPage(e) && e.stopPropagation());
}
