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
 *  MERCHANTABILITY or FITNESS FOR A ARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU GeneralPublic License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 59 Temple Place - Suite 330, Boston, MA 02111-1307, USA
 *****************************************************************************/

#include <algorithm>
#include <iostream>
#include <SDL_image.h>

#include <WARMUX_file_tools.h>

#include "web/scene.h"
#include "game/config.h"
#include "graphic/video.h"
#ifdef __EMSCRIPTEN__
# include "web/bridge.h"
#endif
#include "include/app.h"
#include "include/constant.h"
#include "interface/mouse.h"
#include "map/camera.h"


Video::Video()
  : SDLReady(false)
  , fullscreen(false)
  , sdl_window(NULL)
  , renderer(NULL)
  , texture(NULL)
  , m_vsync(false)
  , m_last_flip(0)
  , m_fast_presents(0)
  , exit_screenshot_time(0)
{
  Config * config = Config::GetInstance();
  SetMaxFps(config->GetMaxFps());

  InitSDL();

  window.SetSurface(NULL, false);
  window.SetAutoFree(false);

  ComputeAvailableConfigs();

  // See if we can add the current config resolution
  int w = config->GetVideoWidth();
  int h = config->GetVideoHeight();
  if (!w || !h) {
    w = available_configs.begin()->GetX();
    h = available_configs.begin()->GetY();
  }

  SetConfig(w, h, config->IsVideoFullScreen());

  if (window.IsNull()) {
    Error(Format("Unable to initialize SDL window: %s", SDL_GetError()));
    exit (1);
  }
  AddUniqueConfigSorted(window.GetWidth(), window.GetHeight());

  SDL_Surface *icon = IMG_Load((config->GetDataDir() + "icon/warmux_128x128.xpm").c_str());
  if (icon) {
    SDL_SetWindowIcon(sdl_window, icon);
    SDL_FreeSurface(icon);
  }
  SetWindowCaption(std::string("WarMUX ") + Constants::WARMUX_VERSION);
}

Video::~Video()
{
  window.Free();
  if (texture)
    SDL_DestroyTexture(texture);
  if (renderer)
    SDL_DestroyRenderer(renderer);
  if (sdl_window)
    SDL_DestroyWindow(sdl_window);
  if (SDLReady) {
    SDL_QuitSubSystem(SDL_INIT_VIDEO);
    SDLReady = false;
  }
}

void Video::SetMaxFps(uint max_fps)
{
  m_max_fps = max_fps;
  if (0 < m_max_fps)
    m_max_delay = 1000/m_max_fps;
  else
    m_max_delay = 0;
}

static bool CompareConfigs(const Point2i& a, const Point2i& b)
{
  return (a.x < b.x) || ((a.x == b.x) && (a.y < b.y));
}

void Video::AddUniqueConfigSorted(int w, int h)
{
  Point2i p(w, h);

  std::list<Point2i>::iterator res  = available_configs.begin(),
                               end  = available_configs.end();

  for (; res != end; res++) {
    // Are they identical ?
    if (p == *res)
      return;

    // Is it bigger?
    if (!CompareConfigs(*res, p)) {
      available_configs.insert(res, p);
      return;
    }
  }
  available_configs.push_back(p);
}

void Video::ComputeAvailableConfigs()
{
  // Fullscreen modes of the first display
  for (int i = 0; i < SDL_GetNumDisplayModes(0); i++) {
    SDL_DisplayMode mode;
    if (!SDL_GetDisplayMode(0, i, &mode) && mode.w >= 480 && mode.h >= 320)
      AddUniqueConfigSorted(mode.w, mode.h);
  }

  // If biggest resolution is big enough, we propose standard resolutions
  // such as 1600x1200, 1280x1024, 1024x768, 800x600.
  for (std::list<Point2i>::iterator res = Config::GetInstance()->GetResolutionAvailable().begin();
       res != Config::GetInstance()->GetResolutionAvailable().end();
       res++) {
    AddUniqueConfigSorted((*res).GetX(), (*res).GetY());
  }
}

