// JS <-> engine bridge (docs/ARCHITECTURE.md, "JS <-> engine bridge").
// JSON comes in as strings and is read on the JS side (json_* below), so the
// engine needs no JSON library; it only writes small JSON replies itself.
#include <emscripten.h>
#include <SDL.h>
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <set>
#include <string>
#include <WARMUX_file_tools.h>

#include "web/bridge.h"
#include "network/randomsync.h"
#include "game/config.h"
#include "game/game.h"
#include "game/game_mode.h"
#include "game/game_time.h"
#include "graphic/video.h"
#include "include/app.h"
#include "include/action_handler.h"
#include "interface/interface.h"
#include "interface/keyboard.h"
#include "interface/mouse.h"
#include "character/character.h"
#include "map/camera.h"
#include "map/map.h"
#include "map/maps_list.h"
#include "map/wind.h"
#include "menu/network_menu.h"
#include "network/away.h"
#include "network/seat.h"
#include "network/join.h"
#include "network/net_error_msg.h"
#include "network/chat.h"
#include "network/network.h"
#include "replay/replay.h"
#include "replay/replay_info.h"
#include "include/constant.h"
#include <WARMUX_distant_cpu.h>
#include <WARMUX_i18n.h>
#include "sound/jukebox.h"
#include "team/custom_team.h"
#include "team/custom_teams_list.h"
#include "team/team.h"
#include "team/teams_list.h"
#include "tool/config_element.h"
#include "weapon/jetpack.h"
#include "weapon/supertux.h"
#include "weapon/weapon.h"
#include "weapon/weapon_cfg.h"
#include "weapon/weapon_launcher.h"
#include "weapon/weapons_list.h"

// --- JS helpers ---------------------------------------------------------------
// Value at a dotted path ("teams.0.id") of a JSON document, as a malloc'd
// string ("" when missing), or as a number (`fallback` when missing).
EM_JS(char*, json_str, (const char* json, const char* path), {
  const v = UTF8ToString(path).split('.').reduce((o, k) => o?.[k], JSON.parse(UTF8ToString(json)));
  return stringToNewUTF8(v == null ? '' : String(v));
});
EM_JS(double, json_num, (const char* json, const char* path, double fallback), {
  const v = UTF8ToString(path).split('.').reduce((o, k) => o?.[k], JSON.parse(UTF8ToString(json)));
  return typeof v === 'number' ? v : (Array.isArray(v) ? v.length : fallback);
});
EM_JS(void, emit, (const char* type, const char* json), {
  Module.onEngineEvent?.(UTF8ToString(type), json ? UTF8ToString(json) : undefined);
});
EM_JS(int, engine_menu_requested, (), { return !!Module.engineMenu; });
EM_JS(int, page_hidden, (), { return document.hidden; });
bool web::PageHidden() { return page_hidden(); }
// Presents a frame: waits for the browser's next display refresh, the pace at
// which the game draws (simulation steps catch up with real time in between).
// Hidden pages get no animation frames: yield with no delay there, so that
// online games keep running.
// The page may call into the engine (wx_*) only while it waits at a safe
// point, between frames or idle in a loop that expects commands: elsewhere
// (e.g. web::Breathe in the middle of loading) a call would run inside
// half-done work. Module.safe tells bridge.ts when it may call.
EM_ASYNC_JS(void, yield_to_browser, (), {
  Module.frames = (Module.frames | 0) + 1; // presented frames, for fps meters
  Module.safe = true;
  if (!document.hidden) {
    // Toaster Oven: 30 frames a second at most (a frame early by less than a refresh is on time)
    do await new Promise(requestAnimationFrame);
    while (Module.toaster && !document.hidden && performance.now() - (Module.yielded ?? 0) < 1000 / 30 - 4);
    Module.yielded = performance.now();
  }
  else {
    const channel = (Module.yieldChannel ??= new MessageChannel());
    await new Promise((resume) => { channel.port1.onmessage = resume; channel.port2.postMessage(0); });
  }
  Module.safe = false;
});
// SDL_Delay at a safe point: idle loops that wait for the page's commands.
EM_ASYNC_JS(void, wait_for_page, (int ms), {
  Module.safe = true;
  await new Promise((resume) => setTimeout(resume, ms));
  Module.safe = false;
});

static std::string Str(const char* json, const std::string& path)
{
  char* s = json_str(json, path.c_str());
  std::string r(s);
  free(s);
  return r;
}
void web::WaitForPage(int ms) { wait_for_page(ms); }
std::string web::JsonStr(const std::string& json, const std::string& path) { return Str(json.c_str(), path); }
double web::JsonNum(const std::string& json, const std::string& path, double fallback)
{
  return json_num(json.c_str(), path.c_str(), fallback);
}

static std::string Quote(const std::string& s)
{
  std::string r = "\"";
  for (char c : s) {
    if (c == '"' || c == '\\') r += '\\';
    if ((unsigned char)c < 0x20) { char u[8]; snprintf(u, sizeof u, "\\u%04x", c); r += u; continue; }
    r += c;
  }
  return r + "\"";
}

std::string web::JsonQuote(const std::string& s) { return Quote(s); }

static std::string List(const std::vector<std::string>& items)
{
  std::string r = "[";
  for (const std::string& i : items) r += (r.size() > 1 ? "," : "") + Quote(i);
  return r + "]";
}

// The canvas shows the frame pixel for pixel: its backing store is its size
// in device pixels (Module.canvasPixels, from devicePixelContentBoxSize), and
// the frame is that divided by a whole zoom, so every frame pixel covers
// exactly zoom × zoom device pixels and the world keeps its apparent size.
// The zoom brings the frame's short side nearest 480 lines on small screens
// (under 500 CSS pixels), else 600; the cost follows the frame, not the
// screen or its devicePixelRatio. The page's "Quality" (web/src/render/quality.ts)
// picks what draws it.
EM_JS(void, canvas_pixels, (int* size), {
  const c = Module.canvas, p = Module.canvasPixels, r = devicePixelRatio || 1;
  HEAP32[size >> 2] = Math.max(1, p ? p[0] : Math.round(c.clientWidth * r));
  HEAP32[(size >> 2) + 1] = Math.max(1, p ? p[1] : Math.round(c.clientHeight * r));
});
EM_JS(int, frame_height, (), {
  return Math.min(Module.canvas.clientWidth, Module.canvas.clientHeight) < 500 ? 480 : 600;
});

// The Toaster Oven quality divides the frame's sides by this as well: the
// camera's base zoom makes up for it, so the view shows as much of the world.
static const int TOASTER_DIVISOR = 2;
EM_JS(int, toaster, (), { return Number(Module.toaster ?? 0); });
static int thrift = 0; // Module.toaster as the frame was last fitted: 1 Toaster Oven, 2 Abacus
bool web::Toaster() { return thrift; }
bool web::Abacus() { return thrift == 2; }

static void FitVideoToCanvas()
{
  int device[2];
  canvas_pixels(device);
  int zoom = std::max(1, int(std::min(device[0], device[1]) / double(frame_height()) + 0.5));
  thrift = toaster();
  int divisor = thrift == 1 ? TOASTER_DIVISOR : 1;
  int w = (device[0] / zoom / divisor) & ~1, h = device[1] / zoom / divisor; // the remainder (a few device pixels) is a black margin
  Camera::GetInstance()->SetBase(1.0f / divisor);
  Video* video = AppWarmux::GetInstance()->video;
  if (video->window.GetWidth() != w || video->window.GetHeight() != h)
    video->SetConfig(w, h, false);
  video->SetWebOutput(device[0] / divisor, device[1] / divisor);
}

