cmake_minimum_required(VERSION 3.16)

project(Warmux CXX C)
set(VERSION "11.04.2") # peers, replays and saved files of another version are told apart

list(APPEND CMAKE_MODULE_PATH ${PROJECT_SOURCE_DIR}/build/cmake)
include(GNUInstallDirs)
include(XmlValidityTest) # `xmlcheck` target

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

find_program(CCACHE_PROGRAM ccache)
if(CCACHE_PROGRAM)
  set(CMAKE_C_COMPILER_LAUNCHER   ${CCACHE_PROGRAM})
  set(CMAKE_CXX_COMPILER_LAUNCHER ${CCACHE_PROGRAM})
endif()

# ---------------------------------------------------------------------------
# Install layout (DATA_PATH overrides, e.g. for a relocatable bundle)
# ---------------------------------------------------------------------------
if(DATA_PATH)
  set(DATA_DESTINATION ${DATA_PATH}/data)
  set(PO_DESTINATION   ${DATA_PATH}/locale)
else()
  set(DATA_DESTINATION ${CMAKE_INSTALL_DATADIR}/warmux)
  set(PO_DESTINATION   ${CMAKE_INSTALL_LOCALEDIR})
endif()
if(IS_ABSOLUTE ${DATA_DESTINATION})
  set(INSTALL_DATADIR ${DATA_DESTINATION}/)
  set(INSTALL_LOCALEDIR ${PO_DESTINATION}/)
else()
  set(INSTALL_DATADIR ${CMAKE_INSTALL_PREFIX}/${DATA_DESTINATION}/)
  set(INSTALL_LOCALEDIR ${CMAKE_INSTALL_PREFIX}/${PO_DESTINATION}/)
endif()
set(FONT_FILE ${INSTALL_DATADIR}font/Ubuntu-R.ttf)

# ---------------------------------------------------------------------------
# Third-party dependencies.
# Everything the engine links against is gathered in the INTERFACE target
# `warmux_deps`; targets only ever link that. A toolchain that provides the
# libraries differently (e.g. Emscripten ports) only needs to replace this
# block.
# ---------------------------------------------------------------------------
add_library(warmux_deps INTERFACE)

if(EMSCRIPTEN)
  # Emscripten ports replace the system libraries (same variants as
  # scripts/build-web-deps.sh builds into the cache). libxml2 and fribidi
  # (right-to-left text) have no port: they come from that script's prefix,
  # found via CMAKE_FIND_ROOT_PATH (web preset). No libcurl on the web.
  # Translations use musl's own gettext (libintl.h is in the sysroot), reading the .mo files of the locale-<lang>
  # packs mounted at /locale (scripts/pack-data.mjs).
  set(WEB_PORTS -sUSE_SDL=2 -sUSE_SDL_IMAGE=2 -sSDL2_IMAGE_FORMATS=png,jpg
    -sUSE_SDL_MIXER=2 -sSDL2_MIXER_FORMATS=ogg -sUSE_SDL_TTF=2 -sUSE_SDL_GFX=2
    -sUSE_LIBPNG=1)
  find_package(LibXml2 REQUIRED)
  find_library(FRIBIDI_LIBRARY fribidi REQUIRED)
  find_path(FRIBIDI_INCLUDE_DIR fribidi/fribidi.h REQUIRED)
  target_include_directories(warmux_deps INTERFACE ${FRIBIDI_INCLUDE_DIR})
  target_link_libraries(warmux_deps INTERFACE LibXml2::LibXml2 ${FRIBIDI_LIBRARY})
  target_compile_definitions(warmux_deps INTERFACE USE_FRIBIDI)
  # SDL_net headers only: lib/warmux/net/web_sdlnet.cpp implements the API.
  target_compile_options(warmux_deps INTERFACE ${WEB_PORTS} -sUSE_SDL_NET=2)
  target_link_options(warmux_deps INTERFACE ${WEB_PORTS}
    # The engine runs its own nested menu/game loops; Asyncify lets them yield
    # to the browser once per presented frame (see docs/ARCHITECTURE.md).
    -sASYNCIFY -sASYNCIFY_STACK_SIZE=65536 -sSTACK_SIZE=1MB
    -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=64MB
    # ES module factory `createWarmux(Module)`; the UI mounts data packs
    # (scripts/pack-data.mjs) and then calls Module.callMain().
    -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createWarmux -sENVIRONMENT=web
    -sINVOKE_RUN=0 -sFORCE_FILESYSTEM
    -lidbfs.js "SHELL:--pre-js ${PROJECT_SOURCE_DIR}/src/web/pre.js"
    # SDL_net subset over the relay's WebSocket (lib/warmux/net/web_sdlnet.cpp)
    "SHELL:--js-library ${PROJECT_SOURCE_DIR}/lib/warmux/net/web_socket.js"
    -sEXPORTED_RUNTIME_METHODS=callMain,FS,ccall,UTF8ToString)
  target_compile_definitions(warmux_deps INTERFACE ENABLE_NLS)
  # Packs are mounted at /data and /locale (see scripts/pack-data.mjs).
  set(INSTALL_DATADIR /data/)
  set(INSTALL_LOCALEDIR /locale/)
  set(FONT_FILE /data/font/Ubuntu-R.ttf)
