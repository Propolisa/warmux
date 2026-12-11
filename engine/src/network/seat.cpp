/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Joining a running network game: see seat.h.
 *****************************************************************************/

#include <map>
#include <set>
#include <WARMUX_action.h>
#include <WARMUX_distant_cpu.h>
#include <WARMUX_player.h>

#include "network/seat.h"
#include "game/game.h"
#include "include/action_handler.h"
#include "map/maps_list.h"
#include "network/away.h"
#include "network/join.h"
#include "network/network.h"
#include "network/randomsync.h"
#include "replay/replay.h"
#include "team/team.h"
#include "team/teams_list.h"

namespace {

enum { SETUP, HISTORY, END }; // ACTION_GAME_JOIN_RUNNING
const uint CHUNK = 60000;     // history bytes per action (a string holds 64 KiB)

std::string mine;                    // this player's token
std::map<uint, std::string> tokens;  // the host: every connected player's
std::set<std::string> kicked;        // the host: those voted out
std::string history;                 // a joiner: received so far
bool joining = false;
bool catching_up = false;

void PushPlayer(Action& a, const Player& p)
{
  a.Push(int(p.GetId()));
  a.Push(p.GetNickname());
  a.Push(int(p.GetNbTeams()));
  for (const ConfigTeam& t : p.GetTeams())
    a.Push(t.id);
}

// The game as every peer started it: seed, rules, teams in play order; then
// its players with their teams now (the joiner's: those it took back), and
// who is away.
void Setup(Action* a)
{
  RandomSync().SetSeed(a->PopInt());
  Away::PopRules(a);
  TeamsList& list = GetTeamsList();
  list.Clear();
  for (int n = a->PopInt(); n > 0; n--) {
    ConfigTeam t;
    t.id = a->PopString();
    t.player_name = a->PopString();
    t.nb_characters = a->PopInt();
    t.ai = a->PopString();
    t.group = a->PopInt();
    list.AddTeam(t, false, false); // its own read as remote too until it is let in
  }
  Player& me = Network::GetInstance()->GetPlayer();
  while (me.GetNbTeams())
    me.RemoveTeam(me.GetTeams().front().id);
  for (int n = a->PopInt(); n > 0; n--) {
    uint id = a->PopInt();
    std::string name = a->PopString();
    if (id != me.GetId() && !a->GetCreator()->GetPlayer(id))
      a->GetCreator()->AddPlayer(id);
    Player* p = id == me.GetId() ? &me : a->GetCreator()->GetPlayer(id);
    for (int t = a->PopInt(); t > 0; t--) {
      int unused;
      if (Team* team = list.FindById(a->PopString(), unused))
        p->AddTeam(team->GetConfig());
    }
    if (!p->GetNbTeams())
      p->SetNickname(name);
  }
  Away::Pop(a);
  history.clear();
}

// The history first, then what came since; the lobby starts the game.
void RunHistory(DistantComputer* host)
{
  std::list<Action*> actions;
  bool ok = Replay::Restore(history, actions);
  history.clear();
  if (!ok) {
    fprintf(stderr, "Malformed history of the running game\n");
    for (Action* a : actions)
      delete a;
    host->ForceDisconnection();
    return;
  }
  actions.push_back(new Action(Action::ACTION_GAME_JOINED));
  ActionHandler::GetInstance()->QueueFirst(actions);
  joining = true;
  catching_up = true;
  Network::GetInstance()->SetState(WNet::NETWORK_PLAYING);
}

} // namespace

void Seat::SetMine(const std::string& token)
{
  mine = token;
  joining = false;
  history.clear();
}

const std::string& Seat::Mine() { return mine; }

void Seat::Connected(uint player, const std::string& token) { tokens[player] = token; }

std::string Seat::Of(uint player)
{
  std::map<uint, std::string>::const_iterator it = tokens.find(player);
  return it == tokens.end() ? "" : it->second;
}

bool Seat::Taken(uint player) { return tokens.count(player); }

bool Seat::Admits(const std::string& token, uint& left)
{
  if (!GameIsRunning() || kicked.count(token))
    return false;
  if (!Away::LeftWith(token, left))
    left = NEWCOMER;
  return true;
}

void Seat::Kicked(uint player)
{
  std::string token = Of(player);
  if (!token.empty())
    kicked.insert(token);
}

void Seat::Welcome(DistantComputer* client, uint player, uint left)
{
  Network* net = Network::GetInstance();
  if (left != NEWCOMER)
    Away::Reseat(player, left);

  Action map(Action::ACTION_GAME_SET_MAP);
  MapsList::GetInstance()->FillActionMenuSetMap(map);
  net->SendActionToOne(map, client);

  Action setup(Action::ACTION_GAME_JOIN_RUNNING);
  setup.Push(int(SETUP));
  setup.Push(int(Replay::GetConstInstance()->GetSeed()));
  Away::PushRules(setup);
  std::vector<const Team*> teams; // as the game started: those who joined since come in by its history
  for (const Team* team : GetTeamsList().playing_list)
    if (!Join::Added(team->GetId()))
      teams.push_back(team);
  setup.Push(int(teams.size()));
  for (const Team* team : teams) {
    ConfigTeam t = team->GetConfig();
    setup.Push(t.id);
    setup.Push(t.player_name);
    setup.Push(int(t.nb_characters));
    setup.Push(t.ai);
    setup.Push(int(t.group));
  }
  std::list<const Player*> players(1, &net->GetPlayer());
  const std::list<DistantComputer*>& hosts = net->LockRemoteHosts();
  for (const DistantComputer* host : hosts)
    for (const Player& p : host->GetPlayers())
      players.push_back(&p);
  setup.Push(int(players.size()));
  for (const Player* p : players)
    PushPlayer(setup, *p);
  net->UnlockRemoteHosts();
  Away::Push(setup);
  net->SendActionToOne(setup, client);

  std::string recorded = Replay::GetConstInstance()->Recorded();
  for (size_t at = 0; at < recorded.size(); at += CHUNK) {
    Action part(Action::ACTION_GAME_JOIN_RUNNING);
    part.Push(int(HISTORY));
    part.Push(recorded.substr(at, CHUNK));
    net->SendActionToOne(part, client);
  }
  Action end(Action::ACTION_GAME_JOIN_RUNNING);
  end.Push(int(END));
  net->SendActionToOne(end, client);
  ActionHandler::GetInstance()->SendQueued(client); // received, not run yet: live for it too
}

void Seat::Received(Action* a)
{
  if (Network::GetInstance()->IsGameMaster() || GameIsRunning() || !a->GetCreator())
    return; // only a client joining a game hears it
  switch (a->PopInt()) {
  case SETUP: Setup(a); break;
  case HISTORY: history += a->PopString(); break;
  case END: RunHistory(a->GetCreator()); break;
  }
}

void Seat::Caught(Action*)
{
  catching_up = false;
  Away::Joined();
}

bool Seat::CatchingUp() { return catching_up; }

bool Seat::Joining() { return joining; }

void Seat::Started() { joining = false; }
