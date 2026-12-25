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
 * Init the game, handle drawing and states of the game.
 *****************************************************************************/
#include <climits>
#include <iostream>
#include "web/scene.h"
#include "character/body.h"
#include "character/character.h"
#include "game/config.h"
#include "game/game.h"
#include "ai/ai_brain.h"
#ifdef __EMSCRIPTEN__
# include <emscripten.h>
# include "web/bridge.h"
# include "web/text.h"
#endif
#include "game/game_classic.h"
#include "game/game_blitz.h"
#include "game/game_time.h"
#include "game/game_mode.h"
#include "graphic/fps.h"
#include "graphic/video.h"
#include "gui/question.h"
#include "include/app.h"
#include "include/action_handler.h"
#include "include/constant.h"
#include "interface/cursor.h"
#include "interface/interface.h"
#include "interface/keyboard.h"
#include "interface/joystick.h"
#include "interface/mouse.h"
#include "interface/game_msg.h"
#include "interface/loading_screen.h"
#include "map/camera.h"
#include "map/map.h"
#include "map/maps_list.h"
#include "map/wind.h"
#include "menu/help_menu.h"
#include "menu/pause_menu.h"
#include "menu/results_menu.h"
#include "menu/network_menu.h"
#include "network/away.h"
#include "network/join.h"
#include "network/seat.h"
#include "network/network.h"
#include "network/randomsync.h"
#include "network/network_server.h"
#include "object/objbox.h"
#include "object/bonus_box.h"
#include "object/medkit.h"
#include "object/objects_list.h"
#include "particles/particle.h"
#include "replay/replay.h"
#include "sound/jukebox.h"
#include "team/macro.h"
#include "team/team.h"
#include "team/results.h"
#include <WARMUX_random.h>
#include "tool/stats.h"
#include "weapon/weapons_list.h"

// Uncomment this to get an image during the game
// DON'T USE THIS IF YOU INTEND TO PLAY NETWORKED GAMES!
bool force_refresh = false;

#define MAX_WAIT_TIME_WITHOUT_MESSAGE_IN_MS   1000
// Simulation steps run before drawing a frame at most (catching up after a hitch)
#define MAX_STEPS_PER_FRAME                    3
// The same on the web's Toaster Oven: real time down to 4 frames a second
#define TOASTER_STEPS_PER_FRAME               12
// Online spectators: frames kept queued (beyond the next one) against jitter
#define SPECTATOR_SPARE_FRAMES                 2
// A spectator this many frames behind (1 s) warps back to the present within
// CATCH_UP_MS (2 s less a few frames' slack). A step costs ~0.1 ms, a frame
// tens: far behind, each frame runs steps for up to CATCH_UP_FRAME_MS, so
// minutes of play fit too (at a few frames a second)
#define CATCH_UP_MIN_FRAMES                   50
#define CATCH_UP_MS                         1800
#define CATCH_UP_FRAME_MS                    100

std::string Game::current_rules = "none";

// WARMUX_FAST_FORWARD=<n> (native, for headless AI-vs-AI matches): the game
// clock runs n times faster. The steps are the same, only more per frame.
static uint FastForward()
{
#ifdef __EMSCRIPTEN__
  return 0;
#else
  const char* speed = getenv("WARMUX_FAST_FORWARD");
  return speed ? (uint)atoi(speed) : 0;
#endif
}
static const uint fast_forward = FastForward();

Menu *Game::menu = NULL;

Game * Game::GetInstance()
{
  if (!singleton) {

    current_rules = GameMode::GetRef().rules;

    if (GameMode::GetRef().rules == "blitz")
      singleton = new GameBlitz();
    else if (HasRules(GameMode::GetRef().rules))
      singleton = new GameClassic();
    else {
      fprintf(stderr, "%s game rules not implemented\n", GameMode::GetRef().rules.c_str());
      exit(1);
    }
    singleton->menu = NULL;
  }
  return singleton;
}

Game * Game::UpdateGameRules()
{
  const std::string& config_rules = GameMode::GetRef().rules;
  printf("Current rules: %s\n", config_rules.c_str());
  if (singleton && current_rules != config_rules) {
    printf("Rules change! %s -> %s\n", current_rules.c_str(), config_rules.c_str());
    delete singleton;
  }

  return GetInstance();
}

void Game::InitEverything()
{
  int icon_count = Network::GetInstance()->IsLocal() ? 4 : 5;
  LoadingScreen loading_screen(icon_count);

  Config *cfg = Config::GetInstance();
  cfg->RemoveAllObjectConfigs();

  // Disable sound during the loading of data
  bool enable_sound = cfg->GetSoundEffects();
  cfg->SetSoundEffects(false);

  Mouse::GetInstance()->Hide();

  std::cout << "o " << _("Initialisation") << std::endl;
  GameTime::GetInstance()->Reset();
  bool joining = Seat::Joining(); // a running game: its history is queued (network/seat.h)
  if (!Replay::GetConstInstance()->IsPlaying() && !joining)
    ActionHandler::GetInstance()->DropFrames(); // the last game's

  // initialize gaming data
  Replay *replay = Replay::GetInstance();
  if (replay->IsPlaying()) {
    InitGameData_RePlay();
  } else if (benching) {
    RandomSync().SetSeed(0xABADCAFE);
    bench_res.reserve(600);
    bench_res.clear();
  } else {
    replay->Init(true);

    if (Network::GetInstance()->IsGameMaster()) {
      InitGameData_NetGameMaster();
    } else if (Network::GetInstance()->IsLocal()) {
      AppWarmux::GetInstance()->video->SetWindowCaption(std::string("WarMUX ") + Constants::WARMUX_VERSION);
#ifdef __EMSCRIPTEN__
      if (web::StartSeed()) RandomSync().SetSeed(web::StartSeed());
      else
#endif
      RandomSync().InitRandom();
    }

    std::string game_mode, game_mode_objects;
    const GameMode *mode = GameMode::GetConstInstance();

    mode->ExportToString(game_mode, game_mode_objects);

    if (replay->StartRecording(mode->GetName(), game_mode, game_mode_objects))
      replay->SetSeed(RandomSync().GetSeed());
  }

  // GameMode::GetInstance()->Load(); : done in the game menu to adjust some parameters for local games
  // done in action_handler for clients

  // Camera must not shake as the started shaking time could be from a previous game:
  Camera::GetInstance()->ResetShake();

  // Load the map
  std::cout << "o " << _("Initialise map") << std::endl;
  loading_screen.StartLoading(1, "map_icon", _("Maps"));
#ifdef __EMSCRIPTEN__
  abandoning.clear();
  if (!Network::GetInstance()->IsLocal())
    web::WaitForMapPack(ActiveMap()->GetRawName()); // the master's choice: the page mounts its pack
#endif
  InitMap();

  loading_screen.StartLoading(2, "weapon_icon", _("Weapons"));
  InitWeapons();

  std::cout << "o " << _("Initialise teams") << std::endl;
  loading_screen.StartLoading(3, "team_icon", _("Teams"));
  InitTeams();

  std::cout << "o " << _("Initialise sounds") << std::endl;
  // Load teams' sound profiles
  loading_screen.StartLoading(4, "sound_icon", _("Sounds"));
  InitSounds();

  InitInterface();

  // Loading is finished, sound effects can be enabled again
  cfg->SetSoundEffects(enable_sound);

  // Waiting for others players
  if (joining) {
    Seat::Started();
  } else if (!Network::GetInstance()->IsLocal()) {
    std::cout << "o " << _("Waiting for remote players") << std::endl;
    loading_screen.StartLoading(5, "network_icon", _("Network"));
    WaitForOtherPlayers();
  }

  ActionHandler::GetInstance()->ExecFrameLessActions();
  ResetUniqueIds();

  fps->Reset();
  IgnorePendingInputEvents();

  ActionHandler::GetInstance()->ExecFrameLessActions();

  m_current_turn = 0;


  SetState(END_TURN, true); // begin with a small pause

  // Reset time at end of initialisation, so that the first player doesn't loose a few seconds.
  GameTime::GetInstance()->Reset();
  // The clock's first second counts from there, and the first turn's end
  // offers a box, as on every peer and in a replay of the game: not from the
  // time the loading took, nor as the last game left it (its first turn then
  // started a second early on a page that played before: out of sync).
  last_clock_update = 0;
  give_objbox = true;
  SetCurrentBox(NULL); // (the last game's, deleted with its objects)
  character_already_chosen = false;


  std::cout << std::endl;
  std::cout << "[ " << _("Starting a new game") << " ]" << std::endl;
}

