import type { LinuxLocalControlStatus } from "./ogb";

export interface DesktopLocalControl {
  status(): Promise<LinuxLocalControlStatus>;
  enable(): Promise<LinuxLocalControlStatus>;
  disable(): Promise<LinuxLocalControlStatus>;
  retry(): Promise<LinuxLocalControlStatus>;
  setExistingProfileAuth?(authorized: boolean): Promise<{ authorized: boolean; ready: boolean; status: string; existingProfileAuthorized: boolean; message?: string }>;
}
