import { type ComponentProps, Suspense, lazy } from "react";
import type * as FileTypeIconModule from "./FileTypeIcon";

type FileTypeIconProps = ComponentProps<typeof FileTypeIconModule.FileTypeIcon>;
type DirTypeIconProps = ComponentProps<typeof FileTypeIconModule.DirTypeIcon>;

const FileTypeIconImpl = lazy(() =>
  import("./FileTypeIcon").then((m) => ({ default: m.FileTypeIcon })),
);
const DirTypeIconImpl = lazy(() =>
  import("./FileTypeIcon").then((m) => ({ default: m.DirTypeIcon })),
);

function IconFallback({
  size = 13,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={`pointer-events-none inline-block shrink-0 ${className ?? ""}`.trim()}
      style={{ width: size, height: size }}
    />
  );
}

export function FileTypeIcon(props: FileTypeIconProps) {
  return (
    <Suspense
      fallback={<IconFallback size={props.size} className={props.className} />}
    >
      <FileTypeIconImpl {...props} />
    </Suspense>
  );
}

export function DirTypeIcon(props: DirTypeIconProps) {
  return (
    <Suspense
      fallback={<IconFallback size={props.size} className={props.className} />}
    >
      <DirTypeIconImpl {...props} />
    </Suspense>
  );
}
