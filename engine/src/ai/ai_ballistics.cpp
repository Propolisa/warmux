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
#include <cmath>
#include <WARMUX_point.h>
#include "ai/ai_ballistics.h"

namespace ai {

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

// ---------------------------------------------------------------------------
// The engine's projectile, mirrored: its own fixed point numbers (Double), in
// its own order of operations, so a flight bounces where the engine's does.


static const int kPPM = 40;                      // kPPM
static const int PHYS_DELTA_MS = 20;             // PHYS_DELTA_T_MS
static const Double AIR_RESISTANCE = 40.0;       // AIR_RESISTANCE_FACTOR
static const Double STOP_REBOUND = 0.5;          // STOP_REBOUND_LIMIT

// Ground::IsEmpty as the engine reads it (outside the map: empty).
static bool Empty(const World& w, int x, int y)
{
  if (x < 0 || x >= w.width || y < 0 || y >= w.height)
    return true;
  return !w.Solid(x, y);
}

static bool OutsideMap(const World& w, int x, int y) { return x < 0 || x >= w.width || y < 0 || y >= w.height; }

// Ground::AdjacentPoint: a ground pixel next to (x,y) on the edge with the air, not (bx,by).
static bool Adjacent(const World& w, int x, int y, int* px, int* py, int bx, int by)
{
  if (OutsideMap(w, x - 1, y) || OutsideMap(w, x + 1, y) || OutsideMap(w, x, y - 1) || OutsideMap(w, x, y + 1))
    return false;
  auto E = [&](int a, int b) { return Empty(w, a, b); };
  struct C { int dx, dy, ax, ay, bx2, by2; };
  // (candidate) and the two pixels one of which must be empty, in the engine's order.
  static const C order[] = {
    { -1, -1, -1, 0, 0, -1 }, { 0, -1, -1, -1, 1, -1 }, { 1, -1, 0, -1, 1, 0 }, { 1, 0, 1, -1, 0, 1 },
    { 1, 1, 1, 0, 0, 1 }, { 0, 1, -1, 1, 1, 1 }, { -1, 1, -1, 0, 0, 1 },
  };
  for (const C& c : order)
    if ((x + c.dx != bx || y + c.dy != by) && !E(x + c.dx, y + c.dy) &&
        (E(x + c.ax, y + c.ay) || E(x + c.bx2, y + c.by2))) {
      *px = x + c.dx; *py = y + c.dy;
      return true;
    }
  if (x - 1 == bx && y == by && !E(x - 1, y) && (E(x - 1, y - 1) || E(x - 1, y + 1))) {
    *px = x - 1; *py = y;
    return true;
  }
  return false;
}

// Ground::Tangent: the chord through two edge pixels about (x,y). With none the
// engine's NaN is a fixed point zero.
static Double Tangent(const World& w, int x, int y)
{
  int p1x, p1y, p2x, p2y;
  if (!Adjacent(w, x, y, &p1x, &p1y, -1, -1))
    return ZERO;
  if (!Adjacent(w, x, y, &p2x, &p2y, p1x, p1y)) { p2x = x; p2y = y; }
  static const Double table[5][5] = {
    { QUARTER_PI, .46364, PI, -.46364 + M_PI, PI - QUARTER_PI },
    { 1.1071, QUARTER_PI, PI, PI - QUARTER_PI, 1.1071 + M_PI },
    { HALF_PI, HALF_PI, HALF_PI, HALF_PI, HALF_PI },
    { -1.1071 + M_PI, PI - QUARTER_PI, PI, QUARTER_PI, 1.1071 },
    { PI - QUARTER_PI, -.46364 + M_PI, PI, .46364, QUARTER_PI } };
  int a = p2y - p1y + 2, b = p2x - p1x + 2;
  if (a < 0 || a > 4 || b < 0 || b > 4)
    return ZERO;
  return table[a][b];
}

// The object: its size and its test rectangle's margins (GetTestRect). A
// projectile keeps those of its unturned image (SetTestRect(w/2-1, w/2-1, h/2-1, h/2-1)).
struct Body2 {
  int w, h, l, r, t, b;   // size; left, right, top, bottom margins
  int TW() const { return std::max(1, w - l - r); }
  int TH() const { return std::max(1, h - t - b); }
};

// Map::RectIsInVacuum on the test rectangle at corner (x,y): its border, clipped to the map.
static bool RectFree(const World& w, int x, int y, int tw, int th)
{
  int x0 = std::max(0, x), y0 = std::max(0, y), x1 = std::min(w.width, x + tw), y1 = std::min(w.height, y + th);
  if (x1 <= x0 || y1 <= y0)
    return true;
  for (int i = x0; i < x1; i++)
    if (w.Solid(i, y0) || w.Solid(i, y1 - 1)) return false;
  for (int j = y0; j < y1; j++)
    if (w.Solid(x0, j) || w.Solid(x1 - 1, j)) return false;
  return true;
}

// PhysicalObj::ContactPoint at corner (x,y): a ground pixel touching the rectangle.
static bool Contact(const World& w, int x, int y, const Body2& b, int* cx, int* cy)
{
  int left = x + b.l, right = x + b.w - b.r, top = y + b.t, bottom = y + b.h - b.b;
  auto in = [&](int a, int c) { return !OutsideMap(w, a, c); };
  for (int i = left; i <= right; i++)
    if (in(i, bottom) && in(i, bottom - 1) && Empty(w, i, bottom - 1) && !Empty(w, i, bottom)) { *cx = i; *cy = bottom; return true; }
  for (int j = top; j <= bottom; j++)
    if (in(left, j) && in(left - 1, j) && Empty(w, left, j) && !Empty(w, left - 1, j)) { *cx = left; *cy = j; return true; }
  for (int j = top; j <= bottom; j++)
    if (in(right, j) && in(right - 1, j) && !Empty(w, right, j) && Empty(w, right - 1, j)) { *cx = right; *cy = j; return true; }
  for (int i = left; i <= right; i++)
    if (in(i, top) && in(i, top - 1) && Empty(w, i, top) && !Empty(w, i, top - 1)) { *cx = i; *cy = top; return true; }
  return false;
}

// The size of an image of w x h turned by `a` (Sprite::RefreshSurface: SDL_gfx's
// rotozoom of -a, whole half sizes, an even box; not turned, as it is).
static void Turned(int w, int h, Double a, int* tw, int* th)
{
  if (a <= EPSILON && -a <= EPSILON) { *tw = w; *th = h; return; } // RotoZoom: EqualsZero, as it is
  static const Double kDegrees = 180 / PI;
  double r = (-a * kDegrees).toDouble() * (M_PI / 180.0);
  double c = std::fabs(std::cos(r)), s = std::fabs(std::sin(r));
  double hx = double(w / 2), hy = double(h / 2);
  *tw = 2 * std::max(1, int(std::ceil(c * hx + s * hy)));
  *th = 2 * std::max(1, int(std::ceil(s * hx + c * hy)));
}

static int Round(float v) { return int(std::floor(v + 0.5f)); }

static const Double kDelta = PHYS_DELTA_MS / 1000.0; // PHYS_DELTA_T
static const Double kMaxLoading = 3500;              // MAX_TIME_LOADING (ms)

// Weapon::UpdateStrength: the charge grows as the square of the time held, read
// each 20 ms step; the shot leaves at the first step that reaches the aim.
static Double ChargedD(float max_strength, float strength)
{
  if (max_strength <= 0)
    return Double(strength);
  Double max = max_strength;
  for (uint time = 0;; time += PHYS_DELTA_MS) {
    Double val = (max * time * time) / (kMaxLoading * kMaxLoading);
    if (val >= max)
      return max;
    if (val >= Double(strength))
      return val;
  }
}

float Charged(float max_strength, float strength) { return ChargedD(max_strength, strength).tofloat(); }

// Character::GetFiringAngle: facing left, the aim is mirrored.
static Double WorldAngle(bool right, Double a)
{
  if (right) return a;
  return a < 0 ? -PI - a : PI - a;
}

static Double SpeedAngle(Double x, Double y) { return Point2d(x, y).ComputeAngle(); }
static bool NearZero(Double x) { return x <= EPSILON && -x <= EPSILON; } // EqualsZero

// What moves, from where, and what ends it: a projectile (Shot) or a blown fighter (Knock).
struct Motion {
  Body2 body;
  Double x0, y0, vx, vy;            // corner (m) and speed (m/s)
  const Ballistics* b = nullptr;
  const Shape* shape = nullptr;     // turns as it flies (sized from the image); none: still
  int self = -1;                    // a fighter it never meets (the one blown)
  int shooter = -1;                 // a fighter it meets only after 100 ms
  bool objects = true;              // meets barrels and boxes
  bool on_ground = false, on_object = false; // goes off when it meets them
  float fuse = 0;                   // s; 0: none
  float max_time = 8;               // s
  bool fighter = false;             // hurt by each hard landing (Character::Collision); ends at rest
  struct Rocket {                   // RPG: homes on `target` after `lock` ms
    Point2i target;
    Double lock, timeout;           // ms; s (GetTotalTimeout)
    Double fuel = 10, force = 2500, turn = 4 * PI; // AutomaticBazookaConfig
  };
  const Rocket* rocket = nullptr;
  struct Pilot {                    // SuperTux: pushed along its heading, steered by a route
    const TuxRoute* route;
    Double force, water_resist;
    Double heading;                 // at the shot: the firing angle
  };
  const Pilot* pilot = nullptr;
  struct Hopper {                   // gnu, polecat: hops on along the ground, set off near `target`
    Double hop, pause;              // m/s across (3 times that up); s between jumps at most
    Vec target;
    float near;                     // px
  };
  const Hopper* hopper = nullptr;
};

// PhysicalObj's motion, step by step (Physics, NotifyMove, Collide, Rebound,
// CheckRebound, FootsInVacuum), in the engine's numbers and order.
static Flight Run(const World& world, Motion& m, Work& work)
{
  Flight f;
  if (m.fighter) f.fall = 0;
  Body2& body = m.body;
  Double& x0 = m.x0; Double& y0 = m.y0; Double& vx = m.vx; Double& vy = m.vy;
  const Ballistics& b = *m.b;
  const Double mass = b.mass;
  Double resist = AIR_RESISTANCE * Double(b.air_resist);
  Double wind = Double(world.wind) * Double(b.wind_factor);
  Double weight = Double(world.gravity) * Double(b.gravity_factor) * mass;
  Point2d push;                     // the rocket's own force (SetExternForce)
  bool locked = false;
  Double heading = m.pilot ? m.pilot->heading : Double(0);
  // SuperTux: in the water, when its push was last set (ms), the earliest next turn, the key held.
  bool swimming = false;
  int pushed = 0, next_turn = 0, key = 0;
  TuxPilot pilot;
  bool shooter_clear = false;
  // Gnu, polecat: the way it hops (Shoot: the way it was thrown), when it last jumped and from where.
  int sens = m.hopper && m.vx < ZERO ? -1 : 1, jumped = -1000000;
  Point2i jumped_from(-1, -1);
  const Double rebound = b.rebound_factor;
  if (!mass.IsNotZero())
    return f; // no such body
  const Double safe_fall = world.safe_fall, per_fall = world.fall_damage;
  // Character::Collision: the speed across the ground beyond the safe fall hurts.
  auto landing = [&](Double norm, Double across) {
    Double n = norm * abs(sin(across));
    f.impact_speed = std::max(f.impact_speed, n.tofloat());
    if (m.fighter && n > safe_fall)
      f.fall += int((n - safe_fall) * per_fall);
  };
  bool moving = true;
  Point2i last_rebound(-1, -1);
  // Each Refresh sizes the object from the image as turned at the Refresh
  // before, then turns it again: a step's size follows the motion two steps late.
  const Shape::Turn turn = m.shape ? m.shape->turn : Shape::STILL;
  auto rotation = [&](int ms, Double last) {
    if (m.pilot) return heading + HALF_PI; // SuperTux::Refresh
    switch (turn) {
    case Shape::ALONG: return SpeedAngle(vx, vy);
    case Shape::SPIN: return moving ? Double(m.shape->spin) * 2 * Double(ms) * PI / 1000 : last;
    case Shape::WHIRL: {
      Double sa = SpeedAngle(vx, vy);
      if (ms >= 500) return sa;
      Double u = ONE - Double(ms) / 500;
      u *= u;
      return sa + TWO_PI * Double(m.shape->spin) * u * u;
    }
    default: return ZERO;
    }
  };
  Double sized = 0, turned = rotation(0, 0);
  auto px = [&](Double v) { return uround(v * kPPM); };
  auto center = [&]() {
    return Vec(float(px(x0) + body.l + body.TW() / 2), float(px(y0) + body.t + body.TH() / 2));
  };
  // A fighter's rectangle is big: its pixel steps near the ground count too.
  const int rect_cost = m.fighter ? 1 + (body.TW() + body.TH()) / 16 : 0;
  const int steps = int((m.fuse > 0 ? m.fuse + 0.1f : m.max_time) / kStep);
  for (int s = 1; s <= steps; s++) {
    const int ms = s * PHYS_DELTA_MS;
    const float t = ms / 1000.f;
    // (The supertux turns its image as it is steered, sizing the next step.)
    if (turn != Shape::STILL)
      Turned(m.shape->w, m.shape->h, m.pilot && s > 1 ? turned : sized, &body.w, &body.h);
    bool skip = false;
    if (!moving) {
      // A stopped object falls again if nothing is under its test rectangle
      // (FootsInVacuum), from the next step (StartMoving resets the clock).
      if (RectFree(world, px(x0) + body.l, px(y0) + body.h - body.b, body.TW(), 1))
        moving = true, skip = true;
      else if (m.fighter) {
        f.end = Flight::GROUND; f.pos = center(); f.corner = Vec(float(px(x0)), float(px(y0))); f.time = t;
        return f;
      } else if (m.hopper && ms >= jumped + int(m.hopper->pause * 1000)) {
        // Refresh: at rest on the ground it jumps on, back the other way where stuck.
        Point2i at(px(x0), px(y0));
        if (at == jumped_from) sens = -sens;
        jumped_from = at;
        jumped = ms;
        vx = m.hopper->hop * sens, vy = -3 * m.hopper->hop;
        moving = true, skip = true;
      }
    }
    if (m.hopper && center().Dist(m.hopper->target) < m.hopper->near) {
      f.end = Flight::TIMEOUT; f.pos = center(); f.corner = Vec(float(px(x0)), float(px(y0))); f.time = t; // set off there
      return f;
    }
    work.Spend(1);
    if (moving && !skip) {
      Point2d old(x0, y0);
      Double ax = (wind + push.x - resist * vx) / mass;
      vx = vx + ax * kDelta;
      x0 = x0 + vx * kDelta;
      Double ay = (weight + push.y - resist * vy) / mass;
      vy = vy + ay * kDelta;
      y0 = y0 + vy * kDelta;
      // PhysicalObj::NotifyMove: pixel by pixel from the old place to the new.
      Point2d from = old * kPPM, to = Point2d(x0, y0) * kPPM;
      Double lg = from.SquareDistance(to);
      // RunPhysicalEngine moves it only if it moved (Vector2's !=, with its
      // tolerance), and NotifyMove only a non-zero distance.
      if (Point2d(x0, y0) != old && lg.IsNotZero() && !swimming) {
        lg = sqrt(lg);
        Point2d off = (to - from) / lg;
        Point2d p = from + off;
        int hit = 0; // 1 ground, 2 fighter, 3 barrel or box
        int who = -1, thing = -1;
        // Far from any ground: only people and things to test (the distance field says so).
        float reach = lg.tofloat() + std::max(body.w, body.h) + 3;
        bool far = world.field && world.field->At(from.x.tofloat() + body.w / 2.f, from.y.tofloat() + body.h / 2.f) > reach;
        if (!far && rect_cost)
          work.Spend(rect_cost * (1 + lg.tofloat()) / 4);
        do {
          int x = uround(p.x), y = uround(p.y);
          int tx = x + body.l, ty = y + body.t, tw = body.TW(), th = body.TH();
          if (tx + tw <= 0 || tx >= world.width || ty >= world.height) { // left the map (open): gone
            f.end = Flight::OUTSIDE; f.pos = Vec(float(x), float(y)); f.time = t;
            return f;
          }
          for (size_t k = 0; k < world.fighters.size() && !hit; k++) {
            const Fighter& c = world.fighters[k];
            if (!c.alive || int(k) == m.self || (int(k) == m.shooter && !shooter_clear)) continue;
            Vec lo = c.pos + c.hit_lo, hi = c.pos + c.hit_hi;
            if (tx < hi.x && tx + tw > lo.x && ty < hi.y && ty + th > lo.y) { hit = 2; who = int(k); }
          }
          for (size_t k = 0; k < world.things.size() && !hit && m.objects; k++) {
            const Thing& c = world.things[k];
            if (!c.Blocks()) continue;
            Vec lo = c.pos + c.lo, hi = c.pos + c.hi;
            if (tx < hi.x && tx + tw > lo.x && ty < hi.y && ty + th > lo.y) { hit = 3; thing = int(k); }
          }
          if (!hit && !far && !RectFree(world, tx, ty, tw, th))
            hit = 1;
          if (hit) {
            p = p - off;
            break;
          }
          p = p + off;
          lg -= ONE;
        } while (ZERO < lg);
        // SetXY's CheckOverlapping, once moved: the shooter is ignored for 100 ms, then until left behind.
        if (!shooter_clear && t > 0.1f && m.shooter >= 0) {
          const Fighter& c = world.fighters[m.shooter];
          Vec lo = c.pos + c.hit_lo, hi = c.pos + c.hit_hi;
          int tx = uround(p.x) + body.l, ty = uround(p.y) + body.t;
          shooter_clear = !(tx < hi.x && tx + body.TW() > lo.x && ty < hi.y && ty + body.TH() > lo.y);
        }
        if (hit) {
          // SetXY(pos - offset).
          x0 = p.x / kPPM;
          y0 = p.y / kPPM;
          if ((hit == 1 && m.on_ground) || (hit >= 2 && m.on_object)) {
            f.end = hit == 2 ? Flight::FIGHTER : Flight::GROUND;
            f.fighter = who;
            f.thing = thing;
            f.pos = center(); f.corner = Vec(float(px(x0)), float(px(y0)));
            f.time = t;
            return f;
          }
          int x = px(x0), y = px(y0);
          Double norm = Point2d(vx, vy).Norm(), sa = SpeedAngle(vx, vy);
          if (hit == 1) {
            if (f.first_bounce < 0) f.first_bounce = t, f.bounced = center();
            // Rebound on the chord at the contact point (or straight back without one).
            int cx, cy;
            Double ca = Contact(world, x, y, body, &cx, &cy) ? Tangent(world, cx, cy) : -sa;
            landing(norm, sa + HALF_PI - ca);
            if (b.rebounds) {
              Double na = PI - sa - 2 * ca;
              norm = norm * rebound;
              vx = norm * cos(na), vy = norm * sin(na);
              if (NearZero(vx)) vx = 0;
              if (NearZero(vy)) vy = 0;
              if (norm < STOP_REBOUND) moving = false, vx = vy = 0;
            } else {
              moving = false, vx = vy = 0;
            }
          } else {
            // An elastic collision with a body at rest (Collide), scaled twice by the rebound factor.
            landing(norm, HALF_PI); // a fighter takes it in full (SignalObjectCollision)
            Double m2 = hit == 2 ? Double(world.fighter_body.mass) : Double(world.things[thing].mass);
            if (b.rebounds) {
              vx = ((mass - m2) * vx) / (mass + m2);
              vy = ((mass - m2) * vy) / (mass + m2);
            }
            vx = vx * rebound * rebound;
            vy = vy * rebound * rebound;
            if (NearZero(vx)) vx = 0;
            if (NearZero(vy)) vy = 0;
          }
          // CheckRebound: twice at the same place, it is stuck.
          if (x == last_rebound.x && y == last_rebound.y) moving = false, vx = vy = 0, last_rebound = Point2i(-1, -1);
          else last_rebound = Point2i(x, y);
        }
      }
    }
    // Refresh: the image as turned at the last Refresh sizes the object; it turns again.
    if (m.pilot) {
      // UpdatePosition: into the water (Drown: stopped, slowed, a little gravity) or out of it.
      if (world.InWater(center()) != swimming) {
        swimming = !swimming;
        Double g = b.gravity_factor;
        if (swimming && NearZero(g)) g = 0.1;
        resist = AIR_RESISTANCE * (swimming ? m.pilot->water_resist : Double(b.air_resist));
        weight = Double(world.gravity) * g * mass;
        if (swimming) vx = vy = 0;
      }
      // Refresh: pushed along its heading every 50 ms or so; the key held turns it.
      if (pushed + 50 < ms) {
        push = Point2d(m.pilot->force * cos(heading), m.pilot->force * sin(heading));
        pushed = ms;
      }
      if (key && next_turn < ms) {
        next_turn = ms + 40;
        heading += key * PI / 12;
      }
      // Just launched, its image turning, its box grows in the engine a pixel or two
      // otherwise than here: one that grazes the ground then is taken to go off there.
      if (ms <= 120 && !swimming && !RectFree(world, px(x0) + body.l - 2, px(y0) + body.t - 2, body.TW() + 4, body.TH() + 4)) {
        f.end = Flight::GROUND; f.pos = center(); f.corner = Vec(float(px(x0)), float(px(y0))); f.time = t;
        return f;
      }
      // The pilot sees where it is and where it is pushed, and acts on the next step.
      Vec at = center();
      if (TuxDetonate(*m.pilot->route, at, &pilot)) {
        f.end = Flight::TIMEOUT; f.pos = at; f.time = t;
        return f;
      }
      Double seen = pushed ? SpeedAngle(push.x, push.y) : SpeedAngle(vx, vy);
      key = TuxSteer(*m.pilot->route, at, seen.tofloat(), &pilot);
    }
    sized = turned;
    turned = rotation(ms, turned);
    if (m.rocket) { // RPG::Refresh, its sums as they are (milliseconds less seconds)
      const Motion::Rocket& r = *m.rocket;
      const Double ft = ms;
      Point2i at(px(x0), px(y0));
      Double force = 0, factor = 0;
      if (!locked && ft > r.lock) {
        locked = true;
        vx = vy = 0;
        heading = at.ComputeAngle(r.target);
        force = r.force;
      } else if (locked && ft - r.timeout < r.fuel * 1000) {
        Double wish = at.ComputeAngle(r.target), most = r.turn * PHYS_DELTA_MS / 1000;
        Double diff = fmod(wish - heading, TWO_PI);
        if (diff < -PI) diff += TWO_PI;
        if (diff > PI) diff -= TWO_PI;
        heading = diff > most ? heading + most : diff < -most ? heading - most : wish;
        force = r.force * ((r.fuel * 1300 - ft + r.timeout) / r.fuel / 1300);
        factor = (ft - r.timeout) / r.fuel / 1000;
      } else if (locked) {
        factor = 1; // out of fuel: it falls (the wind as when it ran out)
      }
      if (locked) {
        push = Point2d(force * cos(heading), force * sin(heading));
        weight = Double(world.gravity) * factor * mass;
        if (force.IsNotZero() || factor < ONE) wind = Double(world.wind) * factor;
      }
    }
    // A projectile in the water (IsInWater: under the wave there) sinks; it no longer meets the ground.
    if (!m.pilot && (m.fighter ? world.InWater(center()) : world.InWaves(center()))) {
      f.end = Flight::WATER; f.pos = center(); f.corner = Vec(float(px(x0)), float(px(y0))); f.time = t;
      return f;
    }
    // The fuse (Refresh: more than the timeout's milliseconds since the shot).
    if (m.fuse > 0 && ms > int(m.fuse * 1000)) {
      f.end = moving ? Flight::TIMEOUT : Flight::RESTING;
      f.pos = center(); f.corner = Vec(float(px(x0)), float(px(y0)));
      f.time = t;
      return f;
    }
  }
  f.end = Flight::TIMEOUT;
  f.pos = center(); f.corner = Vec(float(px(x0)), float(px(y0)));
  f.time = m.max_time;
  return f;
}

// A weapon's projectile body and what sets it off, before it starts.
static Motion Thrown(const ToolSpec& spec)
{
  const Shape& sh = spec.shape;
  Motion m;
  m.body = sh.whole ? Body2{ sh.w, sh.h, 1, 1, 2, 2 } : Body2{ sh.w, sh.h, sh.w / 2 - 1, sh.w / 2 - 1, sh.h / 2 - 1, sh.h / 2 - 1 };
  m.b = &spec.body;
  m.shape = &sh;
  m.objects = sh.hits_objects;
  m.on_ground = sh.on_ground;
  m.on_object = sh.on_object;
  return m;
}

// WeaponProjectile::Shoot: where and how fast a weapon's projectile starts.
static Motion Launched(const World& world, const ToolSpec& spec, int shooter, bool right, float angle,
                       float strength)
{
  const Shape& sh = spec.shape;
  const Fighter& me = world.fighters[shooter];
  Double aim = angle, wa = WorldAngle(right, aim);
  // Weapon::GetGunHolePosition: the hole's offset from the hand, turned by the aim.
  Vec hf = me.Hand(me.pos, right, sh, angle);
  Point2i hand(Round(hf.x), Round(hf.y));
  Point2i hole = hand + Point2i(int(sh.hole.x), int(sh.hole.y)) * Point2i(right ? 1 : -1, 1);
  Double dst = hand.Distance(hole);
  Double ha = hand.ComputeAngle(hole) + (right ? wa : wa - PI);
  hole = hand + Point2i(dst * cos(ha), dst * sin(ha));
  Motion m = Thrown(spec);
  const Body2& body = m.body;
  // Shoot: the corner at hole - size / 2, out of the ground along the aim (PutOutOfGround).
  Point2i corner = hole - Point2i(sh.w, sh.h) / 2;
  if (!RectFree(world, corner.x + body.l, corner.y + body.t, body.TW(), body.TH())) {
    Double dx = cos(wa), dy = sin(wa), step = 1;
    while (step < 30 && !RectFree(world, int(dx * step) + corner.x + body.l, int(dy * step) + corner.y + body.t,
                                  body.TW(), body.TH()))
      step += ONE;
    if (step < 30)
      corner = Point2i(dx * step + corner.x, dy * step + corner.y);
  }
  // Physics: the corner in meters, Euler steps of 20 ms (Physics::ComputeFallNextXY).
  m.x0 = Double(corner.x) / kPPM, m.y0 = Double(corner.y) / kPPM;
  Double charge = ChargedD(spec.max_strength, strength);
  m.vx = charge * cos(wa), m.vy = charge * sin(wa);
  if (NearZero(m.vx)) m.vx = 0;
  if (NearZero(m.vy)) m.vy = 0;
  m.shooter = shooter;
  return m;
}

Flight Shot(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, float strength,
            float fuse, Work& work)
{
  Motion m = Launched(world, spec, shooter, right, angle, strength);
  m.fuse = fuse;
  return Run(world, m, work);
}

Flight Fragment(const World& world, const ToolSpec& spec, Vec corner, float speed, float world_angle, float fuse,
                bool on_contact, Work& work)
{
  Motion m = Thrown(spec);
  m.objects = false; // SetCollisionModel(true, true, false): spawned together, they would meet each other
  if (on_contact) { // a cluster: off on what it touches, never on a fuse (Cluster::SignalTimeout)
    m.on_ground = m.on_object = true;
    fuse = 0;
  }
  m.x0 = Double(Round(corner.x)) / kPPM; // SetXY(the parent's GetPosition())
  m.y0 = Double(Round(corner.y)) / kPPM;
  Double a = world_angle, v = speed;
  m.vx = v * cos(a), m.vy = v * sin(a);
  if (NearZero(m.vx)) m.vx = 0;
  if (NearZero(m.vy)) m.vy = 0;
  m.fuse = fuse;
  return Run(world, m, work);
}

Flight Hopping(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, float strength,
               float hop, float pause, Vec target, float near, Work& work)
{
  Motion m = Launched(world, spec, shooter, right, angle, strength);
  m.fuse = spec.timeout;
  Motion::Hopper h{ hop, pause, target, near };
  m.hopper = &h;
  return Run(world, m, work);
}

Flight Homing(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, float strength,
              Vec target, Work& work)
{
  Motion m = Launched(world, spec, shooter, right, angle, strength);
  Motion::Rocket r;
  r.target = Point2i(Round(target.x), Round(target.y));
  r.timeout = int(spec.timeout);
  r.lock = 1000 * r.timeout * (Double(strength) / Double(spec.max_strength));
  m.rocket = &r;
  m.shape = nullptr; // RPG::Refresh turns its image but never resizes it
  return Run(world, m, work);
}

// ---------------------------------------------------------------------------
// SuperTux

static const float kNotch = 3.14159265f / 12; // a turn (SuperTux::turn_left, turn_right)
static const float kLookAhead = 40;           // px along the route the pilot heads for
static const float kTuxSlip = 8;              // px the flight strays from the simulated one, nose to ground
static const float kTuxDepth = 16;            // px under the surface it keeps to, off the ground above

static float Wrap(float a)
{
  while (a > 3.14159265f) a -= 2 * 3.14159265f;
  while (a < -3.14159265f) a += 2 * 3.14159265f;
  return a;
}

static float Dot(Vec a, Vec b) { return a.x * b.x + a.y * b.y; }

int TuxSteer(const TuxRoute& route, Vec pos, float heading, TuxPilot* pilot)
{
  const std::vector<Vec>& p = route.path;
  if (p.size() < 2)
    return 0;
  // On to the next leg once past this one's end, or close to it.
  auto along = [&](size_t k) {
    Vec leg = p[k + 1] - p[k];
    float len2 = std::max(1e-3f, Dot(leg, leg));
    return Dot(pos - p[k], leg) / len2;
  };
  while (pilot->leg + 2 < p.size() && (along(pilot->leg) >= 1 || pos.Dist(p[pilot->leg + 1]) < kLookAhead / 2))
    pilot->leg++;
  // Head for a point a little further along the route than where it is.
  size_t k = pilot->leg;
  Vec aim = p[k] + (p[k + 1] - p[k]) * std::min(1.f, std::max(0.f, along(k)));
  for (float left = kLookAhead; left > 0 && k + 1 < p.size();) {
    float d = aim.Dist(p[k + 1]);
    if (d >= left) { aim = aim + (p[k + 1] - aim) * (left / d); break; }
    left -= d;
    aim = p[++k];
  }
  float err = Wrap(std::atan2(aim.y - pos.y, aim.x - pos.x) - heading);
  int key = err > 0 ? 1 : -1;
  if (std::fabs(err) < kNotch / 2) {
    pilot->wait = 0;
    return 0;
  }
  if (std::fabs(err) > 1.5f * kNotch) // a sharp turn: held
    return key;
  // A single notch: pressed once, then seen done (the push follows the heading
  // some 60 ms late) before another.
  if (pilot->wait > 0 && std::fabs(heading - pilot->turned_from) < 1e-3f) {
    pilot->wait--;
    return 0;
  }
  pilot->wait = 3;
  pilot->turned_from = heading;
  return key;
}

bool TuxDetonate(const TuxRoute& route, Vec pos, TuxPilot* pilot)
{
  if (route.path.empty() || pilot->leg + 2 < route.path.size())
    return false;
  float d = pos.Dist(route.path.back());
  if (d < 6 || (pilot->closest < 40 && d > pilot->closest + 3))
    return true;
  pilot->closest = std::min(pilot->closest, d);
  return false;
}

Flight Tux(const World& world, const ToolSpec& spec, int shooter, bool right, float angle, const TuxRoute& route,
           float max_time, Work& work)
{
  Motion m = Launched(world, spec, shooter, right, angle, 1); // Shoot: a strength of 1 at least
  Motion::Pilot pilot{ &route, spec.speed, spec.body.water_resist, WorldAngle(right, Double(angle)) };
  m.pilot = &pilot;
  bool timeout_first = spec.timeout > 0 && spec.timeout <= max_time;
  m.max_time = timeout_first ? spec.timeout : max_time;
  Flight f = Run(world, m, work);
  if (f.end == Flight::TIMEOUT && f.time >= m.max_time && !timeout_first)
    f.end = Flight::OUTSIDE; // still flying when the turn ends: nobody steers it any more
  return f;
}

void TuxMap::Start(const World& w, const ToolSpec& spec, Vec start, float seconds)
{
  world = &w;
  from = start;
  max_time = seconds;
  // Air around it: half its length (its nose, whichever way it turns) and the slip.
  clearance = std::max(spec.shape.w, spec.shape.h) / 2.f + kTuxSlip;
  // Its top speed: the push against the air (or the water) holding it back.
  air_speed = spec.speed / std::max(0.05f, spec.body.air_resist);
  water_speed = spec.speed / std::max(0.05f, spec.body.water_resist);
  cw = w.width / DistanceField::kCell + 1;
  ch = w.height / DistanceField::kCell + 1;
  time.assign(size_t(cw) * ch, 1e9f);
  parent.assign(time.size(), -1);
  heap.clear();
  int c = int(from.y) / DistanceField::kCell * cw + int(from.x) / DistanceField::kCell;
  if (c < 0 || c >= int(time.size()))
    return;
  time[c] = 0;
  heap.push_back({ 0.f, c });
}

Vec TuxMap::Center(int c) const
{
  const float k = DistanceField::kCell;
  return Vec((c % cw) * k + k / 2, (c / cw) * k + k / 2);
}

// Room for it there: anywhere well underwater; in open water; in the air, clear
// of the ground (but by the shooter, who stands on it).
bool TuxMap::Open(Vec p) const
{
  const World& w = *world;
  if (p.x < 0 || p.y < 0 || p.x >= w.width || p.y >= w.height)
    return false;
  if (w.InWater(p - Vec(0, kTuxDepth)))
    return true;
  if (!w.Free(p))
    return false;
  // Clear of people and crates too (the shooter aside): one met sets it off there.
  auto near = [&](Vec lo, Vec hi) {
    auto in = [&](Vec q) {
      return q.x > lo.x - clearance && q.x < hi.x + clearance && q.y > lo.y - clearance && q.y < hi.y + clearance;
    };
    return in(p) && !in(from);
  };
  for (const Fighter& c : w.fighters)
    if (c.alive && near(c.pos + c.hit_lo, c.pos + c.hit_hi))
      return false;
  for (const Thing& c : w.things)
    if (c.Blocks() && near(c.pos + c.lo, c.pos + c.hi))
      return false;
  if (w.InWater(p) || p.Dist(from) < 2 * clearance)
    return true;
  if (w.field && w.field->Ready())
    return w.field->At(p.x, p.y) >= clearance;
  for (int k = 0; k < 8; k++) {
    float a = k * 3.14159265f / 4;
    if (!w.Free(p + Vec(std::cos(a), std::sin(a)) * clearance))
      return false;
  }
  return true;
}

bool TuxMap::Clear(Vec a, Vec b) const
{
  int n = std::max(1, int(a.Dist(b) / 4));
  for (int i = 1; i <= n; i++)
    if (!Open(a + (b - a) * (float(i) / n)))
      return false;
  return true;
}

bool TuxMap::Step(long cells, Work& work)
{
  auto later = [](const std::pair<float, int>& x, const std::pair<float, int>& y) { return x.first > y.first; };
  for (long n = 0; n < cells && !heap.empty(); n++) {
    std::pop_heap(heap.begin(), heap.end(), later);
    std::pair<float, int> top = heap.back();
    heap.pop_back();
    int c = top.second;
    if (top.first > time[c])
      continue;
    work.Spend(1);
    Vec at = Center(c);
    int cx = c % cw, cy = c / cw;
    for (int dy = -1; dy <= 1; dy++)
      for (int dx = -1; dx <= 1; dx++) {
        int nx = cx + dx, ny = cy + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= cw || ny >= ch)
          continue;
        int nc = ny * cw + nx;
        Vec p = Center(nc);
        float t = time[c] + at.Dist(p) / (world->InWater(p) ? water_speed : air_speed);
        if (t >= time[nc] || t > max_time || !Open(p))
          continue;
        time[nc] = t;
        parent[nc] = c;
        heap.push_back({ t, nc });
        std::push_heap(heap.begin(), heap.end(), later);
      }
  }
  return heap.empty();
}