bool Video::__SetConfig(const int width, const int height, const bool _fullscreen)
{
  bool depth32 = Config::GetInstance()->GetQuality()==QUALITY_32BPP;
  Uint32 format = depth32 ? SDL_PIXELFORMAT_RGB888 : SDL_PIXELFORMAT_RGB565;

  bool __fullscreen = _fullscreen;
  Uint32 fs_flag = __fullscreen ? SDL_WINDOW_FULLSCREEN_DESKTOP : 0;

  if (!sdl_window) {
#ifdef __EMSCRIPTEN__
    // Not resizable: the page sizes the canvas (SetWebOutput), SDL must not follow its CSS size
    Uint32 resizable = 0;
    SDL_SetHint(SDL_HINT_RENDER_SCALE_QUALITY, "nearest");
#else
    Uint32 resizable = SDL_WINDOW_RESIZABLE;
#endif
    sdl_window = SDL_CreateWindow("", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED,
                                  width, height, resizable | fs_flag);
    if (!sdl_window)
      return false;
    renderer = SDL_CreateRenderer(sdl_window, -1, SDL_RENDERER_PRESENTVSYNC);
    if (!renderer)
      return false;
    SDL_RendererInfo info;
    m_vsync = !SDL_GetRendererInfo(renderer, &info) && (info.flags & SDL_RENDERER_PRESENTVSYNC);
  } else {
    SDL_SetWindowFullscreen(sdl_window, fs_flag);
    if (!__fullscreen)
      SDL_SetWindowSize(sdl_window, width, height);
  }

  SDL_Texture *new_texture = SDL_CreateTexture(renderer, format, SDL_TEXTUREACCESS_STREAMING,
                                               width, height);
  SDL_Surface *new_surface = SDL_CreateRGBSurfaceWithFormat(0, width, height, 0, format);
  if (!new_texture || !new_surface) {
    if (new_texture)
      SDL_DestroyTexture(new_texture);
    SDL_FreeSurface(new_surface);
    return false;
  }

  if (texture)
    SDL_DestroyTexture(texture);
  texture = new_texture;
  window.SetSurface(new_surface);
  // The GPU scales (and letterboxes) the game frame to the window
  SDL_RenderSetLogicalSize(renderer, width, height);
#ifdef __EMSCRIPTEN__
  SDL_RenderSetIntegerScale(renderer, SDL_TRUE); // whole device pixels per frame pixel
#endif

  fullscreen = __fullscreen;

  return true;
}

bool Video::SetConfig(const int width, const int height, const bool _fullscreen)
{
  bool r;
  bool window_was_null = window.IsNull();

  if (!window_was_null
      && width == window.GetWidth()
      && height == window.GetHeight()
      && fullscreen == _fullscreen)
    return true; // nothing to change :-)

  int old_width, old_height;
  bool old_fullscreen;
  if (window_was_null) {
    old_width = available_configs.begin()->GetX();
    old_height = available_configs.begin()->GetY();
  } else {
    old_width = window.GetWidth();
    old_height = window.GetHeight();
  }
  old_fullscreen = fullscreen;

  // Trying with hardware acceleration
  r = __SetConfig(width, height, _fullscreen);
  if (!r) {
    fprintf(stderr,
            "WARNING: Fail to initialize main window with the following configuration:\n"
            " %dx%d, fullscreen: %d\n", old_width, old_height, _fullscreen);

    // Trying previous configuration
    if (! __SetConfig(old_width, old_height, old_fullscreen)) {

      // previous configuration fails !?!

      // let's have another try without fullscreen
      if (! __SetConfig(old_width, old_height, false)) {
        Error(Format("ERROR: Fail to initialize main window with the following configuration:\n"
                     " %dx%d, no fullscreen,\n", old_width, old_height));
        exit(EXIT_FAILURE);
      }
    }
  }

  Camera::GetInstance()->SetFrameSize(Point2i(width, height));

  // refresh all the map when switching to higher resolution
  if (!window_was_null)
    AppWarmux::GetInstance()->RefreshDisplay();

  return r;
}

#ifdef __EMSCRIPTEN__
void Video::RestoreRenderer()
{
  SDL_DestroyRenderer(renderer); // and its texture
  texture = NULL;
  renderer = SDL_CreateRenderer(sdl_window, -1, SDL_RENDERER_PRESENTVSYNC);
  int w = window.GetWidth(), h = window.GetHeight();
  if (renderer)
    texture = SDL_CreateTexture(renderer, window.GetSurface()->format->format, SDL_TEXTUREACCESS_STREAMING, w, h);
  if (!texture) {
    fprintf(stderr, "WARNING: no renderer after the WebGL context came back: %s\n", SDL_GetError());
    return;
  }
  SDL_RenderSetLogicalSize(renderer, w, h);
  SDL_RenderSetIntegerScale(renderer, SDL_TRUE);
}

void Video::SetWebOutput(int width, int height)
{
  int w, h;
  SDL_GetWindowSize(sdl_window, &w, &h);
  if (w != width || h != height)
    SDL_SetWindowSize(sdl_window, width, height);
}
#endif

void Video::ToggleFullscreen()
{
  fullscreen = !fullscreen;
  SDL_SetWindowFullscreen(sdl_window, fullscreen ? SDL_WINDOW_FULLSCREEN_DESKTOP : 0);
}

void Video::SetWindowCaption(const std::string& caption) const
{
#ifndef __EMSCRIPTEN__ // on the web, the window is the page: its title is the page's
  SDL_SetWindowTitle(sdl_window, caption.c_str());
#endif
}

