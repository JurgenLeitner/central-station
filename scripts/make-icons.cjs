// Render assets/icon.svg to PNGs with Electron's own renderer (no external tools).
// Usage: npm run icons
const {app, BrowserWindow} = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const svg = fs.readFileSync(path.join(root, "assets", "icon.svg"), "utf8");
const outputs = [
    {file: path.join(root, "build", "icon.png"), size: 1024},
    {file: path.join(root, "resources", "icons", "icon.png"), size: 512},
    {file: path.join(root, "resources", "icons", "tray.png"), size: 64},
    {file: path.join(root, "packaging", "arch", "central-station.png"), size: 512},
];

app.disableHardwareAcceleration();
// Render a 512px logical window at 2x so it fits any screen yet yields 1024px.
app.commandLine.appendSwitch("force-device-scale-factor", "2");
app.whenReady().then(async () => {
    const logical = 512;
    const win = new BrowserWindow({width: logical, height: logical, show: false, frame: false, transparent: true, useContentSize: true, enableLargerThanScreen: true, webPreferences: {offscreen: true, sandbox: true}});
    const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg.replace("<svg ", `<svg width="${logical}" height="${logical}" `)}</body></html>`;
    await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
    await new Promise((r) => setTimeout(r, 400));
    const image = await win.webContents.capturePage({x: 0, y: 0, width: logical, height: logical});
    for (const {file, size} of outputs) {
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, image.resize({width: size, height: size, quality: "best"}).toPNG());
        console.log("wrote", path.relative(root, file));
    }
    win.destroy();
    app.quit();
});
