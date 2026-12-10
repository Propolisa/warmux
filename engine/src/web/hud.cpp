// The in-game HUD of the web build (docs/ARCHITECTURE.md, "In-game HUD"): the
// page draws the bottom bar and the weapons menu in HTML; this reports what
// Interface::Draw() and WeaponsMenu::Draw() would show, each event only when
// it changes. The engine keeps their logic (keys, right click, timers).
#include <emscripten.h>
#include <algorithm>
#include <cstdio>
#include <string>
#include <vector>

#include "web/bridge.h"
#include "character/body.h"
#include "character/character.h"
#include "game/game.h"
#include "game/game_mode.h"
#include "game/game_time.h"
#include "graphic/video.h"
#include "include/app.h"
#include "interface/interface.h"
#include "map/maps_list.h"
#include "replay/replay.h"
#include "team/team.h"
#include "team/teams_list.h"
#include "tool/string_tools.h"
#include "weapon/weapon.h"
#include "weapon/weapons_list.h"

EM_JS(void, hud_emit, (const char* type, const char* json), {
  Module.onEngineEvent?.(UTF8ToString(type), UTF8ToString(json));
});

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
static const char* Bool(bool b) { return b ? "true" : "false"; }
static std::string Int(long v) { return std::to_string(v); }
static std::string Hex(const Color& c)
{
  char s[8];
  snprintf(s, sizeof s, "#%02x%02x%02x", c.GetRed(), c.GetGreen(), c.GetBlue());
  return s;
}

static uint team_max = 1; // the energy of a full team bar (TeamsList::InitEnergy)
static std::string last_hud, last_time, last_menu, last_replay;
static double last_time_at = 0;

void web::HudReset()
{
  team_max = 1;
  for (Team* t : GetTeamsList().playing_list) team_max = std::max(team_max, t->ReadEnergy());
  last_hud = last_time = last_menu = last_replay = "";
}

// A local human plays now (the weapons menu and the bar's buttons work).
static bool Mine()
{
  Game::game_loop_state_t state = Game::GetInstance()->ReadState();
  return (state == Game::PLAYING || state == Game::HAS_PLAYED) && !Replay::GetConstInstance()->IsPlaying()
      && ActiveTeam().IsLocalHuman() && !ActiveCharacter().IsDead();
}

// Weapons the menu lists (WeaponsMenu::AddWeapon), in the engine's order.
static bool Listed(const Weapon* w)
{
  return w->CanBeUsedOnClosedMap() || ActiveMap()->LoadedInfo()->IsOpened();
}

// {shown, mine, menu, team, player, character, energy, maxEnergy, dead,
//  weapon, weaponName, ammo (-1: unlimited), wind (-100..100),
//  teams: [{id, name, energy, max, rank, color, active}]}
static std::string HudState()
{
  Interface* hud = Interface::GetInstance();
  const Character* c = hud->character_under_cursor ? hud->character_under_cursor : &ActiveCharacter();
  const Team& team = c->GetTeam();
  const Team& active = ActiveTeam();
  int ammo = active.ReadNbAmmos();
  std::string teams;
  const std::vector<Team*>& list = GetTeamsList().playing_list;
  for (Team* t : list) {
    // TeamsList::InitEnergy's ranking: by energy, ties in list order
    int rank = 0;
    for (Team* o : list)
      if (o->ReadEnergy() > t->ReadEnergy()
          || (o->ReadEnergy() == t->ReadEnergy() && std::find(list.begin(), list.end(), o) < std::find(list.begin(), list.end(), t)))
        rank++;
    teams += std::string(teams.empty() ? "" : ",") + "{\"id\":" + Quote(t->GetId()) + ",\"name\":" + Quote(t->GetName())
           + ",\"energy\":" + Int(t->ReadEnergy()) + ",\"max\":" + Int(team_max) + ",\"rank\":" + Int(rank)
           + ",\"color\":" + Quote(Hex(t->GetColor())) + ",\"active\":" + Bool(t == &active) + "}";
  }
  return std::string("{\"shown\":") + Bool(hud->IsDisplayed()) + ",\"mine\":" + Bool(Mine())
       + ",\"menu\":" + Bool(hud->weapons_menu.IsDisplayed())
       + ",\"team\":" + Quote(team.GetId()) + ",\"teamName\":" + Quote(team.GetName())
       + ",\"player\":" + Quote(team.GetPlayerName()) + ",\"character\":" + Quote(c->GetName())
       + ",\"energy\":" + Int(c->IsDead() ? 0 : c->GetEnergy()) + ",\"maxEnergy\":" + Int(GameMode::GetInstance()->character.init_energy)
       + ",\"dead\":" + Bool(c->IsDead())
       + ",\"weapon\":" + Quote(active.GetWeapon().GetID()) + ",\"weaponName\":" + Quote(active.GetWeapon().GetName())
       + ",\"ammo\":" + Int(ammo == INFINITE_AMMO ? -1 : ammo) + ",\"wind\":" + Int(hud->GetWind())
       + ",\"teams\":[" + teams + "]}";
}

// {turn: seconds left, or null when the turn timer is hidden, total: seconds
//  the hourglass drains over, emergency: the last seconds, clock: "m:ss"}
static std::string TimeState()
{
  const Interface* hud = Interface::GetInstance();
  return std::string("{\"turn\":") + (hud->IsTimerDisplayed() ? Int(hud->GetRemainingTurnTime()) : "null")
       + ",\"total\":" + Int(hud->GetTurnDuration()) + ",\"emergency\":" + Bool(hud->IsEmergency())
       + ",\"clock\":" + Quote(GameTime::GetInstance()->GetString()) + "}";
}

