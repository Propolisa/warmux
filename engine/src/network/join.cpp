/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************/

#include <algorithm>
#include <climits>
#include <list>
#include <map>
#include <set>
#include <vector>
#include <WARMUX_action.h>
#include <WARMUX_distant_cpu.h>
#include <WARMUX_player.h>
#include "character/character.h"
#include "game/game.h"
#include "game/game_mode.h"
#include "include/action_handler.h"
#include "network/away.h"
#include "network/join.h"
#include "network/network.h"
#include "network/seat.h"
#include "replay/replay.h"
#include "sound/jukebox.h"
#include "team/team.h"
#include "team/teams_list.h"
#ifdef __EMSCRIPTEN__
#  include "web/bridge.h"
#endif

namespace {

struct Entry { uint player; std::list<std::string> teams; };

std::map<uint, uint> asking;       // who asked, for how many teams (frame-less: all hear it)
std::set<uint> named_for;          // the turn master: those it named teams for
std::set<std::string> named;       // teams named, not in yet
std::list<Entry> coming;           // named by frame: in at the next turn
std::set<std::string> added;       // came in during the game
std::set<std::string> joined;      // came in during the last game (Leave)
bool asked = false;                // this player asked, not answered yet
int offered = -1;                  // what the page last heard

Player& Me() { return Network::GetInstance()->GetPlayer(); }

uint HalfUp(uint64_t num, uint64_t den) { return uint((2 * num + den) / (2 * den)); }

// One newcomer's share, strongest first: as many characters as the living
// teams have on average, rank r's health the mean of their rank r (each
// team's living characters, sorted, read at n evenly spread points).
std::vector<int> Share()
{
  std::vector<std::vector<int>> teams;
  uint living = 0;
  for (Team* team : GetTeamsList().playing_list) {
    std::vector<int> energies;
    for (Team::iterator c = team->begin(); c != team->end(); ++c)
      if (!c->IsDead())
        energies.push_back(c->GetEnergy());
    if (energies.empty())
      continue;
    std::sort(energies.rbegin(), energies.rend());
    living += energies.size();
    teams.push_back(energies);
  }
  if (teams.empty())
    return std::vector<int>();
  uint n = std::max(1u, HalfUp(living, teams.size()));
  uint64_t den = n > 1 ? n - 1 : 1; // rank r reads position r (m - 1) / (n - 1)
  std::vector<int> share(n);
  for (uint r = 0; r < n; r++) {
    uint64_t sum = 0; // of the energies read, times den: exact
    for (const std::vector<int>& e : teams) {
      uint64_t at = uint64_t(r) * (e.size() - 1);
      size_t i = at / den;
      uint64_t frac = at % den;
      int next = e[std::min(i + 1, e.size() - 1)];
      sum += uint64_t(e[i]) * den - uint64_t(e[i] - next) * frac;
    }
    share[r] = std::max(1u, HalfUp(sum, den * teams.size()));
  }
  return share;
}

// The teams free to come in, in the list's order.
std::list<std::string> Free()
{
  std::set<std::string> taken(named);
  for (Team* team : GetTeamsList().playing_list)
    taken.insert(team->GetId());
  std::list<std::string> free;
  for (Team* team : GetTeamsList().full_list)
    if (!taken.count(team->GetId()))
      free.push_back(team->GetId());
  return free;
}

// How many teams one may ask for now: no more than the share's characters,
// the game's room, a player's limit, the teams left.
uint Cap()
{
  GameMode* mode = GameMode::GetInstance();
  uint in = GetTeamsList().playing_list.size() + named.size();
  uint room = mode->max_teams > in ? mode->max_teams - in : 0;
  return std::min({ uint(Share().size()), room, uint(std::max(1, mode->GetMaxTeamsPerNetworkPlayer())),
                    uint(Free().size()) });
}

bool Owns(const Player& p, const std::string& team)
{
  for (const ConfigTeam& t : p.GetTeams())
    if (t.id == team)
      return true;
  return false;
}

// Every peer, at the same frame: the teams come in, the share split among
// them by rank (team j gets ranks j, j + k, ...), one new alliance.
void Enter(uint player, std::list<std::string> ids)
{
  std::vector<int> share = Share();
  TeamsList& list = GetTeamsList();
  while (!ids.empty() && (ids.size() > share.size() || list.playing_list.size() + ids.size() > GameMode::GetInstance()->max_teams))
    ids.pop_back();
  if (ids.empty())
    return;
  uint group = 0, turns = UINT_MAX;
  for (Team* team : list.playing_list) {
    group = std::max(group, team->GetGroup() + 1);
    if (team->NbAliveCharacter())
      turns = std::min(turns, team->TurnsPlayed());
  }
  Network* net = Network::GetInstance();
  player = Away::SeatOf(player);
  bool mine = player == Me().GetId();
  Player* owner = mine ? &Me() : net->LockRemoteHostsAndGetPlayer(player);
  bool local = owner == &Me() && !Replay::GetConstInstance()->IsPlaying();
  uint k = ids.size(), j = 0;
  std::string said;
  for (const std::string& id : ids) {
    std::vector<int> energies;
    for (uint r = j++; r < share.size(); r += k)
      energies.push_back(share[r]);
    ConfigTeam config = { id, owner ? owner->GetNickname() : "", uint(energies.size()), NO_AI_NAME, group };
    list.AddTeam(config, local, false);
    int unused;
    Team* team = list.FindById(id, unused);
    if (!team)
      continue;
    team->LoadGamingData(Game::GetInstance()->GetWeaponsList());
    team->CatchUp(turns == UINT_MAX ? 0 : turns);
    std::vector<int>::const_iterator energy = energies.begin();
    for (Team::iterator c = team->begin(); c != team->end() && energy != energies.end(); ++c, ++energy)
      c->EnterWith(*energy);
    team->InitEnergy(GameMode::GetInstance()->nb_characters * GameMode::GetInstance()->character.init_energy);
    if (team->GetSoundProfile() != "default")
      JukeBox::GetInstance()->LoadXML(team->GetSoundProfile());
    list.JoinGroup(team);
    if (owner && !Owns(*owner, id))
      owner->AddTeam(team->GetConfig());
    else if (!owner && !Away::Adopt(player, id) && !Seat::CatchingUp() && !Replay::GetConstInstance()->IsPlaying())
      team->Abandon(); // it left meanwhile: the runner takes the team out (Game::AbandonLeftTeams)
    added.insert(id);
    said += " " + id + " (";
    for (int energy : energies)
      said += (said.back() == '(' ? "" : " ") + std::to_string(energy);
    said += ")";
  }
  printf("Joined the game:%s\n", said.c_str()); // (every peer, at the same frame)
  if (!mine)
    net->UnlockRemoteHosts();
  Game::GetInstance()->GroupJoined(group);
  Game::GetInstance()->RivalCame();
}

} // namespace