// --- engine hooks -------------------------------------------------------------
static bool game_requested = false;
static std::string replay_requested; // a replay file to play instead of a game
static uint32_t seed_requested = 0; // the game's random seed (a test's, for the same map), else 0: a random one
static bool game_reported = true; // game-over (or nothing to report) was sent

// Online game requested by wx_start_game; role is empty for a local game.
static struct { std::string role, room, address, password, nickname; } net;
// The page left the network game (wx_command quit out of a running game),
// or asked for another game: the connection or the lobby gives up.
static bool net_quit = false;
bool web::NetQuitRequested() { return net_quit || game_requested; }
std::string web::RelayHost()
{
  std::string a = net.address; // [scheme://]host[/prefix]/room
  size_t scheme = a.find("://");
  a.erase(0, scheme == std::string::npos ? 0 : scheme + 3);
  size_t slash = a.find('/');
  return slash == std::string::npos ? "" : a.substr(0, slash); // a bare room: no relay given
}

// Map packs the page mounted (wx_command map-ready). A network game's map is
// the master's choice: the engine waits for its pack before loading it.
static std::set<std::string> mounted_maps;
// A music track to fetch: the page mounts its pack, then sends music-loaded.
void web::NeedMusic(const std::string& file) { emit("need-music", ("{\"file\":" + Quote(file) + "}").c_str()); }

void web::WaitForMapPack(const std::string& map)
{
  if (mounted_maps.count(map)) return;
  emit("need-map", ("{\"id\":" + Quote(map) + "}").c_str());
  while (!mounted_maps.count(map) && Network::IsConnected()) {
    wait_for_page(20);
    NetworkThread::Poll(); // as the native network thread would
  }
}

extern "C" int wx_net_host_left(), wx_net_migration(), wx_net_replaced(); // lib/warmux/net/web_socket.js
extern "C" char* wx_net_failure();
extern "C" void wx_net_playing();
EM_JS(void, set_net_host, (const char* address, int locked), {
  Module.netHost = { address: UTF8ToString(address), locked: !!locked }; // lib/warmux/net/web_socket.js
});
EM_JS(void, set_net_password, (const char* password), {
  Module.netPassword = UTF8ToString(password); // what a paused room's match is sealed with (web_socket.js)
});
static void NetEvent(const std::string& state, const std::string& message = "")
{
  emit("net", ("{\"state\":" + Quote(state) + (message.empty() ? "" : ",\"message\":" + Quote(message)) + "}").c_str());
}

int web::HostMigration()
{
  // -1: the relay may still say (5 s at most); -2: it waits for the host to come back
  for (double start = emscripten_get_now(); !web::NetQuitRequested(); wait_for_page(20)) {
    int m = wx_net_migration();
    if (m >= 0 || (m == -1 && emscripten_get_now() - start > 5000)) break;
  }
  return std::max(wx_net_migration(), 0);
}

// The host leaves a room to its heir for this long (server/protocol.js MIGRATE_MS):
// the others retry joining it meanwhile.
static const double MIGRATE_MS = 20000;

bool web::Replaced() { return wx_net_replaced(); }

static bool resyncing = false, desync_gave_up = false;
void web::Resync(bool gave_up)
{
  if (gave_up) {
    desync_gave_up = true;
    return;
  }
  resyncing = true;
  NetEvent("resyncing");
}
bool web::Resyncing() { return resyncing; }
bool web::GaveUpResync() { return desync_gave_up; }

static double restart_at = 0; // (emscripten_get_now; 0: no restart under way)
static const double RESTART_MS = 20000; // the lobby starts the match by itself this long, else it is the host's again
static bool host_in_lobby = false; // (a client, since the restart)
static std::map<std::string, int> restart_groups; // our teams' alliances in the match (those who joined it got their own)
void web::Restart()
{
  restart_at = emscripten_get_now(); // the game loop ends the match (Game::Run)
  restart_groups.clear();
  host_in_lobby = false;
  for (const ConfigTeam& t : Network::GetInstance()->GetPlayer().GetTeams()) // (ours, played by the AI or not)
    for (const Team* team : GetTeamsList().playing_list)
      if (team->GetId() == t.id)
        restart_groups[t.id] = team->GetGroup();
}
const std::map<std::string, int>& web::RestartGroups() { return restart_groups; }
void web::HostInLobby() { host_in_lobby = true; }
bool web::HostReadyToRestart() { return host_in_lobby; }
bool web::Restarting() { return restart_at && emscripten_get_now() - restart_at < RESTART_MS; }

bool web::HostAgain()
{
  set_net_host(net.address.c_str(), !net.password.empty());
  if (Network::ServerTakeOver(WARMUX_NETWORK_PORT, net.room, net.password) != CONNECTED)
    return false;
  if (Seat::CatchingUp())
    Seat::Caught(NULL); // its history has run: only its end waited for a frame of the host
  uint left; // back to a paused room (Seat::Keep), our teams kept as a left player's
  if (Away::LeftWith(Seat::Digest(Seat::Mine()), left))
    Away::Reseat(Network::GetInstance()->GetPlayer().GetId(), left);
  net.role = "host";
  NetEvent("migrating", "host");
  NetEvent("connected");
  return true;
}

static connection_state_t Connect(bool host, bool rejoin)
{
  set_net_password(net.password.c_str());
  if (host) {
    set_net_host(net.address.c_str(), !net.password.empty());
    return Network::ServerStart(WARMUX_NETWORK_PORT, net.room, net.password);
  }
  connection_state_t conn;
  double start = emscripten_get_now();
  while ((conn = Network::ClientStart(net.address, WARMUX_NETWORK_PORT, net.password)) != CONNECTED
         && rejoin && !web::NetQuitRequested() && emscripten_get_now() - start < MIGRATE_MS)
    wait_for_page(500);
  return conn;
}

static std::string JoinFailure()
{
  char* why = wx_net_failure();
  std::string s = *why ? why : NetworkErrorToString(CONN_REJECTED);
  free(why);
  return s;
}

