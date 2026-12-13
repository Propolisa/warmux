/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Players away from a network game: see away.h.
 *****************************************************************************/

#include <algorithm>
#include <map>
#include <set>
#include <SDL_timer.h>
#include <WARMUX_action.h>
#include <WARMUX_distant_cpu.h>
#include <WARMUX_i18n.h>
#include <WARMUX_player.h>

#include "network/away.h"
#include "network/seat.h"
#include "game/game.h"
#include "include/action_handler.h"
#include "network/network.h"
#include "network/network_server.h"
#include "replay/replay.h"
#include "team/team.h"
#include "team/teams_list.h"
#ifdef __EMSCRIPTEN__
#include "web/bridge.h"
extern "C" void wx_net_room_status(int running, int seats); // lib/warmux/net/web_socket.js
#endif

bool Away::wait = true;
uint Away::timeout = 0;
bool Away::ai = false;

namespace {

enum { BACK, SITS_OUT, STANDS_IN }; // ACTION_PLAYER_AWAY
// With a stand-in, the game waits this long at most: a look at the pause menu
// does not hand a turn to the AI.
const uint GRACE_MS = 10000;
// A device back while every other one is away runs the game only after this
// long, so that the news of another one back just before it reaches it first.
const uint SETTLE_MS = 1000;
const uint FOREVER = ~0u;

struct Entry {
  uint since;      // SDL ticks
  bool self;       // its page said so: its last frames came before
  bool back;       // it said it is back: the turn master lets it in
  bool sits_out;   // its teams sit out (frame-bound)
  bool stands_in;  // the AI plays its teams (frame-bound)
  bool left;       // it left; its teams are kept
  bool frozen;     // it left with its host, whose page froze: waited for as one away
  int  sent;       // what our turn master last put into a frame (-1: nothing)
  uint back_at;    // when it said it is back
  std::string name;               // a left player's
  std::list<std::string> teams;   // a left player's
};
std::map<uint, Entry> away;     // by player id
std::map<uint, bool> choice;    // each player's own stand-in choice, as heard
std::set<uint> kicked;          // voted out: never kept
std::set<std::string> standing; // the teams the AI plays (frame-bound)
std::map<uint, Entry> joined_away; // a joining player's, until it has run the history (Pop, Joined)
std::map<uint, bool> joined_choice;
std::set<uint> joined_kicked;
bool announced = false;     // this player said it is away
bool handed_over = false;   // its teams read as remote until the frame that says it is back
bool mine_ai = false;       // this player's own stand-in choice (SetStandIn)
int told = -1;              // what we last told of it (-1: nothing yet this game)
Team* driven = NULL;        // the away player's team whose turn the runner plays
bool changed = false;       // the page has yet to hear of a player who left
bool playing = false;       // a game runs (Reset)
bool host_lost = false;     // a client lost its host: those who leave now are kept
bool host_frozen = false;   // its host froze (server/protocol.js, takeOver): they come back
bool alone = false;         // Alone, when last polled (each game starts with it false)
std::set<uint> resyncing;   // players retaking the match (Resyncs)
std::map<uint, uint> seats; // a left player's id -> the one who took its seat back (Reseated)

Network* Net() { return Network::GetInstance(); }
uint Me() { return Net()->GetPlayer().GetId(); }
bool Online() { return GameIsRunning() && !Net()->IsLocal() && !Replay::GetConstInstance()->IsPlaying(); }

Team* FindTeam(const std::string& id)
{
  for (Team* team : GetTeamsList().playing_list)
    if (team->GetId() == id)
      return team;
  return NULL;
}

// Calls f(player) for every player of the game, this one first; stops at true.
template <typename F> void EachPlayer(F f)
{
  if (f(Net()->GetPlayer()))
    return;
  const std::list<DistantComputer*>& hosts = Net()->LockRemoteHosts();
  for (DistantComputer* host : hosts)
    for (const Player& p : host->GetPlayers())
      if (f(p)) {
        Net()->UnlockRemoteHosts();
        return;
      }
  Net()->UnlockRemoteHosts();
}

bool Present(uint player)
{
  bool found = false;
  EachPlayer([&](const Player& p) { return found = p.GetId() == player; });
  return found;
}

std::list<std::string> TeamsOf(uint player)
{
  std::map<uint, Entry>::const_iterator it = away.find(player);
  if (it != away.end() && it->second.left)
    return it->second.teams;
  std::list<std::string> teams;
  EachPlayer([&](const Player& p) {
    if (p.GetId() == player)
      for (const ConfigTeam& t : p.GetTeams())
        teams.push_back(t.id);
    return p.GetId() == player;
  });
  return teams;
}

bool OwnerOf(const Team& team, uint& owner)
{
  bool found = false;
  EachPlayer([&](const Player& p) {
    for (const ConfigTeam& t : p.GetTeams())
      if (t.id == team.GetId()) { owner = p.GetId(); found = true; }
    return found;
  });
  return found;
}

// The AI plays for them once they are no longer waited for: the room says so,
// or they do, or all their teams are the computer's anyway.
bool StandsIn(uint player, const std::list<std::string>& teams)
{
  if (Away::ai || choice[player])
    return true;
  bool all_ai = !teams.empty();
  for (const std::string& id : teams) {
    Team* team = FindTeam(id);
    all_ai &= team && team->IsAI();
  }
  return all_ai;
}
bool StandsIn(uint player) { return StandsIn(player, TeamsOf(player)); }

// How long the game waits for them (ms): the precedence table of
// docs/ARCHITECTURE.md, "Unlimited-time matches".
uint Limit(uint player)
{
  if (!Away::wait)
    return 0;
  uint limit = Away::timeout ? Away::timeout * 60000 : FOREVER;
  return StandsIn(player) ? std::min(limit, GRACE_MS) : limit;
}

// Whether the game waits for them: their teams still play, not for longer than the limit.
bool Waited(uint player, const Entry& e)
{
  if (e.back || e.sits_out || e.stands_in || (e.left && !e.frozen) || SDL_GetTicks() - e.since >= Limit(player))
    return false;
  for (const std::string& id : TeamsOf(player)) {
    Team* team = FindTeam(id);
    if (team && team->NbAliveCharacter() && (!team->IsAbandoned() || e.frozen)) // (its player left, to come back)
      return true;
  }
  return false;
}

// One of their teams plays its turn now.
bool Playing(uint player)
{
  if (Game::GetInstance()->ReadState() == Game::END_TURN)
    return false;
  for (const std::string& id : TeamsOf(player))
    if (id == ActiveTeam().GetId())
      return true;
  return false;
}

// What the turn master says of them in its next frame (-1: nothing). A
// player is waited for, then the AI plays for them, or their teams sit out.
// One back from a stand-in turn lets the AI finish it; a switch between
// stand-in and sitting out (their choice changed) waits for the turn's end.
int News(uint player, const Entry& e)
{
  bool turn = Playing(player);
  if (e.back)
    return e.stands_in && turn ? -1 : BACK;
  if (!e.sits_out && !e.stands_in) // (a left one is not waited for, unless its host froze)
    return Waited(player, e) ? -1 : StandsIn(player) ? STANDS_IN : SITS_OUT;
  if (turn || e.stands_in == StandsIn(player))
    return -1;
  return e.stands_in ? SITS_OUT : STANDS_IN;
}

// The host alone in a match it started alone, its own teams in play: nobody
// to play against, so the game waits for a rival as for an away player, no
// frame and no clock (docs/ARCHITECTURE.md, "Starting alone"), unless the
// room plays on without waiting. A newcomer in, it goes on.
bool Alone()
{
  return Online() && Away::wait && Net()->IsServer() && !Net()->GetNbPlayersConnected()
      && Game::GetInstance()->AwaitsRivals() && Net()->GetPlayer().GetNbTeams();
}

// The host tells the relay's room list whether its match runs, and its
// seats: its players, and those who left whose teams the AI plays.
void RoomStatus()
{
#ifdef __EMSCRIPTEN__
  static int told = -1;
  if (Net()->IsLocal() || !Net()->IsServer())
    return;
  int seats = 0;
  EachPlayer([&](const Player&) { seats++; return false; });
  for (const std::pair<const uint, Entry>& a : away)
    seats += a.second.left;
  int status = playing ? seats : -2;
  if (status != told)
    wx_net_room_status(playing, seats);
  told = status;
#endif
}

// The page's banner: `away` {wait, timeout (ms, 0: none), alone (Alone), players: [{id,
// name, team, for (ms away), out (its teams sit out), ai (the AI plays them),
// left}]}, on every change; one with no teams (watching) is no news.
void Report()
{
  RoomStatus();
#ifdef __EMSCRIPTEN__
  std::string players;
  for (const std::pair<const uint, Entry>& a : away) {
    const Entry& e = a.second;
    if (TeamsOf(a.first).empty())
      continue;
    std::string name = e.name, team = e.teams.empty() ? "" : e.teams.front();
    EachPlayer([&](const Player& p) {
      if (p.GetId() != a.first) return false;
      name = p.GetNickname();
      if (!p.GetTeams().empty()) {
        team = p.GetTeams().front().id;
        if (name.empty() || name == _("Unnamed")) name = p.GetTeams().front().player_name; // as the lobby
      }
      return true;
    });
    players += (players.empty() ? "" : ",") + std::string("{\"id\":") + std::to_string(a.first)
             + ",\"name\":" + web::JsonQuote(name) + ",\"team\":" + web::JsonQuote(team)
             + ",\"for\":" + std::to_string(SDL_GetTicks() - e.since)
             + ",\"out\":" + (e.sits_out ? "true" : "false") + ",\"ai\":" + (e.stands_in ? "true" : "false")
             + ",\"left\":" + (e.left && !e.frozen ? "true" : "false") + "}"; // (one left with a frozen host: away)
  }
  web::Emit("away", "{\"wait\":" + std::string(Away::wait ? "true" : "false") + ",\"timeout\":"
            + std::to_string(Away::timeout * 60000) + ",\"alone\":" + (Alone() ? "true" : "false")
            + ",\"players\":[" + players + "]}");
  web::ReportPlayers(true); // they come and go as away news does
#endif
}

void Apply(uint player, bool is_away, bool self, int stand_in)
{
  if (stand_in >= 0)
    choice[player] = stand_in;
  std::map<uint, Entry>::iterator it = away.find(player);
  if (is_away && it == away.end() && !Present(player))
    return; // news of one already gone (Forget)
  if (is_away) {
    Entry& e = away[player];
    if (it == away.end() || e.back)
      e = { SDL_GetTicks(), self || (it != away.end() && e.self), false, it != away.end() && e.sits_out,
            it != away.end() && e.stands_in, false, false, -1, 0, "", {} };
    e.self |= self;
  } else if (it != away.end() && !it->second.left && !it->second.back && (self || !it->second.self)) {
    it->second.back = true; // in until the frame that says so
    it->second.back_at = SDL_GetTicks();
  } else if (stand_in < 0) {
    return;
  }
  Report();
}

void Announce(uint player, bool is_away, bool self, int stand_in)
{
  Action a(Action::ACTION_ANNOUNCE_PAUSE);
  a.Push(int(player));
  a.Push(int(is_away));
  a.Push(int(self));
  a.Push(stand_in);
  Net()->SendActionToAll(a);
  Apply(player, is_away, self, stand_in);
}

void HandOver(bool remote)
{
  handed_over = remote;
  for (const ConfigTeam& t : Net()->GetPlayer().GetTeams())
    if (Team* team = FindTeam(t.id))
      team->SetRemote(remote);
}

// The runner no longer plays the team it played (any team, or one of these).
void Release(const std::list<std::string>* only = NULL)
{
  if (!driven || (only && std::find(only->begin(), only->end(), driven->GetId()) == only->end()))
    return;
  driven->StandIn(false);
  driven = NULL;
}

// The team's player is away (its frames flushed), or left and kept for the AI.
bool AwayTeam(const Team& team)
{
  uint owner;
  if (!OwnerOf(team, owner))
    return Away::Keeps(team.GetId());
  std::map<uint, Entry>::const_iterator it = away.find(owner);
  return it != away.end() && it->second.self;
}

} // namespace

