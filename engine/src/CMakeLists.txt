file(GLOB_RECURSE WARMUX_SRCS CONFIGURE_DEPENDS *.cpp)
if(NOT EMSCRIPTEN)
  list(FILTER WARMUX_SRCS EXCLUDE REGEX "/web/") # JS bridge, web build only
endif()
set(WARMUX_SRCS ${WARMUX_SRCS} PARENT_SCOPE) # scanned by po/ for translatable strings

add_executable(warmux ${WARMUX_SRCS})
target_include_directories(warmux PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(warmux PRIVATE libwarmux)
if(EMSCRIPTEN) # relink when the JS linked in changes (engine/CMakeLists.txt)
  set_target_properties(warmux PROPERTIES LINK_DEPENDS
    "${PROJECT_SOURCE_DIR}/lib/warmux/net/web_socket.js;${CMAKE_CURRENT_SOURCE_DIR}/web/pre.js")
endif()
install(TARGETS warmux RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})
