import { afterEach, expect, test } from "bun:test";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import type { ShipConfig } from "./config";
import { pushPlayMetadata } from "./googlePlay";

const realFetch = globalThis.fetch;
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "play-listing-"));

afterEach(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(cwd, { recursive: true, force: true });
});

test("a listing push keeps each language's promo video and still creates a missing language", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  fs.writeFileSync(path.join(cwd, "key.json"), JSON.stringify({ client_email: "a@b.c", private_key: privateKey, token_uri: "https://token.test" }));
  fs.writeFileSync(path.join(cwd, "eas.json"), JSON.stringify({ submit: { production: { android: { serviceAccountKeyPath: "key.json" } } } }));

  // Play's behavior: PUT replaces the listing with exactly what is sent
  const listings: Record<string, { language: string; title?: string; video?: string }> = {
    "en-US": { language: "en-US", video: "https://youtu.be/en" },
    "ja-JP": { language: "ja-JP", video: "https://youtu.be/ja" },
  };
  let committed = false;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const route = String(url).split("/edits")[1];
    if (String(url) === "https://token.test") return Response.json({ access_token: "t" });
    if (route === "/1/listings") return Response.json({ listings: Object.values(listings) });
    if (init.method === "PUT") listings[route.split("/").pop()!] = JSON.parse(init.body as string);
    if (route === "/1:commit") committed = true;
    return Response.json({ id: "1" });
  }) as typeof fetch;

  await pushPlayMetadata({
    cwd,
    locale: "en-US",
    androidPackage: "com.example.app",
    listing: { name: "App", subtitle: "Short", description: "Long" },
    localizations: { ja: { name: "アプリ" }, "de-DE": { name: "Die App" } },
  } as unknown as ShipConfig);

  expect(committed).toBe(true);
  expect(listings["en-US"]).toMatchObject({ title: "App", video: "https://youtu.be/en" });
  expect(listings["ja-JP"]).toMatchObject({ title: "アプリ", video: "https://youtu.be/ja" });
  expect(listings["de-DE"].title).toBe("Die App");
  expect(listings["de-DE"].video).toBeUndefined();
});
