export type DeviceIdentity = {
  id: string;
  name: string;
  platform: string;
  fingerprint: string;
  appVersion: string;
};

export function computeDeviceIdentity(): Promise<DeviceIdentity>;
export function readWindowsMachineId(execute?: (
  file: string, args: string[], options: {windowsHide: boolean; timeout: number}
) => Promise<{stdout: string}>): Promise<string>;
