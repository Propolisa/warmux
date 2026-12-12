/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Queries on the AI's world model (see ai_world.h).
 *****************************************************************************/

#include <algorithm>
#include "ai/ai_world.h"

namespace ai {

static const float kHalfPi = 1.5707963f;

int Blast::DamageAt(float d) const
{
  if (d > range)
    return 0;
  return int(damage * std::cos(kHalfPi * d / std::max(range, 1.f)));
}

float Blast::ForceAt(float d) const
{
  if (d > blast_range)
    return 0;
  return blast_force * std::cos(kHalfPi * d / std::max(blast_range, 1.f));
}

bool Overlay::Solid(int x, int y) const
{
  for (const Slab& g : slabs) {
    Vec d = g.b - g.a, p(float(x) - g.a.x, float(y) - g.a.y);
    float len2 = d.x * d.x + d.y * d.y;
    float t = len2 > 0 ? std::max(0.f, std::min(1.f, (p.x * d.x + p.y * d.y) / len2)) : 0.f;
    if ((p - d * t).Norm() <= g.half)
      return true;
  }
  for (const Hole& h : holes) {
    float dx = float(x) - h.c.x, dy = float(y) - h.c.y;
    if (dx * dx + dy * dy <= h.r * h.r)
      return false;
  }
  return base && base->Solid(x, y);
}

void DistanceField::Start(const World& world)
{
  cw = (world.width + kCell - 1) / kCell;
  ch = (world.height + kCell - 1) / kCell;
  d.assign(size_t(cw) * ch, 0);
  next_row = 0;
  ready = false;
}

bool DistanceField::Step(const World& world, int rows, long* work)
{
  // A cell is ground if any sample in it (every kSample px, on its edges too) is solid.
  for (int r = 0; r < rows && next_row < ch; r++, next_row++) {
    int cy = next_row;
    for (int cx = 0; cx < cw; cx++) {
      bool solid = false;
      for (int y = cy * kCell; y <= cy * kCell + kCell && !solid; y += kSample)
        for (int x = cx * kCell; x <= cx * kCell + kCell && !solid; x += kSample)
          solid = world.terrain && x < world.width && y < world.height && world.terrain->Solid(x, y);
      d[size_t(cy) * cw + cx] = solid ? 0 : 0xffff;
    }
    *work += cw / 2;
  }
  if (next_row >= ch && !ready) {
    Transform();
    *work += long(cw) * ch / 32;
    ready = true;
  }
  return ready;
}

void DistanceField::Transform()
{
  // Two passes of a 3-4 chamfer (in thirds of a cell): a lower bound of the Euclidean distance.
  auto at = [&](int x, int y) -> unsigned short& { return d[size_t(y) * cw + x]; };
  auto relax = [&](int x, int y, int nx, int ny, int cost) {
    if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) return;
    unsigned v = at(nx, ny) == 0xffff ? 0xffff : at(nx, ny) + cost;
    if (v < at(x, y)) at(x, y) = (unsigned short)v;
  };
  for (int y = 0; y < ch; y++)
    for (int x = 0; x < cw; x++) {
      relax(x, y, x - 1, y, 3); relax(x, y, x, y - 1, 3);
      relax(x, y, x - 1, y - 1, 4); relax(x, y, x + 1, y - 1, 4);
    }
  for (int y = ch - 1; y >= 0; y--)
    for (int x = cw - 1; x >= 0; x--) {
      relax(x, y, x + 1, y, 3); relax(x, y, x, y + 1, 3);
      relax(x, y, x + 1, y + 1, 4); relax(x, y, x - 1, y + 1, 4);
    }
}

float DistanceField::At(float x, float y) const
{
  if (!ready || x < 0)
    return 0;
  float above = y < 0 ? -y : 0; // over the map: as far again from its top row
  int cx = int(x) / kCell, cy = std::max(0, int(y)) / kCell;
  if (cx >= cw || cy >= ch)
    return 0;
  unsigned short v = d[size_t(cy) * cw + cx];
  if (v == 0xffff)
    return 1e6f;
  // Cells apart (chamfer thirds) to px, minus a cell for where in the cell each end lies
  // and a sample spacing for what the samples missed.
  return above + std::max(0.f, (v / 3.f - 1.5f) * kCell - kSample);
}

bool World::Solid(int x, int y) const
{
  if (x < 0 || x >= width || y >= height)
    return true; // the edges stop what moves (falling out is Outside's business)
  if (y < 0)
    return false;
  return terrain && terrain->Solid(x, y);
}

bool World::Fits(Vec c, float w, float h) const
{
  for (float dy = -h / 2; dy <= h / 2; dy += 4)
    for (float dx = -w / 2; dx <= w / 2; dx += 4)
      if (!Free(Vec(c.x + dx, c.y + dy)))
        return false;
  return true;
}

bool World::ClearLine(Vec a, Vec b) const
{
  float len = a.Dist(b);
  int steps = std::max(1, int(len / 2));
  for (int i = 1; i < steps; i++) {
    Vec p = a + (b - a) * (float(i) / steps);
    if (Solid(int(p.x), int(p.y)))
      return false;
  }
  return true;
}

