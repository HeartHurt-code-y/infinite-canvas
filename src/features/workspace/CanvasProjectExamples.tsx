import { Background, Position, ReactFlow, type Edge, type Node } from "@xyflow/react";
import { ArrowLeft, Copy, Film, Image, Type } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { canvasProjectExamples, exampleKindLabels, type CanvasProjectExample } from "./canvasProjectExampleData";

const kindIcons = { prompt: Type, image: Image, video: Film };

function ExampleWorkflow({ example }: { readonly example: CanvasProjectExample }) {
  const nodes = useMemo<Node[]>(() => example.steps.map(step => ({
    id: step.id,
    position: { x: step.column * 235, y: step.row * 120 },
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    className: "canvas-example-flow__node",
    data: { label: <><small>{exampleKindLabels[step.kind]}</small><strong>{step.title}</strong></> },
    ariaLabel: exampleKindLabels[step.kind] + " " + step.title,
    focusable: false,
  })), [example]);
  const edges = useMemo<Edge[]>(() => example.links.map(([source, target]) => ({
    id: source + "-" + target, source, target, type: "smoothstep", focusable: false,
  })), [example]);

  return <div className="canvas-example-flow" aria-label="只读工作流">
    <ReactFlow id="canvas-project-example" nodes={nodes} edges={edges} nodesDraggable={false} nodesConnectable={false}
      elementsSelectable={false} edgesReconnectable={false} zoomOnDoubleClick={false}
      preventScrolling={false} fitView fitViewOptions={{ maxZoom: 1, padding: 0.22 }} minZoom={0.15}>
      <Background gap={20} />
    </ReactFlow>
  </div>;
}

export function CanvasProjectExamples({ busy, onCopy }: {
  readonly busy: boolean;
  readonly onCopy: (example: CanvasProjectExample) => Promise<void>;
}) {
  const [selected, setSelected] = useState<CanvasProjectExample | null>(null);
  const [view, setView] = useState<"workflow" | "storyboard">("workflow");
  const [error, setError] = useState<unknown>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocusId = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (selected) heading.current?.focus();
    else if (returnFocusId.current) document.getElementById(returnFocusId.current)?.focus();
  }, [selected]);

  if (!selected) return <div className="canvas-project-examples">
    {canvasProjectExamples.map(example => <article key={example.id} className="canvas-tool-pane">
      <div className="canvas-project-example__stages" aria-hidden="true">
        {Array.from(new Set(example.steps.map(step => step.kind))).map(kind => {
          const Icon = kindIcons[kind];
          return <Icon key={kind} size={17} />;
        })}
      </div>
      <h3>{example.title}</h3>
      <p className="canvas-tool-muted">{example.description}</p>
      <button id={"preview-example-" + example.id} type="button" disabled={busy} onClick={event => {
        returnFocusId.current = event.currentTarget.id;
        setError(null);
        setView("workflow");
        setSelected(example);
      }} aria-label={"预览 " + example.title}>预览示例</button>
    </article>)}
  </div>;

  return <section className="canvas-tool-stack">
    <div className="canvas-project-example__header">
      <button type="button" disabled={busy} onClick={() => setSelected(null)}><ArrowLeft size={16} aria-hidden />返回示例</button>
      <div><h3 ref={heading} tabIndex={-1}>{selected.title}</h3><p className="canvas-tool-muted">{selected.description}</p></div>
      <button type="button" data-primary disabled={busy} onClick={() => {
        setError(null);
        void onCopy(selected).catch(setError);
      }}><Copy size={16} aria-hidden />{busy ? "正在复制…" : "复制为新画布"}</button>
    </div>
    <div className="canvas-tool-bar">
      <button type="button" aria-pressed={view === "workflow"} onClick={() => setView("workflow")}>工作流</button>
      <button type="button" aria-pressed={view === "storyboard"} onClick={() => setView("storyboard")}>故事板</button>
      <p className="canvas-tool-muted">只读预览 · {selected.steps.length} 个节点</p>
    </div>
    {error != null ? <ErrorAlert label="复制示例失败" error={error} hint="检查当前画布是否已保存，再重试复制。" /> : null}
    {view === "workflow" ? <ExampleWorkflow key={selected.id} example={selected} /> :
      <ol className="canvas-example-storyboard">
        {selected.steps.map(step => {
          const Icon = kindIcons[step.kind];
          return <li key={step.id} className="canvas-tool-pane">
            <small><Icon size={15} aria-hidden />{exampleKindLabels[step.kind]}</small>
            <h4>{step.title}</h4>
            <p>{step.prompt}</p>
          </li>;
        })}
      </ol>}
  </section>;
}
