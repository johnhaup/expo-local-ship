import fs from "fs";
import os from "os";
import path from "path";

export const CONFIG_FILE = "ship.config.json";

export interface ListingConfig {
  name: string;
  subtitle?: string;
  promotionalText?: string;
  description: string;
  keywords?: string;
  releaseNotes?: string;
  supportUrl?: string;
  marketingUrl?: string;
  privacyUrl?: string;
  copyright?: string;
  primaryCategory?: string;
  secondaryCategory?: string;
}

/** Per-locale listing text; anything missing falls back to the primary listing */
export type LocalizedListing = Partial<
  Pick<ListingConfig, "name" | "subtitle" | "promotionalText" | "description" | "keywords" | "releaseNotes">
> & {
  /** Screenshot captions keyed by shot raw name, plus "poster" for the poster subtitle */
  captions?: Record<string, Partial<Pick<ShotConfig, "title" | "subtitle">>>;
};

export interface ReviewConfig {
  firstName?: string;
  lastName?: string;
  phone?: string;
  email?: string;
  notes?: string;
}

export interface ThemeConfig {
  background: [string, string];
  accent: string;
  text: string;
  muted: string;
  font: string;
}

export interface ShotConfig {
  raw: string;
  /** Leave out for a shot with no caption: the phone alone, centred */
  title?: [string, string];
  subtitle?: string;
  /** One flat colour behind this shot instead of the theme gradient */
  background?: string;
}

export interface PosterConfig {
  /** The shot on the angled phone. Leave out for a cover: the art large, the name under it, no phone */
  raw?: string;
  icon: string;
  /** What a cover shows instead of the icon, e.g. the icon's mark on a transparent background */
  art?: string;
  title: string;
  subtitle?: string;
  /** In-plane rotation of the phone lying flat, in degrees */
  spin: number;
  /** Camera tilt toward the table, in degrees */
  tilt: number;
  /** Rendered phone (or cover art) width before placement; larger runs off the canvas */
  width: number;
  x: number;
  y: number;
  /** Visible edge thickness in source pixels */
  depth: number;
}

export interface ScreenshotsConfig {
  simulator: string;
  flow: string;
  dir: string;
  bezel: string;
  size: [number, number];
  theme: ThemeConfig;
  shots: ShotConfig[];
  poster?: PosterConfig;
  /** Which store these are framed for; Android skips the poster and renders Play's graphics instead */
  platform: "ios" | "android";
  android: AndroidScreenshotsConfig;
}

export interface AndroidScreenshotsConfig {
  /** AVD name; defaults to the first one the emulator lists */
  emulator?: string;
  /** Play allows at most 2:1, so the phone runs off the bottom edge */
  size: [number, number];
}

export interface ShipConfig {
  cwd: string;
  bundleId: string;
  version: string;
  locale: string;
  listing: ListingConfig;
  localizations: Record<string, LocalizedListing>;
  review?: ReviewConfig;
  /** App Store Connect age rating declaration, keyed by API attribute name */
  ageRating?: Record<string, string | boolean>;
  /** Answer to "Does your app contain, show, or access third-party content?" */
  usesThirdPartyContent?: boolean;
  /** fastlane app privacy JSON; [{ "data_protections": ["DATA_NOT_COLLECTED"] }] when nothing is collected */
  privacy?: unknown[];
  screenshots?: ScreenshotsConfig;
  /** android.package from app.json */
  androidPackage?: string;
  googlePlay?: GooglePlayConfig;
}

export interface GooglePlayConfig {
  /** Public contact email on the Play listing */
  contactEmail?: string;
}

type RawConfig = Partial<Omit<ShipConfig, "screenshots" | "cwd" | "localizations" | "androidPackage">> & {
  /** Folder holding one <locale>.json per localized listing */
  listingDir?: string;
  screenshots?: Partial<Omit<ScreenshotsConfig, "theme" | "poster" | "android" | "platform">> & {
    theme?: Partial<ThemeConfig>;
    android?: Partial<AndroidScreenshotsConfig>;
    poster?: Partial<PosterConfig> & Pick<PosterConfig, "icon" | "title">;
  };
};

