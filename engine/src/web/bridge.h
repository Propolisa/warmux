// JS <-> engine bridge for the web build (docs/ARCHITECTURE.md). The exported
// wx_* functions live in bridge.cpp; these hooks are called by the engine.
#ifndef WARMUX_WEB_BRIDGE_H
#define WARMUX_WEB_BRIDGE_H

namespace web {

// Yields to the browser until the next animation frame (Asyncify).
void WaitFrame();
// Idles until the UI calls wx_start_game. Returns false when the page asked
// for the engine's own menus instead (Module.engineMenu).
bool WaitForGame();
// The game loop starts (loading is over).
void GameStarted();
// Reports the results of the finished game to the UI.
void GameOver();
// Persists the personal config dir (IndexedDB).
void SyncConfig();

}

#endif