void Game::InitGameData_RePlay()
{
  AppWarmux::GetInstance()->video->SetWindowCaption("WarMUX " + Constants::WARMUX_VERSION +
                                                    " - " + _("Replay mode"));
  RandomSync().SetSeed(Replay::GetInstance()->GetSeed());
}

void Game::InitGameData_NetGameMaster()
{
  RandomSync().InitRandom();

  SendGameMode();

  Network::GetInstance()->SetState(WNet::NETWORK_LOADING_DATA);
  Network::GetInstance()->SendNetworkState();
}

void Game::EndInitGameData_NetGameMaster()
{
  Network *net = Network::GetInstance();
  // Wait for all clients to be ready to play

  // Note that the loop also ends when there is no connected player.
  // That's important if we are connected to a dedicated server.
  while (Network::IsConnected()
         && net->GetNbPlayersWithState(Player::STATE_READY) != net->GetNbPlayersConnected()) {

    NetworkThread::Poll(); // no network thread on the web
    ActionHandler::GetInstance()->ExecFrameLessActions();
    SDL_Delay(200);
  }

  // Before playing we should check that init phase happens correctly on all clients
  Action a(Action::ACTION_NETWORK_CHECK_PHASE1);
  net->SendActionToAll(a);

  // Note that the loop also ends when there is no connected player.
  // That's important if we are connected to a dedicated server.
  while (Network::IsConnected()
         && net->GetNbPlayersWithState(Player::STATE_CHECKED) != net->GetNbPlayersConnected()) {

    NetworkThread::Poll(); // no network thread on the web
    ActionHandler::GetInstance()->ExecFrameLessActions();
    SDL_Delay(200);
  }

  // Let's play !
  net->SetState(WNet::NETWORK_PLAYING);
  net->SendNetworkState();
}

void Game::EndInitGameData_NetClient()
{
  Network *net = Network::GetInstance();
  // Tells server that client is ready
  net->SetState(WNet::NETWORK_READY_TO_PLAY);
  net->SendNetworkState();

  // Waiting for other clients
  std::cout << net->GetState() << " : Waiting for people over the network" << std::endl;

  while (Network::IsConnected()
         && !net->IsGameMaster()
         && net->GetState() == WNet::NETWORK_READY_TO_PLAY)
  {
    NetworkThread::Poll(); // no network thread on the web
    ActionHandler::GetInstance()->ExecFrameLessActions();
    SDL_Delay(100);
  }
}

void Game::InitWeapons()
{
  if (current_mode != GameMode::GetRef().GetName()) {
    weapons_list = NULL;
    current_mode = GameMode::GetRef().GetName();
  }

  if (!weapons_list) {
    weapons_list = GameMode::GetInstance()->GetWeaponsList();
  }
}

void Game::InitMap()
{
  GetWorld().Reset();
  ObjectsList::GetRef().PlaceBarrels();
  Wind::GetRef().ChooseRandomVal();
}

void Game::InitTeams()
{
  // Check the number of teams (one is a network match its host started alone: AwaitsRivals)
  size_t teams = GetTeamsList().playing_list.size();
  if (!teams || (teams < 2 && Network::GetInstance()->IsLocal() && !Replay::GetConstInstance()->IsPlaying()))
    Error(_("You need at least two valid teams!"));
  ASSERT (GetTeamsList().playing_list.size() <= GameMode::GetInstance()->max_teams);

  // Load the teams
  ASSERT(weapons_list); // weapons must be initialized before the teams
  GetTeamsList().LoadGamingData(weapons_list);

  GetTeamsList().InitEnergy();

  // Randomize first player
  GetTeamsList().RandomizeFirstPlayer();

  // First "selection" of a weapon -> fix bug 6576
  ActiveTeam().AccessWeapon().Select();

  FOR_ALL_CHARACTERS(team, character)
    character->ResetDamageStats();

  ObjectsList::GetRef().PlaceMines();
}

void Game::InitSounds()
{
  FOR_EACH_TEAM(team)
    if ((*team)->GetSoundProfile() != "default")
      JukeBox::GetInstance()->LoadXML((**team).GetSoundProfile()) ;
}

void Game::InitInterface()
{
  CharacterCursor::GetInstance()->Reset();
  Keyboard::GetInstance()->Reset();

  Interface::GetInstance()->Reset();
  GameMessages::GetInstance()->Reset();

  ParticleEngine::Load();

  Mouse::GetInstance()->SetPointer(Mouse::POINTER_SELECT);
  Mouse::GetInstance()->CenterPointer();
  chatsession.Clear();
  Camera::GetInstance()->Reset();
}

void Game::WaitForOtherPlayers()
{
  if (Network::GetInstance()->IsGameMaster()) {
    EndInitGameData_NetGameMaster();
  } else {
    EndInitGameData_NetClient();

    // We have been elected as game master (the previous one has been disconnected)
    if (Network::GetInstance()->IsGameMaster())
      EndInitGameData_NetGameMaster();
  }
}

void Game::DisplayError(const std::string &msg)
{
  JukeBox::GetInstance()->Play("default", "menu/error");

  std::cerr << msg << std::endl;

  Question question(Question::WARNING);
  question.Set(msg, true, 0);
  GameTime::GetInstance()->SetWaitingForUser(true);
  question.Ask();
  GameTime::GetInstance()->SetWaitingForUser(false);
}

