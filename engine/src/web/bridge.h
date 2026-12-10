// JS <-> engine bridge for the web build (docs/ARCHITECTURE.md). The exported
// wx_* functions live in bridge.cpp; these hooks are called by the engine.
#ifndef WARMUX_WEB_BRIDGE_H
#define WARMUX_WEB_BRIDGE_H

#include <string>

namespace web {

// Yields to the browser once a frame is presented (Asyncify).
void WaitFrame();
// Idles until the UI calls wx_start_game. Returns false when the page asked
// for the engine's own menus instead (Module.engineMenu).
bool WaitForGame();
// The game loop starts (loading is over).
void GameStarted();
// Reports the results of the finished game to the UI.
void GameOver();
// Question::Ask: the page shows the question and returns its answer
// (`fallback`, the default choice, when it cannot wait).
int Ask(const std::string& text, bool warning, int fallback);
// Persists the personal config dir (IndexedDB).
void SyncConfig();
// Applies the Game tab of the UI (rules, weapons) over the loaded game mode.
void ApplyGameRules();
// Shows an in-game menu of the UI ("pause", "help", "options") until the
// player resumes; true when they quit the game instead.
bool ShowMenu(const char* name);
/** In long loading loops: lets the page repaint (progress bar) every ~100 ms of work.
 *  A no-op natively, so callers need no #ifdef. */
#ifdef __EMSCRIPTEN__
void Breathe();
#else
inline void Breathe() {}
#endif
// The page's HUD (web/hud.cpp): reports the bottom bar and the weapons menu
// once a frame (events only on change), resets for a new game, and runs the
// HUD's commands of wx_command (false: not one of them).
void ReportHud();
void HudReset();
bool HudCommand(const std::string& type, const std::string& arg, double x, double y = 0);
// The rest of what the page draws over the world (web/overlay.cpp): events on
// change (once a frame, from WaitFrame), and the moving parts once a frame
// (ReportFrame, from Game::Draw, while positions are the drawn ones).
void ReportOverlay();
void ReportFrame();
void OverlayReset();
/** One of the game's loading steps (LoadingScreen::StartLoading) for the progress bar. */
void LoadingStep(unsigned step, unsigned steps, const std::string& label);

}

#endif
