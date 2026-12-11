/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The shot solver's physics: flights stepped exactly as the engine steps them
 * (Physics::ComputeFallNextXY: m·a = m·g·gravity_factor + wind·wind_factor
 * − 40·air_resist·v, 20 ms Euler steps), with ground, characters, rebounds,
 * fuses and water; and what an explosion does to everyone: damage, the blast's
 * push and the flight it causes (fall damage, water, off the map), mines and
 * barrels set off in turn. Every step counts against a work budget, so the
 * planner can slice its thinking across frames. Engine-free.
 *****************************************************************************/

#ifndef AI_BALLISTICS_H
#define AI_BALLISTICS_H

#include <vector>
#include "ai/ai_world.h"

namespace ai {

const float kStep = 0.02f; // PHYS_DELTA_T

struct Flight {
  enum End { GROUND, FIGHTER, WATER, OUTSIDE, TIMEOUT, RESTING } end = OUTSIDE;
  Vec pos;                 // where it ended (px)
  float time = 0;          // s
  int fighter = -1;        // index in World::fighters when end == FIGHTER
  int thing = -1;          // index in World::things when it struck a barrel
  float impact_speed = 0;  // m/s, normal to the ground, when end == GROUND
  int fall = -1;           // a fighter's damage from its landings (Knock); -1: not counted
};

struct Launch {
  Vec from;                // px
  Vec speed;               // m/s
  Ballistics body;
  float timeout = 0;       // s; 0: ends on first contact
  float max_time = 8;      // s
  int ignore = -1;         // fighter index not collided with (the shooter, at first)
  bool hits_fighters = true;
  Vec box_lo, box_hi;      // a body's box from its centre (fighters); empty: a ball of body.radius
};

// Counts simulation steps, the unit of the planner's thinking budget.
struct Work {
  long used = 0;
  void Spend(long n) { used += n; }
};

Flight Fly(const World& world, const Launch& launch, Work& work);

// The strength a weapon charged up to `strength` really leaves with.
float Charged(float max_strength, float strength);

// A weapon's projectile fired by fighter `shooter` facing right or left, at
// `angle` (relative to the facing) and `strength` (m/s), with its fuse (s; 0:
// none): the engine's own motion (WeaponProjectile::Shoot, Physics, NotifyMove,
// Rebound, ContactPoint, Ground::Tangent) step by step. Ends where it goes off
// (GROUND, FIGHTER, RESTING/TIMEOUT for a fuse), or WATER / OUTSIDE.
Flight Shot(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, float strength,
            float fuse, Work& work);
// The automatic bazooka's rocket (RPG::Refresh), shot the same way: it flies for
// timeout x strength / max, stops, then pushes itself at `target` (the click),
// turning at most so fast, while gravity and wind slowly come back.
Flight Homing(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, float strength,
              Vec target, Work& work);

// Speed (m/s) a launch angle and strength give: world angle from the facing.
Vec LaunchSpeed(float world_angle, float strength);

struct Harm {
  int damage = 0;          // energy lost (capped at the victim's energy)
  bool killed = false;
  bool drowned = false;    // in the water or off the map
};

// The outcome of an explosion (or a push) on every fighter (indexed as World::fighters).
struct Outcome {
  std::vector<Harm> harm;
  std::vector<Vec> rest;   // where each fighter ends up (its place if unmoved)
  void Resize(size_t n) { harm.assign(n, Harm()); rest.clear(); }
  void Rest(const World& world, int i, Vec at);
  void Add(const World& world, int i, int damage, bool drowned);
};

// An explosion at `at`: the engine digs its crater first, then its blast
// pushes the fighters (simulated flights, over the crater), and the mines and
// barrels it sets off go off in turn (each once).
// `dig`: false to judge the blast over the ground as it is (what the crater changes).
Outcome Explode(const World& world, Vec at, const Blast& blast, Work& work, bool dig = true);
// A push (bat, slap...) of `speed` m/s along `world_angle` on one fighter, plus direct damage.
Outcome Push(const World& world, int fighter, float world_angle, float speed, int damage, Work& work);

// Where a blasted or batted fighter lands, and how it hurts.
Flight Knock(const World& world, int fighter, Vec speed, Work& work);
// The same from another spot (where it will stand): a jump from there.
Flight Knock(const World& world, int fighter, Vec from, Vec speed, Work& work);
// Damage a fighter takes falling `height` px from rest.
int FallHurt(const World& world, float height);
int FallDamage(const World& world, const Flight& f);
// Barrels take this much damage before they go off (PetrolBarrel's energy).
const int kBarrelEnergy = 25;
// A barrel's box, from its centre (as drawn: it stops contact shots).
const float kBarrelHalfW = 10, kBarrelHalfH = 14;

} // namespace ai

#endif
