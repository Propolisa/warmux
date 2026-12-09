# Compile translations (*.po -> <lang>.gmo). Refresh the catalog with the
# `update-po` target, which regenerates warmux.pot and merges it into *.po.
file(GLOB PO_FILES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/*.po)

set(GMO_FILES)
foreach(_po ${PO_FILES})
  get_filename_component(_lang ${_po} NAME_WE)
  set(_gmo ${CMAKE_CURRENT_BINARY_DIR}/${_lang}.gmo)
  add_custom_command(OUTPUT ${_gmo}
    COMMAND ${GETTEXT_MSGFMT_EXECUTABLE} -o ${_gmo} ${_po}
    DEPENDS ${_po})
  install(FILES ${_gmo} DESTINATION ${PO_DESTINATION}/${_lang}/LC_MESSAGES RENAME warmux.mo)
  list(APPEND GMO_FILES ${_gmo})
endforeach()
add_custom_target(translations ALL DEPENDS ${GMO_FILES})

set(POT_FILE ${CMAKE_CURRENT_SOURCE_DIR}/warmux.pot)
add_custom_target(update-po
  COMMAND xgettext -o ${POT_FILE} -s --omit-header -c --keyword=_ --keyword=N_
          --msgid-bugs-address=warmux-dev@gna.org
          "--copyright-holder=Warmux Development Team" ${WARMUX_SRCS}
  COMMAND sed -i "s,${PROJECT_SOURCE_DIR}/*,,g" ${POT_FILE}
  COMMAND ${CMAKE_COMMAND} -E chdir ${CMAKE_CURRENT_SOURCE_DIR}
          sh -c "for po in *.po; do ${GETTEXT_MSGMERGE_EXECUTABLE} --quiet --update --backup=none -s $po warmux.pot; done"
  VERBATIM)
