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

#include <climits>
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
  std::vector<Point2i> sky_pos;

  for (uint layer = 0; layer < images.size(); ++layer)
    sky_pos.push_back(GetSkyPos(layer));

  for (std::list<Rectanglei>::const_iterator it = list.begin() ; it != list.end(); ++it)
    RedrawParticle(*it, sky_pos);
}

// The sky is far away: the camera's zoom does not scale it, its pixels are
// the frame's (and it covers the frame at any zoom).
void Sky::RedrawParticle(const Rectanglei& particle, const std::vector<Point2i>& sky_pos) const
{
  const Camera* camera = Camera::GetConstInstance();
  Rectanglei view(particle.GetPosition() - camera->GetPosition(), particle.GetSize());
  Rectanglei frame = camera->ViewToFrame(view);

  for (uint layer = 0; layer < images.size(); ++layer)
    GetMainWindow().BlitStretched(*(images[layer]), Rectanglei(frame.GetPosition() + sky_pos[layer], frame.GetSize()), view);
}

Point2i Sky::GetSkyPos(uint layer) const
{
  ASSERT(layer < images.size());

  // As far across the sky as the camera is across the world (half way on an
  // axis where the view is wider than the world)
  const Camera* camera = Camera::GetConstInstance();
  Point2i room = GetWorld().GetSize() - camera->GetSize();
  Point2i pos  = camera->GetPosition();
  Point2i rest = images[layer]->GetSize() - GetMainWindow().GetSize();

  return Point2i(room.x > 0 ? rest.x * pos.x / room.x : rest.x / 2,
                 room.y > 0 ? rest.y * pos.y / room.y : rest.y / 2);
}
