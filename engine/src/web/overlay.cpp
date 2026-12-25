// Everything else the web build's page draws over the world (docs/ARCHITECTURE.md,
// "In-game HUD"): the minimap, game messages, the map's author, the weapon
// help, the strength bar, the fps counter and the labels over the characters.
// Text and rarely changing state go out as events, on change; what moves
// (labels, the minimap's markers, the strength bar) goes out once a frame as
// a Float32Array, which the page applies without reactivity.
#include <emscripten.h>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "web/bridge.h"
#include "character/character.h"
#include "game/game.h"
#include "game/game_time.h"
#include "graphic/surface.h"
#include "graphic/text.h"
#include "include/app.h"
#include "graphic/video.h"
#include "interface/game_msg.h"
#include "interface/interface.h"
#include "interface/mouse.h"
#include "interface/weapon_help.h"
#include "map/camera.h"
#include "map/map.h"
#include "map/maps_list.h"
#include "object/objbox.h"
#include "object/objects_list.h"
#include "team/team.h"
#include "team/teams_list.h"
#include "tool/string_tools.h"
#include "weapon/weapon.h"

EM_JS(void, overlay_emit, (const char* type, const char* json), {
  Module.onEngineEvent?.(UTF8ToString(type), UTF8ToString(json));
});
// The minimap's terrain: RGBA rows of w × h pixels.
EM_JS(void, overlay_minimap, (const unsigned char* rgba, int w, int h), {
  Module.onMinimap?.(w, h, HEAPU8.slice(rgba, rgba + w * h * 4));
});
// The frame's moving parts (layout: web/src/hud/frame.ts).
EM_JS(void, overlay_frame, (const float* data, int n), {
  Module.onFrame?.(HEAPF32.subarray(data >> 2, (data >> 2) + n));
});

static std::string Quote(const std::string& s)
{
  std::string r = "\"";
  for (char c : s) {
    if (c == '"' || c == '\\') r += '\\';
    if ((unsigned char)c < 0x20) { char u[8]; snprintf(u, sizeof u, "\\u%04x", c); r += u; continue; }
    r += c;
  }
  return r + "\"";
}
static std::string Hex(const Color& c)
{
  char s[8];
  snprintf(s, sizeof s, "#%02x%02x%02x", c.GetRed(), c.GetGreen(), c.GetBlue());
  return s;
}

static std::string last_overlay, last_labels, last_pointer = "\x01";
static uint last_preview = ~0u;
static Point2i last_preview_size;
static std::vector<float> frame;
static std::vector<unsigned char> pixels;

void web::OverlayReset()
{
  last_overlay = last_labels = "";
  last_preview = ~0u;
  last_preview_size = Point2i();
}

static const uint AUTHOR_INFO_TIME = 5000; // map.cpp: how long the map's author shows

// {messages: [{text, color, time}], chat: [{text, color}] (network chat and
//  news, Chat::Show), author: [line, line] | null,
//  help: {id, text} | null, fps: "12.3 fps" | null, waiting: text | null,
//  minimap: shown, water: color | null}
static std::string OverlayState()
{
  std::string messages;
  for (const Message* m : GameMessages::GetInstance()->GetList())
    messages += std::string(messages.empty() ? "" : ",") + "{\"text\":" + Quote(m->GetText())
              + ",\"color\":" + Quote(Hex(m->GetColor())) + ",\"time\":" + std::to_string(const_cast<Message*>(m)->get_time()) + "}";
  std::string chat;
  for (const Text* line : Game::GetInstance()->chatsession.Lines().list)
    chat += std::string(chat.empty() ? "" : ",") + "{\"text\":" + Quote(line->GetText()) + ",\"color\":" + Quote(Hex(line->GetColor())) + "}";
  std::string author = "null";
  if (GameTime::GetInstance()->Read() <= AUTHOR_INFO_TIME) {
    InfoMapBasicAccessor* basic = ActiveMap()->LoadBasicInfo();
    author = "[" + Quote(Format(_("Map %s, a creation of: "), basic->ReadFullMapName().c_str())) + ","
           + Quote(basic->ReadAuthorInfo()) + "]";
  }
  Interface* hud = Interface::GetInstance();
  WeaponHelp& help = hud->GetHelp();
  std::string tip = "null";
  if (help.IsDisplayed() && help.GetWeapon())
    tip = "{\"id\":" + Quote(help.GetWeapon()->GetID()) + ",\"text\":" + Quote(help.GetWeapon()->GetHelp()) + "}";
  float average = Game::GetInstance()->GetFps();
  char fps[32];
  snprintf(fps, sizeof fps, _("%.1f fps"), average);
  const std::string& waiting = Game::GetInstance()->GetWaitingText();
  const Water& water = GetWorld().water;
  return "{\"messages\":[" + messages + "],\"chat\":[" + chat + "],\"author\":" + author + ",\"help\":" + tip
       + ",\"fps\":" + (average < 0 ? std::string("null") : Quote(fps))
       + ",\"waiting\":" + (waiting.empty() ? std::string("null") : Quote(waiting))
       + ",\"minimap\":" + (hud->IsMinimapDisplayed() ? "true" : "false")
       + ",\"water\":" + (water.IsActive() ? Quote(Hex(*water.GetColor())) : std::string("null")) + "}";
}

