import { SvgXml } from "react-native-svg";

// The same eta as the desktop favicon, without the app-icon background.
const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="215 190 600 640">
  <defs><linearGradient id="silver" x1="0" y1="0" x2="0.35" y2="1">
    <stop stop-color="#ffffff"/><stop offset="0.45" stop-color="#bec4d0"/><stop offset="1" stop-color="#4e566b"/>
  </linearGradient></defs>
  <path d="M346.043 330.739L336.036 318.646Q411.509 234.000 450.287 234.000Q487.398 234.000 487.398 275.281Q487.398 287.373 476.557 323.233L446.535 426.643Q517.421 319.897 562.246 276.949Q607.071 234.000 645.850 234.000Q693.802 234.000 693.802 287.790Q693.802 306.137 684.628 339.912L609.156 613.866Q582.052 712.273 582.052 769.815Q582.052 781.491 583.303 794.000L521.590 794.000Q519.089 777.321 519.089 763.144Q519.089 708.103 545.775 612.615L620.414 344.082Q627.503 318.646 627.503 305.720Q627.503 281.952 608.322 281.952Q581.218 281.952 522.424 352.630Q463.631 423.308 416.095 534.640L392.328 611.364L330.198 611.364L416.929 316.144Q421.099 302.384 421.099 295.713Q421.099 279.034 408.590 279.034Q393.162 279.034 346.043 330.739Z" fill="url(#silver)"/>
</svg>`;

export function EtaMark({ size }: { size: number }) {
  return <SvgXml xml={mark} width={size} height={size} />;
}

const glow = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 800" preserveAspectRatio="none">
 <defs><radialGradient id="glow" cx="50%" cy="100%" rx="98%" ry="68%">
   <stop stop-color="#142849"/><stop offset="0.65" stop-color="#0c1320"/><stop offset="1" stop-color="#09090a"/>
 </radialGradient></defs><rect width="360" height="800" fill="url(#glow)"/>
</svg>`;
export function DraftGlow() {
  return <SvgXml xml={glow} width="100%" height="100%" />;
}
