/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The AI's picture of the battlefield: plain data the planner, the shot solver
 * and the gags reason about, captured from the engine once per turn
 * (ai_engine.cpp) or built by hand in tests. Engine-free.
 *
 * Units are the engine's: pixels, y down, angles in radians (negative is up),
 * speeds in m/s (PIXEL_PER_METER pixels per meter), times in seconds.
 *****************************************************************************/

#ifndef AI_WORLD_H
#define AI_WORLD_H

#include <cmath>
#include <string>
#include <algorithm>
#include <vector>
#include "ai/ai_memory.h"
#include "ai/ai_personality.h"

namespace ai {

const float kPixelPerMeter = 40.f;
const float kAirResistance = 40.f; // AIR_RESISTANCE_FACTOR

struct Vec {
  float x = 0, y = 0;
  Vec() {}
  Vec(float x, float y) : x(x), y(y) {}
  Vec operator+(Vec o) const { return Vec(x + o.x, y + o.y); }
  Vec operator-(Vec o) const { return Vec(x - o.x, y - o.y); }
  Vec operator*(float k) const { return Vec(x * k, y * k); }
  float Norm() const { return std::sqrt(x * x + y * y); }
  float Dist(Vec o) const { return (*this - o).Norm(); }
};

// The engine's weapons, in Weapon::Weapon_type's order (checked in ai_engine.cpp).
enum Tool {
  BAZOOKA, AUTO_BAZOOKA, CLUZOOKA, RIOT_BOMB,
  GRENADE, DISCO_GRENADE, CLUSTER_BOMB, FOOTBOMB,
  GUN, SHOTGUN, SUBMACHINE_GUN,
  BASEBALL, FLAMETHROWER, SLAP,
  DYNAMITE, MINE,
  SUPERTUX, AIR_ATTACK, ANVIL, GNU,
  POLECAT, BOUNCE_BALL,
  TELEPORTATION, GRAPPLE, LOWGRAV, SUICIDE,
  SKIP_TURN, JETPACK, PARACHUTE, AIR_HAMMER,
  CONSTRUCT, SNIPE_RIFLE, RAIL_GUN, BLOWTORCH, SYRINGE,
  TOOL_COUNT, NO_TOOL = -1
};

// The gravity factor low gravity lights (LOW_GRAVITY_FACTOR), until another weapon is taken.
const float kLowGravity = 0.4f;

// Weapons that hurt (the rest move, build, dig or wait).
inline bool IsAttack(Tool t)
{
  return t >= 0 && t < TOOL_COUNT && t != TELEPORTATION && t != GRAPPLE && t != LOWGRAV && t != SKIP_TURN &&
         t != JETPACK && t != PARACHUTE && t != CONSTRUCT && t != AIR_HAMMER && t != BLOWTORCH;
}

// An explosion: damage falls off as cos(π/2·d/range), the push as cos(π/2·d/blast_range).
struct Blast {
  float damage = 0, range = 0, blast_range = 0, blast_force = 0;
  int DamageAt(float d) const;
  float ForceAt(float d) const;
};

// A body in free fall, as Physics::ComputeFallNextXY moves it.
struct Ballistics {
  float mass = 1, wind_factor = 0, air_resist = 0, gravity_factor = 1;
  bool rebounds = false;
  float rebound_factor = 0;
  float water_resist = 0;  // air_resist once in the water
  float radius = 0;        // px: half the object's size (it hits what it brushes)
};

// A launched projectile as the engine moves it (WeaponProjectile, PhysicalObj):
// its image's size (the test rectangle is a few pixels around its middle, and
// grows as the image turns), where the gun's hole is, and what sets it off.
// Where the hand holding a weapon is when it fires at an aim (the arms follow
// the aim): from the body's corner, facing right (facing left mirrors it).
struct HandSample {
  float angle;             // the aim, from the facing (engine's sign)
  Vec at;
};
// What the hands were seen doing (AIMind::Fired) over what the skins usually do.
std::vector<HandSample> HandsFor(Tool t, const std::vector<HandSample>& seen);

struct Shape {
  bool known = false;
  int w = 0, h = 0;        // the image, unturned
  Vec hole;                // gun hole from the hand, facing right, unaimed
  // The image follows the speed, spins while moving, or follows the speed after
  // a whirl that slows down over its first half second.
  enum Turn { STILL, ALONG, SPIN, WHIRL } turn = STILL;
  float spin = 0;          // turns per second (SPIN); turns at the start (WHIRL)
  bool on_ground = true;   // explodes on touching the ground
  bool on_object = false;  // explodes on touching a character or an object
  bool hits_objects = true;
  bool whole = false;      // its test rectangle is its whole image, less 1 px across and 2 down (the supertux)
  std::vector<HandSample> hands; // by aim (HandsFor)
};

// What a weapon can do this turn, read from the game mode's settings.
struct ToolSpec {
  bool usable = false;     // ammo, unlocked (available_after_turn), allowed on this map
  int ammo = 0;            // -1: unlimited
  int units = 1;           // shots per ammo (guns, jetpack fuel...)
  int left = 1;            // of them, still in the hand: fewer mid-use (a shot of two fired)
  float min_angle = 0, max_angle = 0; // the weapon's aim range (engine's sign: positive is up)
  float max_strength = 0;  // m/s at full charge; 0: fires at once
  Blast blast;
  Ballistics body;
  Shape shape;
  float timeout = 0;       // fuse in seconds (0: explodes on contact)
  bool timer_settable = false;
  float range = 0;         // melee reach, rope length (px)
  float strength = 0;      // melee push (force units, divided by the victim's mass), rope's swing push
  int damage = 0;          // per bullet / hit
  float speed = 0;         // air attack: the plane's (m/s); supertux: its push (force units)
  int count = 1;           // air attack: bombs dropped
  int turns = 0;           // syringe: turns its poison lasts
  struct Split {           // footbomb, cluster bomb: at each explosion, `count` more fly up, `depth` times over
    int count = 0, depth = 0;
    float spread = 0;      // rad either side of straight up
    float min_speed = 0, max_speed = 0; // m/s
    bool fixed = false;    // evenly across the spread (else at random angles)
    bool on_contact = false; // they go off on what they touch (else on the fuse)
  } split;
};

struct Fighter {
  Who who;
  std::string name;
  Vec pos;                 // centre
  float w = 20, h = 30;
  int energy = 0;
  bool alive = false;
  bool active = false;
  int poisoned = 0;        // damage per turn from disease
  float gravity = 1;       // its gravity factor now (low gravity lit: less)
  Traits traits = Traits();
  // Where its hand (weapons, melee swings) is from its centre, facing right and left.
  Vec hand_right{6, -4}, hand_left{-6, -4};
  // The box blows and swings must touch (the engine's test rectangle, narrower
  // than the body), from its centre.
  Vec hit_lo{-10, -15}, hit_hi{10, 15};
  Vec corner{-10, -15};    // its body's top left corner (GetX, GetY), from its centre