uint Game::Start(bool bench)
{
  benching = bench;
  inGame = true;

  Keyboard::GetInstance()->Reset();
  Joystick::GetInstance()->Reset();

  bool game_finished = true;

  InfoMapBasicAccessor *basic = ActiveMap()->LoadBasicInfo();
  if (basic) {
    InitEverything();
    JukeBox::GetInstance()->PlayMusic(basic->ReadMusicPlaylist());

    game_finished = Run();

    MSG_DEBUG("game", "End of game_loop.Run()" );
    JukeBox::GetInstance()->StopAll();
  } else {
    fprintf(stderr, "Couldn't load map\n");
  }

  UnloadDatas(game_finished);

  Mouse::GetInstance()->SetPointer(Mouse::POINTER_STANDARD);
#ifdef __EMSCRIPTEN__
  // On the web the page plays the menu music (web/src/sound.ts): the level's
  // stops here, the one way out of every game (quit, game over, a network
  // game left), also a track still on its way (JukeBox::MusicArrived).
  JukeBox::GetInstance()->StopMusic();
#else
  JukeBox::GetInstance()->PlayMusic("menu");
#endif

  benching = false;
  inGame = false;
  return (ask_for_end) ? 0 : fps->GetTotalFrames();
}

void Game::UnloadDatas(bool game_finished) const
{
  GetWorld().FreeMem();
  ActiveMap()->FreeData();
  ObjectsList::GetRef().FreeMem();
  ParticleEngine::Stop();

  if (!Network::IsConnected() || !game_finished) {
    // Fix bug #10613: ensure all teams are reseted as local teams
    FOR_EACH_TEAM(team)
      (*team)->SetDefaultPlayingConfig();
  }

  if (Network::IsConnected()) {
    if (!game_finished) {
      // the user has asked for the end of game
      // if it's a network game, it's time to disconnect!!
      Network::Disconnect();

      // Fix bug #10613: ensure all teams are reseted as local teams
      FOR_EACH_TEAM(team)
        (*team)->SetDefaultPlayingConfig();
    }
    // else: we will start a new round!
  } else {

    // Fix bug #10613: ensure all teams are reseted as local teams
    FOR_EACH_TEAM(team)
      (*team)->SetDefaultPlayingConfig();
  }

  GetTeamsList().UnloadGamingData();

  JukeBox::GetInstance()->StopAll();
}

// ####################################################################

uint Game::last_unique_id = 0;

std::string Game::GetUniqueId()
{
  char buffer[16];
  snprintf(buffer, 16, "%#x", last_unique_id);
  last_unique_id++;
  return std::string(buffer);
}

// ####################################################################


Game::Game()
  : state(PLAYING)
  , give_objbox(true)
  , last_clock_update(0)
  , isGameLaunched(false)
  , inGame(false)
  , current_ObjBox(NULL)
  , ask_for_menu(false)
  , ask_for_help_menu(false)
  , ask_for_end(false)
  , request_pause(NO_REQUEST)
  , request_speed(ZERO)
  , request_time(0)
  , fps(new FramePerSecond())
  , spectator_window_start(0)
  , spectator_min_queued(0)
  , spectator_calm_seconds(0)
  , catch_up_start(0)
  , catch_up_frames(0)
  , character_already_chosen(false)
  , m_current_turn(0)
  , waiting_for_network_text("Waiting for turn master")
  , weapons_list(NULL)
{ }

Game::~Game()
{
  if (fps)
    delete fps;
}

// ####################################################################
// ####################################################################

// ignore all pending events
// useful after loading screen
void Game::IgnorePendingInputEvents()
{
  SDL_Event evnt;
  while (SDL_PollEvent(&evnt)) { ; }
}

void Game::RefreshInput()
{
  // Poll and treat keyboard and mouse events
  SDL_Event evnt;
  while (SDL_PollEvent(&evnt)) {

    // Emergency exit
    if (evnt.type == SDL_KEYDOWN && evnt.key.keysym.sym == SDLK_ESCAPE && (SDL_GetModState() & KMOD_CTRL))
      AppWarmux::EmergencyExit();

    if (evnt.type == SDL_QUIT) {
      std::cout << "SDL_QUIT received ===> exit TODO" << std::endl;
      UserAsksForMenu();
      std::cout << _("END OF GAME") << std::endl;
      return;
    }

    // Inactive event
    if (AppWarmux::GetInstance()->CheckInactive(evnt))
      continue;

    if (benching) {
      // Handle at least keyboard event - most will be ignored
      if (SDL_KEYDOWN==evnt.type && SDLK_ESCAPE==evnt.key.keysym.sym) {
        ask_for_end = true;
      }
    } else {
      // Mouse event
      if (Mouse::GetInstance()->HandleEvent(evnt))
        continue;

      // Keyboard event
      Keyboard::GetInstance()->HandleKeyEvent(evnt);
      // Joystick event
      Joystick::GetInstance()->HandleKeyEvent(evnt);
    }
  }

  // Keyboard, Joystick and mouse refresh
  if (!benching)
    Mouse::GetInstance()->Refresh();
  GameMessages::GetInstance()->Refresh();

  if (!IsGameFinished())
    Camera::GetInstance()->Refresh(benching);
}

// ####################################################################
// ####################################################################

void Game::SetCharacterChosen(bool chosen)
{
  if (character_already_chosen == chosen)
    return;

  character_already_chosen = chosen;
  if (chosen) {
    CharacterCursor::GetInstance()->Hide();
  }
}

void Game::RefreshObject() const
{
  FOR_ALL_CHARACTERS(team,character)
    character->Refresh();

  // Recompute energy of each team
  FOR_EACH_TEAM(team)
    (*team)->Refresh();
  GetTeamsList().RefreshEnergy();

  ActiveTeam().AccessWeapon().Manage();
  ObjectsList::GetRef().Refresh();
  ParticleEngine::Refresh();
  CharacterCursor::GetInstance()->Refresh();
}