const DEFAULT_THEME: ThemeConfig = {
  background: ["#1D232B", "#0E1114"],
  accent: "#26DE81",
  text: "#FFFFFF",
  muted: "#A3ABB7",
  font: "System Font",
};

const DEFAULT_POSTER = { spin: -35, tilt: 50, width: 2900, x: -90, y: 330, depth: 60 };
// A cover (poster without a raw shot) places its art, not a phone
const DEFAULT_COVER = { ...DEFAULT_POSTER, width: 1270, x: 25, y: 600 };

export function expandPath(p: string, cwd: string): string {
  if (p.startsWith("~")) return path.join(os.homedir(), p.slice(1));
  return path.resolve(cwd, p);
}

function readJson<T>(file: string): T | undefined {
  if (!fs.existsSync(file)) return undefined;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function loadLocalizations(dir: string): Record<string, LocalizedListing> {
  if (!fs.existsSync(dir)) return {};
  return Object.fromEntries(
    fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => [path.basename(f, ".json"), JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))])
  );
}

/**
 * Release notes for one version and one store: ship/release-notes/<version>.json, { "en-US": "…", "de-DE": "…" }.
 * The file is shared by both stores. A line tagged for one platform ("• Android: …", "• iOS: …") goes only to
 * that platform's store, without the tag: App Review rejects notes that mention Android (guideline 2.3.10).
 * Returns undefined when the file is absent; throws when it exists but has no entry for the default locale.
 */
export function loadReleaseNotes(config: ShipConfig, store: "ios" | "android"): Record<string, string> | undefined {
  const file = path.join(config.cwd, "ship", "release-notes", `${config.version}.json`);
  const raw = readJson<Record<string, string>>(file);
  if (!raw) return undefined;
  const notes = storeNotes(raw, config.locale, store);
  if (!notes[config.locale]?.trim()) throw new Error(`${file} has no release notes for ${config.locale}`);
  for (const [locale, text] of Object.entries(notes)) {
    checkStoreText(store, `release notes (${locale})`, text);
    if (text.length > 4000) throw new Error(`Release notes for ${locale} are ${text.length} chars; App Store Connect allows 4000`);
  }
  return notes;
}

const OTHER_PLATFORM = {
  ios: /\bandroid\b|\bgoogle (?:play|drive)\b|\bplay store\b/i,
  android: /\b(?:ios|iphone|ipad|icloud|testflight|app store)\b/i,
};

/** A store's text never names the other platform, its store or its services (brain/principles.md, "Store text") */
export function checkStoreText(store: "ios" | "android", what: string, ...texts: (string | undefined)[]): void {
  for (const text of texts) {
    const found = text && OTHER_PLATFORM[store].exec(text);
    if (found) throw new Error(`${what} for ${store === "ios" ? "the App Store" : "Google Play"} names "${found[0]}"; a store's text never names the other platform`);
  }
}

const BULLET = String.raw`^(\s*(?:[•\-*]\s*)?)`;
const PLATFORM_TAG = new RegExp(BULLET + String.raw`(android|ios)\s*[:：]\s*`, "i");
const ANY_TAG = new RegExp(BULLET + String.raw`[^:：]{1,24}[:：]\s*`);

/**
 * The default locale's tags decide which lines are platform lines. A translation with the same number of
 * lines is cut by position, because translators also translate the tag ("أندرويد:"); any other is cut by
 * its own Latin tags.
 */
