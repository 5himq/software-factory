/**
 * Hands a checked update archive to macOS's updater (Squirrel.Mac, inside Electron). It only
 * reads a feed over HTTP, so this serves one on 127.0.0.1 for as long as it takes. Squirrel then
 * checks that the new app is signed by the same developer as this one before replacing it.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { autoUpdater } from "electron";

/** Resolves once the update is in place and the app may restart into it with `restart`. */
export async function prepareInstall(archive: string): Promise<{ restart: () => void }> {
  const { size } = await stat(archive);
  const token = `Bearer ${randomBytes(32).toString("base64url")}`;
  const server = createServer((req, res) => {
    const sent = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(token);
    if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === "/update.zip") {
      res.writeHead(200, { "content-type": "application/zip", "content-length": size });
      createReadStream(archive).pipe(res);
      return;
    }
    const { port } = server.address() as AddressInfo;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ url: `http://127.0.0.1:${port}/update.zip` }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      autoUpdater.once("update-downloaded", () => resolve());
      autoUpdater.once("update-not-available", () => reject(new Error("no update in the feed")));
      autoUpdater.once("error", reject);
      const { port } = server.address() as AddressInfo;
      autoUpdater.setFeedURL({
        url: `http://127.0.0.1:${port}/feed.json`,
        headers: { authorization: token },
      });
      autoUpdater.checkForUpdates();
    });
  } finally {
    autoUpdater.removeAllListeners();
    server.close();
  }
  return { restart: () => autoUpdater.quitAndInstall() };
}