void Game::DrawWorld()
{
  // Draw the sky
  StatStart("GameDraw:sky");
  GetWorld().DrawSky();
  StatStop("GameDraw:sky");

  // Draw the map
  StatStart("GameDraw:world");
  GetWorld().Draw();
  StatStop("GameDraw:world");

  // Draw objects
  StatStart("GameDraw:objects");
  web::SceneLayer(web::LAYER_OBJECTS, web::Z_OBJECTS);
  ObjectsList::GetRef().Draw();
  ParticleEngine::Draw(true);
  StatStart("GameDraw:objects");

  // Draw the characters in 2 steps:
  // 1) draw names
  // 2) draw characters
  // It allows to have characters in front of names
  StatStart("GameDraw:characters");
  web::SceneLayer(web::LAYER_LABELS, web::Z_OBJECTS);
  FOR_ALL_CHARACTERS(team, character)
    if (!character->IsActiveCharacter())
      character->DrawName();
  web::SceneLayer(web::LAYER_OBJECTS, web::Z_OBJECTS);

  FOR_ALL_CHARACTERS(team, character)
    if (!character->IsActiveCharacter())
      character->Draw();

  StatStart("GameDraw:particles_behind_active_character");
  ParticleEngine::Draw(false);
  StatStop("GameDraw:particles_behind_active_character");

  StatStart("GameDraw:active_character");
  ActiveCharacter().Draw();
  web::SceneLayer(web::LAYER_LABELS, web::Z_OBJECTS);
  ActiveCharacter().DrawName();
  web::SceneLayer(web::LAYER_OBJECTS, web::Z_OBJECTS);
  StatStop("GameDraw:active_character");
  StatStop("GameDraw:characters");

  // Draw arrow on top of character
  StatStart("GameDraw:arrow_character");
  CharacterCursor::GetInstance()->Draw();
  StatStop("GameDraw:arrow_character");

  // Draw waters
  StatStart("GameDraw:water");
  web::SceneLayer(web::LAYER_WATER, web::Z_WATER);
  GetWorld().DrawWater();
  StatStop("GameDraw:water");
}

void Game::Draw()
{
  web::SceneBegin(); // the page may render the world (web/scene.h)

#ifdef __EMSCRIPTEN__
  const bool text = web::Abacus(); // the page writes it instead (web/text.h)
#else
  const bool text = false;
#endif
  if (text)
    GetWorld().SkipDrawing();
  else
    DrawWorld();

#ifdef __EMSCRIPTEN__
  // Out of replays the page draws everything in screen space (web/overlay.cpp)
  const bool page_ui = Interface::GetInstance()->WebHud();
#else
  const bool page_ui = false;
#endif

  // Draw optionals
  StatStart("GameDraw:fps_and_map_author_name");
  web::SceneLayer(web::LAYER_INTERFACE, web::Z_INTERFACE);
  if (!page_ui)
    GetWorld().DrawAuthorName();
  StatStop("GameDraw:fps_and_map_author_name");

  StatStop("GameDraw:other");

  // Draw the interface (current team information, weapon ammo)
  StatStart("GameDraw:interface");
  Interface::GetInstance()->Draw();
  StatStop("GameDraw:interface");


  // Draw game messages
  StatStart("GameDraw::game_messages");
  if (!page_ui)
    GameMessages::GetInstance()->Draw();
  StatStop("GameDraw::game_messages");

  // Draw fps counter, even if over the minimap
  if (!page_ui)
    fps->Draw();
  if (benching) {
    float avg = fps->GetLastValue();
    if (avg > 0.0) {
      bench_res.push_back(std::make_pair(GameTime::GetInstance()->Read()/1000.0f, avg));
    }
  }

  // Draw MsgBox for chat network
  if (Network::GetInstance()->IsConnected() || Replay::GetConstInstance()->IsPlaying()) {
    StatStart("GameDraw:chatsession");
    chatsession.Show(!page_ui);
    StatStop("GameDraw:chatsession");
  }

  if (GameTime::GetInstance()->GetMSWaitingForNetwork() > MAX_WAIT_TIME_WITHOUT_MESSAGE_IN_MS) {
    Point2i pos = GetMainWindow().GetSize()/2;
    std::string text = Format(_("Waiting for %s"), ActiveTeam().GetPlayerName().c_str());
    waiting_for_network_text.SetText(text);
    if (!page_ui)
      waiting_for_network_text.DrawCenter(pos);
  }
#ifdef __EMSCRIPTEN__
  else
    waiting_for_network_text.SetText("");
#endif

#ifdef __EMSCRIPTEN__
  web::ReportFrame(); // the page's labels, minimap and strength bar
  if (text) web::ReportText(); // (after: placed and dressed by that frame's data)
#endif
  web::SceneEnd();

  // Add one frame to the fps counter ;-)
  fps->AddOneFrame();

  // Draw the mouse pointer
  StatStart("GameDraw:mouse_pointer");
  Mouse::GetInstance()->Draw();
  StatStart("GameDraw:mouse_pointer");
}

void Game::CallDraw()
{
  // Draw things as they are between the last two steps (render interpolation)
  GameTime *time = GameTime::GetInstance();
  uint random_state = RandomSync().GetSeed();
  time->SetDrawing(true);
  Camera::GetInstance()->SetDrawing(true);
  Draw();
  Camera::GetInstance()->SetDrawing(false);
  time->SetDrawing(false);
  ASSERT(RandomSync().GetSeed() == random_state); // drawing must not change the simulation
#ifdef __EMSCRIPTEN__
  // Game time shown by this frame, for playback pacing measurements
  EM_ASM({ Module.gameTime = $0; }, time->Read() - time->GetDelta() * (1 - time->GetDrawAlpha()));
#endif

  StatStart("GameDraw:flip()");
  AppWarmux::GetInstance()->video->Flip();
  StatStop("GameDraw:flip()");
  // How many frame by seconds ?
  fps->Refresh();
}

void Game::PingClient() const
{
  Action * a = new Action(Action::ACTION_NETWORK_PING);
  ActionHandler::GetInstance()->NewAction(a);
}

// ####################################################################
// ####################################################################

