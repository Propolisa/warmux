/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Flights and explosions for the shot solver (see ai_ballistics.h).
 *****************************************************************************/

#include <algorithm>
#include "ai/ai_ballistics.h"

namespace ai {

static const float kAirResistance = 40.f; // AIR_RESISTANCE_FACTOR
static const float kStopRebound = 0.5f;   // STOP_REBOUND_LIMIT (m/s)

Vec LaunchSpeed(float angle, float strength)
{
  return Vec(std::cos(angle), std::sin(angle)) * strength;
}

static bool Inside(const Fighter& f, Vec p, float margin)
{
  return std::fabs(p.x - f.pos.x) <= f.w / 2 + margin && std::fabs(p.y - f.pos.y) <= f.h / 2 + margin;
}

// The way out of the ground at p: toward the free pixels around it.
static Vec Normal(const World& world, Vec p)
{
  Vec n;
  for (int dy = -3; dy <= 3; dy++)
    for (int dx = -3; dx <= 3; dx++)
      if (!world.Solid(int(p.x) + dx, int(p.y) + dy))
        n = n + Vec(float(dx), float(dy));
  float len = n.Norm();
  return len > 0 ? n * (1 / len) : Vec(0, -1);
}

// Whether an object of this radius at p touches the ground (centre and four sides).
static bool Touches(const World& world, Vec p, float r)
{
  int x = int(p.x), y = int(p.y), d = int(r);
  return world.Solid(x, y) ||
         (d > 0 && (world.Solid(x - d, y) || world.Solid(x + d, y) || world.Solid(x, y - d) || world.Solid(x, y + d)));
}

// Whether a box (from p, a little inside its edges) touches the ground: corners and mid-sides.
static bool TouchesBox(const World& world, Vec p, Vec lo, Vec hi)
{
  lo = lo + Vec(2, 2);
  hi = hi - Vec(2, 2);
  float xs[3] = { lo.x, (lo.x + hi.x) / 2, hi.x }, ys[3] = { lo.y, (lo.y + hi.y) / 2, hi.y };
  for (float dx : xs)
    for (float dy : ys)
      if ((dx != xs[1] || dy != ys[1]) && !world.Outside(Vec(p.x + dx, p.y + dy)) && world.Solid(int(p.x + dx), int(p.y + dy)))
        return true; // past the map's edge is the way out, not a wall
  return world.Solid(int(p.x), int(p.y));
}

// m/s: beyond, a flight is not worth predicting (bounce balls gain speed at each bounce).
static const float kMaxSpeed = 120.f;

Flight Fly(const World& world, const Launch& l, Work& work)
{
  Flight f;
  const Ballistics& b = l.body;
  float resist = kAirResistance * b.air_resist;
  float fx = world.wind * b.wind_factor;
  float fy = world.gravity * b.gravity_factor * b.mass;
  Vec pos = l.from * (1 / kPixelPerMeter); // meters, as the engine
  Vec v = l.speed;
  int steps = int(l.max_time / kStep);
  for (int s = 1; s <= steps; s++) {
    float t = s * kStep;
    // m·x'' + k·x' = F, one Euler step (EulerVector::ComputeOneEulerStep)
    v.x += (fx - resist * v.x) / b.mass * kStep;
    v.y += (fy - resist * v.y) / b.mass * kStep;
    if (v.Norm() > kMaxSpeed) { // a ball gaining speed bounce after bounce in a pit: who knows
      f.end = Flight::OUTSIDE;
      return f;
    }
    Vec next = pos + v * kStep;
    Vec a = pos * kPixelPerMeter, z = next * kPixelPerMeter;
    float len = a.Dist(z);
    int samples = std::max(1, int(len / 2));
    work.Spend(1 + samples / 4);
    bool shooter_clear = t > 0.1f; // the engine ignores the shooter for 100 ms
    for (int i = 1; i <= samples; i++) {
      Vec p = a + (z - a) * (float(i) / samples);
      f.pos = p;
      f.time = t;
      if (p.x < 0 || p.x >= world.width || p.y >= world.height) { f.end = Flight::OUTSIDE; return f; }
      if (world.InWater(p)) { f.end = Flight::WATER; return f; }
      // Contact weapons stop on people; fused ones are taken to roll past them.
      if (l.hits_fighters && l.timeout <= 0) {
        for (size_t k = 0; k < world.fighters.size(); k++) {
          const Fighter& c = world.fighters[k];
          if (c.alive && (int(k) != l.ignore || shooter_clear) && Inside(c, p, b.radius)) {
            f.end = Flight::FIGHTER;
            f.fighter = int(k);
            return f;
          }
        }
      }
      bool boxed = l.box_hi.x > l.box_lo.x;
      if (boxed ? TouchesBox(world, p, l.box_lo, l.box_hi) : Touches(world, p, b.radius)) {
        Vec n = Normal(world, p);
        f.impact_speed = std::max(f.impact_speed, std::fabs(v.x * n.x + v.y * n.y)); // the hardest landing
        if (l.timeout <= 0 || !b.rebounds) {
          f.end = Flight::GROUND;
          if (l.timeout <= 0)
            return f;
          f.end = Flight::RESTING; // waits for its fuse where it fell
          f.time = l.timeout;
          return f;
        }
        float vn = v.x * n.x + v.y * n.y;
        v = (v - n * (2 * vn)) * b.rebound_factor;
        next = (a + (z - a) * (float(i - 1) / samples)) * (1 / kPixelPerMeter);
        if (v.Norm() < kStopRebound) {
          f.end = Flight::RESTING;
          f.pos = next * kPixelPerMeter;
          f.time = l.timeout;
          return f;
        }
        break;
      }
    }
    f.end = Flight::OUTSIDE;
    pos = next;
    if (l.timeout > 0 && t >= l.timeout) {
      f.end = Flight::TIMEOUT;
      f.pos = pos * kPixelPerMeter;
      f.time = t;
      return f;
    }
  }
  f.end = Flight::TIMEOUT;
  f.pos = pos * kPixelPerMeter;
  return f;
}

Flight Knock(const World& world, int i, Vec speed, Work& work)
{
  const Fighter& c = world.fighters[i];
  Launch l;
  l.from = c.pos;
  l.speed = speed;
  l.body = world.fighter_body;
  l.max_time = 4;
  l.hits_fighters = false;
  l.box_lo = c.hit_lo; // the engine moves the body's test rectangle, not a point
  l.box_hi = c.hit_hi;
  // A body bounces and skids along the ground (Rebound) until it stops: where it rests counts.
  l.timeout = l.max_time;
  Flight f = Fly(world, l, work);
  if (f.end == Flight::RESTING || f.end == Flight::TIMEOUT)
    f.end = Flight::GROUND;
  return f;
}

int FallDamage(const World& world, const Flight& f)
{
  if (f.end != Flight::GROUND || f.impact_speed <= world.safe_fall)
    return 0;
  return int((f.impact_speed - world.safe_fall) * world.fall_damage);
}

void Outcome::Add(const World& world, int i, int damage, bool drowned)
{
  Harm& h = harm[i];
  int energy = world.fighters[i].energy;
  h.drowned |= drowned;
  h.damage = drowned ? energy : std::min(energy, h.damage + damage);
  h.killed = h.drowned || h.damage >= energy;
}

// The blast's push on fighter i, as ApplyExplosion: always upward, force / mass.
static void Blow(const World& world, Vec at, const Blast& blast, int i, Outcome& out, Work& work)
{
  const Fighter& c = world.fighters[i];
  float d = at.Dist(c.pos);
  float force = blast.ForceAt(d);
  if (force <= 0)
    return;
  float angle = d > 0.5f ? std::atan2(c.pos.y - at.y, c.pos.x - at.x) : -1.5707963f;
  if (angle > 0)
    angle = -angle;
  Flight f = Knock(world, i, LaunchSpeed(angle, force / world.fighter_body.mass), work);
  bool lost = f.end == Flight::WATER || f.end == Flight::OUTSIDE;
  // A long flight lands where small errors put it (slopes, ledges): trust it less.
  float sure = std::min(1.f, std::max(0.25f, 1.6f - f.time));
  if (lost && sure < 0.75f)
    out.Add(world, i, int(c.energy * sure), false);
  else
    out.Add(world, i, int(FallDamage(world, f) * sure), lost);
}

static void ExplodeOnce(const World& world, Vec at, const Blast& blast, Outcome& out, Work& work)
{
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& c = world.fighters[i];
    if (!c.alive)
      continue;
    out.Add(world, int(i), blast.DamageAt(at.Dist(c.pos)), false);
    Blow(world, at, blast, int(i), out, work);
  }
}

