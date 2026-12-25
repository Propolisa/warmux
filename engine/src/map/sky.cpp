/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 59 Temple Place - Suite 330, Boston, MA 02111-1307, USA
 ******************************************************************************
 * Sky: background of the map
 *****************************************************************************/

#include <algorithm>
#include <climits>
#include <cmath>
#include "web/scene.h"
#include "include/app.h"
#include "graphic/surface.h"
#include "graphic/video.h"
#include "map/sky.h"
#include "map/camera.h"
#include "map/map.h"
#include "map/maps_list.h"

void Sky::Init()
{
  InfoMapAccessor *normal = ActiveMap()->LoadData();
  const std::vector<Surface>& sky_layer = normal->ReadSkyLayer();

  if (0 < sky_layer.size()) {
    for (uint i = 0; i < sky_layer.size(); i++) {
      images.push_back(&(sky_layer[i]));
    }
  } else {
    images.push_back(&normal->ReadImgSky());
  }
}

void Sky::Reset()
{
  Free();
  Init();
  last_pos.SetValues(INT_MAX, INT_MAX);
}

void Sky::Draw(bool redraw_all)
{
  Point2i cur_pos = Camera::GetInstance()->GetPosition();
  if (last_pos != cur_pos || redraw_all || web::Scene(GetMainWindow())) {
    last_pos = cur_pos;
    std::list<Rectanglei> screen;
    screen.push_back(Rectanglei(cur_pos, Camera::GetInstance()->GetSize()));
    RedrawParticleList(screen);
    return;
  }

  RedrawParticleList(*GetWorld().to_redraw_now);
  RedrawParticleList(*GetWorld().to_redraw_particles_now);
}

void Sky::RedrawParticleList(const std::list<Rectanglei>& list) const
{
  std::vector<float> scale;
  std::vector<Vector2<double> > sky_pos;

  for (uint layer = 0; layer < images.size(); ++layer) {
    scale.push_back(GetSkyScale(layer));
    sky_pos.push_back(GetSkyPos(layer, scale.back()));
  }

  for (std::list<Rectanglei>::const_iterator it = list.begin() ; it != list.end(); ++it)
    RedrawParticle(*it, scale, sky_pos);
}

// Each frame pixel shows 1 / scale of a layer's pixels, from the layer's
// position (GetSkyPos), whatever the camera's zoom does to the world.
void Sky::RedrawParticle(const Rectanglei& particle, const std::vector<float>& scale,
                         const std::vector<Vector2<double> >& sky_pos) const
{
  const Camera* camera = Camera::GetConstInstance();
  Rectanglei view(particle.GetPosition() - camera->GetPosition(), particle.GetSize());
  Rectanglei frame = camera->ViewToFrame(view);

  for (uint layer = 0; layer < images.size(); ++layer) {
    Point2i from(floor(sky_pos[layer].x + frame.GetPositionX() / scale[layer]),
                 floor(sky_pos[layer].y + frame.GetPositionY() / scale[layer]));
    Point2i to(floor(sky_pos[layer].x + (frame.GetPositionX() + frame.GetSizeX()) / scale[layer]),
               floor(sky_pos[layer].y + (frame.GetPositionY() + frame.GetSizeY()) / scale[layer]));
    // as Camera::ViewToFrame, so that touching particles touch; at least a pixel
    Rectanglei source(from, (to - from).max(Point2i(1, 1)));
    if (web::Scene(GetMainWindow())) { // a layer of the page's scene: its whole image, that rectangle on the view
      float sx = view.GetSizeX() / float(source.GetSizeX()), sy = view.GetSizeY() / float(source.GetSizeY());
      const float m[6] = { sx, 0, 0, sy, view.GetPositionX() - from.x * sx, view.GetPositionY() - from.y * sy };
      web::SceneLayer(web::LAYER_SKY + layer, -(1 - float(layer) / images.size()), m);
      GetMainWindow().Blit(*(images[layer]), Point2i());
      continue;
    }
    GetMainWindow().BlitStretched(*(images[layer]), source, view);
  }
}

// The layers stand between infinity and the ground, layer i of n at nearness
// i / n (layer 0, the farthest, at infinity). As if the camera's zoom z moved
// it toward the ground, a layer's pixels per frame pixel blend the ground's
// (1 / z) and infinity's (1): the farthest keeps the frame's pixels, the
// nearer scale more, toward the ground's z. Never smaller than the frame.
float Sky::GetSkyScale(uint layer) const
{
  float base = Camera::GetConstInstance()->GetBase(), z = Camera::GetConstInstance()->GetZoom() / base;
  float nearness = float(layer) / images.size();
  float scale = base * (1 + nearness * (z - 1) / (z - nearness * (z - 1))); // z / (nearness + (1 - nearness) z), 1 at z = 1; a coarse frame's pixels are 1 / base of them
  Point2i frame = GetMainWindow().GetSize(), image = images[layer]->GetSize();
  float cover = std::max(frame.x / float(image.x), frame.y / float(image.y));
  // zoomed, the layer covers the frame even where its image is smaller (at 1, as the original)
  return std::max(scale, z == 1 ? std::min(cover, base) : cover);
}

// Where the frame's top left is in the layer's image, at that scale. At zoom
// 1, as the original: as far across its image as the camera is across the
// world (rest * pos / room; centred on an axis where the frame is wider than
// the world), so it moves on screen at (image - frame) / (world - frame) of
// the ground's speed, whatever that is. Zoomed in or out (by 4/3 or more,
// eased between), it moves at its depth's share instead (its nearness, as in
// GetSkyScale: the farthest still, none faster than the ground), never more
// than zoom 1's; about the centres, and never past its edges.
Vector2<double> Sky::GetSkyPos(uint layer, float scale) const
{
  ASSERT(layer < images.size());

  const Camera* camera = Camera::GetConstInstance();
  float zoom = camera->GetZoom(), base = camera->GetBase(), nearness = float(layer) / images.size();
  double t = std::min(1.0, std::fabs(std::log(zoom / base)) / std::log(4 / 3.0));
  t = t * t * (3 - 2 * t);
  Point2i world = GetWorld().GetSize(), pos = camera->GetPosition(), view = camera->GetSize();
  Point2i frame = GetMainWindow().GetSize(), image = images[layer]->GetSize();
  auto axis = [=](int world, int pos, int view, int frame, int image) {
    double seen = frame / scale; // the layer's pixels across the frame
    if (image < seen || world <= view)
      return (image - seen) / 2;
    // its share of the ground's motion on screen, then in its pixels per world pixel
    double original = world > frame / base ? std::max(0.0, (image - frame / base) / double(world - frame / base)) : nearness;
    double share = original + t * (std::min<double>(original, nearness) - original);
    double travel = (image - seen) / (world - view), rate = share * zoom / scale;
    double at = travel <= rate // edge to edge as the camera crosses the world
      ? (image - seen) * pos / (world - view)
      : (image - seen) / 2 + rate * (pos + (view - world) / 2.0);
    return std::max(0.0, std::min(at, image - seen));
  };

  return Vector2<double>(axis(world.x, pos.x, view.x, frame.x, image.x),
                         axis(world.y, pos.y, view.y, frame.y, image.y));
}