bool Game::Run()
{
  bool game_finished = false;
  isGameLaunched = true;

  // Reset some requests
  request_time = 0;
  request_speed = fast_forward ? Double(fast_forward) : ZERO;

  Away::Reset(true);
  Join::Reset();
  lone_start = RemainingGroups() <= 1; // a network host started alone (AwaitsRivals)
#ifdef __EMSCRIPTEN__
  web::GameStarted();
#endif
  // loop until game is finished
  do {
    ask_for_menu = false;
    ask_for_help_menu = false;
    ask_for_end = false;
    MainLoop();

    // A replay ends with its actions; paused, it waits at its end (a debug snapshot's frame)
    if (Replay::GetConstInstance()->IsPlaying() && ActionHandler::GetConstInstance()->IsEmpty()
        && !GameTime::GetConstInstance()->IsPaused())
      break;

    if (ask_for_end) {
      break;
    }

#ifdef __EMSCRIPTEN__
    // A client without its server (it left, or the network failed): nobody
    // drives the frames any more, once those it sent have run. When the room
    // goes on under an heir, the heir hosts the game as it runs and the
    // others come back to it (network/seat.h); else the page says so and
    // leaves, or shows the standings and the lobby of its host, back.
    if (Network::GetInstance()->IsClient() && !Network::IsConnected()
        && !ActionHandler::GetInstance()->GetQueuedFrames()) {
      int migration = web::HostMigration();
      if (migration == 2 && web::HostAgain())
        continue;
      if (migration == 3)
        web::GameOver();
      break;
    }
    // A host whose room went to another while its page was frozen: it rejoins
    // it as a player (web::RunNetworkGame), its seat and teams kept there.
    if (Network::GetInstance()->IsServer() && web::Replaced())
      break;
    // Out of sync: it takes the match again from its host (web::Resync)
    if (Network::GetInstance()->IsClient() && web::Resyncing())
      break;
    // The host restarts the match: every page ends it, its lobby starts the next (web::Restart)
    if (web::Restarting())
      break;
#endif

    if (ask_for_menu && MenuQuitPause())
      break;

    if (ask_for_help_menu) {
      MenuHelpPause();
    }
  } while(!IsGameFinished());

  // the game is finished but we won't go at the results screen too fast!
  if (IsGameFinished()) {
    EndOfGame();
    game_finished = true;
  }
#ifdef __EMSCRIPTEN__
  // A restart is a round over, without its results: the network stays, its lobby starts the next
  bool restarting = web::Restarting() && Network::IsConnected();
  game_finished = game_finished || restarting;
#else
  const bool restarting = false;
#endif
  // Our last frames, still in a pack: peers need them to finish the game too.
  if (Network::GetInstance()->IsConnected())
    Network::GetInstance()->SendFramesPack();
  EndCatchUp();
  Away::Reset(false);
  Join::Reset();

  isGameLaunched = false;

  // * When debug is disabled : only show the result menu if game
  //   have 'regularly' finished (only one survivor or timeout reached)
  // * When debug is disabled : still show the result menu everytime the game
  //   is quit during local games (so we can still the result menu often).
  // For network game only, show the result if the game is regularly finished
  // (elsewise when someone quits the game before the end, it appears
  // as disconnected only when if finishes viewing the result menu)
#ifndef DEBUG
  if (game_finished && !restarting)
#else
  if ((game_finished || Network::GetInstance()->IsLocal()) && !restarting)
#endif
    MessageEndOfGame();

  return game_finished;
}

bool Game::HasBeenNetworkDisconnected() const
{
  const Network* net = Network::GetInstance();
  return !net->IsLocal() && !net->GetNbPlayersConnected();
}

void Game::MessageEndOfGame() const
{
  bool disconnected = HasBeenNetworkDisconnected();
#ifdef __EMSCRIPTEN__
  // A server alone was not disconnected: the others left (the page said so, web::PeerLeft).
  if (Network::GetInstance()->IsServer())
    disconnected = false;
#endif

  if (disconnected) {
    Question question(Question::WARNING);
    question.Set(_("The game was interrupted because you got disconnected."), true, 0);
    question.Ask();
  }

  Mouse::GetInstance()->SetPointer(Mouse::POINTER_STANDARD);

  JukeBox::GetInstance()->StopAll();

  extern bool quit_game;
#ifdef __EMSCRIPTEN__
  web::GameOver(); // the web UI shows the results
#else
  if (!benching && !ask_for_end && !quit_game) {
    std::vector<TeamResults*>* results_list = TeamResults::createAllResults();
    ResultsMenu menu(*results_list, disconnected);
    menu.Run();
    TeamResults::deleteAllResults(results_list);
  }
#endif

  Replay *replay = Replay::GetInstance();
  if (replay->IsRecording()) {
    replay->StopRecording();
    replay->DeInit();
  }
}


void Game::MainLoop()
{
  GameTime      *time   = GameTime::GetInstance();
  Replay        *replay = Replay::GetInstance();
  ActionHandler *ah     = ActionHandler::GetInstance();

#ifdef __EMSCRIPTEN__
  NetworkThread::Poll(); // no network thread on the web
#endif

  // One time honouring of the pause request - check GameTime::IsPaused to get the state
  if (request_pause == START_PAUSE) {
    time->SetPause(true);
    request_pause = NO_REQUEST;
  } else if (request_pause == END_PAUSE) {
    time->SetPause(false);
    request_pause = NO_REQUEST;
  }
  if (request_speed.IsNotZero()) {
    time->SetSpeed(request_speed);
    request_speed = ZERO;
  }
  if (request_time) {
    uint start_skip = SDL_GetTicks();
    JukeBox::GetInstance()->End();

    while (time->Read() < request_time && !IsGameFinished()) {
      uint now     = SDL_GetTicks();
      bool refresh = false;

      // If more than 1s has passed, then refresh
      if (now - start_skip > 1000) {
        refresh    = true;
        start_skip = now;
      }

      time->Resynch(time->GetDelta()); // the skipped steps are due now (CanBeIncreased)
      time->Increase();

      // Refresh clock value
      RefreshClock();

      if (refresh)
        RefreshInput();

      // For example the switch of characters can make it necessary to rebuild the body.
      // If no cacluate frame action is scheduled the frame calculation will be skipped
      // and the bodies don't get build.
      // As the draw method needs builded characters we need to build here
      FOR_ALL_CHARACTERS(team,character) {
        character->GetBody()->Build();
        character->GetBody()->RefreshSprites();
      }

      ah->ExecFrameLessActions();

      bool actions_executed = ah->ExecActionsForOneFrame();
      ASSERT(actions_executed);

      if (actions_executed) {
        RefreshObject();

        // Refresh the map
        GetWorld().Refresh();

        // Build the characters if necessary so that it does not need to happen while drawing.
        // The build can become necessary again when for example weapons change the movement.
        FOR_ALL_CHARACTERS(team,character) {
          character->GetBody()->Build();
          character->GetBody()->RefreshSprites();
        }
      }

      // Avoid freeze
      if (refresh)
        CallDraw();
    }
    JukeBox::GetInstance()->Init();

    // There has been a drift between the actual time and simulated one
    time->Resynch();
    request_time = 0;
    return;
  }

  // Generally linked to replay: do minimal refresh
  if (replay->IsPlaying() && time->IsPaused()) {
    RefreshInput();
    CallDraw();
    return;
  }

  // Steps a spectator's catch-up owes are due now
  uint owed = 0;
  bool online = !Network::GetInstance()->IsLocal() && !replay->IsPlaying(); // (a client may run what its lost host sent)
  if (online)
    owed = PaceSpectator(!Network::GetInstance()->IsTurnMaster());
  if (owed)
    time->Resynch(owed * time->GetDelta());

  // Fixed-length simulation steps catch up with real time, whatever the display
  // rate, then one frame is drawn (interpolated between the last two steps) and
  // presented at the display's pace (vsync / requestAnimationFrame).
#ifdef __EMSCRIPTEN__
  const uint catch_up = web::Toaster() ? TOASTER_STEPS_PER_FRAME : MAX_STEPS_PER_FRAME;
#else
  const uint catch_up = MAX_STEPS_PER_FRAME;
#endif
  uint max_steps = force_refresh ? 1 : catch_up * (fast_forward ? fast_forward : 1) + owed;
  uint deadline = SDL_GetTicks() + CATCH_UP_FRAME_MS;
  for (uint steps = 0; steps < max_steps && !time->IsWaitingForUser() && SDL_GetTicks() < deadline; steps++) {
    if (!time->IsWaitingForNetwork() && !time->CanBeIncreased())
      break;
    if (!Step())
      break; // waiting for the network: try again next frame
  }
  if (online)
    SpectatorStepped(!Network::GetInstance()->IsTurnMaster());
  // Too slow to keep up: slow the game down rather than fall further behind
  if (!time->IsWaiting() && time->CanBeIncreased())
    time->Resynch();

  StatStart("Game:Draw()");
  CallDraw();
  StatStop("Game:Draw()");
}

