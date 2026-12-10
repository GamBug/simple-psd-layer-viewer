# main.js split plan (zero behavior change)

Modules (factories with explicit deps, no singletons):

| File | Moves from main.js | Deps |
|---|---|---|
| src/document-state.js | file handle/name, dirty flag, markDirty/markClean, beforeunload guard | none |
| src/file-utils.js | stripExtension, isPsdFile, isImageFile, getDroppedFileHandle | none |
| src/undo-redo.js | isEntryApplicable, doUndo, doRedo | layerManager, history, renderer, moveTool, getActiveTool, onPixelsChanged |
| src/layers-panel.js | updateLayersPanel, rAF coalescing, rename guard, thumbnails, layer reorder DnD | layerManager, container, showToast, export fns |
| src/tool-buttons.js | setActiveToolButtons | none |
| src/pan-controller.js | pan/space state, cursor, pan pointer handlers | canvasArea, mainCanvas, renderer |
| src/file-intake.js | drop + paste handlers, createNewProjectFromImage, pasteAsNewLayer | layerManager, state, callbacks |
| src/canvas-pointer-router.js | main-canvas/window pointer routing | tools, renderer, pan, callbacks |

Left in main.js: composition, toolbar button wiring, inpaint panel actions, zoom controls,
resetProjectState, layer-props sync (small DOM glue tightly coupled to everything).
