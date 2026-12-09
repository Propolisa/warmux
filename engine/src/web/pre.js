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