  Vec Hand(Vec at, bool right) const { return at + (right ? hand_right : hand_left); }
  // The hand holding a weapon of that shape at that aim: as seen when it fired
  // (interpolated), else as the body has it now.
  Vec Hand(Vec at, bool right, const Shape& shape, float angle) const;
};

struct TeamInfo {
  std::string id, name, player;
  int group = 0;
  bool ai = false, local_ai = false;
  int alive = 0, energy = 0;
};

struct Thing {
  enum Kind { MINE, BARREL, WEAPON_CRATE, MEDKIT, PROJECTILE } kind;
  Vec pos;
  Blast blast;
  // Its test rectangle from its centre, and its mass: what a projectile meets
  // (mines let them through).
  Vec lo{-8, -8}, hi{8, 8};
  float mass = 100;
  float trigger = 40;       // a mine: a fighter's centre this near sets it off (detection_range)
  bool Blocks() const { return kind == BARREL || kind == WEAPON_CRATE || kind == MEDKIT; }
};

// Solid ground and the world's edges, by pixel.
class Terrain {
public:
  virtual ~Terrain() {}
  virtual bool Solid(int x, int y) const = 0;
  // Whether a teleport centred at `at` lands, as the game itself rules it
  // (Teleportation::CanLandAt); false where it cannot tell (ground as it will be,
  // a test's): the planner's own box test decides then.
  virtual bool RulesTeleport(Vec, bool*) const { return false; }
};

// Ground as it will be: holes dug (explosions, torches) and girders laid over
// another terrain. Cheap enough to test per pixel in flight simulations.
class Overlay : public Terrain {
public:
  struct Hole { Vec c; float r; };
  struct Slab { Vec a, b; float half; }; // a girder: a thick segment
  const Terrain* base = nullptr;
  std::vector<Hole> holes;
  std::vector<Slab> slabs;
  explicit Overlay(const Terrain* base = nullptr) : base(base) {}
  bool Solid(int x, int y) const override;
};

struct World;

// A coarse distance field over the ground, built once per turn in slices:
// each 8 px cell holds a lower bound of the distance (px) from anywhere in it
// to solid ground. Flights far from the ground step in one lookup instead of
// testing pixels (sphere tracing). Holes dug later only add room, so it stays
// a lower bound; girders laid over it would not (Overlay slabs: not used with it).
class DistanceField {
public:
  static const int kCell = 8, kSample = 4;
  void Start(const World& world);
  // Samples some rows of cells (work: ~cells sampled); true when complete.
  bool Step(const World& world, int rows, long* work);
  bool Ready() const { return ready; }
  float At(float x, float y) const;  // lower bound (px); 0 when unsure
private:
  int cw = 0, ch = 0, next_row = 0;
  bool ready = false;
  std::vector<unsigned short> d;      // in cells, chamfer
  void Transform();
};

struct World {
  int width = 0, height = 0;
  float water_y = 1e9f;    // water surface (y), or below the map
  float flood_y = 1e9f;    // as high as it gets this turn (a sudden-death rise sways up first)
  Blast death_blast;       // a fighter killed (not drowned) goes off where it is (Character::Die)
  float wave = 0;          // px its waves rise above water_y at most (Water::GetHeight)
  bool open_sky = true;    // airstrikes and anvils need an open map
  float gravity = 30;      // game mode's (m/s² equivalent)
  float wind = 0;          // engine's wind strength (force units)
  float safe_fall = 15, fall_damage = 2;
  Ballistics fighter_body; // how a character flies when blasted
  // The jumps (Character::Jump, HighJump, BackJump): strength (m/s) and angle (rad, facing right).
  // Time (GameMode, the turn's timer): a turn, the move after a shot
  // (duration_move_player), and what is left of this turn as it was read.
  float turn_ms = 60000, after_fire_ms = 3000, time_left_ms = 60000;
  float walk_speed = 66;   // px/s on foot (one pixel per walking_pause ms)
  // How far a walk gets in `ms`, most of the way (slopes, the odd stop).
  float WalkReach(float ms) const { return std::max(0.f, 0.8f * walk_speed * ms / 1000); }
  // Time to move before a shot: what is left less choosing, aiming and charging it.
  float MoveMs() const { return std::max(0.f, time_left_ms - 6000); }
  // Time to move when nothing follows (the turn ends there): what is left less a margin.
  float LastMoveMs() const { return std::max(0.f, time_left_ms - 2500); }
  struct JumpSpec { float strength, angle; } jumps[3] = { { 8, -1.0472f }, { 11, -1.3963f }, { 9, -1.7453f } };
  int turn = 0;
  int start_energy = 100, max_energy = 200;
  // The ground. Mutable so a what-if (a crater, a girder) can be laid over it
  // for the length of a simulation (see Dug).
  mutable const Terrain* terrain = nullptr;
  mutable const DistanceField* field = nullptr; // set once built (the planner's)
  std::vector<Fighter> fighters;
  std::vector<TeamInfo> teams;
  std::vector<Thing> things;
  ToolSpec tools[TOOL_COUNT];
  bool can_choose_character = false; // another of our fighters may be made the active one now
  bool switch_mid_turn = false;      // ... and still after acting (GameMode: always, within_team)
  std::vector<int> played;           // fighters that acted this turn before the active one (not switched to again)
  int owed = -1;                     // the fighter a walk out of the way was made for (switched to at no price)