export function storeNotes(notes: Record<string, string>, defaultLocale: string, store: "ios" | "android"): Record<string, string> {
  const platform = (line: string) => PLATFORM_TAG.exec(line)?.[2].toLowerCase();
  const untag = (line: string, tag: RegExp) => {
    const m = tag.exec(line);
    if (!m) return line;
    const rest = line.slice(m[0].length);
    return m[1] + rest.charAt(0).toLocaleUpperCase() + rest.slice(1);
  };
  const base = (notes[defaultLocale] ?? "").split("\n").map(platform);
  return Object.fromEntries(
    Object.entries(notes).map(([locale, text]) => {
      const lines = text.split("\n");
      const byPosition = lines.length === base.length;
      const tagged = new Set<string>();
      const kept = lines.flatMap((line, i) => {
        const p = byPosition ? base[i] : platform(line);
        if (!p) return [line];
        if (p !== store) return [];
        const own = untag(line, byPosition ? ANY_TAG : PLATFORM_TAG);
        tagged.add(own);
        return [own];
      });
      // Play shows 500 characters, so its own lines come first
      if (store === "android") kept.sort((a, b) => Number(tagged.has(b)) - Number(tagged.has(a)));
      return [locale, kept.join("\n")];
    })
  );
}

export function loadShipConfig(cwd: string): ShipConfig {
  const raw = readJson<RawConfig>(path.join(cwd, CONFIG_FILE));
  if (!raw) throw new Error(`No ${CONFIG_FILE} found in ${cwd}`);
  if (!raw.listing?.name || !raw.listing.description) {
    throw new Error(`${CONFIG_FILE} needs listing.name and listing.description`);
  }

  const appJson = readJson<{
    expo?: { version?: string; ios?: { bundleIdentifier?: string }; android?: { package?: string } };
  }>(
    path.join(cwd, "app.json")
  );
  const bundleId = raw.bundleId ?? appJson?.expo?.ios?.bundleIdentifier;
  const version = raw.version ?? appJson?.expo?.version;
  if (!bundleId) throw new Error("No bundle id: set ios.bundleIdentifier in app.json or bundleId in ship.config.json");
  if (!version) throw new Error("No app version: set version in app.json or ship.config.json");

  const shots = raw.screenshots;
  const screenshots: ScreenshotsConfig | undefined = shots && {
    simulator: shots.simulator ?? "iPhone 17 Pro Max",
    flow: expandPath(shots.flow ?? "ship/screenshots.yaml", cwd),
    dir: expandPath(shots.dir ?? "ship/screenshots", cwd),
    bezel: shots.bezel ? expandPath(shots.bezel, cwd) : "",
    size: shots.size ?? [1320, 2868],
    theme: { ...DEFAULT_THEME, ...shots.theme },
    shots: shots.shots ?? [],
    poster: shots.poster && {
      ...(shots.poster.raw ? DEFAULT_POSTER : DEFAULT_COVER),
      ...shots.poster,
      icon: expandPath(shots.poster.icon, cwd),
      art: shots.poster.art && expandPath(shots.poster.art, cwd),
    },
    platform: "ios",
    android: { size: [1320, 2640], ...shots.android },
  };

  const locale = raw.locale ?? "en-US";
  return {
    cwd,
    bundleId,
    version,
    locale,
    listing: raw.listing,
    localizations: loadLocalizations(expandPath(raw.listingDir ?? "ship/listing", cwd)),
    review: raw.review,
    ageRating: raw.ageRating,
    usesThirdPartyContent: raw.usesThirdPartyContent,
    privacy: raw.privacy,
    screenshots,
    androidPackage: appJson?.expo?.android?.package,
    googlePlay: raw.googlePlay,
  };
}

/**
 * The same shots and captions for Google Play, kept under <dir>/android. An empty bezel makes
 * the framer draw a plain phone outline.
 */
export function forAndroid(screenshots: ScreenshotsConfig): ScreenshotsConfig {
  return {
    ...screenshots,
    simulator: screenshots.android.emulator ?? "",
    dir: path.join(screenshots.dir, "android"),
    bezel: "",
    size: screenshots.android.size,
    platform: "android",
  };
}

export function requireScreenshots(config: ShipConfig): ScreenshotsConfig {
  if (!config.screenshots) throw new Error(`${CONFIG_FILE} has no "screenshots" section`);
  return config.screenshots;
}