// [{team, name, color}]: the characters, in the frame's order.
static std::string Labels()
{
  std::string r;
  for (Team* t : GetTeamsList().playing_list)
    for (Team::iterator c = t->begin(); c != t->end(); ++c)
      r += std::string(r.empty() ? "" : ",") + "{\"team\":" + Quote(t->GetId()) + ",\"name\":" + Quote(c->GetName())
         + ",\"color\":" + Quote(Hex(t->GetColor())) + "}";
  return "[" + r + "]";
}

// The minimap's terrain (Interface::DrawMapPreview): the preview's visible
// part, sent again when the ground redraws it or its size changes.
static void ReportMinimap()
{
  Ground& ground = GetWorld().ground;
  const Point2i& size = ground.GetPreviewSize();
  if (ground.GetLastPreviewRedrawTime() == last_preview && size == last_preview_size) return;
  Surface* preview = ground.GetPreview();
  if (!preview || size.x <= 0 || size.y <= 0) return;
  last_preview = ground.GetLastPreviewRedrawTime();
  last_preview_size = size;
  SDL_Surface* rgba = SDL_ConvertSurfaceFormat(preview->GetSurface(), SDL_PIXELFORMAT_ABGR8888, 0);
  if (!rgba) return;
  const Point2i at = ground.GetPreviewRect().GetPosition();
  pixels.assign(size.x * size.y * 4, 0);
  for (int y = 0; y < size.y; y++) {
    int sy = y + at.y;
    if (sy < 0 || sy >= rgba->h) continue;
    for (int x = 0; x < size.x; x++) {
      int sx = x + at.x;
      if (sx < 0 || sx >= rgba->w) continue;
      memcpy(&pixels[(y * size.x + x) * 4], (unsigned char*)rgba->pixels + sy * rgba->pitch + sx * 4, 4);
    }
  }
  SDL_FreeSurface(rgba);
  overlay_minimap(pixels.data(), size.x, size.y);
}

// The pointer over the world (Mouse::Draw): `pointer` {name} on change, a
// cursors.xml name, "" (standard) or "none"; "" out of game.
static void ReportPointer()
{
  std::string name = GameIsRunning() ? Mouse::GetInstance()->WebPointer() : "";
  if (name != last_pointer) overlay_emit("pointer", ("{\"name\":" + Quote(last_pointer = name) + "}").c_str());
}

void web::ReportOverlay()
{
  ReportPointer();
  if (!GameIsRunning() || !Interface::GetInstance()->WebHud()) {
    if (!last_overlay.empty() && last_overlay != "null") overlay_emit("overlay", (last_overlay = "null").c_str());
    return;
  }
  std::string s = OverlayState();
  if (s != last_overlay) overlay_emit("overlay", (last_overlay = s).c_str());
  s = Labels();
  if (s != last_labels) overlay_emit("labels", (last_labels = s).c_str());
  ReportMinimap();
}

