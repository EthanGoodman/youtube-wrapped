/** The 2FA setup QR code as an inline SVG, in the site's colours (as the Python app drew it with segno). */
import { renderSVG } from "uqr";

export function qrSvg(uri: string): string {
  return renderSVG(uri, { ecc: "M", border: 2, pixelSize: 5, blackColor: "#1A1714", whiteColor: "#FBF6EC" });
}