// Spectators of an online game get the turn master's frames in bursts (packs,
// network jitter). Their clock stops whenever the next frame is missing (see
// GameTime::SetWaitingForNetwork), which delays playback just enough to absorb
// the arrival jitter seen so far: never a jump, at worst a short freeze. To shed
// delay no longer needed, the clock runs 10% fast once more than
// SPECTATOR_SPARE_FRAMES stayed queued for 3 seconds in a row.
// A spectator far behind (its page was hidden, or frozen) warps back to the
// present instead: what is queued beyond the spare frames plays out within
// CATCH_UP_MS, fast at first, then easing into normal speed. The lag shrinks
// as (1 - t/CATCH_UP_MS)², so the speed falls linearly to 1x. Only the pace
// changes (steps per drawn frame), never the steps: peers stay in sync.
// Returns the steps owed to the warp now, beyond the clock's.
uint Game::PaceSpectator(bool spectating)
{
  uint queued = spectating ? ActionHandler::GetInstance()->GetQueuedFrames() : 0;
  uint now = SDL_GetTicks();
  if (now - spectator_window_start >= 1000) {
    spectator_calm_seconds = (spectator_min_queued > SPECTATOR_SPARE_FRAMES) ? spectator_calm_seconds + 1 : 0;
    spectator_min_queued = UINT_MAX;
    spectator_window_start = now;
  }
  bool drain = spectator_calm_seconds >= 3 && queued > SPECTATOR_SPARE_FRAMES;
  Double speed = drain ? Double(1.1) : ONE;
  if (GameTime::GetInstance()->GetSpeed() != speed)
    GameTime::GetInstance()->SetSpeed(speed);

  if (!catch_up_frames && queued >= CATCH_UP_MIN_FRAMES) {
    catch_up_start = now;
    catch_up_frames = queued - SPECTATOR_SPARE_FRAMES;
  }
  if (queued <= SPECTATOR_SPARE_FRAMES || !catch_up_frames)
    return 0;
  float left = 1 - std::min((now - catch_up_start) / float(CATCH_UP_MS), 1.f);
  uint lag = catch_up_frames * left * left;
  // Effects only at under twice the normal speed (2 x lag / time left > 1)
  JukeBox::GetInstance()->SetQuiet(2 * catch_up_frames * GameTime::GetInstance()->GetDelta() * left > CATCH_UP_MS);
  return queued > SPECTATOR_SPARE_FRAMES + lag ? queued - SPECTATOR_SPARE_FRAMES - lag : 0;
}

// After a frame's steps. Frames keep arriving between two drawn frames, the
// more the slower the page draws (5 to 15 at 100 to 300 ms a frame), so what
// is left now, not what was queued before the steps, says how far behind the
// spectator stays: whether it caught up, and whether it stays calm.
void Game::SpectatorStepped(bool spectating)
{
  uint left = spectating ? ActionHandler::GetInstance()->GetQueuedFrames() : 0;
  spectator_min_queued = std::min(spectator_min_queued, left);
  if (left <= SPECTATOR_SPARE_FRAMES) // caught up (or its own turn came)
    EndCatchUp();
}

void Game::EndCatchUp()
{
  if (catch_up_frames)
    std::cout << "Caught up " << catch_up_frames * GameTime::GetInstance()->GetDelta() << " ms of play in "
              << SDL_GetTicks() - catch_up_start << " ms" << std::endl;
  catch_up_frames = 0;
  JukeBox::GetInstance()->SetQuiet(false);
}

#ifdef WMX_LOG
// Digest of the simulation state, to check determinism (-d game.statehash)
static uint StateHash()
{
  uint h = RandomSync().GetSeed();
  const auto mix = [&h](int64_t v) { h = (h ^ (uint)v) * 16777619u; };
  FOR_ALL_CHARACTERS(team, character) {
    mix(character->GetPhysX().intValue);
    mix(character->GetPhysY().intValue);
    mix(character->GetEnergy());
  }
  for (const PhysicalObj *obj : ObjectsList::GetRef()) {
    mix(obj->GetPhysX().intValue);
    mix(obj->GetPhysY().intValue);
  }
  return h;
}
#endif

// One simulation step; false while waiting for the network to provide it.
bool Game::Step()
{
  GameTime      *time   = GameTime::GetInstance();
  Replay        *replay = Replay::GetInstance();
  ActionHandler *ah     = ActionHandler::GetInstance();
  Network       *net    = Network::GetInstance();

  // If we are waiting for the network then we have already done those steps.
  if (!time->IsWaitingForNetwork()) {
    time->Increase();

    // Refresh clock value
    RefreshClock();

    // For example the switch of characters can make it necessary to rebuild the body.
    // If no cacluate frame action is sheduled the frame calculation will be skipped
    // and the bodies don't get build.
    // As the draw method needs builded characters we need to build here
    FOR_ALL_CHARACTERS(team,character) {
      character->GetBody()->Build();
      character->GetBody()->RefreshSprites();
    }

    if (!replay->IsPlaying() && net->IsTurnMaster()) {
      if (!net->HasPendingFrames()) {
      // The action which verifies the random seed must be the first action scheduled!
      // Otherwise the following could happen:
      // 1. Action C gets scheduled which draws values from the random source.
      // 2. Action V gets scheduled which verifies that random seed is X.
      // 3. Action C gets executed: As a result the random seed has changed to another value Y.
      // 4. Action V gets executed: It fails as the random seed is no longer X but Y.
        RandomSync().Verify();

#ifdef DEBUG
        ah->NewAction( new Action(Action::ACTION_TIME_VERIFY_SYNC, time->Read()) );
#endif
      }
    }

    if (time->Read() % 4096 == 20 && net->IsGameMaster())
      PingClient();
  }
  StatStart("Game:RefreshInput()");
  RefreshInput();
  ah->ReleaseHeld();
  StatStop("Game:RefreshInput()");
  AIMind::Get().Refresh();
  ActiveTeam().RefreshAI();
  ah->ExecFrameLessActions();
#ifdef __EMSCRIPTEN__
  AbandonLeftTeams();
#endif
  Away::Poll();
  Join::Poll();

  // The turn master waits for away players (network/away.h): no frame, so
  // nobody's clock runs; its news (who sits out, who is back) go in the next.
  bool is_turn_master = net->IsTurnMaster();
  bool holding = is_turn_master && Away::Holds();
  if (is_turn_master) {
    Away::Drive();
    Join::Drive();
  }
  if (is_turn_master && !holding) {
    time->SetWaitingForNetwork(false);
    Action *a = new Action(Action::ACTION_GAME_CALCULATE_FRAME);
    ah->NewAction(a);
  }
  bool actions_executed = ah->ExecActionsForOneFrame();
  ASSERT(actions_executed || !is_turn_master || holding);
  time->SetWaitingForNetwork(!actions_executed);

  if (actions_executed) {
    StatStart("Game:RefreshObject()");
    RefreshObject();
    StatStop("Game:RefreshObject()");

    // Refresh the map
    GetWorld().Refresh();

    // Build the characters if necessary so that it does not need to happen while drawing.
    // The build can become necessary again when for example weapons change the movement.
    FOR_ALL_CHARACTERS(team,character) {
      character->GetBody()->Build();
      character->GetBody()->RefreshSprites();
    }
    MSG_DEBUG("game.statehash", "%u %08x", time->Read(), StateHash());
  } else {
#ifndef __EMSCRIPTEN__ // the web's game master removes them in step for all (AbandonLeftTeams)
    // Do we wait for a player who has left?
    if (ActiveTeam().IsAbandoned()) {
      const std::string & team_id = ActiveTeam().GetId();
      GetTeamsList().DelTeam(team_id);
      if (net->network_menu)
        net->network_menu->DelTeamCallback(team_id);
    }
#endif
  }

  return actions_executed;
}

