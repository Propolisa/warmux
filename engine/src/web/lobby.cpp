// The network lobby of the web build (docs/ARCHITECTURE.md, "Network lobby"):
// NetworkMenu keeps its state and rules (team slots, common team and map
// lists, ready/start sequence) but draws nothing; the page draws the lobby
// from `lobby` snapshots, sent when they change, and sends the player's
// choices as `lobby-*` commands. Those wait in a queue, accepted only while a
// lobby is open, until the lobby's own loop runs them: never inside a page
// call, and never stale (the queue is emptied whenever a game ends).
#include <emscripten.h>
#include <SDL.h>
#include <cstdio>
#include <deque>
#include <set>
#include <string>
#include <vector>
#include <WARMUX_distant_cpu.h>
#include <WARMUX_i18n.h>
#include <WARMUX_player.h>

#include "web/bridge.h"
#include "game/game_mode.h"
#include "include/app.h"
#include "map/maps_list.h"
#include "menu/map_selection_box.h"
#include "menu/network_menu.h"
#include "menu/network_teams_selection_box.h"
#include "network/away.h"
#include "network/chat.h"
#include "network/network.h"
#include "network/seat.h"
#include "game/game.h"
#include "team/team.h"
#include "team/teams_list.h"

EM_JS(void, lobby_emit, (const char* type, const char* json), {
  Module.onEngineEvent?.(UTF8ToString(type), UTF8ToString(json));
});

static bool lobby_open = false;
static std::deque<std::string> commands;
static std::string last_report;
static const size_t MAX_COMMANDS = 64; // a page flooding commands can't grow the queue

void web::LobbyOpen() { lobby_open = true; commands.clear(); last_report.clear(); }
void web::LobbyClose() { lobby_open = false; commands.clear(); }

bool web::LobbyQueue(const std::string& json)
{
  if (!lobby_open) return false;
  if (commands.size() < MAX_COMMANDS) commands.push_back(json);
  return true;
}

bool web::LobbyNext(std::string& json)
{
  if (commands.empty()) return false;
  json = commands.front();
  commands.pop_front();
  return true;
}

void web::LobbyReport(const std::string& json)
{
  if (json == last_report) return;
  last_report = json;
  lobby_emit("lobby", json.c_str());
}

void web::PeerLeft(const std::string& who)
{
  lobby_emit("peer-left", ("{\"name\":" + web::JsonQuote(who) + "}").c_str());
}

void web::Emit(const char* type, const std::string& json) { lobby_emit(type, json.c_str()); }

void web::Vote(int voter, const std::string& kind, int target)
{
  if (kind == "kicked") { // its teams are not kept for the AI, its seat not taken back
    Away::Kicked(target);
    Seat::Kicked(target);
  }
  Emit("vote", "{\"voter\":" + std::to_string(voter) + ",\"kind\":" + web::JsonQuote(kind) + ",\"target\":" + std::to_string(target) + "}");
}

static std::string Bool(bool b) { return b ? "true" : "false"; }

// --- NetworkMenu on the web -----------------------------------------------------

// Menu::Run without drawing: the page draws the lobby.
void NetworkMenu::RunWeb()
{
  if (Seat::Joining()) { // a running game, joined (network/seat.h): its lobby comes after it
    Game::GetInstance()->Start();
    if (!Network::IsConnected())
      return;
    PrepareForNewGame();
  }
  web::LobbyOpen();
  AppWarmux::GetInstance()->SetCurrentMenu(this);
  signal_begin_run();
  close_menu = false;
  while (!close_menu)
    WebStep();
  web::LobbyClose();
}

// A client's lobby opens once its host answered: the handshake goes through
// the link, but the host's game info (its teams, its player, the map) comes
// after, from its own lobby. Until then the page shows "Connecting to..."
// rather than a lobby without host nor teams. False if the link closed, the
// host stayed silent for HOST_ANSWER_MS or the page left.
static const double HOST_ANSWER_MS = 15000;
bool NetworkMenu::WaitForHost()
{
  const double start = emscripten_get_now();
  while (Network::GetInstance()->GetState() == WNet::NO_NETWORK) { // until its game info (Action_Game_Info)
    AppWarmux::GetInstance()->SetCurrentMenu(this);
    NetworkThread::Poll();
    Draw(Point2i()); // a lost connection closes the lobby, received actions run
    if (close_menu || web::NetQuitRequested() || emscripten_get_now() - start > HOST_ANSWER_MS)
      return false;
    web::WaitForPage(20);
  }
  return true;
}

