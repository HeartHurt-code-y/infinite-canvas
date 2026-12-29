import { useRef, useState } from "react";
import { ImagePlus, Plus, Trash2, X } from "lucide-react";
import { ImeInput } from "../../components/ImeTextField";
import { backendErrorMessage } from "../../lib/backend";
import { SquareModal } from "./CreationSquareDetail";
import { paletteHarmony, squarePaletteFromImage, type SquareColorRule, type SquarePalette } from "./creationSquarePalettes";

const rules: readonly { key: SquareColorRule; label: string }[] = [
  { key: "custom", label: "自定义" }, { key: "analogous", label: "临近色" },
  { key: "complementary", label: "互补色" }, { key: "triad", label: "三等分" },
];

export function CreationSquarePaletteEditor({ initial, onClose, onSave }: {
  initial: SquarePalette;
  onClose: () => void;
  onSave: (value: SquarePalette) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [mode, setMode] = useState<"manual" | "photo">("manual");
  const [rule, setRule] = useState<SquareColorRule>("custom");
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const selected = draft.colors[active] ?? "#c5ff47";
  const setColor = (value: string) => {
    setDraft(before => ({ ...before, colors: rule !== "custom" && active === 0
      ? paletteHarmony(value, before.colors.length, rule)
      : before.colors.map((color, index) => index === active ? value : color) }));
  };
  const importImage = async (file: File | undefined) => {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      const image = await squarePaletteFromImage(file);
      setDraft(before => ({ ...before, ...image }));
      setRule("custom");
      setActive(0);
      setMode("manual");
    } catch (reason) {
      setError("无法从图片提取配色。 " + backendErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const removeSelected = () => {
    setDraft(before => ({ ...before, colors: before.colors.filter((_, index) => index !== active) }));
    setActive(index => Math.min(index, draft.colors.length - 2));
  };
  return <SquareModal label={initial.name ? "编辑配色" : "创建配色"} variant="palette" onClose={onClose}>
    <form className="canvas-square-palette" onSubmit={event => {
      event.preventDefault();
      if (mode === "manual" && draft.colors.length && !busy) onSave({ ...draft, name: draft.name.trim() || "新色板" });
    }}>
      <header className="canvas-square-detail__header">
        <ImeInput aria-label="配色名称" autoFocus value={draft.name} placeholder="新色板"
          maxLength={60} onValueChange={name => setDraft(before => ({ ...before, name }))} />
        <button type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="canvas-square-palette__modes" role="tablist" aria-label="色板创建方式">
        <button type="button" role="tab" aria-selected={mode === "photo"} onClick={() => setMode("photo")}>从图片创建</button>
        <button type="button" role="tab" aria-selected={mode === "manual"} onClick={() => setMode("manual")}>自定义色板</button>
      </div>
      <div className="canvas-square-palette__editor">
        {mode === "manual" ? <div className="canvas-square-palette__controls">
          <div className="canvas-square-palette__anchors" aria-label="锚点">
            {draft.colors.map((color, index) => <button type="button" key={index} aria-label={"锚点 " + (index + 1)}
              aria-pressed={index === active} style={{ backgroundColor: color }} onClick={() => setActive(index)} />)}
          </div>
          <div className="canvas-square-palette__modes" role="tablist" aria-label="色板配色规则">
            {rules.map(({ key, label }) => <button type="button" role="tab" key={key} aria-selected={rule === key} onClick={() => {
              setRule(key);
              if (key !== "custom") setDraft(before => ({ ...before, colors: paletteHarmony(before.colors[0] ?? selected, before.colors.length, key) }));
            }}>{label}</button>)}
          </div>
          <label className="canvas-square-palette__color" style={{ backgroundColor: selected }}>
            <input type="color" aria-label="编辑当前颜色" value={selected} onChange={event => setColor(event.currentTarget.value)} />
            <span>{selected.toUpperCase()}</span>
          </label>
        </div> : null}
        <button type="button" className="canvas-square-palette__upload" disabled={busy}
          onClick={() => picker.current?.click()}
          onDragOver={event => event.preventDefault()} onDrop={event => {
            event.preventDefault();
            void importImage(event.dataTransfer.files[0]);
          }}>
          {draft.cover ? <img src={draft.cover} alt="" /> : <ImagePlus size={27} />}
          {busy ? "正在取色…" : "上传图片"}
        </button>
        <input ref={picker} type="file" accept="image/*" hidden onChange={event => {
          void importImage(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }} />
      </div>
      {error ? <p role="alert" className="canvas-square-palette__error">{error}</p> : null}
      {mode === "manual" ? <div className="canvas-square-palette__swatch-list">
        <header><span>色板</span><small>{draft.colors.length}/12</small></header>
        <div>
          {draft.colors.map((color, index) => <button type="button" key={index}
            className="canvas-square-palette__swatch" aria-pressed={index === active}
            aria-label={"色块 " + (index + 1) + " " + color.toUpperCase()} onClick={() => setActive(index)}>
            <i style={{ backgroundColor: color }} /><small>{index === 0 ? "主色 " : ""}{color.toUpperCase()}</small>
          </button>)}
          <button type="button" className="canvas-square__secondary" aria-label="添加颜色" disabled={draft.colors.length >= 12} onClick={() => {
            setDraft(before => ({ ...before, colors: [...before.colors, selected] }));
            setActive(draft.colors.length);
          }}><Plus size={16} /></button>
          <button type="button" className="canvas-square__secondary" aria-label="移除当前颜色" disabled={draft.colors.length <= 1}
            onClick={removeSelected}><Trash2 size={15} /></button>
        </div>
      </div> : null}
      <footer className="canvas-square-detail__footer">
        <button type="button" className="canvas-square__secondary" onClick={onClose}>取消</button>
        <button type="submit" className="canvas-square__primary" disabled={busy || mode === "photo"}>保存色板</button>
      </footer>
    </form>
  </SquareModal>;
}