bool TuxMap::Route(Vec target, TuxRoute* route) const
{
  int best = -1;
  float nearest = 1e9f;
  for (size_t c = 0; c < time.size(); c++)
    if (time[c] < 1e9f) {
      float d = Center(int(c)).Dist(target);
      if (d < nearest - 1e-3f || (d < nearest + 1e-3f && time[c] < time[best])) { nearest = d; best = int(c); }
    }
  if (best < 0)
    return false;
  std::vector<Vec> cells;
  for (int c = best; c >= 0; c = parent[c])
    cells.push_back(Center(c));
  cells.back() = from;
  std::reverse(cells.begin(), cells.end());
  // Straightened: from each waypoint, on to the furthest it reaches in a clear line.
  route->path.assign(1, from);
  for (size_t i = 0; i + 1 < cells.size();) {
    size_t j = i + 1;
    while (j + 1 < cells.size() && Clear(cells[i], cells[j + 1]))
      j++;
    route->path.push_back(cells[j]);
    i = j;
  }
  // It ends on the target when it gets there.
  if (nearest < DistanceField::kCell && Clear(route->path.back(), target))
    route->path.back() = target;
  route->swims = false;
  for (const Vec& p : cells)
    route->swims |= world->InWater(p);
  return route->path.size() >= 2;
}

