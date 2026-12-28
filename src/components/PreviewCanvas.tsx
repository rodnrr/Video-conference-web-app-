import { useEffect, useRef } from 'react';

type Props = {
  canvas: HTMLCanvasElement | null;
  className?: string;
  mirrored?: boolean;
};

export function PreviewCanvas({ canvas, className, mirrored }: Props) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = host.current;
    if (!node || !canvas) return;
    canvas.className = `h-full w-full object-cover ${mirrored ? 'scale-x-[-1]' : ''}`;
    canvas.setAttribute('data-testid', 'preview-canvas');
    node.replaceChildren(canvas);
    return () => {
      if (canvas.parentElement === node) node.removeChild(canvas);
    };
  }, [canvas, mirrored]);

  return <div ref={host} className={className} />;
}