// Connects through the relay, then runs the engine's lobby (team choice,
// chat, start) and the game, as NetworkConnectionMenu does natively. A client
// is `connected` once its host answered in its lobby (NetworkMenu::WaitForHost);
// `error` {message}: why a join failed, as web_socket.js tells (no-room,
// unreachable, refused...: see WxNet.refused) unless the engine knows better
// (a wrong password), else the engine's message. When a client's host
// leaves, the room goes on: its heir hosts it again and the others rejoin
// (`net` migrating {message: host|join}), or its host comes back after it
// dropped and we rejoin it (`rejoin`).
static void RunNetworkGame()
{
  GetTeamsList(); // load teams before networking starts
  if (!net.nickname.empty()) setenv("USER", net.nickname.c_str(), 1); // Player::GetDefaultNickname, team player names
  for (int migration = 0;;) {
    bool host = net.role == "host", rejoin = migration == 1 || migration == 3;
    connection_state_t conn = Connect(host, rejoin);
    if (conn != CONNECTED || !Network::IsConnected()) {
      Network::Disconnect();
      return rejoin ? NetEvent("disconnected", "host-left")
           : NetEvent("error", conn == CONN_REJECTED ? JoinFailure() : NetworkErrorToString(conn));
    }
    bool answered = false;
    if (!web::NetQuitRequested()) { // the page may have left while connecting
      NetworkMenu lobby;
      Network::GetInstance()->network_menu = &lobby;
      if ((answered = host || lobby.WaitForHost())) {
        NetEvent("connected");
        lobby.RunWeb(); // the page draws the lobby (web/lobby.cpp)
      }
      Network::GetInstance()->network_menu = NULL;
    }
    host = net.role == "host"; // (the heir of a host that left mid-game hosts it now)
    bool resync = !host && resyncing && !web::NetQuitRequested();
    resyncing = false;
    migration = (host && web::Replaced() && !web::NetQuitRequested()) || resync ? 1 // (rejoining it as a player)
      : host || !answered || web::NetQuitRequested() ? 0 : web::HostMigration();
    Network::Disconnect();
    if (!migration) {
      // left: the player chose to; host-left: a client's host closed the game;
      // else the others left (the master) or the connection was lost
      bool desync = desync_gave_up;
      desync_gave_up = false;
      return NetEvent("disconnected", web::NetQuitRequested() ? "left" : desync ? "desync"
                      : !host && wx_net_host_left() ? "host-left" : "lost");
    }
    net.role = migration == 2 ? "host" : "join";
    NetEvent("migrating", resync ? "resync" : migration == 3 ? "rejoin" : net.role);
  }
}

// Whose turn it is, for the touch controls: {mine: a local human plays now,
// weapon: its id, menu: the weapons menu is open, bar: [width, height] of the
// bottom bar in fractions of the screen}. Sent when it changes.
static bool MyTurn()
{
  Game::game_loop_state_t state = Game::GetInstance()->ReadState();
  return (state == Game::PLAYING || state == Game::HAS_PLAYED) && !Replay::GetConstInstance()->IsPlaying()
      && ActiveTeam().IsLocalHuman() && !ActiveCharacter().IsDead();
}
static std::string Fraction(int part, int whole)
{
  char s[16];
  snprintf(s, sizeof s, "%.3f", whole ? part / double(whole) : 0.0);
  return s;
}
// A jump of the game mode, facing right: [strength, angle in degrees, y down] (Character::Jump).
static std::string Jump(int strength, Double angle)
{
  return "[" + std::to_string(strength) + "," + std::to_string(uround(angle * 180 / PI)) + "]";
}
// Whether the weapon aims now: [lowest, highest, current] firing angle, in
// degrees facing right, y down (Character::SetFiringAngle), else null.
static std::string Aim(Weapon& w)
{
  if (!w.UseCrossHair() || w.IsPreventingWeaponAngleChanges()) return "null";
  auto deg = [](Double a) { return std::to_string(uround(a * 180 / PI)); };
  return "[" + deg(-w.GetMaxAngle()) + "," + deg(-w.GetMinAngle()) + "," + deg(ActiveCharacter().GetAbsFiringAngle()) + "]";
}
// A fuse the player may set: [seconds, longest] (WeaponProjectile::SetTimeOut), else null.
static std::string Fuse(Weapon& w)
{
  WeaponLauncher* launcher = dynamic_cast<WeaponLauncher*>(&w);
  if (!launcher || !launcher->GetProjectile()->change_timeout_allowed() || w.IsOnCooldownFromShot()) return "null";
  return "[" + std::to_string(launcher->GetTimeout()) + "," + std::to_string(2 * launcher->cfg().timeout) + "]";
}
// What the player steers is under way: a tux in the air, the grapple hooked, the jet pack on
static bool Flying(Weapon& w)
{
  if (TuxLauncher* tux = dynamic_cast<TuxLauncher*>(&w)) return tux->IsFlying();
  if (JetPack* jet = dynamic_cast<JetPack*>(&w)) return jet->IsActive();
  return w.GetType() == Weapon::WEAPON_GRAPPLE && w.IsPreventingWeaponAngleChanges();
}
static void ReportTurn()
{
  static std::string last;
  std::string turn = "null";
  if (GameIsRunning()) {
    const Interface* hud = Interface::GetInstance();
    const Surface& window = AppWarmux::GetInstance()->video->window;
    const GameMode::s_character& c = GameMode::GetInstance()->character;
    turn = std::string("{\"mine\":") + (MyTurn() ? "true" : "false") + ",\"weapon\":" + Quote(ActiveTeam().GetWeapon().GetID())
         + ",\"menu\":" + (hud->weapons_menu.IsDisplayed() ? "true" : "false")
         + ",\"bar\":[" + Fraction(hud->GetWidth(), window.GetWidth()) + "," + Fraction(hud->GetMenuHeight(), window.GetHeight()) + "]"
         + ",\"flying\":" + (Flying(ActiveTeam().AccessWeapon()) ? "true" : "false")
         + ",\"facing\":" + (ActiveCharacter().GetDirection() == DIRECTION_LEFT ? "-1" : "1")
         + ",\"aim\":" + Aim(ActiveTeam().AccessWeapon()) + ",\"fuse\":" + Fuse(ActiveTeam().AccessWeapon()) + ",\"charge\":" + (ActiveTeam().GetWeapon().GetMaxStrength().IsNotZero() ? "true" : "false")
         + ",\"jumps\":{\"jump\":" + Jump(c.jump_strength, c.jump_angle) + ",\"high_jump\":" + Jump(c.super_jump_strength, c.super_jump_angle)
         + ",\"back_jump\":" + Jump(c.back_jump_strength, c.back_jump_angle) + "}}";
  }
  if (turn != last) emit("turn", (last = turn).c_str());
}

// Total energy of the local players' teams, sent when it changes (a
// controller rumbles when they are hurt); -1 out of game.
static void ReportEnergy()
{
  static int last = -1;
  int energy = -1;
  if (GameIsRunning()) {
    energy = 0;
    for (Team* t : GetTeamsList().playing_list)
      if (t->IsLocalHuman()) energy += t->ReadEnergy();
  }
  if (energy != last) emit("energy", ("{\"value\":" + std::to_string(last = energy) + "}").c_str());
}

// The next (step 1) or previous (-1) weapon the active team can use, in the
// weapons menu's order, as GetWeaponBySort chooses within a category.
static void CycleWeapon(int step)
{
  if (!MyTurn() || Game::GetInstance()->ReadState() != Game::PLAYING || !ActiveTeam().GetWeapon().CanChangeWeapon()) return;
  const WeaponsList::weapons_list_type& list = Game::GetInstance()->GetWeaponsList()->GetList();
  std::vector<Weapon*> weapons(list.begin(), list.end());
  int n = weapons.size(), i = std::find(weapons.begin(), weapons.end(), &ActiveTeam().GetWeapon()) - weapons.begin();
  bool open = ActiveMap()->LoadedData()->IsOpened();
  for (int k = 1; k < n; k++) {
    Weapon* w = weapons[((i + step * k) % n + n) % n];
    if (ActiveTeam().ReadNbAmmos(w->GetType()) != 0 && (open || w->CanBeUsedOnClosedMap()))
      return ActionHandler::GetInstance()->NewAction(new Action(Action::ACTION_PLAYER_CHANGE_WEAPON, w->GetType()));
  }
}

