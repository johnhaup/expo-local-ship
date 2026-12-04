// bun header-upload.ts <appId> <header.png>
// Uploads the header image to the app's asset library and places them on the newest iOS version's en-US localization.
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
const [appId, headerPath] = process.argv.slice(2);
const keyPath = process.env.ASC_KEY_PATH!, issuer = process.env.ASC_ISSUER_ID!;
const keyId = process.env.ASC_KEY_ID ?? basename(keyPath).match(/AuthKey_([A-Z0-9]+)\.p8$/)![1];
const b64 = (d: string | Buffer) => Buffer.from(d).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const body = `${b64(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }))}.${b64(JSON.stringify({ iss: issuer, iat: now, exp: now + 1200, aud: "appstoreconnect-v1" }))}`;
const tok = `${body}.${b64(sign("sha256", Buffer.from(body), { key: createPrivateKey(readFileSync(keyPath)), dsaEncoding: "ieee-p1363" }))}`;
async function api(m: string, p: string, b?: unknown): Promise<any> {
  const r = await fetch(`https://api.appstoreconnect.apple.com${p}`, { method: m, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  const j = r.status === 204 ? null : await r.json();
  if (!r.ok) throw new Error(`${m} ${p} -> ${r.status}: ${j.errors.map((e: any) => e.detail).join(" | ")}`);
  return j;
}
async function uploadImage(path: string) {
  const data = readFileSync(path), fileName = `${appId}-${basename(path)}`;
  const created = await api("POST", "/v1/appAssetLibraryImages", { data: { type: "appAssetLibraryImages",
    attributes: { fileName, fileSize: data.length, category: "CREATIVE_ASSETS" },
    relationships: { assetLibrary: { data: { type: "appAssetLibraries", id: appId } } } } });
  const img = created.data;
  for (const op of img.attributes.uploadOperations ?? []) {
    const r = await fetch(op.url, { method: op.method, headers: Object.fromEntries(op.requestHeaders.map((h: any) => [h.name, h.value])), body: data.subarray(op.offset, op.offset + op.length) });
    if (!r.ok) throw new Error(`upload part -> ${r.status}`);
  }
  await api("PATCH", `/v1/appAssetLibraryImages/${img.id}`, { data: { type: "appAssetLibraryImages", id: img.id,
    attributes: { uploaded: true } } });
  for (let i = 0; i < 30; i++) {
    const s = (await api("GET", `/v1/appAssetLibraryImages/${img.id}`)).data.attributes;
    if (s.state !== "UPLOAD_COMPLETE" && s.state !== "AWAITING_UPLOAD" && s.state !== "PROCESSING") { console.log(`  ${basename(path)}: ${s.state} ${JSON.stringify(s.stateDetails ?? "")}`); return img.id; }
    await Bun.sleep(2000);
  }
  console.log(`  ${basename(path)}: still processing`); return img.id;
}
const v = (await api("GET", `/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&limit=1`)).data[0];
const loc = (await api("GET", `/v1/appStoreVersions/${v.id}/appStoreVersionLocalizations?filter[locale]=en-US`)).data[0];
console.log(`${appId} ${v.attributes.versionString} ${v.attributes.appVersionState}`);
const fileName = `${appId}-${basename(headerPath)}`;
const library: any[] = [];
for (let page = `/v1/appAssetLibraries/${appId}/images?limit=200`; page; ) {
  const res = await api("GET", page);
  library.push(...res.data);
  page = res.links?.next?.replace("https://api.appstoreconnect.apple.com", "");
}
const existing = library.find((i) => i.attributes.fileName === fileName && i.attributes.state !== "FAILED");
if (existing) console.log(`  reusing ${fileName} from the asset library`);
const imageId = existing?.id ?? (await uploadImage(headerPath));
for (const type of ["PRODUCT_PAGE_HEADER_ASSET", "APP_STORE_SEARCH_RESULTS_ASSET"]) {
  try {
    await api("POST", "/v1/appAssetLibraryPlacements", { data: { type: "appAssetLibraryPlacements", attributes: { placementType: type },
      relationships: { appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: loc.id } }, image: { data: { type: "appAssetLibraryImages", id: imageId } } } } });
    console.log(`  placed ${type}`);
  } catch (e) { console.log(`  NOT placed ${type}: ${(e as Error).message}`); }
}