void Join::Leave()
{
  Network* net = Network::GetInstance();
  for (const std::string& id : joined) {
    if (Owns(Me(), id))
      Me().RemoveTeam(id);
    for (DistantComputer* host : net->LockRemoteHosts())
      for (Player& p : host->GetPlayers())
        if (Owns(p, id))
          p.RemoveTeam(id);
    net->UnlockRemoteHosts();
    int unused;
    if (GetTeamsList().FindPlayingById(id, unused))
      GetTeamsList().DelTeam(id);
  }
  joined.clear();
}

void Join::Reset()
{
  joined.insert(added.begin(), added.end());
  asking.clear();
  named_for.clear();
  named.clear();
  coming.clear();
  added.clear();
  asked = false;
  offered = -1;
}

uint Join::Offer()
{
  Network* net = Network::GetInstance();
  if (!net->IsConnected() || !GameIsRunning() || Replay::GetConstInstance()->IsPlaying()
      || Seat::CatchingUp() || asked || Me().GetNbTeams())
    return 0;
  for (const Entry& e : coming)
    if (e.player == Me().GetId())
      return 0; // its teams come in at the next turn
  return Cap();
}

void Join::Poll()
{
#ifdef __EMSCRIPTEN__
  int offer = Offer();
  if (offer != offered)
    web::Emit("join", "{\"max\":" + std::to_string(offer) + "}");
  offered = offer;
#endif
}

void Join::Ask(uint count)
{
  if (!count || count > Offer())
    return;
  Action a(Action::ACTION_GAME_JOIN_ASK);
  a.Push(int(Me().GetId()));
  a.Push(int(count));
  Network::GetInstance()->SendActionToAll(a);
  Asked(&a);
  asked = true;
}

void Join::Asked(Action* a)
{
  uint player = a->PopInt();
  asking[player] = a->PopInt();
}

void Join::Drive()
{
  for (const std::pair<const uint, uint>& ask : asking) {
    if (named_for.count(ask.first))
      continue;
    bool here = Network::GetInstance()->LockRemoteHostsAndGetPlayer(ask.first);
    Network::GetInstance()->UnlockRemoteHosts();
    if (!here)
      continue; // it left: nothing to name (Framed never comes, Reset forgets it)
    named_for.insert(ask.first);
    std::list<std::string> free = Free();
    free.resize(std::min(uint(free.size()), std::min(ask.second, Cap())));
    Action* a = new Action(Action::ACTION_GAME_JOIN_TEAMS);
    a->Push(int(ask.first));
    a->Push(int(free.size()));
    for (const std::string& id : free) {
      a->Push(id);
      named.insert(id);
    }
    ActionHandler::GetInstance()->NewAction(a);
  }
}

void Join::Framed(Action* a)
{
  Entry e;
  e.player = a->PopInt();
  for (int n = a->PopInt(); n > 0; n--)
    e.teams.push_back(a->PopString());
  asking.erase(e.player);
  named_for.erase(e.player);
  if (e.player == Me().GetId())
    asked = false; // answered: with teams from the next turn, or none (then one may ask again)
  for (const std::string& id : e.teams)
    named.insert(id);
  coming.push_back(e);
}

void Join::Apply()
{
  for (const Entry& e : coming) {
    for (const std::string& id : e.teams)
      named.erase(id);
    Enter(e.player, e.teams);
  }
  coming.clear();
}

bool Join::Added(const std::string& team) { return added.count(team); }
