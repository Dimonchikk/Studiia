"use strict";

// What the page may ask from the window: where a dropped or chosen script file lies on disk (so its files can live
// next to it) and the theme for the title bar.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("studioFiles", {
  pathFor(file) {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  }
});

contextBridge.exposeInMainWorld("studioWindow", {
  setTheme: (theme) => ipcRenderer.send("theme", String(theme)),
  done: (text) => ipcRenderer.send("done", String(text))
});
