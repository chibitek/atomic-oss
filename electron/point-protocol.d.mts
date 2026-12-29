export interface PointedRect { x: number; y: number; width: number; height: number }
export interface PointedCapture {
  what: "spot" | "trail";
  point: { x: number; y: number };
  display: PointedRect;
  path?: Array<[number, number, number]>;
  app?: string;
  windowTitle?: string;
}
export function describeCapture(event: PointedCapture, options?: { picture?: boolean }): string;
