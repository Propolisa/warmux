/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Who an AI character is: ten traits in [0, 1], made from a stable hash of
 * its name (so every "Cupcake" in every game, on every machine, is the same
 * Cupcake) and nudged by the plain-English dispositions artists write in a
 * team's team.xml:
 *
 *   <disposition>grudge-holding, reckless</disposition>          (team)
 *   <character name="Cupcake" body="android" disposition="coward, show-off" />
 *
 * The words and what they nudge are the table kDispositions (ai_personality.cpp),
 * documented for artists in engine/data/team/README.md. Engine-free.
 *****************************************************************************/

#ifndef AI_PERSONALITY_H
#define AI_PERSONALITY_H

#include <cstdint>
#include <functional>
#include <string>

namespace ai {

enum Trait {
  AGGRESSION,   // attacks over safety, closes in
  CAUTION,      // avoids self-damage, keeps cover
  GRUDGE,       // takes damage personally: revenge weighs more, lasts longer
  RECKLESSNESS, // accepts risk to itself and its friends
  SHOWMANSHIP,  // taunts, dances, overkill
  LOYALTY,      // protects and avenges teammates
  PYROMANIA,    // fire and explosions for their own sake
  COWARDICE,    // runs away, gives up when cornered
  DRAMA,        // grand gestures: last stands, tragic exits
  CUNNING,      // traps, setups, multi-turn plans
  TRAIT_COUNT
};

struct Traits {
  float v[TRAIT_COUNT];
  float operator[](Trait t) const { return v[t]; }
  float& operator[](Trait t) { return v[t]; }
};

// FNV-1a over the bytes: the same on every platform and compiler (std::hash is not).
uint32_t StableHash(const std::string& text);

// Each trait from its own bits of the name's hash, in [0.2, 0.8]: varied, never extreme.
Traits TraitsFromName(const std::string& name);

// A disposition word and what it does to the traits.
struct Disposition {
  const char* word;
  struct Nudge { Trait trait; float delta; } nudges[4];
};
extern const Disposition kDispositions[];
extern const int kDispositionCount;

typedef std::function<void(const std::string&)> Warn;

// Applies "coward, show-off" to traits. Words are matched ignoring case, spaces
// and hyphens ("Show off" is show-off); an unknown word is skipped with a
// warning naming the closest known one.
void ApplyDisposition(Traits& traits, const std::string& words, const Warn& warn);

// The traits of a character: its name's, then its team's words, then its own.
Traits MakeTraits(const std::string& name, const std::string& team_words,
                  const std::string& character_words, const Warn& warn);

const char* TraitName(Trait t);

} // namespace ai

#endif
