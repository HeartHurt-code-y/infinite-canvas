const bilateral = (names: readonly string[]) => names.flatMap(name => [`${name}（左）`, `${name}（右）`]);

export const CHARACTER_FACE_CONTROLS = [
  ["质感磨皮", "AI 美颜（脸部）", "皮肤纹理（脸部）", "皮肤透亮", "皮肤红润", "皮肤美白"],
  ["祛黑眼圈", ...bilateral(["亮眼", "眼睛大小", "眼宽", "眼高", "眼距", "眼睑", "眼睛倾斜", "开眼角", "眼睛上下", "眉毛间距", "眉毛上下", "眉峰", "眉毛粗细", "眉毛倾斜"]), "眉毛增强"],
  ["山根", "鼻梁", "鼻尖", "鼻子长短", "鼻子大小", "鼻翼"],
  ["嘴巴上下", "丰下唇", "嘴巴宽度", "丰唇", "嘴角调整", "嘴巴倾斜", "嘴巴大小", "丰上唇", "祛唇纹", "唇妆增强"],
  ["额头", "V 脸", "脸部轮廓流畅", "小脸", "脸部宽度", "下巴高度", ...bilateral(["下颌", "颧骨", "太阳穴"]), "中庭", "下庭", "人中"],
] as const;

export const CHARACTER_BODY_CONTROLS = ["丰胸", "AI 增高", "驼背", "长腿", "直角肩", "小头", "瘦身", "瘦肚子", "瘦手臂", "美臀", "瘦腿", ...bilateral(["瘦脖子"]), "美腰", ...bilateral(["天鹅颈"]), "肩膀宽度", "全身美型"];

const liveControls: Readonly<Record<string, string>> = {
  "质感磨皮": "质感磨皮", "皮肤纹理（脸部）": "皮肤纹理（脸部）", "皮肤红润": "皮肤红润", "皮肤美白": "皮肤美白",
  "皮肤透亮": "complexion", "眼睛大小（左）": "leftEyeSize", "眼睛大小（右）": "rightEyeSize", "鼻翼": "noseWidth",
  "嘴巴宽度": "lipWidth", "脸部宽度": "faceWidth", "瘦身": "slimBody",
};

export const characterAdjustmentKey = (label: string) => liveControls[label] ?? label;
export const characterAdjustmentHasPreview = (label: string) => Object.hasOwn(liveControls, label);
