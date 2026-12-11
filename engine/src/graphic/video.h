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
 *****************************************************************************/

#ifndef VIDEO_H
#define VIDEO_H

#include <string>
#include <list>
#include "surface.h"
#include <WARMUX_base.h>

struct SDL_Window;
struct SDL_Renderer;
struct SDL_Texture;

// The game composes each frame in software into `window`; Flip() uploads it
// to a streaming texture that the GPU scales to the real window size.
class Video
{
  uint m_max_fps;     // If equals to zero, it means no limit
  uint m_max_delay;
  bool m_vsync;       // presents wait for the display refresh
  uint m_last_flip;
  uint m_fast_presents;
  bool SDLReady;
  bool fullscreen;
  SDL_Window *sdl_window;
  SDL_Renderer *renderer;
  SDL_Texture *texture;
  std::string exit_screenshot;
  uint exit_screenshot_time;

  std::list<Point2i> available_configs;
  void ComputeAvailableConfigs();

  bool __SetConfig(const int w, const int h, const bool _fullscreen);

  void InitSDL(void);

public:
  Surface window;
  void SetWindowCaption(const std::string& caption) const;
  void SetMaxFps(uint max_fps);
  uint GetMaxFps() const { return m_max_fps; };
  void AddUniqueConfigSorted(int w, int h);

  Video();
  ~Video();

  bool IsFullScreen() const { return fullscreen; };

  const std::list<Point2i>& GetAvailableConfigs() const { return available_configs; };

  // in case of failure, it continues to use the old configuration
  // return true only if the change is successful (with hw acceleration)
  bool SetConfig(int width, int height, bool fullscreen);
#ifdef __EMSCRIPTEN__
  // The canvas' backing store, in device pixels (web/bridge.cpp): the frame
  // set by SetConfig() is scaled up to it by a whole factor, pixel for pixel.
  void SetWebOutput(int width, int height);
  // After a lost WebGL context came back: what SDL had on the GPU is gone.
  void RestoreRenderer();
#endif
  void ToggleFullscreen();

  // Present the frame, at the display's pace (vsync, requestAnimationFrame),
  // else at most max_fps times a second
  void Flip(void);

  // Mouse position in game coordinates, and the reverse
  Point2i GetMousePosition() const;
  void WarpMouse(const Point2i& pos);

  bool SaveScreenshot();
  // Save the frame presented `delay_ms` from now to `filename`, then exit
  void ExitWithScreenshot(const std::string& filename, uint delay_ms);
};

Surface& GetMainWindow();
void SwapWindowClip(Rectanglei& clip);

#endif