void Away::PushRules(Action& a)
{
  a.Push(int(wait));
  a.Push(int(timeout));
  a.Push(int(ai));
}

void Away::PopRules(Action* a)
{
  wait = a->PopInt();
  timeout = a->PopInt();
  ai = a->PopInt();
}

void Away::Reset(bool starting)
{
  playing = starting;
  if (handed_over)
    HandOver(false);
  alone = false;
  resyncing.clear();
  seats.clear();
  std::map<uint, Entry> lost; // those who left with our host while the game loaded (Forget)
  if (starting && host_lost)
    for (const std::pair<const uint, Entry>& a : away)
      if (a.second.left)
        lost.insert(a);
  away.swap(lost);
  lost.clear();
  choice.clear();
  kicked.clear();
  standing.clear();
  announced = false;
  told = -1;
  driven = NULL;
  if (!starting || away.empty()) {
    host_lost = false;
    host_frozen = false;
  }
  Report();
}

void Away::SetMine(bool is_away)
{
  if (!Online() || announced == is_away)
    return;
  announced = is_away;
  if (is_away && !handed_over)
    HandOver(true);
  Net()->SendFramesPack(); // our last frames before the news: the runner may play on from them
  Announce(Me(), is_away, true, mine_ai);
  told = mine_ai;
}

