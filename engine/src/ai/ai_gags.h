/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Gags: the hand-authored unexpected things AI characters do. Each one is a
 * row of kGags (ai_gags.cpp): when it may happen (a predicate over the
 * Situation: the world, the memory, the character), who is inclined to it
 * (a trait), how rare it is (a chance, a cooldown, a cap per game), what it
 * does (a plan of ordinary game actions, a bias of the planner, or a line
 * said) and its lines (msgids, translated where they are shown).
 *
 * The Director keeps them rare: one gag per kGagSpacing turns game-wide,
 * revenge vows apart (they are information, not gags). Budget, measured over
 * AI-vs-AI games (engine/scripts/ai-match.sh): a few gags per game.
 * Engine-free.
 *****************************************************************************/

#ifndef AI_GAGS_H
#define AI_GAGS_H

#include <string>
#include <vector>
#include "ai/ai_plan.h"
#include "ai/ai_planner.h"

namespace ai {

// Everything a gag's trigger may ask, computed once (Observe).
struct Situation {
  const World* world = nullptr;
  const Memory* memory = nullptr;
  int me = -1;                 // fighter index
  Traits traits = Traits();
  int energy = 0;
  int enemies = 0, allies = 0; // alive, allies excluding me
  int enemies_near = 0;        // within 150 px
  int enemies_in_blast = 0;    // within a suicide's blast
  bool enemy_left = false, enemy_right = false; // within 200 px, either side
  bool trapped = false;        // can walk nowhere
  bool water_close = false;    // could walk into the water
  float water_walk_x = -1;     // ... there
  bool high_ground = false;    // 100 px above the nearest enemy
  bool winning = false, losing = false; // alliance energy 1.5× the enemies' (or theirs)
  bool last_of_team = false, last_enemy = false;
  bool poisoned = false;
  float wind = 0;              // |wind|, 0..100
  int turn = 0;
  // Since my team last played:
  const TurnRecord* last = nullptr; // the turn just played
  bool ally_missed = false;    // an ally (not me) fired and hurt no enemy
  int ally_missed_who = -1;    // fighter index (alive)
  bool hit_by_friend = false;  // an ally hurt me
  int hit_by_friend_who = -1;
  bool hurt_myself = false;    // my team's last turn hurt its own actor
  bool i_was_hit = false; int hit_amount = 0; int hit_by = -1; // the last turn hit me
  bool ally_died = false; int ally_dead = -1, ally_killer = -1; // an ally killed (and by whom, -1 if gone)
  bool we_killed = false;      // our last turn killed an enemy
  int killed = -1;             // an enemy my side killed
  bool avenged = false;        // ... one that had hurt us
  bool big_hit = false;        // our last turn did 60+ damage to enemies
  bool enemy_blundered = false; // the last turn: an enemy hurt its own side
  bool enemy_missed = false;   // the last turn: an enemy fired and hurt nobody
  int nemesis = -1;            // from Assess()
  float grudge = 0;
  bool crate_close = false;    // a crate within walking reach
  float crate_x = 0;
  bool crate_by_enemy = false; // ... and an enemy near it (160 px)
  bool lone_wolf = false;      // no ally within 300 px, enemies near
  bool can(Tool t) const { return world->tools[t].usable; }
  const Fighter& Me() const { return world->fighters[me]; }
};

Situation Observe(const World& world, const Memory& memory, int me);

// When a gag is considered.
enum Moment {
  ON_TURN,      // at the start of the character's turn: replaces or flavours the plan
  ON_EVENT,     // after any turn: a character's reaction (a line)
};

// What a gag does.
enum Act {
  SAY,          // a line, nothing else
  REPLACE,      // its own plan instead of the planner's
  FLAVOUR,      // steps added after the planner's plan (dances, taunts)
  BIAS,         // a whim of the planner (prefer some tools), and a line
};

struct Gag;
typedef bool (*Trigger)(const Situation&);
typedef bool (*Build)(const Situation&, Plan&); // REPLACE / FLAVOUR: the steps (false: cannot)

struct Gag {
  const char* id;
  Moment moment;
  Act act;
  Trigger when;
  Trait affinity;           // who is inclined to it
  float chance;             // per opportunity, before the affinity (0.5 + trait)
  int cooldown;             // turns before this character does it again
  int per_game;             // at most, game-wide
  Build build;              // REPLACE / FLAVOUR
  Tool favor;               // BIAS: the tool favoured
  const char* lines[3];     // what is said (one at random); %s: the gag's subject
};

extern const Gag kGags[];
extern const int kGagCount;

// Every line any AI says, numbered for the network: kLines[i] (msgids).
const std::vector<const char*>& Lines();
int LineIndex(const char* line);

// Revenge vows are said apart from gags (they tell the player what is going on).
extern const char* const kVowLines[];
extern const int kVowLineCount;
// Said by the vower when its vow's subject falls to its side; %s: the fallen.
extern const char* const kVowKeptLines[];
extern const int kVowKeptLineCount;
// Said when a plan goes wrong mid-move and the AI improvises (tricksters and show-offs more).
extern const char* const kReplanLines[];
extern const int kReplanLineCount;
// Said when a grave plan starts (gloaters only) and when it pays off; %s: the victim.
extern const char* const kGraveStartLines[];
extern const int kGraveStartLineCount;
extern const char* const kGravePayoffLines[];
extern const int kGravePayoffLineCount;

const int kGagSpacing = 4;   // turns between two gags, game-wide

// Who says or does what, and when: the rate limiter.
class Director {
  std::string forced;                // gags to show off (Force)
  bool Shown(const char* id) const;
  int next_turn = 0;                 // no gag before this turn
  std::vector<int> fired;            // per gag: times this game
  std::vector<std::vector<int>> last;// per gag, per character key: turn of the last time
public:
  struct Choice { const Gag* gag = nullptr; int line = -1; std::string subject; };
  void Reset();
  // Demos and tests: these gags ("id,id,...") fire whenever their trigger
  // holds, whatever their chance, spacing and cap (cooldowns still apply).
  void Force(const std::string& ids) { forced = ids; }
  // The gag this character does now, if any (roll(): uniform [0,1)).
  Choice Pick(const Situation& s, Moment moment, const Roll& roll, int character_key);
  // Forced (tests): the gag if its trigger holds and it is not rate limited.
  bool Ready(const Gag& g, const Situation& s, int character_key) const;
  void Fired(const Gag& g, int turn, int character_key);
  // Said otherwise (a vow come true): the gag waits its cooldown for this character.
  void Mute(const char* id, int turn, int character_key);
};

// Builds the gag's plan or flavour for the situation (false: impossible now).
bool Perform(const Gag& g, const Situation& s, Plan& plan);
// A line's subject for the gag (a name).
std::string Subject(const Gag& g, const Situation& s);

} // namespace ai

#endif
