// Official Cursor cube (cursor.com/brand, 2D light and dark). The brand kit
// ships both tones; ProviderLogos.tsx picks the one for the skin, so the
// mark never vanishes on a light skin and is never recoloured.
import { CursorLogo } from "./ProviderLogos";

interface IconProps {
  size?: number;
  className?: string;
}

export function CursorMark({ size = 16, className }: IconProps) {
  return <CursorLogo size={size} className={className} />;
}
