import { useState } from "react";
import type { ModelParameterCapability, ModelParameterValue } from "../../lib/modelCapabilities";

type FieldProps = {
  readonly field: ModelParameterCapability;
  readonly value: ModelParameterValue | undefined;
  readonly onChange: (value: ModelParameterValue | undefined) => void;
};

function ParameterInput({ field, value, onChange }: FieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const numeric = field.type === "number" || field.type === "integer";
  return <input
    type={numeric ? "number" : "text"}
    step={numeric ? field.step ?? (field.type === "integer" ? 1 : "any") : undefined}
    value={draft ?? (value === undefined ? "" : String(value))}
    placeholder={field.defaultValue === "" ? "默认" : String(field.defaultValue)}
    onChange={event => {
      const input = event.currentTarget;
      setDraft(input.value);
      if (input.validity.badInput) return;
      if (input.value === "") onChange(undefined);
      else if (!numeric) onChange(input.value);
      else if (Number.isFinite(input.valueAsNumber)) onChange(input.valueAsNumber);
    }}
    onBlur={() => setDraft(null)}
  />;
}

function ParameterField({ field, value, onChange }: FieldProps) {
  const options = field.options.length > 0 ? field.options : field.type === "boolean"
    ? [{ value: true, label: "开启" }, { value: false, label: "关闭" }]
    : [];
  const index = options.findIndex(option => option.value === value);
  const defaultOption = options.find(option => option.value === field.defaultValue);
  const defaultLabel = defaultOption?.label ?? String(field.defaultValue);
  return <label className="create-agent-settings-field" title={field.description}>
    <span>{field.label}</span>
    {options.length > 0 ? (
      <select value={index >= 0 ? String(index) : value === undefined ? "" : "saved"}
        onChange={event => onChange(event.target.value === "" ? undefined : options[Number(event.target.value)]?.value)}>
        <option value="">{field.optional || !defaultLabel ? "默认" : `默认（${defaultLabel}）`}</option>
        {index < 0 && value !== undefined && <option value="saved" disabled>{String(value)}（当前值）</option>}
        {options.map((option, i) => <option key={i} value={String(i)}>{option.label}</option>)}
      </select>
    ) : <ParameterInput field={field} value={value} onChange={onChange} />}
  </label>;
}

export function CreateAgentMediaFields({ fields, values, onChange }: {
  readonly fields: readonly ModelParameterCapability[];
  readonly values: Readonly<Record<string, ModelParameterValue>> | undefined;
  readonly onChange: (key: string, value: ModelParameterValue | undefined) => void;
}) {
  if (!fields.length) return null;
  return <details className="create-agent-settings-extra">
    <summary>模型参数</summary>
    <div className="create-agent-settings-extra__fields">
      {fields.map(field => <ParameterField key={field.key} field={field} value={values?.[field.key]}
        onChange={value => onChange(field.key, value)} />)}
    </div>
  </details>;
}
