// JS <-> engine bridge (docs/ARCHITECTURE.md, "JS <-> engine bridge").
// JSON comes in as strings and is read on the JS side (json_* below), so the
// engine needs no JSON library; it only writes small JSON replies itself.
#include <emscripten.h>
#include <SDL.h>
#include <algorithm>
#include <cstdio>
#include <string>

#include "web/bridge.h"
#include "game/config.h"
#include "game/game.h"
#include "game/game_mode.h"
#include "game/game_time.h"
#include "graphic/video.h"
#include "include/app.h"
#include "include/action_handler.h"
#include "map/maps_list.h"
#include "map/wind.h"
#include "menu/network_menu.h"
#include "network/net_error_msg.h"
#include "network/network.h"
#include "sound/jukebox.h"
#include "team/custom_team.h"
#include "team/custom_teams_list.h"
#include "team/team.h"
#include "team/teams_list.h"
#include "tool/config_element.h"
#include "weapon/weapon.h"
#include "weapon/weapon_cfg.h"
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
// Yields to the event loop with no delay (unlike setTimeout's 4 ms clamp or
// waiting for the next vsync, which would eat into the 20 ms physics step):
// the browser composites the new canvas content at its next refresh.
EM_ASYNC_JS(void, yield_to_browser, (), {
  Module.frames = (Module.frames | 0) + 1; // presented frames, for fps meters
  const channel = (Module.yieldChannel ??= new MessageChannel());
  await new Promise((resume) => { channel.port1.onmessage = resume; channel.port2.postMessage(0); });
});