void Away::SetStandIn(bool on)
{
  mine_ai = on;
  if (Online()) { // at once: the pause menu, where it may change, holds the game loop
    told = on;
    Announce(Me(), announced, true, on);
  } // else told in Poll, once a game runs
}

void Away::Announced(Action* a)
{
  uint player = a->PopInt();
  bool is_away = a->PopInt();
  bool self = a->PopInt();
  int stand_in = a->PopInt();
  if (player != Me() && Online())
    Apply(player, is_away, self, stand_in);
}

void Away::Framed(Action* a)
{
  uint player = a->PopInt();
  int news = a->PopInt();
  std::list<std::string> teams;
  for (int n = a->PopInt(); n > 0; n--)
    teams.push_back(a->PopString());
  for (const std::string& id : teams) {
    Team* team = FindTeam(id);
    if (!team)
      continue;
    team->SitOut(news == SITS_OUT);
    if (news == STANDS_IN) {
      standing.insert(id);
    } else {
      standing.erase(id);
      team->StandIn(false);
    }
    // One that is playing ends its turn (the runner plays it meanwhile)
    if (news == SITS_OUT && team == &ActiveTeam() && Game::GetInstance()->ReadState() == Game::PLAYING)
      Game::GetInstance()->SetState(Game::END_TURN);
  }
  if (!Online())
    return; // a replay: the frames are all there is
  std::map<uint, Entry>::iterator it = away.find(player);
  if (news == BACK) {
    Release(&teams); // its turns are its own again
    away.erase(player);
    if (player == Me() && handed_over && !announced)
      HandOver(false); // our turns are ours again, from the next frame
  } else if (it != away.end()) {
    it->second.sits_out = news == SITS_OUT;
    it->second.stands_in = news == STANDS_IN;
  }
  Report();
}

