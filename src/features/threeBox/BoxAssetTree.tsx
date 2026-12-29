import { useState, type CSSProperties } from "react";
import { Box, ChevronDown, ChevronRight, Crosshair, Eye, EyeOff, Pencil, Trash2 } from "lucide-react";
import type { AssetPart, BoxObject, PartEdit } from "./boxProject";

export interface AssetAddress { objectId: string; part?: string }

export function BoxAssetTree({ objects, parts, selected, disabled, height, onSelect, onFocus, onVisibility, onRename, onRemove }: {
  objects: BoxObject[];
  parts: Record<string, AssetPart[]>;
  selected: AssetAddress | null;
  disabled: boolean;
  height: number;
  onSelect: (target: AssetAddress) => void;
  onFocus: (target: AssetAddress) => void;
  onVisibility: (target: AssetAddress, hidden: boolean) => void;
  onRename: (target: AssetAddress, name: string) => void;
  onRemove: (target: AssetAddress) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);

  function rows(object: BoxObject) {
    const children = new Map<string | null, AssetPart[]>();
    for (const part of parts[object.id] ?? []) {
      const list = children.get(part.parent);
      if (list) list.push(part); else children.set(part.parent, [part]);
    }
    const overrides = new Map(object.parts?.map(part => [part.path, part]));
    function row(part: AssetPart | null, level: number) {
      const address: AssetAddress = part ? { objectId: object.id, part: part.path } : { objectId: object.id };
      const id = JSON.stringify([address.objectId, address.part]);
      const override: PartEdit | undefined = part ? overrides.get(part.path) : undefined;
      if (override?.removed) return null;
      const label = part ? override?.name ?? part.label : object.name;
      const hidden = part ? !!override?.hidden : !!object.hidden;
      const ownChildren = children.get(part?.path ?? null)?.filter(child => !overrides.get(child.path)?.removed);
      const hasChildren = !!ownChildren?.length;
      const open = expanded.has(id);
      const active = selected?.objectId === address.objectId && selected.part === address.part;
      function toggle() {
        setExpanded(old => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
      }

      return <div key={id} role="treeitem" aria-label={label} aria-level={level} aria-selected={active}
        aria-expanded={hasChildren ? open : undefined}>
        <div className="box-asset-tree__row" data-hidden={hidden || undefined} style={{ "--box-tree-indent": (level - 1) * 12 + "px" } as CSSProperties}>
          {hasChildren ? <button type="button" className="box-asset-tree__disclosure" aria-label={`${open ? "收起" : "展开"} ${label}`} onClick={toggle}>
            {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
          </button> : <span className="box-asset-tree__space"/>}
          {editing === id ? <form onSubmit={event => {
            event.preventDefault();
            const name = new FormData(event.currentTarget).get("name");
            if (typeof name === "string" && name.trim()) onRename(address, name.trim());
            setEditing(null);
          }}><input aria-label="元素名称" defaultValue={label} name="name" maxLength={150} autoFocus
            onFocus={event => event.currentTarget.select()} onBlur={() => setEditing(null)}
            onKeyDown={event => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.stopPropagation(); setEditing(null);
              }
            }}/></form> : <button type="button" className="box-asset-tree__name" aria-label={label} onClick={() => onSelect(address)}
            onDoubleClick={() => onFocus(address)} onKeyDown={event => {
              if (event.key === "F2" && !disabled) { event.preventDefault(); setEditing(id); }
            }}><Box size={14}/><span>{label}</span></button>}
          <div className="box-asset-tree__actions">
            <button type="button" data-tooltip="重命名元素" aria-label={`重命名 ${label}`} disabled={disabled} onClick={() => setEditing(id)}><Pencil size={12}/></button>
            <button type="button" data-tooltip={hidden ? "显示元素" : "隐藏元素"} aria-label={`${hidden ? "显示" : "隐藏"} ${label}`}
              disabled={disabled} onClick={() => onVisibility(address, !hidden)}>{hidden ? <EyeOff size={12}/> : <Eye size={12}/>}</button>
            <button type="button" data-tooltip="聚焦元素" aria-label={`聚焦 ${label}`} onClick={() => onFocus(address)}><Crosshair size={12}/></button>
            <button type="button" data-tooltip="删除元素" aria-label={`删除 ${label}`} disabled={disabled} onClick={() => onRemove(address)}><Trash2 size={12}/></button>
          </div>
        </div>
        {open && hasChildren && <div role="group">{ownChildren?.map(child => row(child, level + 1))}</div>}
      </div>;
    }
    return row(null, 1);
  }

  return <div className="box-editor__objects" role="tree" aria-label="场景元素" style={{ height }}>{objects.map(rows)}</div>;
}

export function BoxSeparator({ label, direction, value, min, max, onChange }: {
  label: string; direction: "horizontal" | "vertical"; value: number; min: number; max: number;
  onChange: (value: number) => void;
}) {
  const vertical = direction === "vertical";
  const change = (size: number) => onChange(Math.min(max, Math.max(min, Math.round(size))));
  return <div role="separator" aria-label={label} aria-orientation={direction} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
    className={`box-editor__separator box-editor__separator--${direction}`} tabIndex={0} onKeyDown={event => {
      if (event.key === "Home" || event.key === "End") { event.preventDefault(); change(event.key === "Home" ? min : max); }
      const decrease = vertical ? "ArrowRight" : "ArrowUp";
      const increase = vertical ? "ArrowLeft" : "ArrowDown";
      if (event.key === decrease || event.key === increase) { event.preventDefault(); change(value + (event.key === increase ? 12 : -12)); }
    }} onPointerDown={event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }}
    onPointerMove={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const pane = vertical ? event.currentTarget.parentElement : event.currentTarget.previousElementSibling;
      if (!pane) return;
      const rect = pane.getBoundingClientRect();
      change(vertical ? rect.right - event.clientX : event.clientY - rect.top);
    }}/>;
}
