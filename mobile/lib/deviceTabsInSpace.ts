import type { DeviceTabs } from './openTabs'

// The other Devices' tabs in one Space only (its Root Drive key): each Device keeps just that
// Space's group, and a Device with no tabs in it is left out. The tab grid shows this, so the list
// matches the Space you're in. A copy of devicesInSpace in shared/open-tabs.mjs, which the phone's
// UI bundle can't reach; tests/unit/open-tabs.test.js runs the same cases on both.
export function devicesInSpace (devices: DeviceTabs[], space: string | null): DeviceTabs[] {
  if (!space) return []
  const out: DeviceTabs[] = []
  for (const device of devices || []) {
    const spaces = (device?.spaces || []).filter((s) => s && s.rootDriveKey === space && s.tabs?.length)
    if (spaces.length) out.push({ ...device, spaces })
  }
  return out
}