else()
  find_package(PkgConfig REQUIRED)
  pkg_check_modules(WARMUX_PKGS REQUIRED IMPORTED_TARGET
    sdl2 SDL2_image SDL2_mixer SDL2_ttf SDL2_net SDL2_gfx
    libxml-2.0 libpng)
  pkg_check_modules(FRIBIDI IMPORTED_TARGET fribidi)

  target_link_libraries(warmux_deps INTERFACE PkgConfig::WARMUX_PKGS)
  if(FRIBIDI_FOUND)
    target_link_libraries(warmux_deps INTERFACE PkgConfig::FRIBIDI)
    target_compile_definitions(warmux_deps INTERFACE USE_FRIBIDI)
  endif()

  option(ENABLE_NLS "Translations through gettext" ON)
  if(ENABLE_NLS)
    find_package(Intl REQUIRED)
    target_include_directories(warmux_deps INTERFACE ${Intl_INCLUDE_DIRS})
    target_link_libraries(warmux_deps INTERFACE ${Intl_LIBRARIES})
    target_compile_definitions(warmux_deps INTERFACE ENABLE_NLS)
  endif()
  find_package(Gettext) # msgfmt/msgmerge for translations, optional
endif()
# ---------------------------------------------------------------------------

# Compile settings shared by every warmux target
configure_file(${PROJECT_SOURCE_DIR}/src/config.h.cmake
               ${PROJECT_BINARY_DIR}/include/config_autotools.h)
add_library(warmux_settings INTERFACE)
target_include_directories(warmux_settings INTERFACE
  ${PROJECT_BINARY_DIR}/include
  ${PROJECT_SOURCE_DIR}/lib/warmux/include
  ${PROJECT_SOURCE_DIR}/lib/fixedpoint)
target_compile_definitions(warmux_settings INTERFACE
  INSTALL_DATADIR="${INSTALL_DATADIR}"
  INSTALL_LOCALEDIR="${INSTALL_LOCALEDIR}"
  FONT_FILE="${FONT_FILE}"
  PACKAGE_VERSION="${VERSION}"
  $<$<CONFIG:Debug,RelWithDebInfo>:DEBUG WMX_LOG>)
target_compile_options(warmux_settings INTERFACE -Wall -Wextra)

# Use "ninja run" / "make run" to start warmux from the build tree
add_custom_target(run
  COMMAND ${CMAKE_COMMAND} -E env WARMUX_DATADIR=${PROJECT_SOURCE_DIR}/data/
          WARMUX_FONT_PATH=${PROJECT_SOURCE_DIR}/data/font/Ubuntu-R.ttf
          $<TARGET_FILE:warmux>
  DEPENDS warmux USES_TERMINAL)

add_subdirectory(lib)
add_subdirectory(src)
if(NOT EMSCRIPTEN)
  add_subdirectory(tests) # `ai_tests`
endif()
if(ENABLE_NLS AND GETTEXT_FOUND)
  add_subdirectory(po)
endif()

install(DIRECTORY data/ DESTINATION ${DATA_DESTINATION}
  PATTERN "Makefile*" EXCLUDE
  PATTERN "warmux.desktop" EXCLUDE
  PATTERN "*.dtd" EXCLUDE)
if(UNIX AND NOT APPLE)
  install(FILES data/warmux.desktop DESTINATION ${CMAKE_INSTALL_DATADIR}/applications)
  install(FILES data/warmux_128x128.png DESTINATION ${CMAKE_INSTALL_DATADIR}/pixmaps)
  install(FILES doc/warmux.man DESTINATION ${CMAKE_INSTALL_MANDIR}/man6 RENAME warmux.6)
endif()
