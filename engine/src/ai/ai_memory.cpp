/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The damage ledger and turn log (see ai_memory.h).
 *****************************************************************************/

#include <cmath>
#include "ai/ai_memory.h"

namespace ai {

void Memory::Reset(const std::vector<int>& groups, const std::vector<std::string>& players)
{
  ledger.clear();
  turns.clear();
  current = TurnRecord();
  team_groups = groups;
  team_players = players;
}

void Memory::StartTurn(int turn, Who actor)
{
  EndTurn();
  current = TurnRecord();
  current.turn = turn;
  current.actor = actor;
}

void Memory::EndTurn()
{
  if (current.turn >= 0)
    turns.push_back(current);
  current.turn = -1;
}

const TurnRecord* Memory::LastTurnOfGroup(int group) const
{
  for (auto it = turns.rbegin(); it != turns.rend(); ++it)
    if (Group(it->actor.team) == group)
      return &*it;
  return nullptr;
}

bool Memory::Allies(int a, int b) const
{
  return a == b || (Group(a) >= 0 && Group(a) == Group(b));
}

const std::string& Memory::Player(int team) const
{
  static const std::string none;
  return team >= 0 && team < (int)team_players.size() ? team_players[team] : none;
}

void Memory::RecordHurt(Who victim, Who dealer, int amount, bool fatal)
{
  if (amount <= 0)
    return;
  ledger.push_back({ victim, dealer, amount, current.turn, fatal });
  if (current.turn < 0 || !current.actor.Valid() || !dealer.Valid())
    return;
  if (victim == current.actor) {
    current.damage_to_self += amount;
    current.self_died |= fatal;
  } else if (Allies(victim.team, current.actor.team)) {
    current.damage_to_friends += amount;
    current.friends_killed += fatal;
  } else {
    current.damage_to_enemies += amount;
    current.kills += fatal;
  }
}

float Memory::Recency(int age)
{
  return std::pow(0.5f, std::max(0, age) / kHalfLifeTurns);
}

template <typename Match>
static float Weighted(const std::vector<Hurt>& ledger, int now, Match match)
{
  float sum = 0;
  for (const Hurt& h : ledger)
    if (match(h))
      sum += h.amount * (h.fatal ? 1.5f : 1.f) * Memory::Recency(now - h.turn);
  return sum;
}

float Memory::GrudgeAgainst(int team, Who dealer) const
{
  return Weighted(ledger, current.turn, [&](const Hurt& h) {
    return h.dealer == dealer && Allies(h.victim.team, team) && !Allies(dealer.team, team);
  });
}

float Memory::GrudgeAgainstTeam(int team, int dealer_team) const
{
  if (Allies(dealer_team, team))
    return 0;
  return Weighted(ledger, current.turn, [&](const Hurt& h) {
    return h.dealer.team == dealer_team && Allies(h.victim.team, team);
  });
}

float Memory::GrudgeAgainstPlayer(int team, const std::string& player) const
{
  return Weighted(ledger, current.turn, [&](const Hurt& h) {
    return Player(h.dealer.team) == player && Allies(h.victim.team, team) && !Allies(h.dealer.team, team);
  });
}

float Memory::PersonalGrudge(Who victim, Who dealer) const
{
  if (victim == dealer)
    return 0;
  return Weighted(ledger, current.turn, [&](const Hurt& h) { return h.victim == victim && h.dealer == dealer; });
}

int Memory::DamageDealtBy(Who dealer) const
{
  int sum = 0;
  for (const Hurt& h : ledger)
    if (h.dealer == dealer && !Allies(h.victim.team, dealer.team))
      sum += h.amount;
  return sum;
}

Hurt Memory::LastKillOf(int team) const
{
  for (auto it = ledger.rbegin(); it != ledger.rend(); ++it)
    if (it->fatal && it->victim.team == team)
      return *it;
  return Hurt{ Who(), Who(), 0, -1, false };
}

} // namespace ai
