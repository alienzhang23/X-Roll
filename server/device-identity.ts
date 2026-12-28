import { computeDeviceIdentity, type DeviceIdentity } from '../skills/x-roll-studio/scripts/device-identity.mjs';

export type { DeviceIdentity };

let cachedIdentity: Promise<DeviceIdentity> | undefined;

export function getDeviceIdentity(): Promise<DeviceIdentity> {
  return cachedIdentity ??= computeDeviceIdentity().catch(error => {
    cachedIdentity = undefined;
    throw error;
  });
}
