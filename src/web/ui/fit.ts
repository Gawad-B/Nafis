// Says whether a table fits its box. Below 1024 px a table that fits needs no box of its own (styles/ui.css),
// so its head can stick under the top bar; one that does not fit keeps its sideways scrolling.
import { useCallback } from 'react';

export function useFits() {
  return useCallback((box: HTMLDivElement | null) => {
    const table = box?.querySelector('table');
    if (!box || !table) return;
    let frame = 0;
    // A frame later, so that the change of the box does not answer the observer within its own round.
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => box.toggleAttribute('data-fits', table.offsetWidth <= box.clientWidth));
    });
    observer.observe(box);
    observer.observe(table);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
}