void Away::Forget(const Player& player) // while its host is being deleted: reported later (Poll)
{
  uint id = player.GetId();
  std::list<std::string> teams;
  for (const ConfigTeam& t : player.GetTeams())
    teams.push_back(t.id);
  // (A host lost while our game loads, e.g. a newcomer's catch-up: kept too, past Reset)
  bool online = Online() || (host_lost && GameIsUnderway() && !Net()->IsLocal());
  bool back = resyncing.erase(id); // (it comes back at once)
  // (Lost with our host, it may have no team yet: the history's join frames bring them, Adopt.)
  if (online && !kicked.count(id) && (!teams.empty() || host_lost) && (host_lost || back || StandsIn(id, teams) || wait)) {
    std::map<uint, Entry>::iterator it = away.find(id);
    Entry& e = away[id];
    if (it == away.end())
      e = { SDL_GetTicks(), true, false, false, false, false, false, -1, 0, "", {} };
    e.left = true;
    e.frozen = host_frozen || back;
    e.back = false;
    e.sent = -1;
    e.name = player.GetNickname();
    e.teams = teams;
  } else {
    away.erase(id);
    Release(&teams); // abandoned (Game::AbandonLeftTeams)
  }
  changed = true;
}

void Away::Resyncs(uint player, bool back)
{
  if (back)
    resyncing.insert(player);
  else
    resyncing.erase(player);
}
bool Away::Resyncing(uint player) { return resyncing.count(player) != 0; }

void Away::HostLost(bool frozen)
{
  host_lost = true;
  host_frozen = frozen;
}

void Away::Kicked(uint player)
{
  kicked.insert(player);
  std::map<uint, Entry>::iterator it = away.find(player);
  if (it != away.end() && it->second.left) { // its teams are abandoned after all (Game::AbandonLeftTeams)
    for (const std::string& id : it->second.teams)
      standing.erase(id);
    Release(&it->second.teams);
    away.erase(it);
    changed = true;
  }
}

bool Away::Keeps(const std::string& team)
{
  for (const std::pair<const uint, Entry>& a : away)
    if (a.second.left)
      for (const std::string& id : a.second.teams)
        if (id == team)
          return true;
  return false;
}

