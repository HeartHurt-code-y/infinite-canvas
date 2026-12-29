import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../../components/Icon";
import { toast } from "../../lib/toast";
import { moyuKlingImageDisplayParameters, moyuKlingLongSkill, type ModelParameterCapability, type ModelParameterValue } from "../../lib/modelCapabilities";
import { CreateModeSelect } from "./CreateModeSelect";
import { CreateModelSelect } from "./CreateModelSelect";
import { CreateParamControl } from "./CreateParamControls";
import { CreateSelect } from "./CreateSelect";
import {
  groupCapabilities,
  modeOperations,
  summarizeCount,
  summarizeDuration,
  summarizeParameterParts,
  type CreateModeId,
  type ParameterGroup,
} from "./createModel";
import { creationModeForStandard, type AgentCreationModeId } from "./createAgentModel";
import { JimengIcon } from "./JimengIcon";
import type { CreateModelOption } from "./useCreateSession";
import { CreateSeedream55Controls } from "./CreateSeedream55Controls";
import type { Seedream55Settings } from "./createSeedream55";

export interface CreateToolbarProps {
  readonly mode: CreateModeId;
  readonly onModeChange: (mode: AgentCreationModeId) => void;
  readonly inline: boolean;
  readonly model: CreateModelOption | null;
  readonly models: readonly CreateModelOption[];
  readonly onModelChange: (model: CreateModelOption) => void;
  readonly capabilities: readonly ModelParameterCapability[];
  readonly values: Readonly<Record<string, ModelParameterValue>>;
  readonly onParameterChange: (key: string, value: ModelParameterValue) => void;
  readonly canSubmit: boolean;
  readonly submitting: boolean;
  readonly disabledHint: string | null;
  /**
   * 提交失败的报错 id（页面上的 ErrorAlert）。
   *
   * 提交键用它做 `aria-describedby`：键盘用户走到提交键就知道刚才为什么失败。
   */
  readonly submitErrorId?: string | undefined;
  readonly onSubmit: () => void;
  /**
   * 打开主体选择器（原站普通创作档工具条上的 `@ 主体` 按钮）。
   *
   * 回调带上触发元素：浮层按它贴靠——原站那枚按钮点开的是同一块
   * 240 宽的浮层，锚点就是按钮本身。
   */
  readonly onOpenSubjects?: ((anchor: HTMLElement) => void) | undefined;
  readonly seedream55?: { readonly settings: Seedream55Settings; readonly onChange: (settings: Seedream55Settings) => void; readonly atlas?: boolean } | undefined;
  readonly onEnhanceText?: (() => void) | undefined;
  readonly onConfigureModel?: (() => void) | undefined;
}

/** 能力模式下拉：对应原站的「全能参考 / 首尾帧 / 智能多帧 / 智能编辑 / 超长视频」。 */
function AbilitySelect({
  group,
  value,
  onChange,
}: {
  readonly group: ParameterGroup;
  readonly value: ModelParameterValue | undefined;
  readonly onChange: (key: string, value: ModelParameterValue) => void;
}) {
  const capability = group.capabilities[0];
  if (!capability) return null;
  const current = value ?? capability.defaultValue;
  return (
    <CreateSelect
      ariaLabel={capability.key === "result_type" ? capability.label : "能力模式"}
      icon={<JimengIcon name="abilityIcon" />}
      value={String(current)}
      options={capability.options.map((option) => ({
        value: String(option.value),
        label: option.label,
      }))}
      /* 这是能力模式下拉，不是模型下拉：陈旧 id 时不能显示「默认模型」。 */
      fallbackLabel="默认模式"
      onChange={(id) => {
        const picked = capability.options.find((option) => String(option.value) === id);
        if (picked) onChange(capability.key, picked.value);
      }}
    />
  );
}

/**
 * 创作台底部参数工具条。
 *
 * 结构与原站创作页一一对应（实测顺序）：
 *   创作类型 → 模型 → 能力模式 → 参数（比例/分辨率/数量）→ 时长 → 提交
 *
 * 所有浮层都挂在 document.body 上：工具条本身是横向滚动容器
 * （`overflow-x: auto`），浮层留在工具条里会被祖先裁掉——这就是
 * 「模型和参数点不动」的历史根因。
 */
