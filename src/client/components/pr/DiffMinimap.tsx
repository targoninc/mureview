import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject, WheelEvent as ReactWheelEvent } from 'react';
import type { FileDiffMetadata } from '@pierre/diffs';

export interface DiffMapRange {
  start: number;
  end: number;
  kind: 'addition' | 'deletion';
}

/**
 * New-file line ranges where the diff adds or removes lines. Deletions have no
 * new-file lines of their own, so a pure deletion marks the line it collapsed.
 */
export function diffMapRanges(fileDiff: FileDiffMetadata): DiffMapRange[] {
  const ranges: DiffMapRange[] = [];
  for (const hunk of fileDiff.hunks) {
    let line = Math.max(hunk.additionStart, 1);
    for (const content of hunk.hunkContent) {
      if (content.type === 'context') {
        line += content.lines;
        continue;
      }
      if (content.additions > 0) {
        ranges.push({ start: line, end: line + content.additions - 1, kind: 'addition' });
        line += content.additions;
      } else if (content.deletions > 0) {
        ranges.push({ start: line, end: line, kind: 'deletion' });
      }
    }
  }
  return ranges;
}

/** Lines in a file's contents, using the same split the diff renderer uses. */
export function countFileLines(contents: string): number {
  return contents === '' ? 0 : contents.split(/(?<=\n)/).length;
}

interface DiffMinimapMetrics {
  top: number;
  height: number;
  total: number;
  gutter: number;
  hGutter: number;
}

interface DiffMinimapProps {
  ranges: DiffMapRange[];
  totalLines: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Reattach the scroll listener when the rendered file changes. */
  resetKey: string;
  onNavigate: (line: number, behavior: 'smooth' | 'instant') => void;
}

const SCRUB_BEHAVIOR = 'instant' as const;

export function DiffMinimap({ ranges, totalLines, scrollRef, resetKey, onNavigate }: DiffMinimapProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [metrics, setMetrics] = useState<DiffMinimapMetrics | null>(null);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    let frame: number | null = null;
    const measure = () => {
      frame = null;
      const next = {
        top: scroll.scrollTop,
        height: scroll.clientHeight,
        total: scroll.scrollHeight,
        gutter: Math.max(0, scroll.offsetWidth - scroll.clientWidth),
        hGutter: Math.max(0, scroll.offsetHeight - scroll.clientHeight),
      };
      setMetrics((current) =>
        current &&
        Math.abs(current.top - next.top) < 1 &&
        current.height === next.height &&
        current.total === next.total &&
        current.gutter === next.gutter &&
        current.hGutter === next.hGutter
          ? current
          : next,
      );
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(measure);
    };
    measure();
    scroll.addEventListener('scroll', schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    // The full file is hydrated after mount; remeasure once its content settles.
    const timers = [120, 400].map((delay) => window.setTimeout(schedule, delay));
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      timers.forEach((timer) => window.clearTimeout(timer));
      scroll.removeEventListener('scroll', schedule);
      observer.disconnect();
    };
  }, [scrollRef, resetKey, totalLines]);

  const lineAt = useCallback(
    (clientY: number): number | null => {
      const track = trackRef.current;
      if (!track || totalLines < 1) return null;
      const rect = track.getBoundingClientRect();
      if (rect.height <= 0) return null;
      const ratio = Math.min(Math.max((clientY - rect.top) / rect.height, 0), 1);
      return Math.min(totalLines, Math.max(1, Math.ceil(ratio * totalLines)));
    },
    [totalLines],
  );

  const beginScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const line = lineAt(event.clientY);
    if (line === null) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = true;
    onNavigate(line, SCRUB_BEHAVIOR);
  };

  const scrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const line = lineAt(event.clientY);
    if (line !== null) onNavigate(line, SCRUB_BEHAVIOR);
  };

  const endScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const forwardWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    scrollRef.current?.scrollBy({ top: event.deltaY, left: event.deltaX });
  };

  const marks = useMemo(
    () =>
      ranges.map((range, index) => {
        const start = Math.min(Math.max(range.start, 1), totalLines);
        const end = Math.min(Math.max(range.end, start), totalLines);
        const top = totalLines > 0 ? ((start - 1) / totalLines) * 100 : 0;
        const height = totalLines > 0 ? ((end - start + 1) / totalLines) * 100 : 0;
        return (
          <button
            key={`${range.kind}:${start}:${index}`}
            type="button"
            className={`diff-minimap-mark diff-minimap-mark-${range.kind}`}
            style={{ top: `${top}%`, height: `${height}%` }}
            title={start === end ? `Jump to line ${start}` : `Jump to lines ${start}–${end}`}
            aria-label={start === end ? `Jump to line ${start}` : `Jump to lines ${start} to ${end}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => onNavigate(event.detail === 0 ? start : (lineAt(event.clientY) ?? start), 'smooth')}
          />
        );
      }),
    [ranges, totalLines, onNavigate, lineAt],
  );

  const heightRatio = metrics && metrics.total > 0 ? Math.min(1, metrics.height / metrics.total) : 1;
  const topRatio =
    metrics && metrics.total > 0 ? Math.min(1 - heightRatio, Math.max(0, metrics.top / metrics.total)) : 0;

  return (
    <div
      ref={trackRef}
      className="diff-minimap"
      style={{ right: (metrics?.gutter ?? 0) + 8, bottom: (metrics?.hGutter ?? 0) + 51 }}
      role="group"
      aria-label="Diff minimap"
      onPointerDown={beginScrub}
      onPointerMove={scrub}
      onPointerUp={endScrub}
      onPointerCancel={endScrub}
      onWheel={forwardWheel}
    >
      {metrics && metrics.total > metrics.height ? (
        <div
          className="diff-minimap-thumb"
          style={{ top: `${topRatio * 100}%`, height: `${Math.max(heightRatio * 100, 1.5)}%` }}
        />
      ) : null}
      {marks}
    </div>
  );
}