// One pass of the lobby: what Menu::HandleEvents and NetworkMenu::Draw do
// each frame natively, then the page's commands and the snapshot.
// The host's lobby, restarting: every client validated again, their teams in
// their alliances of the match (a client's own come before its validation).
static bool RestartReady()
{
  Network* net = Network::GetInstance();
  if (net->GetNbPlayersConnected() != net->GetNbPlayersWithState(Player::STATE_INITIALIZED))
    return false;
  std::set<uint> groups;
  for (const Team* team : GetTeamsList().playing_list)
    groups.insert(team->GetGroup());
  return groups.size() > 1;
}

void NetworkMenu::WebStep()
{
  AppWarmux::GetInstance()->SetCurrentMenu(this); // chat and errors come here (AppWarmux::ReceiveMsgCallback)
  NetworkThread::Poll(); // no network thread on the web
  SDL_PumpEvents(); // the canvas' input belongs to the page's lobby
  SDL_FlushEvents(SDL_FIRSTEVENT, SDL_LASTEVENT);
  Draw(Point2i()); // player counters, a lost connection closes the lobby, received actions run
  if (!close_menu && (web::NetQuitRequested() || web::Replaced() || web::Resyncing()) && signal_cancel())
    close_menu = true;
  std::string json;
  while (!close_menu && web::LobbyNext(json))
    WebCommand(json);
  // A restart (web::Restart): our teams as in the match (one step each half second), then the
  // clients validate once their host is back in its lobby (what they send it before, it would
  // not take), the host starts once they all did. Once each: what signal_ok says goes to the chat.
  static bool tried = false;
  static double stepped = 0;
  Network* net = Network::GetInstance();
  if (!web::Restarting()) {
    tried = false;
  } else if (!close_menu && !tried && Network::IsConnected() && emscripten_get_now() - stepped > 500) {
    stepped = emscripten_get_now();
    bool master = net->IsGameMaster();
    if (team_box->WebTake(web::RestartGroups())
        && (master ? !net->GetNbPlayersConnected() || RestartReady() : web::HostReadyToRestart())) {
      tried = true;
      if (!waiting_for_server && signal_ok())
        close_menu = true;
    }
  }
  if (!close_menu)
    WebReport();
  web::WaitForPage(20);
}

// {type: lobby-chat, text} | lobby-leave | lobby-ready (a client validates,
// the master starts) | lobby-teams {count} | lobby-team {team, id?, group?,
// characters?, player?} | lobby-map {id} | lobby-rules {mode, rules?, room?} (the
// Game tab, master only): what the widgets' clicks do.
void NetworkMenu::WebCommand(const std::string& json)
{
  std::string type = web::JsonStr(json, "type");
  if (type == "lobby-chat") {
    Chat::ProcessSendMessage(web::JsonStr(json, "text"));
  } else if (type == "lobby-leave") {
    if (signal_cancel()) close_menu = true;
  } else if (waiting_for_server) {
    return; // validated: only chat or leave, as natively
  } else if (type == "lobby-ready") {
    if (signal_ok()) close_menu = true;
    web::LobbyOpen(); // after a game: commands sent meanwhile are stale, and the page needs a snapshot
  } else if (type == "lobby-teams") {
    team_box->WebSetLocalCount(web::JsonNum(json, "count", 0));
  } else if (type == "lobby-team") {
    std::string team = web::JsonStr(json, "team"), id = web::JsonStr(json, "id");
    if (!id.empty() && id != team && team_box->WebChangeTeam(team, id))
      team = id;
    team_box->WebSetOptions(team, web::JsonNum(json, "group", -1), web::JsonNum(json, "characters", -1),
                            web::JsonStr(json, "player"));
  } else if (type == "lobby-map") {
    if (Network::GetInstance()->IsGameMaster()) map_box->WebSelect(web::JsonStr(json, "id"));
  } else if (type == "lobby-rules") {
    if (Network::GetInstance()->IsGameMaster()) web::SetGameRules(json);
  }
}

