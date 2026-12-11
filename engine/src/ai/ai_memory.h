/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * What the AIs remember: who hurt whom, how much and when (the damage ledger),
 * and how each turn went (the turn log). Fed from the simulation, so it is the
 * same on every peer; read only by the AIs a machine runs. Engine-free.
 *****************************************************************************/

#ifndef AI_MEMORY_H
#define AI_MEMORY_H

#include <string>
#include <vector>

namespace ai {

// A character, as the game numbers it: its team's index in the playing list and its index there.
struct Who {
  int team = -1, index = -1;
  bool operator==(const Who& o) const { return team == o.team && index == o.index; }
  bool operator!=(const Who& o) const { return !(*this == o); }
  bool Valid() const { return team >= 0; }
};

struct Hurt {
  Who victim, dealer;
  int amount;
  int turn;
  bool fatal;
};

// One turn's outcome, as the AIs saw it.
struct TurnRecord {
  int turn = -1;
  Who actor;
  int tool = -1;              // ai::Tool used (-1: none)
  int damage_to_enemies = 0;
  int damage_to_friends = 0;  // the actor's allies, itself excluded
  int damage_to_self = 0;
  int kills = 0, friends_killed = 0;
  bool self_died = false;
  bool fired = false;
};

// Recency weighting: damage loses half its weight every kHalfLifeTurns turns.
const float kHalfLifeTurns = 4.f;

class Memory {
  std::vector<Hurt> ledger;
  std::vector<TurnRecord> turns;
  TurnRecord current;
  std::vector<int> team_groups; // team index -> alliance
  std::vector<std::string> team_players; // team index -> controlling player

public:
  void Reset(const std::vector<int>& groups, const std::vector<std::string>& players);
  void StartTurn(int turn, Who actor);
  // The turn's player (who may have been switched to) fired an attack.
  void UsedTool(Who actor, int tool) { current.actor = actor; current.tool = tool; current.fired = true; }
  void RecordHurt(Who victim, Who dealer, int amount, bool fatal);
  // Closes the current turn (also done by StartTurn).
  void EndTurn();

  int Turn() const { return current.turn; }
  const TurnRecord& Current() const { return current; }
  const TurnRecord* LastTurn() const { return turns.empty() ? nullptr : &turns.back(); }
  // The last finished turn played by a team of this alliance.
  const TurnRecord* LastTurnOfGroup(int group) const;
  const std::vector<Hurt>& Ledger() const { return ledger; }
  const std::vector<TurnRecord>& Turns() const { return turns; }

  bool Allies(int team_a, int team_b) const;
  int Group(int team) const { return team >= 0 && team < (int)team_groups.size() ? team_groups[team] : -1; }
  const std::string& Player(int team) const;

  static float Recency(int age_turns);
  // Recency-weighted damage the alliance of `team` took from: one character,
  // a team, a player (all teams it controls). Friendly fire excluded.
  float GrudgeAgainst(int team, Who dealer) const;
  float GrudgeAgainstTeam(int team, int dealer_team) const;
  float GrudgeAgainstPlayer(int team, const std::string& player) const;
  // Recency-weighted damage this character took (its personal grudge) from dealer.
  float PersonalGrudge(Who victim, Who dealer) const;
  // Damage this character dealt to enemies over its life (for "veteran" gags).
  int DamageDealtBy(Who dealer) const;
  // Who most recently killed a character of this team (invalid if none).
  Hurt LastKillOf(int team) const;
};

} // namespace ai

#endif