void web::WaitFrame()
{
  ReportTurn();
  ReportEnergy();
  web::ReportHud();
  web::ReportOverlay();
  yield_to_browser();
}

EM_ASYNC_JS(void, wait_paint, (), { await new Promise(document.hidden ? setTimeout : requestAnimationFrame); });
// The page's calls into the engine (the wx_* exports) are synchronous: no
// yielding inside them. Each export holds a PageCall while it runs.
static int page_calls = 0;
struct PageCall { PageCall() { page_calls++; } ~PageCall() { page_calls--; } };
bool web::InPageCall() { return page_calls; }
void web::Breathe()
{
  static double last = 0;
  if (page_calls || emscripten_get_now() - last < 100)
    return;
  wait_paint();
  last = emscripten_get_now();
}

bool web::WaitForGame()
{
  static bool ready = false;
  if (!ready) { ready = true; emit("ready", NULL); }
  else {
    web::SyncConfig(); // the game menu saved the chosen teams/map
    if (!game_reported) emit("quit", NULL); // left the game before its end
  }
  MapsList::iterator next_map = MapsList::GetInstance()->lst.begin();
  while (!game_requested) {
    if (engine_menu_requested()) return false;
    // Idle in the web menus: read one map's info per pass, which the game
    // menu would otherwise all parse at once when the game starts.
    if (next_map != MapsList::GetInstance()->lst.end())
      (*next_map++)->LoadBasicInfo();
    SDL_PumpEvents();
    SDL_FlushEvents(SDL_FIRSTEVENT, SDL_LASTEVENT);
    wait_for_page(50);
  }
  FitVideoToCanvas();
  game_requested = false;
  game_reported = false;
  if (!replay_requested.empty()) { // ReplayMenu::signal_ok
    std::string file = replay_requested;
    replay_requested.clear();
    StartPlaying(file);
    return WaitForGame();
  }
  if (net.role.empty())
    return true;
  RunNetworkGame();
  return WaitForGame();
}

uint32_t web::StartSeed() { return seed_requested; }
void web::GameStarted()
{
  web::HudReset(); web::OverlayReset(); wx_net_playing(); emit("game-started", NULL);
  restart_at = 0;
#ifdef WX_TEST_HOOKS
  EM_ASM(globalThis.__wxModule = Module); // (test builds: a test's page sends commands, as test-desync)
#endif
}

// The game just played, as ResultsMenu's "Save replay?" tab would save it
// (the recorder is reset once the results are up): saved again under the
// player's name and comment by wx_command save-replay.
static const char* LAST_REPLAY = "/tmp/last-game.wrf";
static const char* SNAPSHOT = "/tmp/snapshot.wrf"; // a debug snapshot's replay, saved or to play (SaveSnapshot)
static bool last_replay = false;

void web::GameOver()
{
  game_reported = true;
  Replay* replay = Replay::GetInstance();
  last_replay = replay->IsRecording() && replay->SaveReplay(LAST_REPLAY);
  bool replaying = replay->IsPlaying();
  std::string teams, winner = "null";
  for (Team* t : GetTeamsList().playing_list) {
    bool alive = t->NbAliveCharacter() > 0;
    if (alive) winner = winner == "null" ? Quote(t->GetId()) : "null"; // a single survivor wins
    teams += (teams.empty() ? "" : ",") + std::string("{\"id\":") + Quote(t->GetId()) + ",\"name\":" + Quote(t->GetName())
           + ",\"energy\":" + std::to_string(t->ReadEnergy()) + ",\"alive\":" + (alive ? "true" : "false") + "}";
  }
  emit("game-over", ("{\"winner\":" + winner + ",\"teams\":[" + teams + "]"
                     + ",\"recorded\":" + (last_replay ? "true" : "false") + ",\"replay\":" + (replaying ? "true" : "false") + "}").c_str());
}

void web::SyncConfig()
{
  EM_ASM(FS.syncfs(false, (e) => e && err('config sync failed', e)));
}

// Game tab overrides (game_mode_editor.cpp) of the last wx_start_game,
// applied over the chosen mode once GameMenu has loaded it.
static std::string game_rules = "{}";
static const char* SWITCHING[] = { "always", "within_team", "before_action", "never" }; // ComboBox values

// The editable value of a weapon setting, as WeaponCfgBox shows it (ints).
static int ElementValue(const ConfigElement* e, int* min)
{
  switch (e->m_type) {
  case ConfigElement::TYPE_INT:
    { auto el = static_cast<const IntConfigElement*>(e); *min = el->m_min; return *el->m_val; }
  case ConfigElement::TYPE_UINT:
    { auto el = static_cast<const UintConfigElement*>(e); *min = el->m_min; return *el->m_val; }
  case ConfigElement::TYPE_DOUBLE:
    { auto el = static_cast<const DoubleConfigElement*>(e); *min = el->m_min.toDouble(); return el->m_val->toDouble(); }
  default:
    *min = 0; return *static_cast<const BoolConfigElement*>(e)->m_val;
  }
}
static void SetElementValue(ConfigElement* e, int v)
{
  switch (e->m_type) {
  case ConfigElement::TYPE_INT:    *static_cast<IntConfigElement*>(e)->m_val = v; break;
  case ConfigElement::TYPE_UINT:   *static_cast<UintConfigElement*>(e)->m_val = v; break;
  case ConfigElement::TYPE_DOUBLE: *static_cast<DoubleConfigElement*>(e)->m_val = v; break;
  case ConfigElement::TYPE_BOOL:   *static_cast<BoolConfigElement*>(e)->m_val = v; break;
  }
}

// Game tab values ({rules: {..., weapons}}) over the loaded game mode.
static void ApplyRules(const char* json)
{
  auto num = [json](const std::string& key, double current) { return json_num(json, ("rules." + key).c_str(), current); };
  GameMode* mode = GameMode::GetInstance();
  std::string rules = Str(json, "rules.rules");
  if (rules.empty()) return; // no Game tab: the mode's own values
  mode->rules = rules;
  for (int i = 0; i < 4; i++)
    if (Str(json, "rules.characterSwitching") == SWITCHING[i])
      mode->allow_character_selection = GameMode::manual_change_character_t(i);
  mode->duration_turn = num("turnDuration", mode->duration_turn);
  mode->character.init_energy = num("initialEnergy", mode->character.init_energy);
  mode->character.max_energy = num("maxEnergy", mode->character.max_energy);
  mode->duration_before_death_mode = num("deathModeDelay", mode->duration_before_death_mode);
  mode->damage_per_turn_during_death_mode = num("deathModeDamage", mode->damage_per_turn_during_death_mode);
  mode->gravity = num("gravity", mode->gravity);
  // weapons: {<id>: {ammo, <setting>: value}}, edited values only (WeaponCfgBox::Apply)
  for (Weapon* w : mode->GetWeaponsList()->GetList()) {
    std::string key = "weapons." + w->GetID() + ".";
    w->WriteInitialNbAmmo(num(key + "ammo", w->ReadInitialNbAmmo()));
    for (ConfigElement* e : *w->GetConfig()) {
      int min, v = ElementValue(e, &min);
      if (e->m_important) SetElementValue(e, num(key + e->m_name, v));
    }
  }
}

void web::ApplyGameRules() { ApplyRules(game_rules.c_str()); }

