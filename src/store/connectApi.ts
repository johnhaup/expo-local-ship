import crypto from "crypto";
import fs from "fs";
import { loadAscConfig } from "../submit";
import { apiKeyPath } from "./appstore";

const BASE_URL = "https://api.appstoreconnect.apple.com";

function token(): string {
  const { apiKey, apiIssuer } = loadAscConfig();
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "ES256", kid: apiKey, typ: "JWT" })}.${b64({ iss: apiIssuer, iat: now, exp: now + 600, aud: "appstoreconnect-v1" })}`;
  const signature = crypto
    .sign("sha256", Buffer.from(unsigned), { key: fs.readFileSync(apiKeyPath(apiKey), "utf8"), dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `${unsigned}.${signature}`;
}

async function request<T>(method: string, route: string, body?: object): Promise<T> {
  const response = await fetch(route.startsWith("https://") ? route : `${BASE_URL}${route}`, {
    method,
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (response.status === 204) return null as T;
  const json = await response.json();
  if (!response.ok) {
    const detail = json.errors?.map((e: { title: string; detail?: string }) => e.detail ?? e.title).join("; ");
    throw new Error(`App Store Connect ${method} ${route} failed (${response.status}): ${detail}`);
  }
  return json;
}

/** Answers "Does your app contain, show, or access third-party content?", which review requires and deliver can't set */
export async function setContentRights(bundleId: string, usesThirdPartyContent: boolean): Promise<void> {
  const apps = await request<{ data: { id: string }[] }>("GET", `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}`);
  const app = apps.data[0];
  if (!app) throw new Error(`No App Store Connect app with bundle id ${bundleId}`);
  await request("PATCH", `/v1/apps/${app.id}`, {
    data: {
      type: "apps",
      id: app.id,
      attributes: {
        contentRightsDeclaration: usesThirdPartyContent ? "USES_THIRD_PARTY_CONTENT" : "DOES_NOT_USE_THIRD_PARTY_CONTENT",
      },
    },
  });
}

interface Resource<A = Record<string, unknown>> {
  id: string;
  attributes: A;
}
interface LibraryImage {
  fileName: string;
  fileSize: number;
  state: string;
  uploadOperations?: { method: string; url: string; offset: number; length: number; requestHeaders: { name: string; value: string }[] }[];
}

const HEADER_PLACEMENTS = ["PRODUCT_PAGE_HEADER_ASSET", "APP_STORE_SEARCH_RESULTS_ASSET"];

async function appId(bundleId: string): Promise<string> {
  const apps = await request<{ data: Resource[] }>("GET", `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}`);
  if (!apps.data[0]) throw new Error(`No App Store Connect app with bundle id ${bundleId}`);
  return apps.data[0].id;
}

/** The app's asset library image with this file's name and size, uploaded if it is not there yet */
async function libraryImage(app: string, file: string): Promise<string> {
  const fileName = `${app}-${file.split("/").pop()}`;
  const data = fs.readFileSync(file);
  for (let page: string | undefined = `/v1/appAssetLibraries/${app}/images?limit=200`; page; ) {
    const res: { data: Resource<LibraryImage>[]; links: { next?: string } } = await request("GET", page);
    const found = res.data.find((i) => i.attributes.fileName === fileName && i.attributes.fileSize === data.length && i.attributes.state !== "FAILED");
    if (found) return found.id;
    page = res.links.next;
  }
  const created = await request<{ data: Resource<LibraryImage> }>("POST", "/v1/appAssetLibraryImages", {
    data: {
      type: "appAssetLibraryImages",
      attributes: { fileName, fileSize: data.length, category: "CREATIVE_ASSETS" },
      relationships: { assetLibrary: { data: { type: "appAssetLibraries", id: app } } },
    },
  });
  for (const op of created.data.attributes.uploadOperations ?? []) {
    const res = await fetch(op.url, {
      method: op.method,
      headers: Object.fromEntries(op.requestHeaders.map((h) => [h.name, h.value])),
      body: data.subarray(op.offset, op.offset + op.length),
    });
    if (!res.ok) throw new Error(`Uploading ${fileName} failed (${res.status})`);
  }
  await request("PATCH", `/v1/appAssetLibraryImages/${created.data.id}`, {
    data: { type: "appAssetLibraryImages", id: created.data.id, attributes: { uploaded: true } },
  });
  return created.data.id;
}

/**
 * Puts the header image on the version's product page header and search results slots, in the
 * default locale, replacing a different image (a regenerated header) already there. Apple crops the
 * search results asset from the same image.
 * Works only while the version is editable: one waiting for review refuses new placements.
 */
export async function placeHeader(bundleId: string, version: string, locale: string, file: string): Promise<string> {
  const app = await appId(bundleId);
  const versions = await request<{ data: Resource[] }>(
    "GET",
    `/v1/apps/${app}/appStoreVersions?filter[platform]=IOS&filter[versionString]=${encodeURIComponent(version)}`
  );
  if (!versions.data[0]) throw new Error(`No iOS version ${version} in App Store Connect`);
  const locs = await request<{ data: Resource[] }>(
    "GET",
    `/v1/appStoreVersions/${versions.data[0].id}/appStoreVersionLocalizations?filter[locale]=${encodeURIComponent(locale)}`
  );
  if (!locs.data[0]) throw new Error(`Version ${version} has no ${locale} localization`);
  const placed = await request<{ data: (Resource<{ placementType: string }> & { relationships?: { image?: { data?: { id: string } } } })[] }>(
    "GET",
    `/v1/appStoreVersionLocalizations/${locs.data[0].id}/placements?limit=200&include=image`
  );
  const image = await libraryImage(app, file);
  const current = (t: string) => placed.data.find((p) => p.attributes.placementType === t);
  const stale = HEADER_PLACEMENTS.filter((t) => current(t)?.relationships?.image?.data?.id !== image);
  if (stale.length === 0) return "already set";
  for (const placementType of stale) {
    const old = current(placementType);
    if (old) await request("DELETE", `/v1/appAssetLibraryPlacements/${old.id}`);
    await request("POST", "/v1/appAssetLibraryPlacements", {
      data: {
        type: "appAssetLibraryPlacements",
        attributes: { placementType },
        relationships: {
          appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: locs.data[0].id } },
          image: { data: { type: "appAssetLibraryImages", id: image } },
        },
      },
    });
  }
  return "placed";
}
