import * as v from "valibot";

export const directorRoleDraftSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(48)),
  description: v.pipe(v.string(), v.trim(), v.maxLength(160)),
  rules: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(28000)),
});

export type DirectorRoleDraft = v.InferOutput<typeof directorRoleDraftSchema>;

const roleFileSchema = v.object({
  path: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
  content: v.pipe(v.string(), v.maxLength(28000)),
});
export type DirectorRoleFile = v.InferOutput<typeof roleFileSchema>;

const customRoleSchema = v.object({
  ...directorRoleDraftSchema.entries,
  id: v.string(),
  revision: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  avatar: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(6)),
  avatarImage: v.optional(v.pipe(v.string(), v.maxLength(100000), v.startsWith("data:image/jpeg;base64,"))),
  files: v.optional(v.pipe(v.array(roleFileSchema), v.maxLength(48))),
});

export type DirectorRole = v.InferOutput<typeof customRoleSchema> & { readonly preset?: true };
export const directorRoleBindingSchema = v.object({
  ...directorRoleDraftSchema.entries,
  id: customRoleSchema.entries.id,
  avatar: customRoleSchema.entries.avatar,
  revision: customRoleSchema.entries.revision,
});
export type DirectorRoleBinding = v.InferOutput<typeof directorRoleBindingSchema>;

export function bindDirectorRole({ id, name, description, rules, avatar, revision }: DirectorRole): DirectorRoleBinding {
  return { id, name, description, rules, avatar, revision: revision ?? 1 };
}
const customRolesSchema = v.array(customRoleSchema);
const rolesKey = "canvas-tv-director:roles:v1";

export const DIRECTOR_ROLES: readonly DirectorRole[] = [
  { id: "auto", name: "自动", description: "批量优化镜头，交给我！", rules: "按创作目标和已有素材选择适合的镜头语言。", avatar: 0, preset: true },
  { id: "tvc", name: "TVC广告", description: "用镜头讲清产品的价值。", rules: "围绕品牌、产品卖点和受众设计广告分镜。明确首帧钩子、产品使用动作、材质和光线、品牌露出及结尾记忆点。", avatar: 1, preset: true },
  { id: "suspense", name: "悬疑短剧", description: "控制视点和信息揭露，制造悬念。", rules: "以人物视点、信息差、动机和反转组织场次。用受限构图、反应镜头和声音线索建立悬念，记录伏笔及回收位置。", avatar: 2, preset: true },
  { id: "commerce", name: "口播带货", description: "用口播和实拍演示说明卖点。", rules: "结合开场钩子、口播、情境演示和细节特写。突出可见的卖点，不捏造参数、效果或用户证言。", avatar: 3, preset: true },
  { id: "animation", name: "动画剧情", description: "用表演、剪影和动作推动剧情。", rules: "保持角色设定、比例和空间关系。结合关键姿态、动作节拍、表情与景别节奏，明确镜头衔接。", avatar: 4, preset: true },
  { id: "documentary", name: "纪录片", description: "让真实细节和观察推动叙事。", rules: "以可观察的行为、环境声、采访和资料画面组织叙事。注明有待核实的信息，明确重演等非纪实镜头。", avatar: 5, preset: true },
  { id: "music", name: "卡点MV", description: "把音乐结构转成镜头和转场。", rules: "按照音乐重拍、段落和情绪曲线安排景别、动作和切点。没有音轨时把时间点标为建议，避免冒充实测节拍。", avatar: 6, preset: true },
];

export function loadDirectorRoles(): DirectorRole[] {
  try {
    const parsed = v.safeParse(customRolesSchema, JSON.parse(localStorage.getItem(rolesKey) ?? "[]"));
    return parsed.success ? parsed.output : [];
  } catch {
    return [];
  }
}

export function saveDirectorRoles(roles: readonly DirectorRole[]) {
  localStorage.setItem(rolesKey, JSON.stringify(roles));
  // Storage events only reach other documents. Other canvases can share this WebView.
  window.dispatchEvent(new Event(rolesKey));
}

export function subscribeDirectorRoles(update: () => void) {
  window.addEventListener(rolesKey, update);
  return () => window.removeEventListener(rolesKey, update);
}