bool web::LoadGameRules()
{
  Config::GetInstance()->SetGameMode(Str(game_rules.c_str(), "mode"));
  bool loaded = GameMode::GetInstance()->Load();
  ApplyGameRules();
  return loaded;
}

static bool Bool(const char* json, const char* path, bool current)
{
  std::string v = Str(json, path);
  return v.empty() ? current : v == "true";
}

void web::SetGameRules(const std::string& json)
{
  game_rules = json;
  // the room's options ({wait, timeout, ai}, network/away.h)
  Away::wait = Bool(json.c_str(), "room.wait", Away::wait);
  Away::ai = Bool(json.c_str(), "room.ai", Away::ai);
  Away::timeout = std::min(std::max(json_num(json.c_str(), "room.timeout", Away::timeout), 0.0), 10.0);
  if (LoadGameRules()) SendGameMode();
}

// The loaded game mode as wx_game_mode tells it (below).
std::string web::GameModeJson()
{
  GameMode* mode = GameMode::GetInstance();
  std::string weapons;
  if (mode->GetWeaponsList()) for (Weapon* w : mode->GetWeaponsList()->GetList()) {
    std::string settings;
    for (ConfigElement* e : *w->GetConfig()) {
      if (!e->m_important) continue;
      int min, v = ElementValue(e, &min);
      settings += (settings.empty() ? "" : ",") + std::string("{\"name\":") + Quote(e->m_name)
                + ",\"value\":" + std::to_string(v) + ",\"min\":" + std::to_string(min)
                + ",\"bool\":" + (e->m_type == ConfigElement::TYPE_BOOL ? "true" : "false") + "}";
    }
    weapons += (weapons.empty() ? "" : ",") + std::string("{\"id\":") + Quote(w->GetID()) + ",\"name\":" + Quote(w->GetName())
             + ",\"ammo\":" + std::to_string(w->ReadInitialNbAmmo()) + ",\"settings\":[" + settings + "]}";
  }
  return "{\"rules\":" + Quote(mode->rules) + ",\"turnDuration\":" + std::to_string(mode->duration_turn)
       + ",\"characterSwitching\":" + Quote(SWITCHING[mode->allow_character_selection])
       + ",\"initialEnergy\":" + std::to_string(mode->character.init_energy)
       + ",\"maxEnergy\":" + std::to_string(mode->character.max_energy)
       + ",\"deathModeDelay\":" + std::to_string(mode->duration_before_death_mode)
       + ",\"deathModeDamage\":" + std::to_string(mode->damage_per_turn_during_death_mode)
       + ",\"gravity\":" + std::to_string(mode->gravity) + ",\"weapons\":[" + weapons + "]}";
}

// In-game menus (pause, help, options) are the UI's: show one and wait for
void web::LoadingStep(unsigned step, unsigned steps, const std::string& label)
{
  emit("loading", ("{\"step\":" + std::to_string(step) + ",\"steps\":" + std::to_string(steps)
                   + ",\"label\":" + Quote(label) + "}").c_str());
}

// wx_command resume/quit. Returns true when the player quits the game.
static enum { NO_MENU, IN_MENU, RESUMED, QUIT } menu_state = NO_MENU;
// Behind the menu, the game's frame is drawn again once the page shows it and
// it was lost meanwhile: the canvas' WebGL context came back from a loss, the
// page's world renderer is a new one (Module.sceneEpoch), or the size changed.
static bool redraw = false;
EM_JS(int, renderer_changed, (), {
  const epoch = Module.sceneEpoch | 0, changed = epoch !== Module.drawnEpoch;
  Module.drawnEpoch = epoch;
  return changed;
});

bool web::ShowMenu(const char* name)
{
  emit("menu", ("{\"name\":" + Quote(name) + "}").c_str());
  menu_state = IN_MENU;
  do {
    wait_for_page(20);
    NetworkThread::Poll(); // keep the connection alive, as Menu::HandleEvents does
    ActionHandler::GetInstance()->ExecFrameLessActions(); // the others' news (away, votes)
    SDL_PumpEvents(); // the canvas' input belongs to the menu (e.g. the Esc that closes it)
    SDL_FlushEvents(SDL_FIRSTEVENT, SDL_LASTEVENT);
    if (!web::PageHidden() && (renderer_changed() | redraw)) {
      redraw = false;
      Game::GetInstance()->Redraw();
    }
  } while (menu_state == IN_MENU);
  bool quit = menu_state == QUIT;
  menu_state = NO_MENU;
  return quit;
}

// Question::Ask (gui/question.cpp) on the web: the page shows the question
// and answers with wx_command answer; the game waits (network still polled,
// as the native network thread would be). Inside a page call nothing can
// wait: the question is only logged and gets its default answer.
static enum { NO_QUESTION, ASKING, ANSWERED } question_state = NO_QUESTION;
static int question_answer = 0;

int web::Ask(const std::string& text, bool warning, int fallback)
{
  if (page_calls || question_state == ASKING) return fallback;
  emit("question", ("{\"text\":" + Quote(text) + ",\"warning\":" + (warning ? "true" : "false") + "}").c_str());
  question_state = ASKING;
  question_answer = fallback;
  do {
    wait_for_page(20);
    NetworkThread::Poll();
    SDL_PumpEvents(); // the canvas' input belongs to the question (the click or key that closes it)
    SDL_FlushEvents(SDL_FIRSTEVENT, SDL_LASTEVENT);
  } while (question_state == ASKING);
  question_state = NO_QUESTION;
  return question_answer;
}

// --- replays (ReplayMenu, ResultsMenu's "Save replay?" tab) ------------------
// Replays live in the personal data dir (IndexedDB), as FileListBox lists it natively.
static std::string ReplayDir() { return Config::GetInstance()->GetPersonalDataDir(); }

// {name, comment}: the last game's replay under that name (".wrf" added),
// then a `replay-saved` event {status: saved|failed|invalid, name}.
static void SaveReplayAs(const char* json)
{
  std::string name = Str(json, "name"), comment = Str(json, "comment"), status = "invalid";
  for (char& c : comment) if (c == '\n' || c == '\r') c = ' ';
  if (comment.empty()) comment = _("No comment."); // an empty line would not read back (ReplayInfoFromFile)
  if (!name.empty() && name.find('/') == std::string::npos && name[0] != '.') {
    if (name.size() < 4 || strcasecmp(name.c_str() + name.size() - 4, ".wrf")) name += ".wrf";
    status = "failed";
    std::string data;
    if (FILE* in = last_replay ? fopen(LAST_REPLAY, "rb") : NULL) {
      char chunk[4096];
      for (size_t n; (n = fread(chunk, 1, sizeof chunk, in)) > 0; ) data.append(chunk, n);
      fclose(in);
    }
    // ReplayInfo::DumpToFile: magic (4), version line, duration and date (8), comment line, ...
    size_t version_end = data.size() > 4 ? data.find('\n', 4) : std::string::npos;
    size_t comment_end = version_end == std::string::npos || data.size() < version_end + 9 ? std::string::npos
                       : data.find('\n', version_end + 9);
    if (comment_end != std::string::npos) {
      data.replace(version_end + 9, comment_end - (version_end + 9), comment);
      std::string dir = ReplayDir();
      if (!DoesFolderExist(dir)) CreateFolder(dir);
      if (FILE* out = fopen((dir + name).c_str(), "wb")) {
        bool good = fwrite(data.data(), 1, data.size(), out) == data.size();
        good = fclose(out) == 0 && good;
        if (good) status = "saved";
        web::SyncConfig();
      }
    }
  }
  emit("replay-saved", ("{\"status\":" + Quote(status) + ",\"name\":" + Quote(name) + "}").c_str());
}

