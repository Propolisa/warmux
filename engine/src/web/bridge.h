// JS <-> engine bridge for the web build (docs/ARCHITECTURE.md). The exported
// wx_* functions live in bridge.cpp; these hooks are called by the engine.
#ifndef WARMUX_WEB_BRIDGE_H
#define WARMUX_WEB_BRIDGE_H

#include <cstdint>
#include <map>
#include <string>

namespace web {

// Yields to the browser once a frame is presented (Asyncify).
void WaitFrame();
// The page's Toaster Oven quality (Module.toaster): a frame of a quarter of the
// pixels, drawn 30 times a second at most, the steps missed caught up.
bool Toaster();
// The page's Abacus quality (Module.toaster 2; Toaster too): nothing is drawn,
// the page writes the world as text (web/text.cpp), a character a cell.
bool Abacus();
// A cell of that text, in the original's pixels (world pixels at zoom 1).
static const int CELL_W = 12, CELL_H = 24;
// The page is hidden (another tab, another app): nothing to draw there.
bool PageHidden();
// Idles until the UI calls wx_start_game. Returns false when the page asked
// for the engine's own menus instead (Module.engineMenu).
bool WaitForGame();
// The seed wx_start_game was given for a local game (a test's: the same
// random map each time), else 0.
uint32_t StartSeed();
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
// A network master's Game tab in the lobby ({mode, rules?}, lobby-rules): the
// next game's, and every peer's at once, through ACTION_RULES_SET_GAME_MODE
// (as at the start). LoadGameRules loads that mode with the tab over it.
void SetGameRules(const std::string& json);
bool LoadGameRules();
// The loaded game mode as the Game tab shows it (wx_game_mode, the lobby's `rules`).
std::string GameModeJson();
// Shows an in-game menu of the UI ("pause", "help", "options") until the
// player resumes; true when they quit the game instead.
bool ShowMenu(const char* name);
/** In long loading loops: lets the page repaint (progress bar) every ~100 ms of work.
 *  A no-op natively, so callers need no #ifdef. */
#ifdef __EMSCRIPTEN__
void Breathe();
// The page's call into the engine (a wx_* export) is running: no yielding.
bool InPageCall();
/** A large PNG or JPEG decoded by the browser off the main thread (web/image.cpp),
 *  the page painting meanwhile, as in Breathe: w x h pixels of 4 bytes B, G, R, A
 *  (SDL's ARGB8888), malloc'd; A is 0 unless `alpha`. NULL when the image is
 *  small (IMG_Load is faster), inside a page call, or the browser cannot. */
uint8_t* DecodeImage(const std::string& file, bool alpha, int& w, int& h);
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

// SDL_Delay at a safe point: the page's calls run while it waits.
void WaitForPage(int ms);
// The network lobby (web/lobby.cpp, menu/network_menu.cpp): the page draws it
// from `lobby` snapshots (sent on change) and sends `lobby-*` commands, which
// queue while a lobby is open (ignored otherwise) until its loop runs them.
void LobbyOpen();
void LobbyClose();
bool LobbyQueue(const std::string& json); // false: no lobby open
bool LobbyNext(std::string& json);
void LobbyReport(const std::string& json);
std::string PlayersJson(); // the network game's players, as the lobby's
// `players` {players: PlayersJson} to the page when they changed, looked at
// every 250 ms at most (`force`: now, told anyway), also while the page is
// hidden and the game waits (CheckInactive).
void ReportPlayers(bool force = false);
// The page asked to leave the network game (quit out of a running game).
bool NetQuitRequested();
// The host name of the network game's relay: peers have no address of their own.
std::string RelayHost();
// JSON of the lobby: a value of a command, a quoted string, a CSS color.
std::string JsonStr(const std::string& json, const std::string& path);
double JsonNum(const std::string& json, const std::string& path, double fallback);
std::string JsonQuote(const std::string& s);
// A network game's map: waits until the page mounted its pack (`need-map`,
// answered by wx_command map-ready); the master picks it after the others joined.
void WaitForMapPack(const std::string& map);
void NeedMusic(const std::string& file);
// A peer left the network game (`peer-left`, the page tells the player).
void PeerLeft(const std::string& who);
// An event of the network game for the page: `away` (network/away.cpp)...
void Emit(const char* type, const std::string& json);
// A ballot of a vote to kick a player out (`vote` {voter, kind, target}, ACTION_VOTE).
void Vote(int voter, const std::string& kind, int target);
// Once a client lost its host: whether the room goes on without it (waits
// up to 5 s for the relay to tell, or while the relay waits for a host that
// dropped to come back): 0 no, 1 under its heir, 2 with us as the heir, 3
// under its host, back.
int HostMigration();
// The heir of a client's host that left mid-game hosts the room again, and
// the game goes on (the others come back by their seat): false if it cannot.
bool HostAgain();
// Whether our room went to another host while our page was frozen (server/protocol.js,
// takeOver): we leave its match and rejoin it as a player, by our seat.
bool Replaced();
// Our game went out of sync: we retake the match from our host, as a player
// back by our seat (`net` resyncing), or, after too many, leave it (gave_up).
void Resync(bool gave_up);
bool Resyncing();
bool GaveUpResync(); // (until this network game is over: its frames still queued are not checked)
// The host restarts its match from scratch (ACTION_GAME_RESTART): every page
// ends it at once (no results), and its lobby starts the next one by itself:
// the clients validate, the host starts once they all did (NetworkMenu::WebStep).
void Restart();
bool Restarting();
const std::map<std::string, int>& RestartGroups(); // our teams' alliances, as in the match
void HostInLobby();      // a client: its host is back in its lobby (after a game)
bool HostReadyToRestart(); // since the restart

}

#endif
