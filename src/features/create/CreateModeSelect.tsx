import { CreateSelect } from "./CreateSelect";
import { CreateModeIcon } from "./createModeIcons";
import { AGENT_CREATION_MODES, type AgentCreationModeId } from "./createAgentModel";

const options = AGENT_CREATION_MODES.map(({ id, label, icon }) => ({
  value: id,
  label,
  icon: <CreateModeIcon mode={icon} className="create-select__mode-icon" />,
}));

export function CreateModeSelect({ mode, inline, onModeChange }: {
  readonly mode: AgentCreationModeId;
  readonly inline: boolean;
  readonly onModeChange: (mode: AgentCreationModeId) => void;
}) {
  const icon = AGENT_CREATION_MODES.find(item => item.id === mode)?.icon ?? "text";
  return <CreateSelect
    primary
    className="create-select--creation-mode"
    popoverClassName="create-select__popover--creation-mode"
    ariaLabel="创作类型"
    title="创作类型"
    showCheck
    value={mode}
    options={options}
    fallbackLabel={mode === "text" ? "文本生成" : "创作类型"}
    icon={<CreateModeIcon mode={icon} className="create-select__mode-icon" />}
    preferAbove={!inline}
    onChange={value => {
      const selected = AGENT_CREATION_MODES.find(item => item.id === value);
      if (selected) onModeChange(selected.id);
    }}
  />;
}
