# Tests of the AI (native builds): its engine-free core, plus the manifest reader.
#   cmake --build --preset native-release --target ai_tests && build-native-release/tests/ai_tests
set(SRC ${PROJECT_SOURCE_DIR}/src)
add_executable(ai_tests EXCLUDE_FROM_ALL ai_tests.cpp
  ${SRC}/ai/ai_personality.cpp ${SRC}/ai/ai_memory.cpp ${SRC}/ai/ai_world.cpp
  ${SRC}/ai/ai_ballistics.cpp ${SRC}/ai/ai_planner.cpp ${SRC}/ai/ai_reach.cpp ${SRC}/ai/ai_gags.cpp
  ${SRC}/ai/ai_manifest.cpp ${SRC}/tool/xml_document.cpp ${SRC}/tool/string_tools.cpp)
target_include_directories(ai_tests PRIVATE ${SRC})
target_compile_definitions(ai_tests PRIVATE WARMUX_DATA_DIR="${PROJECT_SOURCE_DIR}/data")
target_link_libraries(ai_tests PRIVATE libwarmux)
