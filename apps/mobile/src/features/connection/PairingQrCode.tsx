import { qrCodePath } from "@t3tools/client-runtime/qr-code-path";
import Svg, { Path, Rect } from "react-native-svg";

/** Always dark on white: scanners read inverted codes poorly. */
export function PairingQrCode(props: {
  readonly value: string;
  readonly size: number;
  readonly accessibilityLabel: string;
}) {
  const { path, size: viewBoxSize } = qrCodePath(props.value, "L", 4);
  return (
    <Svg
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.accessibilityLabel}
      width={props.size}
      height={props.size}
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
    >
      <Rect width={viewBoxSize} height={viewBoxSize} fill="#fff" />
      <Path d={path} fill="#000" />
    </Svg>
  );
}
