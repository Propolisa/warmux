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

#include <map>
#include <set>
#include <SDL_timer.h>
#include <WARMUX_action.h>
#include <WARMUX_distant_cpu.h>
#include <WARMUX_i18n.h>
#include <WARMUX_player.h>

#include "network/away.h"
#include "game/game.h"
#include "include/action_handler.h"
#include "network/network.h"
#include "replay/replay.h"
#include "team/team.h"
#include "team/teams_list.h"
#ifdef __EMSCRIPTEN__
#include "web/bridge.h"
#endif

bool Away::wait = true;
uint Away::timeout = 0;

namespace {

enum { BACK, SITS_OUT }; // ACTION_PLAYER_AWAY

struct Entry {
  uint since;      // SDL ticks
  bool self;       // its page said so: its last frames came before
  bool back;       // it said it is back: the turn master lets it in
  bool sits_out;   // its teams sit out (frame-bound)
  int  sent;       // what our turn master last put into a frame (-1: nothing)
};
std::map<uint, Entry> away; // by player id
bool announced = false;     // this player said it is away
bool handed_over = false;   // its teams read as remote until the frame that says it is back
const Team* driven = NULL;  // the away player's team whose turn the game master plays
bool changed = false;       // the page has yet to hear of a player who left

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

std::list<ConfigTeam> TeamsOf(uint player)
{
  std::list<ConfigTeam> teams;
  EachPlayer([&](const Player& p) { if (p.GetId() == player) teams = p.GetTeams(); return p.GetId() == player; });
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

// Whether the game waits for them: their teams still play, the room waits,
// not for longer than its timeout.
bool Waited(uint player, const Entry& e)
{
  if (!Away::wait || e.back || e.sits_out || (Away::timeout && SDL_GetTicks() - e.since >= Away::timeout * 60000))
    return false;
  for (const ConfigTeam& t : TeamsOf(player)) {
    Team* team = FindTeam(t.id);
    if (team && team->NbAliveCharacter() && !team->IsAbandoned())
      return true;
  }
  return false;
}

// The page's banner: `away` {wait, timeout (ms, 0: none), players: [{id,
// name, team, for (ms away), out (its teams sit out)}]}, on every change.
void Report()
{
#ifdef __EMSCRIPTEN__
  std::string players;
  for (const std::pair<const uint, Entry>& a : away) {
    std::string name, team;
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
             + ",\"for\":" + std::to_string(SDL_GetTicks() - a.second.since)
             + ",\"out\":" + (a.second.sits_out ? "true" : "false") + "}";
  }
  web::Emit("away", "{\"wait\":" + std::string(Away::wait ? "true" : "false") + ",\"timeout\":"
            + std::to_string(Away::timeout * 60000) + ",\"players\":[" + players + "]}");
#endif
}

void Apply(uint player, bool is_away, bool self)
{
  std::map<uint, Entry>::iterator it = away.find(player);
  if (is_away) {
    Entry& e = away[player];
    if (it == away.end() || e.back)
      e = { SDL_GetTicks(), self || (it != away.end() && e.self), false, it != away.end() && e.sits_out, -1 };
    e.self |= self;
  } else if (it != away.end() && (self || !it->second.self)) {
    it->second.back = true; // in until the frame that says so
  }
  Report();
}

void Announce(uint player, bool is_away, bool self)
{
  Action a(Action::ACTION_ANNOUNCE_PAUSE);
  a.Push(int(player));
  a.Push(int(is_away));
  a.Push(int(self));
  Net()->SendActionToAll(a);
  Apply(player, is_away, self);
}

void HandOver(bool remote)
{
  handed_over = remote;
  for (const ConfigTeam& t : Net()->GetPlayer().GetTeams())
    if (Team* team = FindTeam(t.id))
      team->SetRemote(remote);
}

} // namespace

void Away::PushRules(Action& a)
{
  a.Push(int(wait));
  a.Push(int(timeout));
}

void Away::PopRules(Action* a)
{
  wait = a->PopInt();
  timeout = a->PopInt();
}

void Away::Reset()
{
  if (handed_over)
    HandOver(false);
  away.clear();
  announced = false;
  driven = NULL;
  Report();
}

void Away::SetMine(bool is_away)
{
  if (!Online() || announced == is_away)
    return;
  announced = is_away;
  if (is_away && !handed_over)
    HandOver(true);
  Net()->SendFramesPack(); // our last frames before the news: the game master may play on from them
  Announce(Me(), is_away, true);
}

void Away::Announced(Action* a)
{
  uint player = a->PopInt();
  bool is_away = a->PopInt();
  bool self = a->PopInt();
  if (player != Me() && Online())
    Apply(player, is_away, self);
}

void Away::Framed(Action* a)
{
  uint player = a->PopInt();
  bool sits_out = a->PopInt() == SITS_OUT;
  for (int n = a->PopInt(); n > 0; n--)
    if (Team* team = FindTeam(a->PopString())) {
      team->SitOut(sits_out);
      // One that is playing ends its turn (the game master plays it meanwhile)
      if (sits_out && team == &ActiveTeam() && Game::GetInstance()->ReadState() == Game::PLAYING)
        Game::GetInstance()->SetState(Game::END_TURN);
    }
  if (!Online())
    return; // a replay: the frames are all there is
  if (sits_out) {
    std::map<uint, Entry>::iterator it = away.find(player);
    if (it != away.end())
      it->second.sits_out = true;
  } else {
    away.erase(player);
    driven = NULL;
    if (player == Me() && handed_over && !announced)
      HandOver(false); // our turns are ours again, from the next frame
  }
  Report();
}

void Away::Forget(uint player) // while its host is being deleted: reported later (Poll)
{
  if (away.erase(player)) {
    driven = NULL;
    changed = true;
  }
}

void Away::Poll()
{
  static std::set<const DistantComputer*> silent;
  if (changed)
    Report();
  changed = false;
  if (!Online() || !Net()->IsServer())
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
    Announce(n.first, n.second, false);
}

bool Away::Holds()
{
  if (!Online())
    return false;
  for (const std::pair<const uint, Entry>& a : away)
    if (Waited(a.first, a.second))
      return true;
  return false;
}

bool Away::Drives()
{
  if (!Online() || !Net()->IsGameMaster())
    return false;
  const Team& team = ActiveTeam();
  if (driven == &team)
    return true;
  driven = NULL;
  uint owner;
  if (!OwnerOf(team, owner) || !away.count(owner) || !away[owner].self)
    return false;
  if (ActionHandler::GetInstance()->GetQueuedFrames())
    return false; // its last frames first
  driven = &team;
  return true;
}

void Away::Drive()
{
  for (std::pair<const uint, Entry>& a : away) {
    Entry& e = a.second;
    int news = e.back ? BACK : !e.sits_out && !Waited(a.first, e) ? SITS_OUT : -1;
    if (news < 0 || news == e.sent)
      continue;
    e.sent = news;
    std::list<ConfigTeam> teams = TeamsOf(a.first);
    Action* action = new Action(Action::ACTION_PLAYER_AWAY);
    action->Push(int(a.first));
    action->Push(news);
    action->Push(int(teams.size()));
    for (const ConfigTeam& t : teams)
      action->Push(t.id);
    ActionHandler::GetInstance()->NewAction(action);
  }
}