// A fighter blown off its feet: its test rectangle from where it stands, bouncing
// (SignalExplosion: SetRebounding) and skidding until it rests, hurt by each
// hard landing.
Flight Knock(const World& world, int i, Vec speed, Work& work)
{
  return Knock(world, i, world.fighters[i].pos, speed, work);
}

Flight Knock(const World& world, int i, Vec from, Vec speed, Work& work, float gravity)
{
  const Fighter& c = world.fighters[i];
  Motion m;
  // GetX, GetY: the corner, from the test rectangle about the centre.
  int w = int(c.w), h = int(c.h);
  Point2i corner(int(std::floor(from.x + c.corner.x + 0.5f)), int(std::floor(from.y + c.corner.y + 0.5f)));
  int l = std::max(0, Round(c.hit_lo.x - c.corner.x)), t = std::max(0, Round(c.hit_lo.y - c.corner.y));
  int r = std::max(0, w - l - Round(c.hit_hi.x - c.hit_lo.x)), b = std::max(0, h - t - Round(c.hit_hi.y - c.hit_lo.y));
  m.body = Body2{ w, h, l, r, t, b };
  // Standing there: on the ground, not in it (a spot found by its body's centre).
  for (int up = 0; up < 12 && !RectFree(world, corner.x + l, corner.y + t, m.body.TW(), m.body.TH()); up++)
    corner.y--;
  m.x0 = Double(corner.x) / kPPM, m.y0 = Double(corner.y) / kPPM;
  m.vx = speed.x, m.vy = speed.y;
  if (NearZero(m.vx)) m.vx = 0;
  if (NearZero(m.vy)) m.vy = 0;
  Ballistics blown = world.fighter_body;
  blown.rebounds = true;
  blown.gravity_factor = gravity > 0 ? gravity : c.gravity;
  m.b = &blown;
  m.self = i;
  m.max_time = 4;
  m.fighter = true;
  Flight f = Run(world, m, work);
  if (f.end == Flight::RESTING || f.end == Flight::TIMEOUT)
    f.end = Flight::GROUND;
  return f;
}