// SDL2 reports the wheel as SDL_MOUSEWHEEL, but the GUI expects a click of
// the wheel "buttons" at the pointer position.
static int WheelToButtons(void *, SDL_Event *evnt)
{
  if (evnt->type != SDL_MOUSEWHEEL)
    return 1;
  if (evnt->wheel.y) {
    Point2i pos = AppWarmux::GetInstance()->video->GetMousePosition();
    SDL_Event click;
    SDL_zero(click);
    click.button.button = evnt->wheel.y > 0 ? Mouse::BUTTON_WHEELUP : Mouse::BUTTON_WHEELDOWN;
    click.button.x = pos.x;
    click.button.y = pos.y;
    click.type = SDL_MOUSEBUTTONDOWN;
    click.button.state = SDL_PRESSED;
    SDL_PushEvent(&click);
    click.type = SDL_MOUSEBUTTONUP;
    click.button.state = SDL_RELEASED;
    SDL_PushEvent(&click);
  }
  return 0;
}

void Video::InitSDL()
{
  if (SDLReady)
    return;

  if (SDL_InitSubSystem(SDL_INIT_VIDEO) < 0) {
    Error(Format("Unable to initialize SDL library: %s", SDL_GetError()));
    exit(EXIT_FAILURE);
  }

  SDL_SetEventFilter(WheelToButtons, NULL);
  SDLReady = true;
}

void Video::Flip()
{
#ifdef __EMSCRIPTEN__
  if (!web::ScenePresented() && !web::Abacus()) {
#else
  if (!web::ScenePresented()) {
#endif
    // else the page rendered the frame (web/scene.h)
    SDL_Surface *frame = window.GetSurface();
    SDL_UpdateTexture(texture, NULL, frame->pixels, frame->pitch);
    SDL_RenderClear(renderer);
    SDL_RenderCopy(renderer, texture, NULL, NULL);
    SDL_RenderPresent(renderer);
  }
#ifdef __EMSCRIPTEN__
  web::WaitFrame(); // hand the frame to the browser (Asyncify)
#else
  uint elapsed = SDL_GetTicks() - m_last_flip;
  // Presents faster than any display refreshes: vsync is not honoured (driver
  // settings, SDL's dummy driver)
  m_fast_presents = elapsed < 2 ? m_fast_presents + 1 : 0;
  if (m_fast_presents > 10)
    m_vsync = false;
  if (!m_vsync && elapsed < m_max_delay)
    SDL_Delay(m_max_delay - elapsed);
  m_last_flip = SDL_GetTicks();
#endif

  if (!exit_screenshot.empty() && SDL_GetTicks() >= exit_screenshot_time) {
    bool ok = window.ImgSave(exit_screenshot);
    printf("%s screenshot %s\n", ok ? "Saved" : "Failed saving", exit_screenshot.c_str());
    exit(ok ? EXIT_SUCCESS : EXIT_FAILURE);
  }
}

// Menus only redraw on events: send one when the screenshot is due
static Uint32 WakeUp(Uint32, void *)
{
  SDL_Event evnt;
  SDL_zero(evnt);
  evnt.type = SDL_USEREVENT;
  SDL_PushEvent(&evnt);
  return 0;
}

void Video::ExitWithScreenshot(const std::string& filename, uint delay_ms)
{
  exit_screenshot = filename;
  exit_screenshot_time = SDL_GetTicks() + delay_ms;
  SDL_AddTimer(delay_ms + 1, WakeUp, NULL);
}

Point2i Video::GetMousePosition() const
{
  int x, y;
  float lx, ly;
  SDL_GetMouseState(&x, &y);
  SDL_RenderWindowToLogical(renderer, x, y, &lx, &ly);
  return Point2i(lx, ly);
}

void Video::WarpMouse(const Point2i& pos)
{
  int x, y;
  SDL_RenderLogicalToWindow(renderer, pos.x, pos.y, &x, &y);
  SDL_WarpMouseInWindow(sdl_window, x, y);
}

bool Video::SaveScreenshot()
{
  int u = 0;
  char name[19];
  std::string path = Config::GetConstInstance()->GetPersonalDataDir();
  std::string filename;

  // Generate and try names
  do {
    snprintf(name, sizeof(name), "screenshot%04u.bmp", u);
    filename = path + name;
    u++;
  } while (DoesFileExist(filename) && u<10000);

  if (u == 10000)
    return false;
  if (window.ImgSave(filename, true)) {
    printf("Saved screenshot %s\n", filename.c_str());
    return true;
  }
  printf("Failed saving screenshot %s: %s\n", filename.c_str(), SDL_GetError());
  return false;
}


Surface& GetMainWindow()
{
  return AppWarmux::GetInstance()->video->window;
}

void SwapWindowClip(Rectanglei& r)
{
  AppWarmux::GetInstance()->video->window.SwapClipRect(r);
}
