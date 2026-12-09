file(GLOB_RECURSE WARMUX_INDEX_SERVER_SRCS CONFIGURE_DEPENDS *.cpp)
add_executable(warmux-index-server ${WARMUX_INDEX_SERVER_SRCS})
target_link_libraries(warmux-index-server PRIVATE warmux-server)
install(TARGETS warmux-index-server RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})