// A ballot of a vote to kick a player out, the page's own included ({kind:
// start|yes|no|kicked|kept, target}: see ACTION_VOTE). The host's verdict
// "kicked" also closes the target's link, unless it left first (5 s).
static void SendVote(const char* json)
{
  Network* net = Network::GetInstance();
  if (!Network::IsConnected()) return;
  int me = net->GetPlayer().GetId(), target = json_num(json, "target", -1);
  std::string kind = Str(json, "kind");
  Action a(Action::ACTION_VOTE);
  a.Push(me);
  a.Push(kind);
  a.Push(target);
  net->SendActionToAll(a);
  web::Vote(me, kind, target);
  if (kind != "kicked" || !net->IsServer()) return;
  for (DistantComputer* host : net->LockRemoteHosts())
    if (host->GetPlayer(target)) host->ForceDisconnection(5000);
  net->UnlockRemoteHosts();
}

// --- debug snapshots (web/src/engine/snapshot.ts) ----------------------------
// The game so far as a replay (its seed, rules, teams and every action run),
// and the view: another page plays it to the same game time, paused there
// (wx_command seek), and frames the same view (view). A `snapshot` event
// {file: this file, or null when the game is not recorded (a replay), map,
// time, x, y (the view's centre, world pixels), zoom}; then a paused game
// draws once more, for the page's screenshot.
static void SaveSnapshot()
{
  Replay* replay = Replay::GetInstance();
  bool saved = replay->IsRecording() && replay->SaveReplay(SNAPSHOT);
  Camera* camera = Camera::GetInstance();
  Point2i centre = camera->GetPosition() + camera->GetSize() / 2;
  char view[96];
  snprintf(view, sizeof view, ",\"time\":%u,\"x\":%d,\"y\":%d,\"zoom\":%.4f", GameTime::GetInstance()->Read(), centre.x, centre.y, camera->GetZoom() / camera->GetBase());
  emit("snapshot", ("{\"file\":" + (saved ? Quote(SNAPSHOT) : std::string("null")) + ",\"map\":" + Quote(ActiveMap()->GetRawName()) + view + "}").c_str());
  redraw = true;
}

// --- exports ------------------------------------------------------------------

