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
#include "interface/interface.h"
#include "interface/keyboard.h"
#include "character/character.h"
#include "map/map.h"
#include "map/maps_list.h"
#include "map/wind.h"
#include "menu/network_menu.h"
#include "network/net_error_msg.h"
#include "network/chat.h"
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
  if (!document.hidden) await new Promise(requestAnimationFrame);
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

// The canvas shows the frame pixel for pixel: its backing store is its size
// in device pixels (Module.canvasPixels, from devicePixelContentBoxSize), and
// the frame is that divided by a whole zoom, so the GPU scales every frame
// pixel to exactly zoom × zoom device pixels (nearest, no smoothing) and the
// world keeps its apparent size. The zoom brings the frame's short side
// nearest the "Resolution" option (0: 480 or 600 from the screen and CPU);
// the cost follows the frame, not the screen or its devicePixelRatio.
static int frame_height = 0; // 0: from the canvas and core count

EM_JS(void, canvas_pixels, (int* size), {
  const c = Module.canvas, p = Module.canvasPixels, r = devicePixelRatio || 1;
  HEAP32[size >> 2] = Math.max(1, p ? p[0] : Math.round(c.clientWidth * r));
  HEAP32[(size >> 2) + 1] = Math.max(1, p ? p[1] : Math.round(c.clientHeight * r));
});
EM_JS(int, auto_frame_height, (), {
  const h = Math.min(Module.canvas.clientWidth, Module.canvas.clientHeight);
  return (navigator.hardwareConcurrency || 4) <= 4 || h < 500 ? 480 : 600;
});

