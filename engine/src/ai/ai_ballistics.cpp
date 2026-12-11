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
  // Past the map's sides is the way out (the engine loses what leaves), not a wall.
  auto solid = [&](int sx, int sy) { return sx >= 0 && sx < world.width && world.Solid(sx, sy); };
  return solid(x, y) || (d > 0 && (solid(x - d, y) || solid(x + d, y) || solid(x, y - d) || solid(x, y + d)));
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

// Whether a step from a to z (px) meets nothing but air: no fighter or barrel
// on the way (for contact weapons), no water, inside the map.
static bool SweepClear(const World& world, const Launch& l, Vec a, Vec z, float r, bool shooter_clear)
{
  if (z.x < 0 || z.x >= world.width || z.y >= world.height || a.x < 0 || a.x >= world.width)
    return false;
  if (world.InWater(z) || world.InWater(a))
    return false;
  if (!l.hits_fighters || l.timeout > 0)
    return true;
  // The segment against a box (slab test), grown by the object's radius.
  auto meets = [&](Vec c, float hw, float hh) {
    float t0 = 0, t1 = 1;
    float lo[2] = { c.x - hw - r, c.y - hh - r }, hi[2] = { c.x + hw + r, c.y + hh + r };
    float o[2] = { a.x, a.y }, d[2] = { z.x - a.x, z.y - a.y };
    for (int k = 0; k < 2; k++) {
      if (std::fabs(d[k]) < 1e-6f) {
        if (o[k] < lo[k] || o[k] > hi[k]) return false;
        continue;
      }
      float u = (lo[k] - o[k]) / d[k], w = (hi[k] - o[k]) / d[k];
      if (u > w) std::swap(u, w);
      t0 = std::max(t0, u);
      t1 = std::min(t1, w);
      if (t0 > t1) return false;
    }
    return true;
  };
  for (size_t k = 0; k < world.fighters.size(); k++) {
    const Fighter& c = world.fighters[k];
    if (c.alive && (int(k) != l.ignore || shooter_clear) && meets(c.pos, c.w / 2, c.h / 2))
      return false;
  }
  for (const Thing& th : world.things)
    if (th.kind == Thing::BARREL && meets(th.pos, kBarrelHalfW, kBarrelHalfH))
      return false;
  return true;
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
    // Far from any ground (the distance field says so in one lookup), only
    // the ends of the step matter to the ground: test people, barrels, water
    // and the map's edges by box, and move on.
    float reach = std::max(b.radius, std::max(std::fabs(l.box_lo.x), std::max(l.box_hi.x, std::max(std::fabs(l.box_lo.y), l.box_hi.y))));
    if (world.field && world.field->At(a.x, a.y) > len + reach + 3 && SweepClear(world, l, a, z, b.radius, t > 0.1f)) {
      work.Spend(1);
      pos = next;
      if (l.timeout > 0 && t >= l.timeout) {
        f.end = Flight::TIMEOUT;
        f.pos = pos * kPixelPerMeter;
        f.time = t;
        return f;
      }
      continue;
    }
    int samples = std::max(1, int(len / 2));
    work.Spend(1 + samples / 4);
    bool shooter_clear = t > 0.1f; // the engine ignores the shooter for 100 ms
    for (int i = 1; i <= samples; i++) {
      Vec p = a + (z - a) * (float(i) / samples);
      f.pos = p;
      f.time = t;
      if (p.x < 0 || p.x >= world.width || p.y >= world.height) { f.end = Flight::OUTSIDE; return f; }
      if (world.InWater(p)) { f.end = Flight::WATER; return f; }
      // Contact weapons stop on people and barrels; fused ones are taken to roll past them.
      if (l.hits_fighters && l.timeout <= 0) {
        for (size_t k = 0; k < world.things.size(); k++) {
          const Thing& th = world.things[k];
          if (th.kind == Thing::BARREL && std::fabs(p.x - th.pos.x) <= kBarrelHalfW + b.radius &&
              std::fabs(p.y - th.pos.y) <= kBarrelHalfH + b.radius) {
            f.end = Flight::GROUND;
            f.thing = int(k);
            return f;
          }
        }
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

void Outcome::Rest(const World& world, int i, Vec at)
{
  if (rest.size() != world.fighters.size()) {
    rest.resize(world.fighters.size());
    for (size_t k = 0; k < rest.size(); k++)
      rest[k] = world.fighters[k].pos;
  }
  rest[i] = at;
}

// Where fighter i goes at `speed` (its fall when its ground is gone, at zero), and what it costs.
static void Fling(const World& world, int i, Vec speed, Outcome& out, Work& work)
{
  const Fighter& c = world.fighters[i];
  Flight f = Knock(world, i, speed, work);
  bool lost = f.end == Flight::WATER || f.end == Flight::OUTSIDE;
  // A long flight lands where small errors put it (slopes, ledges): trust it less.
  float sure = std::min(1.f, std::max(0.25f, 1.6f - f.time));
  if (lost && sure < 0.75f)
    out.Add(world, i, int(c.energy * sure), false);
  else
    out.Add(world, i, int(FallDamage(world, f) * sure), lost);
  out.Rest(world, i, f.pos);
}

// The blast's push on fighter i, as ApplyExplosion: always upward, force / mass.
// Out of its reach but standing on the crater's rim: it falls in.
static void Blow(const World& world, Vec at, const Blast& blast, int i, Outcome& out, Work& work)
{
  const Fighter& c = world.fighters[i];
  float d = at.Dist(c.pos);
  float force = blast.ForceAt(d);
  if (force <= 0) {
    if (d < blast.range + c.h / 2 + 4 && !world.Solid(int(c.pos.x), int(c.pos.y + c.h / 2 + 2)))
      Fling(world, i, Vec(), out, work);
    return;
  }
  float angle = d > 0.5f ? std::atan2(c.pos.y - at.y, c.pos.x - at.x) : -1.5707963f;
  if (angle > 0)
    angle = -angle;
  Fling(world, i, LaunchSpeed(angle, force / world.fighter_body.mass), out, work);
}

static void ExplodeOnce(const World& world, Vec at, const Blast& blast, Outcome& out, Work& work, bool dig = true)
{
  Dug crater(world, at, dig ? blast.range : 0);
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& c = world.fighters[i];
    if (!c.alive)
      continue;
    out.Add(world, int(i), blast.DamageAt(at.Dist(c.pos)), false);
    Blow(world, at, blast, int(i), out, work);
  }
}

// What a blast sets off: a barrel that takes its energy in damage, a mine in its reach.
static bool SetsOff(const Blast& blast, Vec at, const Thing& t)
{
  float d = at.Dist(t.pos);
  if (t.kind == Thing::BARREL)
    return blast.DamageAt(d) >= kBarrelEnergy || d < 8;
  return t.kind == Thing::MINE && d < std::max(blast.range, blast.blast_range);
}

Outcome Explode(const World& world, Vec at, const Blast& blast, Work& work, bool dig)
{
  Outcome out;
  out.Resize(world.fighters.size());
  ExplodeOnce(world, at, blast, out, work, dig);
  // Chain reactions: what goes off sets off what is near it, each thing once.
  std::vector<char> gone(world.things.size(), 0);
  std::vector<std::pair<Vec, const Blast*>> queue(1, std::make_pair(at, &blast));
  for (size_t q = 0; q < queue.size(); q++)
    for (size_t k = 0; k < world.things.size(); k++) {
      const Thing& t = world.things[k];
      if (!gone[k] && SetsOff(*queue[q].second, queue[q].first, t)) {
        gone[k] = 1;
        ExplodeOnce(world, t.pos, t.blast, out, work, dig);
        queue.push_back(std::make_pair(t.pos, &t.blast));
      }
    }
  return out;
}

Outcome Push(const World& world, int i, float angle, float speed, int damage, Work& work)
{
  Outcome out;
  out.Resize(world.fighters.size());
  out.Add(world, i, damage, false);
  Flight f = Knock(world, i, LaunchSpeed(angle, speed), work);
  out.Rest(world, i, f.pos);
  bool lost = f.end == Flight::WATER || f.end == Flight::OUTSIDE;
  int fall = FallDamage(world, f);
  out.Add(world, i, fall, lost);
  // Landing on a mine sets it off (and what it sets off).
  for (const Thing& t : world.things)
    if (t.kind == Thing::MINE && f.end == Flight::GROUND && f.pos.Dist(t.pos) < 30) {
      Outcome boom = Explode(world, t.pos, t.blast, work);
      for (size_t k = 0; k < boom.harm.size(); k++)
        if (boom.harm[k].damage || boom.harm[k].killed)
          out.Add(world, int(k), boom.harm[k].damage, boom.harm[k].drowned);
      break;
    }
  return out;
}

} // namespace ai
