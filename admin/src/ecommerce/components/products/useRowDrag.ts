import { useState, type DragEvent } from 'react';

/**
 * Drag-and-drop of table rows by their handle: the dragged row takes the hovered row's place as
 * it moves (`onMove(from, to)`). Only a row whose handle was pressed is draggable, so the inputs
 * of the other cells keep selecting text normally.
 */
export function useRowDrag(onMove: (from: number, to: number) => void, enabled: boolean) {
  const [armed, setArmed] = useState<number | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const end = () => {
    setDragIndex(null);
    setArmed(null);
  };

  const rowProps = (index: number) => ({
    draggable: enabled && armed === index,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.effectAllowed = 'move';
      // Firefox starts a drag only with some data set.
      e.dataTransfer.setData('text/plain', String(index));
      setDragIndex(index);
    },
    onDragOver: (e: DragEvent) => {
      if (dragIndex === null) return;
      e.preventDefault();
      if (index !== dragIndex) {
        onMove(dragIndex, index);
        setDragIndex(index);
      }
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      end();
    },
    onDragEnd: end,
    style: { opacity: index === dragIndex ? 0.5 : 1 },
  });

  const handleProps = (index: number) => ({
    onMouseDown: () => enabled && setArmed(index),
    onMouseUp: () => dragIndex === null && setArmed(null),
    style: { cursor: enabled ? 'grab' : 'default', display: 'flex' } as const,
  });

  return { rowProps, handleProps };
}