Outcome Explode(const World& world, Vec at, const Blast& blast, Work& work)
{
  Outcome out;
  out.Resize(world.fighters.size());
  ExplodeOnce(world, at, blast, out, work);
  // Chain reactions: mines and barrels in reach go off too.
  for (const Thing& t : world.things)
    if ((t.kind == Thing::MINE || t.kind == Thing::BARREL) && at.Dist(t.pos) < std::max(blast.range, blast.blast_range))
      ExplodeOnce(world, t.pos, t.blast, out, work);
  return out;
}

Outcome Push(const World& world, int i, float angle, float speed, int damage, Work& work)
{
  Outcome out;
  out.Resize(world.fighters.size());
  out.Add(world, i, damage, false);
  Flight f = Knock(world, i, LaunchSpeed(angle, speed), work);
  bool lost = f.end == Flight::WATER || f.end == Flight::OUTSIDE;
  int fall = FallDamage(world, f);
  // Landing on a mine sets it off.
  for (const Thing& t : world.things)
    if (t.kind == Thing::MINE && f.end == Flight::GROUND && f.pos.Dist(t.pos) < 30)
      fall += t.blast.DamageAt(f.pos.Dist(t.pos));
  out.Add(world, i, fall, lost);
  return out;
}

} // namespace ai
