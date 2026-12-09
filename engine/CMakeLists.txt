cmake_minimum_required(VERSION 3.16)

project(Warmux CXX C)
set(VERSION "svn")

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

option(BUILD_SERVERS "Build the standalone game and index servers" OFF)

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

find_package(PkgConfig REQUIRED)
pkg_check_modules(WARMUX_PKGS REQUIRED IMPORTED_TARGET
  sdl2 SDL2_image SDL2_mixer SDL2_ttf SDL2_net SDL2_gfx
  libxml-2.0 libpng libcurl)
pkg_check_modules(FRIBIDI IMPORTED_TARGET fribidi)

target_link_libraries(warmux_deps INTERFACE PkgConfig::WARMUX_PKGS)
target_compile_definitions(warmux_deps INTERFACE HAVE_LIBCURL)
if(FRIBIDI_FOUND)
  target_link_libraries(warmux_deps INTERFACE PkgConfig::FRIBIDI)
  target_compile_definitions(warmux_deps INTERFACE USE_FRIBIDI)
endif()

find_package(Intl)
if(Intl_FOUND)
  target_include_directories(warmux_deps INTERFACE ${Intl_INCLUDE_DIRS})
  target_link_libraries(warmux_deps INTERFACE ${Intl_LIBRARIES})
  target_compile_definitions(warmux_deps INTERFACE ENABLE_NLS)
endif()
find_package(Gettext) # msgfmt/msgmerge for translations, optional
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
  HAVE_CONFIG_H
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
if(GETTEXT_FOUND)
  add_subdirectory(po)
endif()
if(BUILD_SERVERS)
  add_subdirectory(tools/servers)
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