static std::string Str(const char* json, const std::string& path)
{
  char* s = json_str(json, path.c_str());
  std::string r(s);
  free(s);
  return r;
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

static std::string List(const std::vector<std::string>& items)
{
  std::string r = "[";
  for (const std::string& i : items) r += (r.size() > 1 ? "," : "") + Quote(i);
  return r + "]";
}

// Internal (software) resolution: the canvas aspect ratio at a height set by
// the quality option; the GPU scales frames to the canvas, so the cost does
// not grow with the screen or its devicePixelRatio.
static int frame_height = 0; // 0: from the canvas and core count

EM_JS(double, canvas_aspect, (), { return Module.canvas.clientWidth / Math.max(1, Module.canvas.clientHeight); });
EM_JS(int, auto_frame_height, (), {
  const h = Module.canvas.clientHeight;
  return (navigator.hardwareConcurrency || 4) <= 4 || h < 500 ? 480 : 600;
});

static void FitVideoToCanvas()
{
  int h = frame_height ? frame_height : auto_frame_height();
  double aspect = std::min(std::max(canvas_aspect(), 4 / 3.0), 21 / 9.0);
  int w = int(h * aspect + 1) & ~1;
  Video* video = AppWarmux::GetInstance()->video;
  if (video->window.GetWidth() != w || video->window.GetHeight() != h)
    video->SetConfig(w, h, false);
}

// --- engine hooks -------------------------------------------------------------
static bool game_requested = false;
static bool game_reported = true; // game-over (or nothing to report) was sent

// Online game requested by wx_start_game; role is empty for a local game.
static struct { std::string role, room, address, password; } net;

EM_JS(void, set_net_host, (const char* address, int locked), {
  Module.netHost = { address: UTF8ToString(address), locked: !!locked }; // lib/warmux/net/web_socket.js
});
static void NetEvent(const std::string& state, const std::string& message = "")
{
  emit("net", ("{\"state\":" + Quote(state) + (message.empty() ? "" : ",\"message\":" + Quote(message)) + "}").c_str());
}

// Connects through the relay, then runs the engine's lobby (team choice,
// chat, start) and the game, as NetworkConnectionMenu does natively.
static void RunNetworkGame()
{
  GetTeamsList(); // load teams before networking starts
  bool host = net.role == "host";
  if (host) set_net_host(net.address.c_str(), !net.password.empty());
  connection_state_t conn = host ? Network::ServerStart(WARMUX_NETWORK_PORT, net.room, net.password)
                                 : Network::ClientStart(net.address, WARMUX_NETWORK_PORT, net.password);
  if (conn != CONNECTED || !Network::IsConnected()) {
    NetEvent("error", NetworkErrorToString(conn));
  } else {
    NetEvent("connected");
    NetworkMenu lobby;
    Network::GetInstance()->network_menu = &lobby;
    lobby.Run();
    Network::GetInstance()->network_menu = NULL;
  }
  Network::Disconnect();
  NetEvent("disconnected");
}

void web::WaitFrame() { yield_to_browser(); }

bool web::WaitForGame()
{
  static bool ready = false;
  if (!ready) { ready = true; emit("ready", NULL); }
  else {
    web::SyncConfig(); // the game menu saved the chosen teams/map
    if (!game_reported) emit("quit", NULL); // left the game before its end
  }
  while (!game_requested) {
    if (engine_menu_requested()) return false;
    SDL_PumpEvents();
    SDL_FlushEvents(SDL_FIRSTEVENT, SDL_LASTEVENT);
    SDL_Delay(50);
  }
  FitVideoToCanvas();
  game_requested = false;
  game_reported = false;
  if (net.role.empty())
    return true;
  RunNetworkGame();
  return WaitForGame();
}

void web::GameStarted() { emit("game-started", NULL); }

void web::GameOver()
{
  game_reported = true;
  std::string teams, winner = "null";
  for (Team* t : GetTeamsList().playing_list) {
    bool alive = t->NbAliveCharacter() > 0;
    if (alive) winner = winner == "null" ? Quote(t->GetId()) : "null"; // a single survivor wins
    teams += (teams.empty() ? "" : ",") + std::string("{\"id\":") + Quote(t->GetId()) + ",\"name\":" + Quote(t->GetName())
           + ",\"energy\":" + std::to_string(t->ReadEnergy()) + ",\"alive\":" + (alive ? "true" : "false") + "}";
  }
  emit("game-over", ("{\"winner\":" + winner + ",\"teams\":[" + teams + "]}").c_str());
}

void web::SyncConfig()
{
  EM_ASM(FS.syncfs(false, (e) => e && err('config sync failed', e)));
}

// --- exports ------------------------------------------------------------------
extern "C" {

EMSCRIPTEN_KEEPALIVE const char* wx_catalog()
{
  static std::string json;
  std::vector<std::string> teams, modes;
  for (Team* t : GetTeamsList().full_list) teams.push_back(t->GetId());
  for (auto& m : GameMode::ListGameModes()) modes.push_back(m.first);
  const Config* cfg = Config::GetConstInstance();
  json = "{\"teams\":" + List(teams) + ",\"maps\":" + List(MapsList::GetInstance()->GetAvailableMaps())
       + ",\"gameModes\":" + List(modes) + ",\"config\":{\"music\":" + std::to_string(cfg->GetVolumeMusic())
       + ",\"effects\":" + std::to_string(cfg->GetVolumeEffects()) + "}}";
  return json.c_str();
}

// {music, effects: 0-100, quality: low|medium|high|auto}.
// No translations on the web yet (ENABLE_NLS off).
EMSCRIPTEN_KEEPALIVE void wx_set_config(const char* json)
{
  Config* cfg = Config::GetInstance();
  uint max = Config::GetMaxVolume();
  double music = json_num(json, "music", -1), effects = json_num(json, "effects", -1);
  if (music >= 0) {
    cfg->SetSoundMusic(music > 0);
    cfg->SetVolumeMusic(uint(music * max / 100));
  }
  if (effects >= 0) {
    cfg->SetSoundEffects(effects > 0);
    cfg->SetVolumeEffects(uint(effects * max / 100));
  }
  std::string quality = Str(json, "quality");
  if (!quality.empty())
    frame_height = quality == "low" ? 360 : quality == "medium" ? 480 : quality == "high" ? 720 : 0;
  cfg->Save();
  web::SyncConfig();
}

// {map, mode, teams: [{id, player: human|ai|ai_dumb|ai_strong, characters}], network?}
EMSCRIPTEN_KEEPALIVE void wx_start_game(const char* json)
{
  Config* cfg = Config::GetInstance();
  cfg->SetMapName(Str(json, "map"));
  cfg->SetGameMode(Str(json, "mode"));
  std::list<ConfigTeam>& teams = cfg->AccessTeamList();
  teams.clear();
  for (int i = 0, n = json_num(json, "teams", 0); i < n; i++) {
    std::string t = "teams." + std::to_string(i) + ".";
    std::string player = Str(json, t + "player");
    std::string ai = player == "human" ? NO_AI_NAME : player == "ai_dumb" ? DUMB_AI_NAME
                   : player == "ai_strong" ? STRONG_AI_NAME : DEFAULT_AI_NAME;
    teams.push_back({Str(json, t + "id"), "", uint(json_num(json, (t + "characters").c_str(), 4)), ai, uint(i)});
  }
  // network: {role: host|join, relay?, room, password?}
  net.role = Str(json, "network.role");
  std::string relay = Str(json, "network.relay");
  net.room = Str(json, "network.room");
  net.address = relay.empty() ? net.room : relay + "/" + net.room;
  net.password = Str(json, "network.password");
  game_requested = true;
}

// {type: pause|resume|quit} or {type: weapon, id}
EMSCRIPTEN_KEEPALIVE void wx_command(const char* json)
{
  if (!GameIsRunning()) return;
  std::string type = Str(json, "type");
  if (type == "pause" || type == "resume") {
    bool pause = type == "pause";
    GameTime::GetInstance()->SetWaitingForUser(pause);
    pause ? JukeBox::GetInstance()->Pause() : JukeBox::GetInstance()->Resume();
  } else if (type == "quit") {
    Game::GetInstance()->UserAsksForEnd();
  } else if (type == "weapon") {
    std::string id = Str(json, "id");
    for (Weapon* w : Game::GetInstance()->GetWeaponsList()->GetList())
      if (w->GetID() == id)
        ActionHandler::GetInstance()->NewAction(new Action(Action::ACTION_PLAYER_CHANGE_WEAPON, w->GetType()));
  }
}

}