void Away::Poll()
{
  static std::set<const DistantComputer*> silent;
  bool now_alone = Alone();
  if (alone != now_alone) {
    changed = true;
    // Kept by the relay from now, before any turn starts: its page frozen,
    // the room goes to a friend who comes (server/protocol.js, takeOver).
    if (now_alone)
      static_cast<const NetworkServer*>(Net())->Keep();
  }
  alone = now_alone;
  if (changed)
    Report();
  changed = false;
  if (!Online())
    return;
#ifdef __EMSCRIPTEN__
  web::ReportPlayers(); // who comes and goes, for the page (its alerts)
#endif
  if (told != int(mine_ai)) {
    told = mine_ai;
    Announce(Me(), announced, true, mine_ai);
  }
  if (!Net()->IsServer())
    return;
  std::list<std::pair<uint, bool> > news;
  std::set<const DistantComputer*> now;
  const std::list<DistantComputer*>& hosts = Net()->LockRemoteHosts();
  for (const DistantComputer* host : hosts) {
    bool is_away = host->IsAway();
    if (is_away)
      now.insert(host);
    if (is_away != (silent.count(host) > 0))
      for (const Player& p : host->GetPlayers())
        news.push_back(std::make_pair(p.GetId(), is_away));
  }
  Net()->UnlockRemoteHosts();
  silent.swap(now);
  for (const std::pair<uint, bool>& n : news)
    Announce(n.first, n.second, false, -1);
}

// The first present device by player id runs: a device away (its frames
// flushed) or back but not yet let in by frame yields to the next. One back
// but not let in runs only when every other one is away, the lowest of
// them, and after SETTLE_MS (docs/ARCHITECTURE.md, "AI runner succession").
// A device with no teams (watching, perhaps still catching up: it may not
// know who is away) never holds one with teams back, and runs only while
// every device with teams is away, or, as the host, to let one back in (a
// host that resumed a match before any of its own teams joined).
bool Away::Runs()
{
  if (!Online() || announced)
    return false;
  std::map<uint, Entry>::const_iterator mine = away.find(Me());
  bool pending = mine != away.end();
  if (pending && SDL_GetTicks() - mine->second.back_at < SETTLE_MS)
    return false;
  bool runs = true, watching = Net()->GetPlayer().GetTeams().empty();
  EachPlayer([&](const Player& p) {
    if (p.GetId() == Me())
      return false;
    std::map<uint, Entry>::const_iterator it = away.find(p.GetId());
    bool gone = it != away.end() && it->second.self && !it->second.back;
    bool back = it != away.end() && it->second.back;
    if (watching != p.GetTeams().empty()) // (only the host lets one back in: until then, none of theirs runs)
      runs = watching ? gone || (back && Net()->IsServer()) : !pending || Net()->IsServer();
    else
      runs = p.GetId() < Me() ? gone || (back && !pending) : !pending || gone || back;
    return !runs;
  });
  return runs;
}

bool Away::Holds()
{
  if (!Online())
    return false;
  if (Alone())
    return true;
  for (const std::pair<const uint, Entry>& a : away)
    if (Waited(a.first, a.second))
      return true;
  return false;
}

bool Away::Drives()
{
  if (!Online())
    return false;
  if (!Runs()) {
    Release();
    return false;
  }
  Team& team = ActiveTeam();
  if (driven != &team) {
    Release();
    if (!AwayTeam(team) || ActionHandler::GetInstance()->GetQueuedFrames())
      return false; // its last frames first
    driven = &team;
  }
  if (standing.count(team.GetId()))
    team.StandIn(true); // the AI plays it, from this frame on
  return true;
}

void Away::Drive()
{
  for (std::pair<const uint, Entry>& a : away) {
    Entry& e = a.second;
    int news = News(a.first, e);
    if (news < 0 || news == e.sent)
      continue;
    e.sent = news;
    std::list<std::string> teams = TeamsOf(a.first);
    Action* action = new Action(Action::ACTION_PLAYER_AWAY);
    action->Push(int(a.first));
    action->Push(news);
    action->Push(int(teams.size()));
    for (const std::string& id : teams)
      action->Push(id);
    ActionHandler::GetInstance()->NewAction(action);
  }
}

bool Away::LeftWith(const std::string& seat, uint& left)
{
  for (const std::pair<const uint, Entry>& a : away)
    if (a.second.left && !seat.empty() && Seat::Of(a.first) == seat) {
      left = a.first;
      return true;
    }
  return false;
}