static void FitVideoToCanvas()
{
  int device[2];
  canvas_pixels(device);
  int target = frame_height ? frame_height : auto_frame_height();
  int zoom = std::max(1, int(std::min(device[0], device[1]) / double(target) + 0.5));
  int w = (device[0] / zoom) & ~1, h = device[1] / zoom; // the remainder (a few device pixels) is a black margin
  Video* video = AppWarmux::GetInstance()->video;
  if (video->window.GetWidth() != w || video->window.GetHeight() != h)
    video->SetConfig(w, h, false);
  video->SetWebOutput(device[0], device[1]);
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

// Whose turn it is, for the touch controls: {mine: a local human plays now,
// weapon: its id, menu: the weapons menu is open, bar: [width, height] of the
// bottom bar in fractions of the screen}. Sent when it changes.
static bool MyTurn()
{
  Game::game_loop_state_t state = Game::GetInstance()->ReadState();
  return (state == Game::PLAYING || state == Game::HAS_PLAYED)
      && ActiveTeam().IsLocalHuman() && !ActiveCharacter().IsDead();
}
static std::string Fraction(int part, int whole)
{
  char s[16];
  snprintf(s, sizeof s, "%.3f", whole ? part / double(whole) : 0.0);
  return s;
}
static void ReportTurn()
{
  static std::string last;
  std::string turn = "null";
  if (GameIsRunning()) {
    const Interface* hud = Interface::GetInstance();
    const Surface& window = AppWarmux::GetInstance()->video->window;
    turn = std::string("{\"mine\":") + (MyTurn() ? "true" : "false") + ",\"weapon\":" + Quote(ActiveTeam().GetWeapon().GetID())
         + ",\"menu\":" + (hud->weapons_menu.IsDisplayed() ? "true" : "false")
         + ",\"bar\":[" + Fraction(hud->GetWidth(), window.GetWidth()) + "," + Fraction(hud->GetMenuHeight(), window.GetHeight()) + "]}";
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
  if (net.role.empty())
    return true;
  RunNetworkGame();
  return WaitForGame();
}

void web::GameStarted() { web::HudReset(); web::OverlayReset(); emit("game-started", NULL); }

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

// In-game menus (pause, help, options) are the UI's: show one and wait for
void web::LoadingStep(unsigned step, unsigned steps, const std::string& label)
{
  emit("loading", ("{\"step\":" + std::to_string(step) + ",\"steps\":" + std::to_string(steps)
                   + ",\"label\":" + Quote(label) + "}").c_str());
}

// wx_command resume/quit. Returns true when the player quits the game.
static enum { NO_MENU, IN_MENU, RESUMED, QUIT } menu_state = NO_MENU;

bool web::ShowMenu(const char* name)
{
  emit("menu", ("{\"name\":" + Quote(name) + "}").c_str());
  menu_state = IN_MENU;
  do {
    wait_for_page(20);
    NetworkThread::Poll(); // keep the connection alive, as Menu::HandleEvents does
    SDL_PumpEvents(); // the canvas' input belongs to the menu (e.g. the Esc that closes it)
    SDL_FlushEvents(SDL_FIRSTEVENT, SDL_LASTEVENT);
  } while (menu_state == IN_MENU);
  bool quit = menu_state == QUIT;
  menu_state = NO_MENU;
  return quit;
}

// --- exports ------------------------------------------------------------------
static bool Bool(const char* json, const char* path, bool current)
{
  std::string v = Str(json, path);
  return v.empty() ? current : v == "true";
}

extern "C" {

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
  if (GameIsRunning()) return "null";
  GameMode* mode = LoadGameMode(name);
  std::string weapons;
  for (Weapon* w : mode->GetWeaponsList()->GetList()) {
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
  json = "{\"rules\":" + Quote(mode->rules) + ",\"turnDuration\":" + std::to_string(mode->duration_turn)
       + ",\"characterSwitching\":" + Quote(SWITCHING[mode->allow_character_selection])
       + ",\"initialEnergy\":" + std::to_string(mode->character.init_energy)
       + ",\"maxEnergy\":" + std::to_string(mode->character.max_energy)
       + ",\"deathModeDelay\":" + std::to_string(mode->duration_before_death_mode)
       + ",\"deathModeDamage\":" + std::to_string(mode->damage_per_turn_during_death_mode)
       + ",\"gravity\":" + std::to_string(mode->gravity) + ",\"weapons\":[" + weapons + "]}";
  return json.c_str();
}

// The Options menu (options_menu.cpp SaveOptions); every key is optional.
// {music, effects: 0-100, musicOn, effectsOn, frequency: Hz, warnNewPlayer,
//  wind: 0-100, multisky, energy, names, quality: low|medium|high, maxFps,
//  resolution: internal height, of the short side (0 = auto), lefthanded, scrollOnBorder, scrollBorderSize,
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
  std::string quality = Str(json, "quality");
  if (!quality.empty())
    cfg->SetQuality(quality == "low" ? QUALITY_16BPP : quality == "medium" ? QUALITY_MIX : QUALITY_32BPP);
  Video* video = AppWarmux::GetInstance()->video;
  video->SetMaxFps(json_num(json, "maxFps", video->GetMaxFps()));
  frame_height = json_num(json, "resolution", frame_height); // "Resolution": the internal one on the web
  if (GameIsRunning()) FitVideoToCanvas();

  cfg->SetLeftHandedMouse(Bool(json, "lefthanded", cfg->GetLeftHandedMouse()));
  cfg->SetScrollOnBorder(Bool(json, "scrollOnBorder", cfg->GetScrollOnBorder()));
  cfg->SetScrollBorderSize(json_num(json, "scrollBorderSize", cfg->GetScrollBorderSize()));
  cfg->Save();
  web::SyncConfig();
}

// {map, mode, rules?: GameRules, teams: [{id, name, group, characters,
//  player: human|ai|ai_dumb|ai_strong}], network?}
EMSCRIPTEN_KEEPALIVE void wx_start_game(const char* json)
{
  PageCall call;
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

// {type: pause|resume|quit|resize}, {type: weapon, id}, {type: key|wheel|weapons-menu|cycle-weapon|chat}
// (the touch controls, below) in game;
// {type: save-team, ...}, {type: delete-team, name} or {type: save-mode, ...} in the menus.
EMSCRIPTEN_KEEPALIVE void wx_command(const char* json)
{
  PageCall call;
  std::string type = Str(json, "type");
  if (type == "save-team") return SaveCustomTeam(json);
  if (type == "save-mode") { // the Game tab's Save button: {name, mode, rules}
    if (GameIsRunning()) return;
    LoadGameMode(Str(json, "mode"));
    ApplyRules(json);
    GameMode::GetInstance()->ExportToFile(Str(json, "name"));
    return web::SyncConfig();
  }
  if (type == "music-loaded") return JukeBox::GetInstance()->LoadMusicXML(); // pack mounted after start
  if (type == "delete-team") {
    GetCustomTeamsList().LoadList();
    if (CustomTeam* team = GetCustomTeamsList().GetByName(Str(json, "name"))) team->Delete();
    return web::SyncConfig();
  }
  if (!GameIsRunning()) return;
  // The page's HUD (web/hud.cpp): hud-click|hud-long-click {target}, hud-rect {bottom}, pick-weapon {id}, close-weapons-menu
  if (web::HudCommand(type, Str(json, type == "pick-weapon" ? "id" : "target"), json_num(json, type == "minimap" ? "x" : "bottom", 0), json_num(json, "y", 0))) return;
  if (type == "resize") { // the canvas changed size (rotation)
    FitVideoToCanvas();
  } else if (type == "pause") {
    if (menu_state == NO_MENU) Game::GetInstance()->UserAsksForMenu(); // as Esc does
  } else if (type == "resume" || type == "quit") {
    if (menu_state == IN_MENU) menu_state = type == "quit" ? QUIT : RESUMED;
    else if (type == "quit") Game::GetInstance()->UserAsksForEnd();
  } else if (type == "key") { // {action: as in the key bindings, pressed}
    Keyboard::GetInstance()->HandleAction(Str(json, "action"), Bool(json, "pressed", false));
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
