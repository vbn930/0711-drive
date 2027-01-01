/** Street furniture in the real game: station plaza day/night, lamp glow, mobile culling, and lamp/bollard colliders. */
import { expect } from '@playwright/test';
import { test } from './displayGuard.ts';
import { hook, open, settle, shot, teleport } from './helpers.ts';

test('shows street furniture near S-Bahn plaza by day and glows lamp lenses at night @smoke', async ({ page }) => {
  await open(page);
  // View looking across Universitätsstraße & S-Bahn plaza rim where road lamps, benches, signs and station meet.
  await teleport(page, -230, -195, -2.2);
  await settle(page);

  const dayStats = await hook(page, (g) => g.getStreetFurnitureStats());
  expect(dayStats).not.toBeNull();
  expect(dayStats.visibleZones).toBeGreaterThan(0);
  expect(dayStats.visibleDrawCalls).toBeLessThanOrEqual(6);
  expect(dayStats.colliderCount).toBeGreaterThan(200);
  expect(dayStats.nightGlow).toBe(0);
  await shot(page, 'street-furniture-station-day');

  // Switch to night mode: lamp lenses glow via shared uniform with zero extra draw calls.
  await hook(page, (g) => g.setTimeOfDay('night'));
  await page.waitForTimeout(150);
  const nightStats = await hook(page, (g) => g.getStreetFurnitureStats());
  expect(nightStats.nightGlow).toBe(1);
  expect(nightStats.visibleDrawCalls).toBe(dayStats.visibleDrawCalls);
  await shot(page, 'street-furniture-station-night');

  // Move along Universitätsstraße near Informatik where street lamps and signs line the road.
  await teleport(page, -155, -75, -0.55);
  await settle(page);
  await shot(page, 'street-furniture-lamps-night');

  await hook(page, (g) => g.setTimeOfDay('day'));
  await page.waitForTimeout(150);
  await shot(page, 'street-furniture-lamps-day');
});