// {open, weapons: [{id, name, category: 1-7 (heavy, rifle, throw, special,
//  duel, move, tool), ammo (-1: unlimited), wait: with no ammo, the turns
//  before it comes (WeaponMenuItem::Draw's hourglass), else null}], current: the active weapon's id, usable: the
//  weapon may change now}. Items only while open.
static std::string MenuState()
{
  const WeaponsMenu& menu = Interface::GetInstance()->weapons_menu;
  if (!menu.IsDisplayed()) return "{\"open\":false}";
  const Team& team = ActiveTeam();
  std::string items;
  int turn = Game::GetInstance()->GetCurrentTurn();
  for (Weapon* w : Game::GetInstance()->GetWeaponsList()->GetList()) {
    if (!Listed(w)) continue;
    int ammo = team.ReadNbAmmos(w->GetType());
    int wait = w->AvailableAfterTurn() - turn;
    items += std::string(items.empty() ? "" : ",") + "{\"id\":" + Quote(w->GetID()) + ",\"name\":" + Quote(w->GetName())
           + ",\"category\":" + Int(w->Category()) + ",\"ammo\":" + Int(ammo == INFINITE_AMMO ? -1 : ammo)
           + ",\"wait\":" + (ammo == 0 && wait > -1 ? Int(wait) : "null") + "}";
  }
  return std::string("{\"open\":true,\"current\":") + Quote(team.GetWeapon().GetID())
       + ",\"usable\":" + Bool(team.GetWeapon().CanChangeWeapon()) + ",\"weapons\":[" + items + "]}";
}

// The replay toolbar (Interface::DrawReplayInfo), null out of replays:
// {toolbar: shown (else the normal bar, after a click on the wind), paused,
//  speed: 1-8, progress: 0-1 of the replay's duration, in 128ths as drawn}
static std::string ReplayState()
{
  const Replay* replay = Replay::GetConstInstance();
  if (!replay->IsPlaying()) return "null";
  const GameTime* time = GameTime::GetConstInstance();
  uint duration = std::max(1u, (uint)replay->GetDuration());
  int progress = std::min(128u, time->Read() * 128u / duration);
  char p[16];
  snprintf(p, sizeof p, "%.4f", progress / 128.0);
  return std::string("{\"toolbar\":") + Bool(Interface::GetInstance()->GetMode() == Interface::MODE_REPLAY)
       + ",\"paused\":" + Bool(time->IsPaused()) + ",\"speed\":" + Int(time->GetSpeed().tofloat() + 0.5f)
       + ",\"progress\":" + p + "}";
}

void web::ReportHud()
{
  if (!GameIsRunning()) {
    if (!last_hud.empty() && last_hud != "null") hud_emit("hud", (last_hud = "null").c_str());
    if (!last_replay.empty() && last_replay != "null") hud_emit("replay", (last_replay = "null").c_str());
    return;
  }
  std::string s = HudState();
  if (s != last_hud) hud_emit("hud", (last_hud = s).c_str());
  // The clocks tick each second, at different moments: at most one event a second.
  s = TimeState();
  double now = emscripten_get_now();
  if (s != last_time && (now - last_time_at >= 950 || last_time.empty())) {
    hud_emit("hud-time", (last_time = s).c_str());
    last_time_at = now;
  }
  s = MenuState();
  if (s != last_menu) hud_emit("weapons-menu", (last_menu = s).c_str());
  s = ReplayState();
  if (s != last_replay) hud_emit("replay", (last_replay = s).c_str());
}

// The active character, for the smoke test (scripts/web-smoke.mjs): where it
// stands, its aim and the movement its body shows.
extern "C" EMSCRIPTEN_KEEPALIVE const char* wx_active_character()
{
  static std::string s;
  if (!GameIsRunning()) return "null";
  Character& c = ActiveCharacter();
  char angle[16];
  snprintf(angle, sizeof angle, "%.3f", c.GetAbsFiringAngle().tofloat());
  s = "{\"x\":" + Int(c.GetX()) + ",\"y\":" + Int(c.GetY()) + ",\"angle\":" + angle
    + ",\"movement\":" + Quote(c.GetBody()->GetMovement()) + "}";
  return s.c_str();
}

bool web::HudCommand(const std::string& type, const std::string& arg, double value, double y)
{
  Interface* hud = Interface::GetInstance();
  if (type == "hud-click" || type == "hud-long-click") { // {target: character|weapon|clock}
    hud->WebClick(arg, type == "hud-long-click");
  } else if (type == "hud-rect") { // {bottom}: fraction of the frame's height the HUD covers
    hud->SetWebBottom(int(value * AppWarmux::GetInstance()->video->window.GetHeight() + 0.5));
  } else if (type == "pick-weapon") { // {id}: a weapon of the weapons menu
    WeaponsMenu& menu = hud->weapons_menu;
    if (!menu.IsDisplayed() || !ActiveTeam().IsLocalHuman()) return true;
    for (Weapon* w : Game::GetInstance()->GetWeaponsList()->GetList())
      if (w->GetID() == arg && Listed(w)) menu.Pick(w);
  } else if (type == "close-weapons-menu") {
    hud->weapons_menu.Hide();
  } else if (type == "replay") { // {action}: a button of the replay toolbar
    hud->WebReplay(arg);
  } else if (type == "minimap") { // {x, y}: minimap pixels, where the camera centres
    hud->WebMinimapClick(Point2i(int(value), int(y)));
  } else {
    return false;
  }
  return true;
}