#ifdef __EMSCRIPTEN__
// The teams of players who left (abandoned when their connection closed) are
// removed by the runner (network/away.h: the game master, unless it is away)
// at one frame for every peer: an action in the frame stream, sent while it
// drives the frames (one of its teams plays), or once the turn of a left team
// stalls, which it then takes over. Their characters die, so the game goes on
// without them, or ends. Those kept for the AI (Away::Keeps) play on instead.
void Game::AbandonLeftTeams()
{
  Network* net = Network::GetInstance();
  if (net->IsLocal() || Replay::GetConstInstance()->IsPlaying() || !Away::Runs())
    return;
  bool stalled = ActiveTeam().IsAbandoned() && ActiveTeam().IsRemote() && !Away::Keeps(ActiveTeam().GetId());
  if (!ActiveTeam().IsLocal() && !stalled)
    return; // another player drives the frames: wait for our turn or theirs to stall
  FOR_EACH_TEAM(team) {
    if (!(*team)->IsAbandoned() || !(*team)->NbAliveCharacter() || abandoning.count((*team)->GetId())
        || Away::Keeps((*team)->GetId()))
      continue;
    abandoning.insert((*team)->GetId());
    if (stalled && *team == &ActiveTeam())
      (*team)->SetRemote(false); // the game master plays its turn's end
    Action* a = new Action(Action::ACTION_GAME_ABANDON_TEAM);
    a->Push((*team)->GetId());
    ActionHandler::GetInstance()->NewAction(a);
  }
}
#endif

bool Game::NewBox()
{
  uint nbr_teams = GetTeamsList().playing_list.size();
  if (nbr_teams <= 1) {
    MSG_DEBUG("box", "There is less than 2 teams in the game");
    return false;
  }

  // if started with "-d box", get one box per turn
  if (!IsLOGGING("box") || Network::IsConnected()) {
    Double boxDropProbability = (1 - pow(.5, 1.0 / nbr_teams));
    MSG_DEBUG("random.get", "Game::NewBox(...) drop box?");
    Double randValue = RandomSync().GetDouble();
    if (randValue > boxDropProbability) {
      return false;
    }
  }

  // Type of box : 1 = MedKit, 2 = Bonus Box.
  ObjBox * box;
  MSG_DEBUG("random.get", "Game::NewBox(...) box type?");
  if (RandomSync().GetBool()) {
    box = new Medkit();
  } else {
    box = new BonusBox(weapons_list->GetRandomWeaponToDrop());
  }
  // Randomize container
  box->Randomize();

  if (!box->PutRandomly(true, 20.0, true)) {
    MSG_DEBUG("box", "Missed to put a box");
    delete box;
    return false;
  }

  ObjectsList::GetRef().AddObject(box);
  Camera::GetInstance()->FollowObject(box);
  GameMessages::GetInstance()->Add(_("It's a present!"), white_color);
  SetCurrentBox(box);

  return true;
}

// The turn master drops the box by an action of the next frame, as any
// other: run in the middle of a frame (a peer's request), a drop of its own
// would land a frame before the others' (its pack of frames goes first).
void Game::RequestBonusBoxDrop()
{
  if (!GetCurrentBox())
    return;
  if (Network::GetInstance()->IsTurnMaster())
    ActionHandler::GetInstance()->NewAction(new Action(Action::ACTION_DROP_BONUS_BOX));
  else
    Network::GetInstance()->SendActionToAll(Action(Action::ACTION_REQUEST_BONUS_BOX_DROP));
}

void Game::SetState(game_loop_state_t new_state, bool begin_game)
{
  // already in good state, nothing to do
  if ((state == new_state) && !begin_game) return;

  MSG_DEBUG("game", "Ask for state %d", new_state);

  state = new_state;
#ifdef __EMSCRIPTEN__
  if (state == PLAYING && Network::GetInstance()->IsServer() && !Replay::GetConstInstance()->IsPlaying())
    static_cast<const NetworkServer*>(Network::GetInstance())->Keep();
#endif

  Interface *interf = Interface::GetInstance();
  interf->weapons_menu.Hide();

  switch (state) {
  // Beginning of a new turn:
  case PLAYING:
    Join::Apply(); // the teams named to join come in, before the next team is picked
    __SetState_PLAYING();
    break;

  // The character has shot, but can still move
  case HAS_PLAYED:
    __SetState_HAS_PLAYED();
    break;

  // Little pause at the end of the turn
  case END_TURN:
    __SetState_END_TURN();
    m_current_turn++;
    break;
  }
}

PhysicalObj* Game::GetMovingObject() const
{
  if (!ActiveCharacter().IsImmobile()) {
    MSG_DEBUG("game.endofturn", "Active character (%s) is not ready", ActiveCharacter().GetName().c_str());
    return &ActiveCharacter();
  }

  FOR_ALL_CHARACTERS(team,character) {
    if (!character->IsImmobile() && !character->IsGhost()) {
      MSG_DEBUG("game.endofturn", "Character (%s) is not ready", character->GetName().c_str());
      return &(*character);
    }
  }

  FOR_EACH_OBJECT(object) {
    if (!(*object)->IsImmobile()) {
      MSG_DEBUG("game.endofturn", "Object (%s) is moving", (*object)->GetName().c_str());
      return (*object);
    }
  }

  PhysicalObj *obj = ParticleEngine::IsSomethingMoving();
  if (obj) {
    MSG_DEBUG("game.endofturn", "ParticleEngine (%s) is moving", obj->GetName().c_str());
    return obj;
  }
  return NULL;
}