// The players: [{id, name, ready, master, me, teams: [ids]}] (in the lobby,
// and in a match, whose players change as they leave and come back).
std::string web::PlayersJson()
{
  Network* net = Network::GetInstance();
  bool master = net->IsGameMaster();
  const std::string unnamed = _("Unnamed");
  uint master_id = master ? net->GetPlayer().GetId() : ~0u;
  std::vector<const Player*> players;
  const std::list<DistantComputer*>& hosts = net->LockRemoteHosts();
  for (std::list<DistantComputer*>::const_iterator h = hosts.begin(); h != hosts.end(); ++h)
    for (std::list<Player>::const_iterator p = (*h)->GetPlayers().begin(); p != (*h)->GetPlayers().end(); ++p) {
      players.push_back(&*p);
      if (!master && p->GetId() < master_id) master_id = p->GetId(); // the server's player came first
    }
  std::string list;
  for (int i = -1; i < (int)players.size(); i++) {
    const Player& p = i < 0 ? net->GetPlayer() : *players[i];
    bool me = i < 0;
    std::string name = p.GetNickname(), teams;
    for (std::list<ConfigTeam>::const_iterator t = p.GetTeams().begin(); t != p.GetTeams().end(); ++t) {
      teams += (teams.empty() ? "" : ",") + web::JsonQuote(t->id);
      if (name == unnamed || name.empty()) name = t->player_name; // clients only know the others' teams
    }
    bool ready = me ? net->GetState() == WNet::NETWORK_MENU_OK : p.GetState() == Player::STATE_INITIALIZED;
    list += (list.empty() ? "" : ",") + std::string("{\"id\":") + std::to_string(p.GetId()) + ",\"name\":" + web::JsonQuote(name)
          + ",\"ready\":" + Bool(ready) + ",\"master\":" + Bool(p.GetId() == master_id) + ",\"me\":" + Bool(me)
          + ",\"teams\":[" + teams + "]}";
  }
  net->UnlockRemoteHosts();
  return "[" + list + "]";
}

void web::ReportPlayers(bool force)
{
  static std::string told;
  static uint at = 0; // a few times a second at most, unless forced
  if (Network::GetInstance()->IsLocal() || (!force && SDL_GetTicks() - at < 250))
    return;
  at = SDL_GetTicks();
  std::string json = "{\"players\":" + web::PlayersJson() + "}";
  if (json == told && !force)
    return;
  told = json;
  Emit("players", json);
}

// {master, server, waiting (validated, waits for the master), mode, rules (its
// values and weapons, as wx_game_mode), room {wait, timeout} (network/away.h), maxTeams (per player),
// teams: [{id, name, player, group, characters, ai, local}],
// choices: team ids one may pick, map, maps: ids the master may pick,
// players (web::PlayersJson), chat: [{text, color}]}
void NetworkMenu::WebReport()
{
  Network* net = Network::GetInstance();
  bool master = net->IsGameMaster();

  std::string lines;
  for (const std::string& line : chat) lines += (lines.empty() ? "" : ",") + line;
  MapsList* maps = MapsList::GetInstance();
  std::string mode = GameMode::GetInstance()->GetName(); // a client's is "network(<mode>)" (SendGameMode)
  if (mode.compare(0, 8, "network(") == 0) mode = mode.substr(8, mode.size() - 9);
  web::LobbyReport("{\"master\":" + Bool(master) + ",\"server\":" + Bool(net->IsServer())
                   + ",\"waiting\":" + Bool(waiting_for_server)
                   + ",\"mode\":" + web::JsonQuote(mode) + ",\"rules\":" + web::GameModeJson()
                   + ",\"room\":{\"wait\":" + Bool(Away::wait) + ",\"timeout\":" + std::to_string(Away::timeout) + ",\"ai\":" + Bool(Away::ai) + "}"
                   + ",\"maxTeams\":" + std::to_string(GameMode::GetInstance()->GetMaxTeamsPerNetworkPlayer())
                   + ",\"teams\":" + team_box->WebTeams() + ",\"choices\":" + team_box->WebChoices()
                   + ",\"map\":" + web::JsonQuote(maps->IsRandom() ? "random" : maps->ActiveMap()->GetRawName())
                   + ",\"maps\":" + map_box->WebMaps()
                   + ",\"players\":" + web::PlayersJson() + ",\"chat\":[" + lines + "]}");
}