export function CreateToolbar({
  mode,
  onModeChange,
  inline,
  model,
  models,
  onModelChange,
  capabilities,
  values,
  onParameterChange,
  canSubmit,
  submitting,
  disabledHint,
  submitErrorId,
  onSubmit,
  onOpenSubjects,
  seedream55,
  onEnhanceText,
  onConfigureModel,
}: CreateToolbarProps) {
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });
  const settingsRef = useRef<HTMLDivElement>(null);
  const hasKlingModes = capabilities.some(field => field.key === "long_resolution");
  const klingLongSkill = hasKlingModes ? moyuKlingLongSkill(values) : null;
  const visibleCapabilities = useMemo(() => hasKlingModes
    ? moyuKlingImageDisplayParameters(capabilities, values)
    : capabilities, [capabilities, hasKlingModes, values]);
  const groups = useMemo(() => groupCapabilities(visibleCapabilities), [visibleCapabilities]);
  const abilityGroup = groups.find((group) => group.id === "ability");
  const durationGroup = groups.find((group) => group.id === "duration");
  /*
   * 比例与分辨率合在一个按钮；**数量是否单列取决于创作类型**。
   *
   * 原站两档的结构不一样（本轮活体实测）：
   *   · 图片档（`?type=image`）：创作类型 → 模型 → 「智能比例2K」(115)
   *     → 「2张」(55，独立浮层 320×97 / 8 个 34×36 数字磁贴)
   *     → 文字效果增强 → @主体 → 生成
   *   · 视频档（`?type=video`）：创作类型 → 模型 → 能力模式
   *     → 「16:9 480P 1」（比例+分辨率+数量**三合一**）
   *     → 「5s」（时长滑杆）→ 生成
   * 所以数量只在图片档拆出来单列；视频档保持三合一，跟原站一致。
   */
  const countStandsAlone = mode === "image";
  /* 原站的「文字效果增强」只在图片档；参数按钮的画框图标也只在图片档。 */
  const isImageMode = mode === "image";
  const parameterGroups = useMemo(
    () =>
      groups.filter(
        (group) =>
          group.id === "ratio" ||
          group.id === "resolution" ||
          (klingLongSkill === "ecommerce" && group.id === "other") ||
          (!countStandsAlone && group.id === "count"),
      ),
    [countStandsAlone, groups, klingLongSkill],
  );
  const countGroup = countStandsAlone ? groups.find((group) => group.id === "count") : undefined;
  const summaryExclusions = useMemo(() => new Set(hasKlingModes
    ? ["duration", "n", "series_amount", "result_type"] : ["duration"]), [hasKlingModes]);
  const summary = useMemo(
    () => summarizeParameterParts(visibleCapabilities, values, summaryExclusions),
    [visibleCapabilities, summaryExclusions, values],
  );
  const countSummary = useMemo(() => summarizeCount(visibleCapabilities, values), [visibleCapabilities, values]);
  const durationSummary = useMemo(
    () => summarizeDuration(capabilities, values),
    [capabilities, values],
  );

  /**
   * 模型列表：只留下能服务当前创作类型的模型。
   *
   * 图片类型同时看文生图与图生图（挂了参考素材就走图生图），
   * 只支持图生图的模型也必须能被选到。
   *
   * 平台 → 模型的二级拆分在 `CreateModelSelect` 里做，这里只负责
   * 「当前创作类型能用哪些模型」。
   */
  const modeModels = useMemo(() => {
    const operations = modeOperations(mode);
    return models.filter((item) =>
      item.operations.some((operation) => operations.includes(operation)),
    );
  }, [mode, models]);

  /*
   * 参数装不下时的滚动边缘。
   *
   * 原站实测（CSS 分包 `css/async/420`）：参数区是 `overflow:auto` 的横向滚动
   * 容器，左右两侧各有一个 64px 宽的绝对定位浮层（`.scroll-button-container`），
   * 里面的按钮默认 `opacity:0`，**容器 hover 时才 `opacity:1`**；
   * 同时滚动区按「还能往哪边滚」挂 `left-scrollable` / `right-scrollable` 类，
   * 用 `mask-image` 做边缘渐隐：
   *   · 只有左侧可滚：linear-gradient(90deg, transparent, #000 32px)
   *   · 只有右侧可滚：linear-gradient(270deg, transparent, #000 32px)
   *   · 两边都可滚：linear-gradient(90deg, transparent 32px, #000 calc(100% - 64px), transparent calc(100% - 32px))
   * hover 时渐隐带整体向内收 32px（边缘留一条实透的带），按钮浮上来。
   */
  useEffect(() => {
    const element = settingsRef.current;
    if (!element) return;
    const update = (): void => {
      const max = element.scrollWidth - element.clientWidth;
      setScrollEdges({
        left: element.scrollLeft > 1,
        right: max > 1 && element.scrollLeft < max - 1,
      });
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [groups.length, mode, modeModels.length, seedream55]);

  /** 按方向滚动参数区半屏（与原站的滚动按钮一致）。 */
  const scrollSettings = useCallback((direction: -1 | 1): void => {
    const element = settingsRef.current;
    if (!element) return;
    element.scrollBy({ left: (direction * element.clientWidth) / 2, behavior: "smooth" });
  }, []);

  return (
    <div className="create-toolbar">
      {/*
       * 参数区外壳：滚动容器与两块滚动浮层的共同父级。
       *
       * 浮层必须以**参数区**为定位基准，不能以整条工具条为基准：
       * 之前它们是 `.create-toolbar`（position: relative）的绝对定位子元素，
       * `right: 0` 落在整条工具条的右缘——那里正好是动作区（消耗位 + 提交键）。
       * 那枚 `opacity: 0` 的滚动按钮因此**完全盖在提交键上**（实测两者矩形
       * 只差 3px），点击全被它吃掉：它只 scrollBy 参数区，参数没溢出时什么
       * 也不发生，于是表现为「点发送没反应」，后端连一条日志都没有。
       */}
      <div className="create-toolbar__params">
        <div
          className="create-toolbar__settings"
          ref={settingsRef}
          data-scroll-left={scrollEdges.left ? "true" : "false"}
          data-scroll-right={scrollEdges.right ? "true" : "false"}
        >
          <CreateModeSelect mode={creationModeForStandard(mode)} inline={inline} onModeChange={onModeChange} />
          {!model && onConfigureModel ? <button className="create-param-button" type="button"
            onClick={onConfigureModel}>
            <JimengIcon name="paramsFrame" />{seedream55 ? "配置 Seedream 5.5" : "配置模型"}
          </button> : seedream55 && onConfigureModel && model ? (
            <CreateSelect ariaLabel="模型" title="Seedream 5.5" value={model.modelDefinitionId}
              fallbackLabel="Seedream 5.5" icon={<JimengIcon name="paramsFrame" />}
              options={modeModels.map(item => ({ value: item.modelDefinitionId,
                label: "Seedream 5.5", description: item.providerName }))}
              onChange={id => {
                const selected = modeModels.find(item => item.modelDefinitionId === id);
                if (selected) onModelChange(selected);
              }} />
          ) : <CreateModelSelect
            models={modeModels}
            model={model}
            onModelChange={onModelChange}
          />}
          {abilityGroup ? (
            <AbilitySelect
              group={abilityGroup}
              value={values[abilityGroup.capabilities[0]?.key ?? ""]}
              onChange={onParameterChange}
            />
          ) : null}
          {seedream55 ? <CreateSeedream55Controls {...seedream55} /> : <>
          <CreateParamControl
            ariaLabel="生成参数"
            /*
             * 参数按钮的图标**按档位**给（原站实测）：
             *   · 图片档「智能比例2K」：前置 16×16 画框图标；
             *   · 视频档「16:9 720P」：**没有**图标。
             */
            icon={isImageMode ? <JimengIcon name="paramsFrame" /> : undefined}
            summary={summary}
            groups={parameterGroups}
            values={values}
            onChange={onParameterChange}
            panelMinWidth={336}
          />
          {countGroup ? (
            <CreateParamControl
              ariaLabel="生成数量"
              icon={<JimengIcon name="countStack" />}
              summary={countSummary}
              groups={[countGroup]}
              values={values}
              onChange={onParameterChange}
              panelMinWidth={320}
            />
          ) : null}
          </>}
          {durationGroup ? (
            <CreateParamControl
              ariaLabel="生成时长"
              /* 原站视频档的「5s」按钮前置一枚时钟图标。 */
              icon={<JimengIcon name="durationIcon" />}
              summary={durationSummary}
              groups={[durationGroup]}
              values={values}
              onChange={onParameterChange}
            />
          ) : null}
          {/*
         * 「文字效果增强」与「@主体」两枚图标钮（原站普通浮坞也有）。
         *
         * 原站图片生成档工具条实测（左→右）：
         *   创作类型(100) → 模型(120) → 「智能比例2K」(115) → 「2张」(55)
         *   → 文字效果增强(32) → @主体(32) → 生成(32)
         * 原站视频生成档实测：
         *   创作类型(100) → 模型(144) → 全能参考(84) → 「16:9 720P」(104)
         *   → 「5s」(49) → @主体(32) → 生成(32)
         * 原站这两档都用原站的图标，本地先前的通用图标库与原站形状不同，
         * 一眼能看出来。
        {/*
         * 「文字效果增强」只在**图片档**（原站视频档没有这枚，实测如上）。
         * 「@主体」两档都有。
         *
         * 两个能力本项目后端都没有，按 AGENTS.md「Agent 模式约定」的规矩：
         * 结构定死、交互做全、点击给出明确说明，不静默失败、不藏起来。
         */}
          {isImageMode ? (
            <button
              type="button"
              className="create-toolbar__tool"
              aria-label="文字效果增强"
              data-tooltip="文字效果增强"
              onClick={onEnhanceText ?? (() => toast("当前模型未接入文字效果增强。"))}
            >
              <JimengIcon name="textEffect" />
            </button>
          ) : null}
          <button
            type="button"
            className="create-toolbar__tool"
            aria-label="添加主体"
            onClick={(event) => onOpenSubjects?.(event.currentTarget)}
          >
            <JimengIcon name="subjectIcon" />
          </button>
        </div>

        {/*
         * 左右滚动浮层（原站 `.scroll-button-container`）。
         *
         * 原站把这两块做成参数区**两侧**的 64px 绝对定位浮层，按钮默认透明、
         * hover 工具条才显形；渐隐交给参数区的 `mask-image`。
         *
         * 它们是参数区（`.create-toolbar__params`）的子元素，不是整条工具条的
         * 子元素——定位基准必须是参数区，否则右缘会落到动作区的提交键上。
         */}
        <div className="create-toolbar__scroll-zone create-toolbar__scroll-zone--left">
          <button
            type="button"
            className="create-toolbar__scroll"
            aria-label="向左滚动参数"
            tabIndex={scrollEdges.left ? 0 : -1}
            data-active={scrollEdges.left ? "true" : "false"}
            onClick={() => scrollSettings(-1)}
          >
            <Icon name="caret-left" size="xs" aria-hidden="true" />
          </button>
        </div>
        <div className="create-toolbar__scroll-zone create-toolbar__scroll-zone--right">
          <button
            type="button"
            className="create-toolbar__scroll"
            aria-label="向右滚动参数"
            tabIndex={scrollEdges.right ? 0 : -1}
            data-active={scrollEdges.right ? "true" : "false"}
            onClick={() => scrollSettings(1)}
          >
            <Icon name="caret-right" size="xs" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="create-toolbar__actions">
        {disabledHint && !seedream55 ? (
          <span className="create-hint" role="status">
            {disabledHint}
          </span>
        ) : null}
        <button
          type="button"
          className="create-submit"
          disabled={!canSubmit || submitting}
          aria-label={submitting ? "生成中" : "生成"}
          aria-describedby={submitErrorId}
          onClick={onSubmit}
        >
          {submitting ? (
            <Icon name="circle-notch" size="sm" data-spin="true" aria-hidden="true" />
          ) : (
            <JimengIcon name="submit" size="1.25rem" />
          )}
        </button>
      </div>
    </div>
  );
}
