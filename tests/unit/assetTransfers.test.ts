import { describe, expect, it } from 'vitest';
import { repeatedWorldAssetTransfers, type AssetTransfer } from '../e2e/assetTransfers.ts';

const ORIGIN = 'http://127.0.0.1:4175';
const CHUNK = `${ORIGIN}/world/campus/chunks/c_2031_21596/ortho_512.jpg`;

const full = (url: string): AssetTransfer => ({ url, completed: true, status: 200, bodyBytes: 55_002 });

describe('repeatedWorldAssetTransfers', () => {
  it('fails when two full answers for a world asset crossed the network', () => {
    expect(repeatedWorldAssetTransfers([full(CHUNK), full(CHUNK)], ORIGIN)).toEqual([CHUNK]);
  });

  it('passes for 200 then 304 revalidation', () => {
    const notModified: AssetTransfer = { url: CHUNK, completed: true, status: 304, bodyBytes: 0 };
    expect(repeatedWorldAssetTransfers([full(CHUNK), notModified], ORIGIN)).toEqual([]);
  });

  it('passes for an aborted request followed by a full answer', () => {
    const aborted: AssetTransfer = { url: CHUNK, completed: false, status: 0, bodyBytes: 0 };
    expect(repeatedWorldAssetTransfers([aborted, full(CHUNK)], ORIGIN)).toEqual([]);
  });

  it('passes for an answer served from the browser cache', () => {
    const cached: AssetTransfer = { url: CHUNK, completed: true, status: 200, bodyBytes: 0, fromCache: true };
    expect(repeatedWorldAssetTransfers([full(CHUNK), cached, cached], ORIGIN)).toEqual([]);
  });

  it('ignores URLs outside the world assets and other origins', () => {
    const app = `${ORIGIN}/assets/index.js`;
    const otherOrigin = `http://127.0.0.1:9999/world/campus/chunks/x/ortho_512.jpg`;
    const blob = 'blob:http://127.0.0.1:4175/1234';
    expect(repeatedWorldAssetTransfers([full(app), full(app), full(otherOrigin), full(otherOrigin), full(blob), full(blob)], ORIGIN)).toEqual([]);
  });

  it('fails for any world family: chunks, buildings, station, furniture, textures', () => {
    const urls = [
      CHUNK,
      `${ORIGIN}/world/derived/buildings/models/mensa.glb.gz`,
      `${ORIGIN}/world/derived/station/stops.glb.gz`,
      `${ORIGIN}/world/derived/street-furniture.json`,
      `${ORIGIN}/world/textures/red_brick.jpg`,
    ];
    expect(repeatedWorldAssetTransfers(urls.flatMap((url) => [full(url), full(url)]), ORIGIN)).toEqual(urls);
  });
});
