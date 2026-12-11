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

} // namespace ai