int FallHurt(const World& world, float height)
{
  float v = std::sqrt(std::max(0.f, 2 * world.gravity * world.fighter_body.gravity_factor * height / kPixelPerMeter));
  return v > world.safe_fall ? int((v - world.safe_fall) * world.fall_damage) : 0;
}

int FallDamage(const World& world, const Flight& f)
{
  if (f.fall >= 0)
    return f.end == Flight::GROUND ? f.fall : 0;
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
  // A long flight lands where small errors put it (slopes, ledges): trust it less,
  // but never for the one thinking: its own fall it takes in full.
  float sure = c.active ? 1.f : std::min(1.f, std::max(0.25f, 1.6f - f.time));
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

// `moved`: a later blast (a mine the first set off) finds the fighters where
// the first left them; one blown away already only takes its damage there.
static void ExplodeOnce(const World& world, Vec at, const Blast& blast, Outcome& out, Work& work, bool dig = true,
                        bool moved = false)
{
  Dug crater(world, at, dig ? blast.range : 0);
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& c = world.fighters[i];
    if (!c.alive)
      continue;
    bool away = moved && !out.rest.empty() && out.rest[i].Dist(c.pos) > 8;
    out.Add(world, int(i), blast.DamageAt(at.Dist(away ? out.rest[i] : c.pos)), false);
    if (!away)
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
  std::vector<char> gone(world.things.size(), 0), died(world.fighters.size(), 0);
  std::vector<std::pair<Vec, const Blast*>> queue(1, std::make_pair(at, &blast));
  for (size_t q = 0; q < queue.size(); q++) {
    // The killed go off where they stand (Character::Die), at once.
    for (size_t i = 0; i < world.fighters.size() && world.death_blast.damage + world.death_blast.blast_force > 0; i++)
      if (world.fighters[i].alive && !died[i] && out.harm[i].killed && !out.harm[i].drowned) {
        died[i] = 1;
        ExplodeOnce(world, world.fighters[i].pos, world.death_blast, out, work, false);
        queue.push_back(std::make_pair(world.fighters[i].pos, &world.death_blast));
      }
    for (size_t k = 0; k < world.things.size(); k++) {
      const Thing& t = world.things[k];
      if (!gone[k] && SetsOff(*queue[q].second, queue[q].first, t)) {
        gone[k] = 1;
        ExplodeOnce(world, t.pos, t.blast, out, work, dig);
        queue.push_back(std::make_pair(t.pos, &t.blast));
      }
    }
    // A fighter blown to rest by a mine sets it off (ObjMine::Detection): shoved onto a minefield.
    for (size_t k = 0; k < world.things.size() && q + 1 == queue.size(); k++) {
      const Thing& t = world.things[k];
      if (gone[k] || t.kind != Thing::MINE || out.rest.empty())
        continue;
      for (size_t i = 0; i < out.rest.size(); i++)
        if (world.fighters[i].alive && !out.harm[i].killed && out.rest[i].Dist(world.fighters[i].pos) > 8 &&
            out.rest[i].Dist(t.pos) < t.trigger) {
          gone[k] = 1;
          ExplodeOnce(world, t.pos, t.blast, out, work, dig, true);
          queue.push_back(std::make_pair(t.pos, &t.blast));
          break;
        }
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