bool Game::IsAnythingMoving() const
{
  // Is the weapon still active or an object still moving ??
  if (ActiveTeam().GetWeapon().IsOnCooldownFromShot()) {
    MSG_DEBUG("game.endofturn", "Weapon %s is still active", ActiveTeam().GetWeapon().GetName().c_str());
    return true;
  }

  if (GetMovingObject())
    return true;
  return false;
}

// Signal death of a character
void Game::SignalCharacterDeath(const Character *character, const Character* killer)
{
  std::string txt;

  ASSERT(IsGameLaunched());

  if (ActiveTeam().GetWeaponType() == Weapon::WEAPON_BASEBALL
      && killer != character) {
    txt = Format(_("What a beautiful homerun! %s from %s team is in another world..."),
                 character->GetName().c_str(),
                 character->GetTeam().GetName().c_str());

    JukeBox::GetInstance()->Play(ActiveTeam().GetSoundProfile(), "weapon/baseball_homerun");

  } else if (character->IsGhost()) {
    txt = Format(_("%s from %s team has fallen off the map!"),
                 character->GetName().c_str(),
                 character->GetTeam().GetName().c_str());
    JukeBox::GetInstance()->Play(ActiveTeam().GetSoundProfile(), "out");

  } else if (character->IsDrowned() ) {
    txt = Format(_("%s from %s team has fallen into the water!"),
                 character->GetName().c_str(),
                 character->GetTeam().GetName().c_str());
  } else if (&ActiveCharacter() == character) { // Active Character is dead
    CharacterCursor::GetInstance()->Hide();

    // Is this a suicide ?
    if (ActiveTeam().GetWeaponType() == Weapon::WEAPON_SUICIDE) {
      txt = Format(_("%s from %s team committed suicide!"),
                   character->GetName().c_str(),
                   character->GetTeam().GetName().c_str());

      // Dead while moving ?
    } else if (state == PLAYING) {
      txt = Format(_("%s from %s team has hit the ground too hard!"),
                   character->GetName().c_str(),
                   character->GetTeam().GetName().c_str());
       JukeBox::GetInstance()->Play(ActiveTeam().GetSoundProfile(), "out");

    } else {
      // The playing character killed himself
      txt = Format(_("%s from %s team is dead because he is clumsy!"),
                   character->GetName().c_str(),
                   character->GetTeam().GetName().c_str());
    }
  } else if (killer && killer != &ActiveCharacter()) {
    // The killer used a weapon killing with time, like poison
    // Code duplicated a bit, but whatever
    if (killer->IsDead()) {
      txt = Format(_("%s took a member of the %s team to the grave with him!"),
                   killer->GetName().c_str(),
                   character->GetTeam().GetName().c_str());
    } else {
      // Could be modified, but for now, save on translation
      txt = Format(_("%s from %s team has died."),
                   character->GetName().c_str(),
                   character->GetTeam().GetName().c_str());
    }
  } else if (killer && character->GetTeam().IsSameAs(killer->GetTeam())) {
    // The killer killed someone of his own team
    if (killer->IsDead()) {
      txt = Format(_("%s took a member of the %s team to the grave with him!"),
                   killer->GetName().c_str(),
                   character->GetTeam().GetName().c_str());
    } else {
      txt = Format(_("%s is a psychopath, he has killed a member of the %s team!"),
                   killer->GetName().c_str(),
                   character->GetTeam().GetName().c_str());
    }
  } else if (ActiveTeam().GetWeaponType() == Weapon::WEAPON_GUN) {
    txt = Format(_("What a shame for %s - he was killed by a simple gun!"),
                 character->GetName().c_str());
  } else {
    txt = Format(_("%s from %s team has died."),
                 character->GetName().c_str(),
                 character->GetTeam().GetName().c_str());
  }

  GameMessages::GetInstance()->Add(txt, character->GetTeam().GetColor());

  // Turn end if the playing character is dead
  // or if there is only one team alive
  if (character->IsActiveCharacter() || IsGameFinished())
    SetState(END_TURN);
}

// Signal falling or any kind of damage of a character
void Game::SignalCharacterDamage(const Character *character)
{
  MSG_DEBUG("game.endofturn", "%s has been hurt", character->GetName().c_str());

  if (character->IsActiveCharacter())
    SetState(END_TURN);
}

// Apply Disease damage
void Game::ApplyDiseaseDamage() const
{
  FOR_ALL_LIVING_CHARACTERS(team, character) {
    if (character->IsDiseased()) {
      character->ApplyDiseaseDamage();
      character->DecDiseaseDuration();
    }
  }
}

uint Game::RemainingGroups() const
{
  uint nbr = 0;
  const TeamsList::GroupList& glist = TeamsList::GetInstance()->GetGroupList();
  for (TeamsList::GroupList::const_iterator git = glist.begin(); git != glist.end(); ++git) {
    bool has = false;
    for (TeamGroup::const_iterator it = git->second.begin(); it != git->second.end(); ++it) {
      if ((*it)->NbAliveCharacter()) {
        has = true;
        break;
      }
    }

    if (has)
      nbr++;
  }

  return nbr;
}

bool Game::MenuQuitPause()
{
  JukeBox::GetInstance()->Pause();

  GameTime::GetInstance()->SetWaitingForUser(true);
  Away::SetMine(true);

  bool exit = false;
#ifdef __EMSCRIPTEN__
  exit = web::ShowMenu("pause"); // the web UI's pause menu
#else
  menu = new PauseMenu(exit);
  menu->Run();
  delete menu;
  menu = NULL;
#endif

  Away::SetMine(false);
  GameTime::GetInstance()->SetWaitingForUser(false);

  JukeBox::GetInstance()->Resume();

  return exit;
}

void Game::MenuHelpPause()
{
  JukeBox::GetInstance()->Pause();

  GameTime::GetInstance()->SetWaitingForUser(true);
  Away::SetMine(true);

#ifdef __EMSCRIPTEN__
  web::ShowMenu("help");
#else
  menu = new HelpMenu();
  menu->Run();
  delete menu;
  menu = NULL;
#endif

  Away::SetMine(false);
  GameTime::GetInstance()->SetWaitingForUser(false);

  JukeBox::GetInstance()->Resume();
}

uint Game::GetCurrentTurn()
{
  uint nbr_teams = GetTeamsList().playing_list.size();
  return (m_current_turn+nbr_teams-1)/nbr_teams ;
}

void Game::UpdateTranslation()
{
  weapons_list->UpdateTranslation();
}

float Game::GetLastFrameRate() const
{
  return fps->GetLastValue();
}

#ifdef __EMSCRIPTEN__
float Game::GetFps() const { return fps->GetLastValue(); }
const std::string& Game::GetWaitingText() const { return waiting_for_network_text.GetText(); }
#endif