  bool Solid(int x, int y) const;
  bool Outside(Vec p) const { return p.x < 0 || p.x >= width || p.y >= height; }
  bool InWater(Vec p) const { return p.y >= water_y; }
  // Perhaps in it, as the waves come and go: what a shot that must stay dry cannot count on.
  bool InWaves(Vec p) const { return p.y >= water_y - wave; }
  bool Free(Vec p) const { return !Outside(p) && !Solid(int(p.x), int(p.y)); }
  // A character's box fits at this centre.
  bool Fits(Vec center, float w, float h) const;
  // Nothing solid on the segment (every 2 px).
  bool ClearLine(Vec a, Vec b) const;
  // The ground under p: the first solid pixel below, or water / the map's bottom.
  float GroundBelow(Vec p) const;

  const Fighter* Find(Who w) const;
  bool Enemies(const Fighter& a, const Fighter& b) const { return Group(a) != Group(b); }
  int Group(const Fighter& f) const { return f.who.team >= 0 && f.who.team < (int)teams.size() ? teams[f.who.team].group : -1; }
  const Fighter* Active() const;
};

// For its lifetime, the world's ground has these holes (an explosion's crater
// before its blast is judged, as the engine digs first).
class Dug {
  const World& world;
  const Terrain* saved;
  Overlay overlay;
public:
  Dug(const World& w, Vec c, float r) : world(w), saved(w.terrain), overlay(w.terrain)
  {
    if (r > 0) overlay.holes.push_back({ c, r });
    world.terrain = &overlay;
  }
  ~Dug() { world.terrain = saved; }
  Dug(const Dug&) = delete;
  Dug& operator=(const Dug&) = delete;
};

} // namespace ai

#endif
