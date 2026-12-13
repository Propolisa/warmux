/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The seam between the engine and the AI's world model: what the AI reads
 * of the game (characters, teams, objects, terrain, wind, the game mode's
 * weapons), read at a simulation step, never while drawing.
 *****************************************************************************/

#ifndef AI_ENGINE_H
#define AI_ENGINE_H

#include "ai/ai_world.h"

class Character;
class Team;

namespace ai {

// The map's ground, read live (the world model only lasts a turn).
class EngineTerrain : public Terrain {
public:
  bool Solid(int x, int y) const;
  bool RulesTeleport(Vec at, bool* lands) const;
};

// The battlefield now, as `team` (the active one) sees it.
void Capture(World& world, const Team& team);

Who WhoIs(const Character& c);
Character* FindCharacter(Who who);
// A character's traits: its name, its team's and its own dispositions (team.xml).
Traits TraitsOf(const Character& c);

} // namespace ai

#endif