float World::GroundBelow(Vec p) const
{
  int x = int(p.x);
  for (int y = std::max(0, int(p.y)); y < height; y++)
    if (float(y) >= water_y || Solid(x, y))
      return float(y);
  return float(height);
}

const Fighter* World::Find(Who w) const
{
  for (const Fighter& f : fighters)
    if (f.who == w)
      return &f;
  return nullptr;
}

const Fighter* World::Active() const
{
  for (const Fighter& f : fighters)
    if (f.active)
      return &f;
  return nullptr;
}

Vec Fighter::Hand(Vec at, bool right, const Shape& shape, float angle) const
{
  const std::vector<HandSample>& seen = shape.hands;
  if (seen.empty())
    return Hand(at, right);
  // Sorted by aim: between the two around it, or the nearest at the ends.
  size_t k = 0;
  while (k < seen.size() && seen[k].angle < angle)
    k++;
  Vec d = k == 0 ? seen.front().at : k == seen.size() ? seen.back().at
        : seen[k - 1].at + (seen[k].at - seen[k - 1].at) *
            ((angle - seen[k - 1].angle) / std::max(1e-4f, seen[k].angle - seen[k - 1].angle));
  // The corner as the engine has it (centre = corner + size / 2, in whole pixels).
  float cx = at.x - float(int(w) / 2), cy = at.y - float(int(h) / 2);
  return Vec(right ? cx + d.x : cx + w - d.x, cy + d.y);
}

// The hands of the stock skins in each weapon's firing movement (the skins share
// the movements, and differ by a pixel or so), by aim.
static const HandSample kRocketHands[] = {
  { -1.55f, { 11, 27 } }, { -1.47f, { 12, 28 } }, { -1.40f, { 12, 26 } }, { -1.10f, { 12, 26 } },
  { -0.90f, { 13, 25 } }, { -0.60f, { 13, 26 } }, { -0.37f, { 14, 26 } }, { -0.15f, { 15, 26 } },
  { 0.09f, { 16, 26 } }, { 0.45f, { 18, 27 } }, { 0.85f, { 19, 28 } }, { 1.00f, { 20, 28 } },
};
static const HandSample kThrowHands[] = {
  { -1.47f, { 11, 20 } }, { -1.44f, { 11, 21 } }, { -1.22f, { 12, 21 } }, { -1.12f, { 13, 21 } },
  { -0.98f, { 13, 22 } }, { -0.60f, { 14, 23 } }, { -0.48f, { 15, 24 } }, { -0.35f, { 15, 25 } },
  { -0.13f, { 16, 26 } }, { 0.10f, { 16, 27 } }, { 0.60f, { 16, 30 } }, { 1.00f, { 16, 31 } },
  { 1.29f, { 16, 33 } }, { 1.44f, { 15, 33 } },
};
static const HandSample kKickHands[] = {
  { -1.46f, { 15, 35 } }, { -1.32f, { 15, 36 } }, { -1.04f, { 12, 36 } }, { -0.76f, { 12, 37 } },
  { -0.48f, { 10, 36 } }, { -0.12f, { 11, 37 } }, { 0.60f, { 8, 36 } },
};

// The slap's and the bat's swings start low, by the hip.
static const HandSample kSwingHands[] = {
  { -0.80f, { 12, 37 } }, { -0.20f, { 10, 36 } }, { 0.15f, { 10, 37 } }, { 0.79f, { 8, 37 } },
};

// The supertux is held still, whatever the aim.
static const HandSample kTuxHands[] = { { -1.55f, { 20, 20 } }, { 1.55f, { 20, 20 } } };

std::vector<HandSample> HandsFor(Tool t, const std::vector<HandSample>& seen)
{
  const HandSample* stock = nullptr;
  size_t n = 0;
  switch (t) {
  case BAZOOKA: case AUTO_BAZOOKA: case CLUZOOKA: case RIOT_BOMB:
    stock = kRocketHands; n = sizeof(kRocketHands) / sizeof(*kRocketHands); break;
  case GRENADE: case DISCO_GRENADE: case CLUSTER_BOMB:
    stock = kThrowHands; n = sizeof(kThrowHands) / sizeof(*kThrowHands); break;
  case FOOTBOMB:
    stock = kKickHands; n = sizeof(kKickHands) / sizeof(*kKickHands); break;
  case SLAP: case BASEBALL:
    stock = kSwingHands; n = sizeof(kSwingHands) / sizeof(*kSwingHands); break;
  case SUPERTUX:
    stock = kTuxHands; n = sizeof(kTuxHands) / sizeof(*kTuxHands); break;
  default: break;
  }
  // What was seen wins near its aim.
  std::vector<HandSample> all = seen;
  for (size_t i = 0; i < n; i++) {
    bool near = false;
    for (const HandSample& s : seen)
      near = near || std::fabs(s.angle - stock[i].angle) < 0.1f;
    if (!near)
      all.push_back(stock[i]);
  }
  std::sort(all.begin(), all.end(), [](const HandSample& a, const HandSample& b) { return a.angle < b.angle; });
  return all;
}

} // namespace ai