// Called while the frame is drawn (Game::Draw), so that positions are the
// drawn ones. Layout (web/src/hud/frame.ts):
//  0 frame width, 1 height, 2 strength (0-1, -1: no bar), 3 last strength
//  (0-1, -1: none), 4 water's top in minimap pixels (-1: none),
//  5-8 the camera in minimap pixels (x, y, w, h), 9 characters, 10 boxes,
//  11-13 the camera's zoom, its least and its most (map/camera.h),
//  14-15 the camera's position, 16-17 the world's size (world pixels),
//  18 the zoom that shows the original's view (1, less in a coarse frame),
//  then per character: x, y (frame pixels, the head's centre and top),
//  energy, lost energy, flags (1 name, 2 energy bar, 4 loss, 8 dead,
//  16 active, 32 on the minimap), minimap x, y;
//  then per box: minimap x, y, kind (0 medkit, 1 bonus box), frame.
void web::ReportFrame()
{
  if (!Interface::GetInstance()->WebHud()) return;
  Surface& window = GetMainWindow();
  Ground& ground = GetWorld().ground;
  const Camera* camera = Camera::GetConstInstance();
  const Point2i cam = camera->GetPosition();
  const float zoom = camera->GetZoom();
  frame.assign(19, -1.0f);
  frame[0] = window.GetWidth();
  frame[1] = window.GetHeight();

  // WeaponStrengthBar::FetchData
  if (Game::GetInstance()->ReadState() == Game::PLAYING) {
    const Weapon& weapon = ActiveTeam().GetWeapon();
    Double max = weapon.GetMaxStrength();
    if (max.IsNotZero()) {
      frame[2] = (weapon.GetStrength() / max).tofloat();
      Double previous = ActiveCharacter().previous_strength;
      if (ZERO < previous && previous < max) frame[3] = (previous / max).tofloat();
    }
  }
  const Water& water = GetWorld().water;
  if (water.IsActive())
    frame[4] = ground.PreviewCoordinates(Point2i(0, GetWorld().GetSize().GetY() - water.GetSelfHeight())).GetY();
  Point2i c0 = ground.PreviewCoordinates(cam), c1 = ground.PreviewCoordinates(cam + camera->GetSize());
  frame[5] = c0.x; frame[6] = c0.y; frame[7] = c1.x - c0.x; frame[8] = c1.y - c0.y;

  int characters = 0;
  float label[4];
  for (Team* t : GetTeamsList().playing_list)
    for (Team::iterator c = t->begin(); c != t->end(); ++c) {
      int flags = c->MustBeDrawn() ? c->WebLabel(label) : 0;
      if (!c->MustBeDrawn()) { label[0] = c->GetCenterX(); label[1] = c->GetY(); label[2] = c->GetEnergy(); label[3] = 0; }
      if (c->IsDead()) flags |= 8;
      else flags |= 32;
      if (c->IsActiveCharacter()) flags |= 16;
      Point2i p = ground.PreviewCoordinates(c->GetPosition());
      float v[] = { (label[0] - cam.x) * zoom, (label[1] - cam.y) * zoom, label[2], label[3], float(flags), float(p.x), float(p.y) };
      frame.insert(frame.end(), v, v + 7);
      characters++;
    }
  int boxes = 0;
  FOR_EACH_OBJECT(object) {
    const std::string& name = (*object)->GetName();
    if (name != "medkit" && name != "bonus_box") continue;
    ObjBox* box = static_cast<ObjBox*>(*object);
    Point2i p = ground.PreviewCoordinates(box->GetPosition());
    float v[] = { float(p.x), float(p.y), name == "medkit" ? 0.0f : 1.0f, float(box->GetFrame()) };
    frame.insert(frame.end(), v, v + 4);
    boxes++;
  }
  frame[9] = characters;
  frame[10] = boxes;
  frame[11] = zoom;
  frame[12] = camera->GetMinZoom();
  frame[13] = camera->GetMaxZoom();
  frame[14] = cam.x;
  frame[15] = cam.y;
  frame[16] = GetWorld().GetSize().x;
  frame[17] = GetWorld().GetSize().y;
  frame[18] = camera->GetBase();
  overlay_frame(frame.data(), frame.size());
}