extern "C" {

// The saved replays (ReplayMenu: version, date, duration, comment, teams):
// [{file, valid, error?, version, playable (this version), date (s since
//  1970), duration (ms), comment, map, teams: [id]}], newest first.
EMSCRIPTEN_KEEPALIVE const char* wx_replays()
{
  PageCall call;
  static std::string json;
  std::vector<std::pair<time_t, std::string>> found;
  std::string dir = ReplayDir();
  if (FolderSearch* f = OpenFolder(dir)) {
    bool file = true; // in: files wanted too; out: whether it is one
    for (const char* name; (name = FolderSearchNext(f, file)); file = true) {
      size_t n = strlen(name);
      if (!file || n < 5 || strcasecmp(name + n - 4, ".wrf")) continue;
      FILE* in = fopen((dir + name).c_str(), "rb");
      if (!in) continue;
      ReplayInfo* info = ReplayInfo::ReplayInfoFromFile(in);
      fclose(in);
      std::string item = "{\"file\":" + Quote(name) + ",\"valid\":" + (info->IsValid() ? "true" : "false");
      if (!info->IsValid()) item += ",\"error\":" + Quote(info->GetLastError());
      else {
        std::string teams;
        for (const ConfigTeam& t : info->GetTeams()) teams += (teams.empty() ? "" : ",") + Quote(t.id);
        item += ",\"version\":" + Quote(info->GetVersion())
              + ",\"playable\":" + (info->GetVersion() == Constants::WARMUX_VERSION ? "true" : "false")
              + ",\"date\":" + std::to_string((long long)info->GetDate())
              + ",\"duration\":" + std::to_string(info->GetMillisecondsDuration())
              + ",\"comment\":" + Quote(info->GetComment()) + ",\"map\":" + Quote(info->GetMapId())
              + ",\"teams\":[" + teams + "]";
      }
      found.push_back({info->IsValid() ? info->GetDate() : 0, item + "}"});
      delete info;
    }
    CloseFolder(f);
  }
  std::sort(found.begin(), found.end(), [](const std::pair<time_t, std::string>& a, const std::pair<time_t, std::string>& b) { return a.first > b.first; });
  json = "[";
  for (auto& r : found) json += (json.size() > 1 ? "," : "") + r.second;
  json += "]";
  return json.c_str();
}

// Engine-side data for the menus: teams, maps and game modes (built-in and
// saved), the custom teams of the Teams editor, and the volumes.
EMSCRIPTEN_KEEPALIVE const char* wx_catalog()
{
  PageCall call;
  static std::string json;
  std::vector<std::string> teams, modes;
  for (Team* t : GetTeamsList().full_list) teams.push_back(t->GetId());
  for (auto& m : GameMode::ListGameModes()) modes.push_back(m.first);
  std::string custom;
  GetCustomTeamsList().LoadList();
  for (CustomTeam* t : GetCustomTeamsList().GetList())
    custom += (custom.empty() ? "" : ",") + std::string("{\"name\":") + Quote(t->GetName())
            + ",\"characters\":" + List(t->GetCharactersNameList()) + "}";
  const Config* cfg = Config::GetConstInstance();
  json = "{\"teams\":" + List(teams) + ",\"maps\":" + List(MapsList::GetInstance()->GetAvailableMaps())
       + ",\"gameModes\":" + List(modes) + ",\"customTeams\":[" + custom + "]"
       + ",\"config\":{\"music\":" + std::to_string(cfg->GetVolumeMusic())
       + ",\"effects\":" + std::to_string(cfg->GetVolumeEffects()) + "}}";
  return json.c_str();
}

// A game mode (built-in or saved) as the Game tab edits it (GameModeEditor):
// {rules, turnDuration, characterSwitching, initialEnergy, maxEnergy,
//  deathModeDelay, deathModeDamage, gravity,
//  weapons: [{id, name, ammo, settings: [{name, value, min, bool}]}]}.
static GameMode* LoadGameMode(const std::string& name)
{
  Config::GetInstance()->SetGameMode(name);
  GameMode* mode = GameMode::GetInstance();
  mode->Load();
  return mode;
}

EMSCRIPTEN_KEEPALIVE const char* wx_game_mode(const char* name)
{
  PageCall call;
  static std::string json;
  if (GameIsUnderway()) return "null"; // not under a game, nor one loading
  LoadGameMode(name);
  json = web::GameModeJson();
  return json.c_str();
}

// The Options menu (options_menu.cpp SaveOptions); every key is optional.
// {music, effects: 0-100, musicOn, effectsOn, frequency: Hz, warnNewPlayer,
//  wind: 0-100, multisky, energy, names, maxFps, lefthanded, scrollOnBorder, scrollBorderSize, wasd,
//  language: a code of engine/po, whose locale pack (and font) the UI mounted}
EMSCRIPTEN_KEEPALIVE void wx_set_config(const char* json)
{
  PageCall call;
  Config* cfg = Config::GetInstance();
  // Config's load applied the saved language before its pack was mounted: apply it once more.
  static bool language_loaded = false;
  std::string language = Str(json, "language");
  if (!language.empty() && (!language_loaded || language != cfg->GetLanguage())) {
    language_loaded = true;
    cfg->SetLanguage(language);
  }
  JukeBox* jukebox = JukeBox::GetInstance();
  uint max = Config::GetMaxVolume();
  double music = json_num(json, "music", -1), effects = json_num(json, "effects", -1);
  if (music >= 0) cfg->SetVolumeMusic(uint((music * max + 50) / 100));
  if (effects >= 0) cfg->SetVolumeEffects(uint((effects * max + 50) / 100));
  bool music_on = Bool(json, "musicOn", cfg->GetSoundMusic());
  if (music_on != cfg->GetSoundMusic()) jukebox->ActiveMusic(music_on);
  cfg->SetSoundEffects(Bool(json, "effectsOn", cfg->GetSoundEffects()));
  jukebox->SetFrequency(json_num(json, "frequency", cfg->GetSoundFrequency())); // reopens audio on change
  cfg->SetWarnOnNewPlayer(Bool(json, "warnNewPlayer", cfg->GetWarnOnNewPlayer()));

  uint wind = json_num(json, "wind", cfg->GetWindParticlesPercentage());
  if (wind != cfg->GetWindParticlesPercentage()) {
    cfg->SetWindParticlesPercentage(wind);
    if (GameIsRunning()) Wind::GetRef().Reset();
  }
  cfg->SetDisplayMultiLayerSky(Bool(json, "multisky", cfg->GetDisplayMultiLayerSky()));
  cfg->SetDisplayEnergyCharacter(Bool(json, "energy", cfg->GetDisplayEnergyCharacter()));
  cfg->SetDisplayNameCharacter(Bool(json, "names", cfg->GetDisplayNameCharacter()));
  Video* video = AppWarmux::GetInstance()->video;
  video->SetMaxFps(json_num(json, "maxFps", video->GetMaxFps()));

  cfg->SetLeftHandedMouse(Bool(json, "lefthanded", cfg->GetLeftHandedMouse()));
  cfg->SetScrollOnBorder(Bool(json, "scrollOnBorder", cfg->GetScrollOnBorder()));
  cfg->SetScrollBorderSize(json_num(json, "scrollBorderSize", cfg->GetScrollBorderSize()));
  Keyboard::GetInstance()->wasd = Bool(json, "wasd", false);
  cfg->Save();
  web::SyncConfig();
}

// {map, mode, rules?: GameRules, teams: [{id, name, group, characters,
//  player: human|ai|ai_dumb|ai_strong}], network?, seed?}
EMSCRIPTEN_KEEPALIVE void wx_start_game(const char* json)
{
  PageCall call;
  // {replay: a file of wx_replays}, or {snapshot: true} (the debug snapshot
  // the page wrote, below): plays it (its map's pack mounted) instead.
  std::string replay = Str(json, "replay");
  replay_requested = Bool(json, "snapshot", false) ? SNAPSHOT
                   : replay.empty() || replay.find('/') != std::string::npos ? "" : ReplayDir() + replay;
  if (!replay_requested.empty()) {
    game_requested = true;
    return;
  }
  seed_requested = uint32_t(json_num(json, "seed", 0));
  Config* cfg = Config::GetInstance();
  cfg->SetMapName(Str(json, "map"));
  MapsList::GetInstance()->SelectMapByName(cfg->GetMapName()); // the game menu shows the active map
  cfg->SetGameMode(Str(json, "mode"));
  std::list<ConfigTeam>& teams = cfg->AccessTeamList();
  teams.clear();
  for (int i = 0, n = json_num(json, "teams", 0); i < n; i++) {
    std::string t = "teams." + std::to_string(i) + ".";
    std::string player = Str(json, t + "player");
    std::string ai = player == "human" ? NO_AI_NAME : player == "ai_dumb" ? DUMB_AI_NAME
                   : player == "ai_strong" ? STRONG_AI_NAME : DEFAULT_AI_NAME;
    teams.push_back({Str(json, t + "id"), Str(json, t + "name"), uint(json_num(json, (t + "characters").c_str(), 4)),
                     ai, uint(json_num(json, (t + "group").c_str(), i))});
  }
  game_rules = json; // rules and weapons: applied by ApplyGameRules
  // network: {role: host|join, relay?, room, password?}
  net.role = Str(json, "network.role");
  std::string relay = Str(json, "network.relay");
  net.room = Str(json, "network.room");
  net.address = relay.empty() ? net.room : relay + "/" + net.room;
  net.password = Str(json, "network.password");
  net.nickname = Str(json, "network.nickname");
  Seat::SetMine(Str(json, "network.seat")); // this player's for this room: it comes back to its teams with it
  net_quit = false;
  game_requested = true;
}

// Custom teams (options_menu.cpp Teams editor), saved in the personal config
// dir like natively: {name, characters: [10 names], previous?: old name}.
static void SaveCustomTeam(const char* json)
{
  GetCustomTeamsList().LoadList();
  std::string previous = Str(json, "previous");
  CustomTeam* team = previous.empty() ? NULL : GetCustomTeamsList().GetByName(previous);
  if (!team) team = new CustomTeam(Str(json, "name"));
  team->SetName(Str(json, "name"));
  for (uint i = 0; i < CustomTeam::MAX_CHARACTERS; i++)
    team->SetCharacterName(i, Str(json, "characters." + std::to_string(i)));
  team->Save();
  if (previous.empty()) delete team; // not in the list: LoadList() reads it back
  web::SyncConfig();
}

// {type: pause|resume|quit|resize}, {type: weapon, id}, {type: zoom|cancel-press|key|wheel|weapons-menu|cycle-weapon|chat}
// (the touch controls, below) in game;
// {type: save-team, ...}, {type: delete-team, name} or {type: save-mode, ...} in the menus.
EMSCRIPTEN_KEEPALIVE void wx_command(const char* json)
{
  PageCall call;
  std::string type = Str(json, "type");
  if (type == "save-team") return SaveCustomTeam(json);
  if (type == "save-mode") { // the Game tab's Save button: {name, mode, rules}
    if (GameIsUnderway()) return;
    LoadGameMode(Str(json, "mode"));
    ApplyRules(json);
    GameMode::GetInstance()->ExportToFile(Str(json, "name"));
    return web::SyncConfig();
  }
  if (type == "answer") { // {value?}: the answer to the question shown (web::Ask)
    if (question_state == ASKING) {
      question_answer = json_num(json, "value", question_answer);
      question_state = ANSWERED;
    }
    return;
  }
  if (type == "save-replay") return SaveReplayAs(json);
  if (type == "music-loaded") return JukeBox::GetInstance()->MusicArrived(Str(json, "file")); // {file}: its pack is mounted
  if (type == "delete-team") {
    GetCustomTeamsList().LoadList();
    if (CustomTeam* team = GetCustomTeamsList().GetByName(Str(json, "name"))) team->Delete();
    return web::SyncConfig();
  }
  if (type.compare(0, 6, "lobby-") == 0) { web::LobbyQueue(json); return; } // the network lobby (web/lobby.cpp)
  if (type == "map-ready") { mounted_maps.insert(Str(json, "id")); return; } // {id}: its pack is mounted
  if (type == "vote") return SendVote(json);
  if (type == "stand-in") return Away::SetStandIn(Bool(json, "on", false)); // {on}: the AI plays for us when we are away
  if (type == "join") return Join::Ask(json_num(json, "count", 0)); // {count}: teams to join the running match with
  // The canvas' WebGL context is back after a loss (bridge.ts): SDL's renderer starts afresh.
  if (type == "gl-restored") {
    redraw = true;
    return AppWarmux::GetInstance()->video->RestoreRenderer();
  }
  if (type == "restart") { // the host's pause menu: the match again from scratch, for everyone
    Network* n = Network::GetInstance();
    if (!n->IsServer() || !GameIsRunning() || web::Restarting()) return;
    Action a(Action::ACTION_GAME_RESTART);
    n->SendActionToAll(a);
    return web::Restart();
  }
  if (type == "quit") net_quit = true; // out of the network game (set up, or waiting for its host)
  if (type == "quit" && !GameIsRunning()) return;
  if (!GameIsRunning()) return;
#ifdef WX_TEST_HOOKS
  // (Test builds only, never a release: our game goes out of sync, as a bug would make it.)
  if (type == "test-desync") return RandomSync().SetSeed(RandomSync().GetSeed() ^ 0x5a5a5a5au);
#endif
  // The view (web/src/camera): {zoom, x, y} zooms about frame pixel x, y; a pinch takes the press over
  if (type == "zoom") return Camera::GetInstance()->SetZoom(json_num(json, "zoom", 1), Point2f(json_num(json, "x", 0), json_num(json, "y", 0)));
  if (type == "cancel-press") return Mouse::GetInstance()->CancelPress();
  if (type == "snapshot") return SaveSnapshot();
  if (type == "seek") { // {time}: a replay (a debug snapshot's) runs to that game time at once, paused there
    if (!Replay::GetConstInstance()->IsPlaying()) return;
    Game::GetInstance()->RequestPause(true);
    return Game::GetInstance()->RequestTime(uint(json_num(json, "time", 0)));
  }
  if (type == "view") { // {x, y, zoom}: the view's centre (world pixels) and zoom; the camera stops following (until a new object or turn)
    Camera* camera = Camera::GetInstance();
    Point2i frame = GetMainWindow().GetSize();
    camera->SetZoom(json_num(json, "zoom", 1) * camera->GetBase(), Point2f(frame.x / 2.0f, frame.y / 2.0f));
    camera->SetXYabs(Point2i(int(json_num(json, "x", 0)), int(json_num(json, "y", 0))) - camera->GetSize() / 2);
    return camera->Override();
  }
  // The page's HUD (web/hud.cpp): hud-click|hud-long-click {target}, hud-rect {bottom}, pick-weapon {id}, close-weapons-menu
  if (web::HudCommand(type, Str(json, type == "pick-weapon" ? "id" : type == "replay" ? "action" : "target"), json_num(json, type == "minimap" ? "x" : "bottom", 0), json_num(json, "y", 0))) return;
  if (type == "resize") { // the canvas changed size (rotation)
    FitVideoToCanvas();
    Camera* camera = Camera::GetInstance(); // the zoom's range and the view's room follow the new frame
    Point2i frame = GetMainWindow().GetSize();
    camera->SetZoom(camera->GetZoom(), Point2f(frame.x / 2.0f, frame.y / 2.0f));
    redraw = true;
  } else if (type == "pause") {
    if (menu_state == NO_MENU) Game::GetInstance()->UserAsksForMenu(); // as Esc does
  } else if (type == "resume" || type == "quit") {
    if (menu_state == IN_MENU) menu_state = type == "quit" ? QUIT : RESUMED;
    else if (type == "quit") Game::GetInstance()->UserAsksForEnd();
  } else if (type == "key") { // {action: as in the key bindings, pressed}
    Keyboard::GetInstance()->HandleAction(Str(json, "action"), Bool(json, "pressed", false));
  } else if (type == "fuse") { // {seconds}: the fuse (touch: the weapon button held), as the number keys set it
    if (!MyTurn() || Game::GetInstance()->ReadState() != Game::PLAYING) return;
    ActionHandler::GetInstance()->NewAction(new Action(Action::ACTION_WEAPON_SET_TIMEOUT, int32_t(json_num(json, "seconds", 0))));
  } else if (type == "aim" || type == "shoot-at") { // the touch slingshot: {angle (degrees, as in turn.aim), facing} or {strength: 0-1}
    if (!MyTurn() || Game::GetInstance()->ReadState() != Game::PLAYING) return;
    Action* a = type == "aim" ? new Action(Action::ACTION_CHARACTER_AIM, Double(json_num(json, "angle", 0)) * PI / 180, int32_t(json_num(json, "facing", 1)))
                              : new Action(Action::ACTION_WEAPON_SHOOT_AT, Double(json_num(json, "strength", 0)));
    ActionHandler::GetInstance()->NewAction(a);
  } else if (type == "target") { // {x, y: world pixels, facing?}: the touch target flows' confirm (air attack, teleport...): as a click there, facing first
    if (!MyTurn() || Game::GetInstance()->ReadState() != Game::PLAYING) return;
    int facing = int(json_num(json, "facing", 0));
    Character& c = ActiveCharacter();
    if (facing && (facing < 0) != (c.GetDirection() == DIRECTION_LEFT))
      ActionHandler::GetInstance()->NewAction(new Action(Action::ACTION_CHARACTER_AIM, c.GetAbsFiringAngle(), int32_t(facing)));
    Action* a = new Action(Action::ACTION_WEAPON_SET_TARGET);
    a->Push(Point2i(int(json_num(json, "x", 0)), int(json_num(json, "y", 0))));
    ActionHandler::GetInstance()->NewAction(a);
  } else if (type == "wheel") { // {up}: the mouse wheel's weapon setting (timer, girder angle...)
    if (!MyTurn() || Game::GetInstance()->ReadState() != Game::PLAYING) return;
    Weapon& w = ActiveTeam().AccessWeapon();
    if (Bool(json, "up", true)) w.HandleMouseWheelUp(false); else w.HandleMouseWheelDown(false);
  } else if (type == "weapons-menu") { // toggles the engine's weapons menu
    WeaponsMenu& menu = Interface::GetInstance()->weapons_menu;
    if (menu.IsDisplayed() || (MyTurn() && Game::GetInstance()->ReadState() == Game::PLAYING)) menu.SwitchDisplay();
  } else if (type == "cycle-weapon") { // {step: 1|-1}: next/previous usable weapon (controller bumpers)
    CycleWeapon(json_num(json, "step", 1) < 0 ? -1 : 1);
  } else if (type == "chat") { // {text}: a message (or /command) of a network game
    if (Network::IsConnected()) Chat::ProcessSendMessage(Str(json, "text"));
  } else if (type == "weapon") {
    std::string id = Str(json, "id");
    for (Weapon* w : Game::GetInstance()->GetWeaponsList()->GetList())
      if (w->GetID() == id)
        ActionHandler::GetInstance()->NewAction(new Action(Action::ACTION_PLAYER_CHANGE_WEAPON, w->GetType()));
  }
}

}
