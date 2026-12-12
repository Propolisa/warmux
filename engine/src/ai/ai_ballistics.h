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
  Vec corner{-1, -1};      // its corner then (px): where what it splits into starts (DoExplosion)
  float time = 0;          // s
  int fighter = -1;        // index in World::fighters when end == FIGHTER
  int thing = -1;          // index in World::things when it struck a barrel
  float impact_speed = 0;  // m/s, normal to the ground, when end == GROUND
  int fall = -1;           // a fighter's damage from its landings (Knock); -1: not counted
  float first_bounce = -1; // s: when it first bounced off the ground (-1: never)
  Vec bounced;             // where
};

// A shot off the ground straight away, by our feet: the engine's turning box
// may as well bounce it back at us or leave it lying there (stuck in the
// slope) as send it where the model does.
const float kFeetBounceS = 0.1f, kFeetBouncePx = 100;
inline bool FeetBounce(const Flight& f, Vec feet)
{
  return f.first_bounce >= 0 && f.first_bounce <= kFeetBounceS && f.bounced.Dist(feet) < kFeetBouncePx;
}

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
// A fragment of a splitting projectile (FootBomb, ClusterBomb::DoExplosion), set off at
// `center` with `speed` (m/s) along `world_angle`, meeting the ground and fighters only;
// `on_contact`: it goes off on what it touches (a cluster), else on its fuse.
Flight Fragment(const World& world, const ToolSpec& spec, Vec corner, float speed, float world_angle, float fuse,
                bool on_contact, Work& work);
// The automatic bazooka's rocket (RPG::Refresh), shot the same way: it flies for
// timeout x strength / max, stops, then pushes itself at `target` (the click),
// turning at most so fast, while gravity and wind slowly come back.
Flight Homing(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, float strength,
              Vec target, Work& work);
// How near its target a walker is set off (px).
const float kWalkerNear = 40;
// A walker (gnu, polecat) thrown, then hopping on at `hop` m/s across (three times
// that up) every `pause` s at most, turning back where stuck (Gnu::Refresh,
// Polecat::Refresh), till its fuse: TIMEOUT where it first comes within `near`
// px of `target` (set off there), else where its fuse ends it.
Flight Hopping(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, float strength,
               float hop, float pause, Vec target, float near, Work& work);

// SuperTux (weapon/supertux.cpp): pushed along its heading by spec.speed, turned
// 15° by left or right (at most once per 40 ms); underwater it swims through the
// ground and people alike (PhysicalObj::NotifyMove), slowed by the water. It goes
// off on what it touches in the air, at its timeout, or when told to.
struct TuxRoute {
  std::vector<Vec> path;   // waypoints (px), from the shooter; set off at the last
  bool swims = false;      // part of it underwater
};
// What the pilot remembers between frames.
struct TuxPilot {
  size_t leg = 0;          // the route's leg it is on
  float closest = 1e9f;    // the nearest it came to the end (px)
  int wait = 0;            // frames left to see a single turn done
  float turned_from = 0;   // the heading that turn started from
};
// The key held for the penguin at `pos` pushed along `heading` (rad): -1 left, 1 right, 0 none.
int TuxSteer(const TuxRoute& route, Vec pos, float heading, TuxPilot* pilot);
// Whether to set it off now: at the route's end, or as it starts to pass it.
bool TuxDetonate(const TuxRoute& route, Vec pos, TuxPilot* pilot);
// Its flight, shot at `angle` and piloted along `route` for `max_time` s at most:
// where it goes off (GROUND, FIGHTER, or TIMEOUT when set off or at its timeout).
Flight Tux(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, const TuxRoute& route,
           float max_time, Work& work);

// The penguin's fastest ways from a place (Dijkstra over 8 px cells, in slices):
// through the air where it fits, anywhere underwater, within a flight time.
class TuxMap {
public:
  void Start(const World& world, const ToolSpec& spec, Vec from, float max_time);
  bool Step(long cells, Work& work);   // true when done
  // The way to `target`, or to as near as it gets.
  bool Route(Vec target, TuxRoute* route) const;
private:
  const World* world = nullptr;
  Vec from;
  float max_time = 0, air_speed = 0, water_speed = 0; // s; px/s
  float clearance = 0;                 // px of air it keeps around its centre
  int cw = 0, ch = 0;
  std::vector<float> time;             // per cell: s to get there (1e9: not yet)
  std::vector<int> parent;
  std::vector<std::pair<float, int>> heap;
  Vec Center(int c) const;
  bool Open(Vec p) const;
  bool Clear(Vec a, Vec b) const;
};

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
// `gravity`: its gravity factor then (0: as it is now).
Flight Knock(const World& world, int fighter, Vec from, Vec speed, Work& work, float gravity = 0);
// Damage a fighter takes falling `height` px from rest.
int FallHurt(const World& world, float height);
int FallDamage(const World& world, const Flight& f);
// Barrels take this much damage before they go off (PetrolBarrel's energy).
const int kBarrelEnergy = 25;
// A barrel's box, from its centre (as drawn: it stops contact shots).
const float kBarrelHalfW = 10, kBarrelHalfH = 14;

} // namespace ai

#endif
