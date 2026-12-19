/** 순서 바꾸는 파일 목록 — 끌어서 옮기거나 위·아래 단추로 (합본 PDF·붙임 순서) */

import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, ChevronsDown, ChevronsUp, GripVertical, X } from "lucide-react";
import { focusAfterRemove } from "../../lib/focus-after-remove";
import { FormatBadge } from "./FormatBadge";
import { useFileMenu } from "./file-menu";
import { baseName, formatOf } from "../../lib/format";

/** 한 번에 그리는 줄 수 ("더 보기"로 늘린다): 사진 2,000장을 넣으면 줄마다 끌기 부품까지 요소 4만 6천 개를 그리고 진행 알림마다 다시 그렸다 */
const PAGE = 100;

/** 줄 하나. 진행 알림마다 목록이 다시 그려져도 값이 그대로인 줄은 다시 그리지 않는다(넘기는 함수는 목록에서 한 벌만) */
const Row = memo(function Row({ path, index, total, onMoveAt, onRemoveAt, note, disabled = false }: {
  path: string; index: number; total: number; onMoveAt: (from: number, to: number) => void; onRemoveAt: (at: number) => void; note?: string; disabled?: boolean;
}) {
  const onMove = (to: number) => onMoveAt(index, to);
  const onRemove = () => onRemoveAt(index);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: path, disabled });
  const menu = useFileMenu();
  return (
    <li ref={setNodeRef} className="kd-order-row" data-dragging={isDragging}
      style={{ transform: CSS.Transform.toString(transform), transition }} {...attributes}
      onContextMenu={(e) => menu.open(e, path, {
        before: [
          { label: "맨 위로", icon: <ChevronsUp size={14} />, disabled: disabled || index === 0, onClick: () => onMove(0) },
          { label: "위로", icon: <ChevronUp size={14} />, disabled: disabled || index === 0, onClick: () => onMove(index - 1) },
          { label: "아래로", icon: <ChevronDown size={14} />, disabled: disabled || index === total - 1, onClick: () => onMove(index + 1) },
          { label: "맨 아래로", icon: <ChevronsDown size={14} />, disabled: disabled || index === total - 1, onClick: () => onMove(total - 1) },
        ],
        after: [{ label: "목록에서 빼기", icon: <X size={14} />, disabled, hint: disabled ? "작업이 끝난 뒤 뺄 수 있습니다" : undefined, onClick: onRemove }],
      })}>
      <button type="button" className="kd-icon-btn kd-grip" {...listeners} aria-label="끌어서 순서 바꾸기" tabIndex={-1}>
        <GripVertical size={15} />
      </button>
      <span className="kd-order-n kd-num">{index + 1}</span>
      <FormatBadge format={formatOf(path)} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold" style={{ overflowWrap: "anywhere" }}>{baseName(path)}</span>
        {note && <span className="kd-row-desc block">{note}</span>}
      </span>
      <button type="button" className="kd-icon-btn" disabled={disabled || index === 0} onClick={() => onMove(index - 1)} aria-label={`${baseName(path)} 위로`}><ChevronUp size={15} /></button>
      <button type="button" className="kd-icon-btn" disabled={disabled || index === total - 1} onClick={() => onMove(index + 1)} aria-label={`${baseName(path)} 아래로`}><ChevronDown size={15} /></button>
      <button type="button" className="kd-icon-btn" disabled={disabled} onClick={onRemove} aria-label={`${baseName(path)} 빼기`}><X size={14} /></button>
    </li>
  );
});

/** disabled: 이 목록으로 일하는 중 (합치는 동안 옮기거나 빼면 화면 순서와 실제 결과가 달라진다) */
export function OrderList({ items, onChange, notes, disabled = false }: { items: string[]; onChange: (next: string[]) => void; notes?: Record<string, string>; disabled?: boolean }) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    onChange(arrayMove(items, items.indexOf(String(e.active.id)), items.indexOf(String(e.over.id))));
  };
  // 줄에 넘기는 함수는 지금 목록을 본다 (목록이 바뀔 때마다 새로 만들면 모든 줄이 다시 그려졌다)
  const latest = useRef({ items, onChange });
  latest.current = { items, onChange };
  const onMoveAt = useCallback((from: number, to: number) => latest.current.onChange(arrayMove(latest.current.items, from, to)), []);
  const onRemoveAt = useCallback((at: number) => {
    refocus.current = at;
    latest.current.onChange(latest.current.items.filter((_, i) => i !== at));
  }, []);
  const [limit, setLimit] = useState(PAGE);
  const visible = items.length > limit ? items.slice(0, limit) : items;
  // 뺀 줄 자리: 다시 그린 뒤 그 자리에 온 줄(마지막 줄이었으면 앞 줄)의 빼기로 (누른 단추가 줄과 함께 사라져 초점이 본문으로 빠졌다).
  // 줄이 다 빠진 뒤의 초점은 쓰는 곳이 정한다
  const list = useRef<HTMLOListElement>(null);
  const refocus = useRef<number | null>(null);
  useEffect(() => {
    const at = refocus.current;
    refocus.current = null;
    if (at !== null) focusAfterRemove(list.current?.children, at);
  }, [items]);
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={visible} strategy={verticalListSortingStrategy}>
        <ol className="kd-order" ref={list}>
          {visible.map((p, i) => (
            <Row key={p} path={p} index={i} total={items.length} note={notes?.[p]} disabled={disabled} onMoveAt={onMoveAt} onRemoveAt={onRemoveAt} />
          ))}
        </ol>
      </SortableContext>
      {items.length > visible.length && (
        // 뒤 줄은 순서를 바꾸지 않으면 그대로 그 차례로 들어간다. 맨 위·맨 아래로 옮기기는 보이는 줄에서도 된다
        <button type="button" className="kd-link kd-small mt-2" onClick={() => setLimit((n) => n + PAGE)}>
          나머지 {(items.length - visible.length).toLocaleString("ko-KR")}개 더 보기
        </button>
      )}
    </DndContext>
  );
}