uint Away::SeatOf(uint player)
{
  std::map<uint, uint>::const_iterator it = seats.find(player);
  return it == seats.end() ? player : it->second;
}

bool Away::Adopt(uint player, const std::string& team)
{
  std::map<uint, Entry>::iterator it = away.find(player);
  if (it == away.end() || !it->second.left)
    return false;
  it->second.teams.push_back(team);
  changed = true;
  return true;
}

void Away::Reseat(uint player, uint left)
{
  Action a(Action::ACTION_PLAYER_SEAT);
  a.Push(int(player));
  a.Push(int(left));
  Net()->SendActionToAll(a);
  Reseated(&a);
}

// Its teams go to the new player at once (whose they are), and come back to
// it as an away player's do: by the frame that says it is back, once a
// stand-in turn of theirs is over. Until then they play as a left player's.
void Away::Reseated(Action* a)
{
  uint player = a->PopInt(), left = a->PopInt();
  std::map<uint, Entry>::iterator it = away.find(left);
  if (it == away.end() || !it->second.left)
    return;
  Entry e = it->second;
  away.erase(it);
  Player* p = Net()->LockRemoteHostsAndGetPlayer(player);
  for (const std::string& id : e.teams) {
    Team* team = FindTeam(id);
    if (!team)
      continue;
    team->Reclaim();
    if (p)
      p->AddTeam(team->GetConfig());
  }
  Net()->UnlockRemoteHosts();
  e.left = false;
  e.self = true;
  e.back = true;
  e.back_at = SDL_GetTicks();
  e.sent = -1;
  e.name.clear();
  e.teams.clear();
  away[player] = e;
  seats[left] = player;
  if (player == Me())
    handed_over = true; // our seat, back in a paused room (web::HostAgain)
  choice[player] = choice[left];
  Report();
}

void Away::Push(Action& a)
{
  uint now = SDL_GetTicks();
  a.Push(int(away.size()));
  for (const std::pair<const uint, Entry>& p : away) {
    const Entry& e = p.second;
    a.Push(int(p.first));
    a.Push(int(now - e.since));
    a.Push(int(e.self) | int(e.back) << 1 | int(e.sits_out) << 2 | int(e.stands_in) << 3 | int(e.left) << 4
           | int(e.frozen) << 5);
    a.Push(int(now - e.back_at));
    a.Push(e.name);
    a.Push(int(e.teams.size()));
    for (const std::string& id : e.teams)
      a.Push(id);
  }
  a.Push(int(choice.size()));
  for (const std::pair<const uint, bool>& c : choice) {
    a.Push(int(c.first));
    a.Push(int(c.second));
  }
  a.Push(int(kicked.size()));
  for (uint k : kicked)
    a.Push(int(k));
}

void Away::Pop(Action* a)
{
  uint now = SDL_GetTicks();
  joined_away.clear();
  joined_choice.clear();
  joined_kicked.clear();
  for (int n = a->PopInt(); n > 0; n--) {
    uint player = a->PopInt();
    Entry& e = joined_away[player];
    e.since = now - a->PopInt();
    int flags = a->PopInt();
    e.self = flags & 1;
    e.back = flags & 2;
    e.sits_out = flags & 4;
    e.stands_in = flags & 8;
    e.left = flags & 16;
    e.frozen = flags & 32;
    e.back_at = now - a->PopInt();
    e.sent = -1;
    e.name = a->PopString();
    for (int t = a->PopInt(); t > 0; t--)
      e.teams.push_back(a->PopString());
  }
  for (int n = a->PopInt(); n > 0; n--) {
    uint player = a->PopInt();
    joined_choice[player] = a->PopInt();
  }
  for (int n = a->PopInt(); n > 0; n--)
    joined_kicked.insert(a->PopInt());
}

// The history run (its frames changed nobody's news: none were there yet).
// This player is let in as one back: its teams read as remote until then.
void Away::Joined()
{
  for (const std::pair<const uint, Entry>& a : away)
    if (a.second.left)
      joined_away.insert(a); // left since: its host (HostLost)
  away.swap(joined_away);
  choice.swap(joined_choice);
  kicked.swap(joined_kicked);
  joined_away.clear();
  joined_choice.clear();
  joined_kicked.clear();
  if (away.count(Me()))
    handed_over = true;
  Report();
}
