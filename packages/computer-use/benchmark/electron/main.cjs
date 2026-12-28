const { app, BrowserWindow, ipcMain } = require("electron");
const { writeFileSync, renameSync } = require("node:fs");
const { join } = require("node:path");

const [output, profile] = process.argv.slice(-2);
app.setPath("userData", profile);
const state = {};
const record = (patch) => {
  Object.assign(state, patch);
  writeFileSync(`${output}.tmp`, JSON.stringify(state));
  renameSync(`${output}.tmp`, output);
};
ipcMain.on("record", (_event, patch) => record(patch));
app.on("window-all-closed", () => app.quit());
void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 480,
    height: 320,
    show: false,
    title: "Eta Web Benchmark",
    webPreferences: { preload: join(__dirname, "preload.cjs") },
  });
  await window.loadFile(join(__dirname, "index.html"));
  // Never focus: a background target is part of what the scenarios verify.
  window.showInactive();
  record({ ready: true });
});
