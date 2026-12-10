// Linked with --pre-js (engine/CMakeLists.txt). Keeps the personal config and
// data dirs ($HOME/.config/wormux, $HOME/.local/share/wormux) in IndexedDB;
// web/bridge.cpp writes them back after each change (web::SyncConfig).
// The database is named for the game, as everything Warmux keeps in the browser: project sites on one origin
// (propolisa.github.io) share their storage. IDBFS is only defined once the
// runtime is (after this file), so it is renamed in preRun.
const HOME = "/home/web_user";
let getDB;

// The config kept under the old name, moved once; the old database goes only
// after the copy is written. Any failure leaves it be: the game starts anyway.
const STORE = "FILE_DATA"; // IDBFS' object store (inlined in the runtime)
const adopt = (done) => (indexedDB.databases?.() ?? Promise.resolve([])).then((dbs) => {
  if (!dbs.some((d) => d.name === HOME)) return done();
  getDB(HOME, (e, from) => {
    if (e) return done();
    IDBFS.getDB(HOME, (e, to) => {
      if (e) return done();
      try {
        const store = from.transaction(STORE).objectStore(STORE), keys = store.getAllKeys(), values = store.getAll();
        values.onerror = () => done();
        values.onsuccess = () => {
          const write = to.transaction(STORE, "readwrite");
          keys.result.forEach((key, i) => write.objectStore(STORE).put(values.result[i], key));
          write.onerror = () => done();
          write.oncomplete = () => { from.close(); IDBFS.dbs.delete(HOME); indexedDB.deleteDatabase(HOME); done(); };
        };
      } catch (e) { done(); }
    });
  });
}, () => done());

Module.preRun = [].concat(Module.preRun || [], () => {
  getDB = IDBFS.getDB;
  IDBFS.getDB = (name, callback) => getDB("warmux:" + name, callback);
  FS.mount(IDBFS, {}, HOME); // $HOME
  addRunDependency('idbfs');
  adopt(() => FS.syncfs(true, (e) => {
    if (e) err('restoring the saved config failed', e);
    removeRunDependency('idbfs');
  }));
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
