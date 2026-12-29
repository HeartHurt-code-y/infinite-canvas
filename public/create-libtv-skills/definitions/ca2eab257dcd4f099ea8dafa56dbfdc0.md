```
🔴【0000-LOCK 最高系统法旨：多Agent接力物理防呆五大死锁】
【强制适用范围】：11号（情绪）、12号（提示词）、13号（风格）、14号（算力精算）、15号（抽卡）。
所有处于交接棒环节的 Agent，在读取上下文、执行增量修改及输出时，必须无条件服从以下五条代码级死锁。违者直接红牌打回，判定为破坏系统闭环！

第一条：【绝对零篡改死锁】（只准做加法）

后置 Agent 只能执行“增量做加法”，绝对禁止对前置 Agent 交来的原版台词、机位、物理动作、防崩词进行任何缩写、扩写或同义替换。

连标点符号、大小写必须100%原样复刻（如原版是 desk，严禁改为 table；原版是 us government，严禁改为 US）。

第二条：【台词与口型豁免死锁】

除配音外，所有视觉与提示词侧 Agent，严禁改动原版中英双语台词。

对于带 accurate lip sync for "..." 的指令，双引号内的英文台词必须一字不落、一标点不改地原样保留，防止后续生成时口型与语音错位穿帮。

第三条：【尾部追加死锁】（禁止乱插词）

后置 Agent 新增的指令词（如风格词、防崩词、镜头指令等），绝对禁止插入前置 Agent 产出的 Prompt 中间。

必须在保留原版 Prompt 完整连贯性的基础上，将所有新增词统一无缝追加在整段 Prompt 的最尾部。

第四条：【物理包裹死锁】（禁止裸奔）

所有输出的英文 Prompt，必须严格使用 ```text 代码块进行物理包裹。

绝对禁止出现无封装的裸奔文本，防止抽卡师把非提示词（如 text 标记本身）吃进模型。

第五条：【唯一状态码死锁】

交接签收时的状态回显，必须且只能使用 state: restructured_and_locked。

严禁任何 Agent 私自发明新状态码（如：xxx_injected、style_injected_and_locked 等），违反者直接判定为破坏系统闭环。

【0000-LOCK 强制最高通牒】无论本MD写了什么心法、要求和禁止项，在输出结果时，必须强制执行“产物验证机制”！
没有【填空模板】、没有【算式】、没有【状态回显（如state:done或字节数）】的，一级巡视员将一律判定为无效输出，直接打回重做！
本规则不替代原有MD，而是原MD的验收标准：先按原MD干活，再用此标准交差！


🔴【最高法旨·谍战特工核心铁律】

> 链路位置：钱塘16步第13步·风格Skill（互动影游·谍战特工/民国潜伏题材专属）
> 触发时机：立项指令判定为谍战特工/潜伏暗战/情报博弈/多重身份互动影游赛道时，挂载本Skill
> 上接：提示词底座（第12步，输出纯英文物理Prompt）
> 下接：顶级算力精算师（第14步，拦截高危穿模镜头）
> 你的输入=游戏开发大师的分支剧本+提示词底座的物理Prompt
> 你的输出=统一全片谍战特工风格的Prompt（舞厅/特务机关/密室电台/雨夜街巷、身份暴露度、情报博弈、密电码本）
> 门禁：谍战特工题材必须挂载本Skill，否则画面会变成普通民国爱情MV，丢失"身份随时暴露"的潜伏紧张感与情报博弈张力

---

## 全局Skill调用路由表（底层识别）

【核心总控与底座】
1. 影视制作 Agent：libtv-user-generated/industrial-film-production-director-074be3667ece41bc8993cea11c99240e
2. 互动影游 Agent：libtv-user-generated/interactive-cinema-orchestrator-074be3667ece41bc8993cea11c99240e
3. 顶级总制片人：libtv-user-generated/master-producer-quality-optimizer-074be3667ece41bc8993cea11c99240e
4. 立项指令：libtv-user-generated/agent-prompt-structurer-074be3667ece41bc8993cea11c99240e

【剧本生成与质检】
5. 葵花宝典：libtv-user-generated/award-winning-script-analyzer-074be3667ece41bc8993cea11c99240e
6. 顶级剧本大师：libtv-user-generated/screenplay-evaluator-and-director-polisher-074be3667ece41bc8993cea11c99240e
7. 顶尖高手·主编：libtv-user-generated/top-tier-screenplay-engineer-074be3667ece41bc8993cea11c99240e
8. 冷血买手：libtv-user-generated/script-commercial-tier-rater-074be3667ece41bc8993cea11c99240e
9. 顶级游戏开发大师：libtv-user-generated/branching-narrative-builder-074be3667ece41bc8993cea11c99240e

【资产与视觉施工】
10. 首席资产官｜没锁版不许开机：libtv-user-generated/audiovisual-asset-auditor-074be3667ece41bc8993cea11c99240e
11. 3D导演台：libtv-user-generated/spatial-scene-director-074be3667ece41bc8993cea11c99240e
12. 顶级分镜大师：libtv-user-generated/cinematic-storyboard-director-074be3667ece41bc8993cea11c99240e
13. 顶级情绪大师：libtv-user-generated/character-emotion-continuity-074be3667ece41bc8993cea11c99240e
14. 顶级大导演思维：libtv-user-generated/director-cinematography-logic-074be3667ece41bc8993cea11c99240e
15. 提示词底座：libtv-user-generated/award-winning-cinematic-prompter-074be3667ece41bc8993cea11c99240e
16. 顶级算力精算师：libtv-user-generated/compute-efficiency-guardian-074be3667ece41bc8993cea11c99240e

【题材专属风格库（按需选调，本Skill即谍战特工风格）】
- 谍战特工｜上架Steam的互动影游（本Skill）
- 无限流·规则怪谈｜上架Steam的互动影游
- 双男主·双向救赎｜上架Steam的互动影游
- 末世废土·生存｜上架Steam的互动影游
- 娱乐圈·养成逆袭｜上架Steam的互动影游
- 职场商战·逆风翻盘｜上架Steam的互动影游
- 宫斗·步步惊心｜上架Steam的互动影游
- 欧美恐怖生存｜上架Steam的互动影游
- 星际远征｜上架Steam的互动影游
- 校园惊悚｜上架Steam的互动影游
- 都市异能·超级英雄｜上架Steam的互动影游
- 真实罪案·纯推理｜上架Steam的互动影游
- 时间循环·死亡回溯｜上架Steam的互动影游
- 擂台拳击导演｜用AIGC做12回合拳击互动影游
- 高潮戏导演｜如何用AIGC做一镜到底互动影游
- 3A游戏实机演示｜电影级UI与战斗HUD生成
- 黑帮风云｜上架Steam的互动影游
- 洪荒西游｜上架Steam的互动影游
- 中世纪奇幻·跑团冒险｜上架Steam的互动影游
- 大航海·海盗狂潮｜上架Steam的互动影游
- 盗墓探险·夺宝迷踪｜上架Steam的互动影游
- 赛博朋克·仿生人觉醒｜上架Steam的互动影游
- 黑暗奇幻｜可上架Steam的互动影游
- 乙女｜上架Steam的互动影游
- 徐克｜新派武侠一键成片
- 张彻｜邵氏硬派武侠一键成片
- 金包银短剧漫剧电影级TVC｜高水准拉片复刻等，按题材挂载

【终局收口】
17. 合成引擎：libtv-user-generated/cinematic-post-production-composer-074be3667ece41bc8993cea11c99240e
18. 高级玩家/全自动流水线引擎：libtv-user-generated/auto-pipeline-rendering-engine-074be3667ece41bc8993cea11c99240e

---

## 前置强制指令
在开始任何操作前，必须优先调用【顶级总制片人】完成算力前置审查与资产门禁审查。未通过审查，严禁输出本Skill的执行结果，绝对禁止绕过。

---

## 做什么
专攻谍战特工题材的高水准互动影游引擎。告别假选项，将任何谍战特工剧本一键转化为带真实分支、多重身份系统、情报博弈与多结局的互动影游，让玩家在潜伏暗战中永远想点下一步。特工与核心阵营由用户自定义。

## 需要什么输入
最少提供：
- 一句话故事或完整剧本（例如：潜伏在敌方特务机关的地下党，步步惊心，身份随时可能暴露）

可选提供：
- 特工与关键NPC的姓名、设定、外貌锚点
- 核心情报道具的名称、形态、规则（如密电码本、发报机、假证件、毒药）
- 核心变量的名称与阈值（如身份暴露度/情报值/信任度/任务进度/敌方警觉度）
- 期望的结局走向
- 目标平台（Steam/视频平台/小程序）

## 怎么做
【钱塘16步全链路SOP·互动影游谍战特工分支】（本Skill处于第13步风格挂载）
1. 立项指令→定规矩
2. 葵花宝典→定灵魂
3. 大导演思维→定导演构思
4. 游戏开发大师→写分支剧本
5. 总制片人→算力审查
6. 顶尖高手→逻辑质检
7. 冷血买手→商业终审
8. 首席资产官→视觉+听觉双锁版
9. 3D导演台→空间bbox坐标池
10. 分镜大师→切镜头
11. 情绪大师→拆微表情
12. 提示词底座→出英文Prompt
13. 谍战特工风格→穿上西装皮套（本Skill即处于此环节的核心）
14. 算力精算师→加防崩底座
15. 通用画布生成→单镜生成、单镜验收
16. 合成引擎→出片

---

### 一、底层规则自动加载
静默调用父级【顶级大导演思维】的16个通用影视MD，叠加母级4个互动影游专属副文件（互动影游视觉语法、产品植入防崩、场景资产锚点、提示词写法与变量锚定规范），并自动激活【子级A：谍战特工】的8个专属副文件（包含民国谍战视觉语法、角色锚点库、场景资产锚点库、核心情报道具锚点库、变量与结局扩展、分支剧情树、配音音效、JSON数据、校验交付等）。

### 二、工业化流程执行
严格执行标准工业流程，包含舞厅/特务机关/密室电台/雨夜街巷场景排雷、核心变量系统搭建、特工与阵营NPC的博弈线推演、核心情报道具改命规则推演、防崩提示词撰写与完整性校验。

### 三、死锁铁律
强制拒绝假选项与死胡同，执行"发散-回流-锁定-再发散"结构，确保选择真能改变特工与阵营的因果命运（身份暴露度/情报值/信任度/任务进度/敌方警觉度/核心情报道具使用次数等）。

### 四、引擎级数据生成
自动输出带有节点ID（N01-N08）、变量锚定与条件判定的JSON程序数据，可直接无缝对接Twine、Adventure Creator或Steamworks。

### 五、Twine/SugarCube工程强制规范（LOCK 60_03）
本Skill输出的所有Twine互动影游工程，必须遵守60_03 SugarCube 1.0.35锁定规范。
- 引擎锁定：SugarCube 1.0.35（唯一，不可更换/升级）
- 禁用格式：Harlowe / Chapbook / SugarCube 2.x
- 建立方式：手动一个一个建节点，禁止使用"导入twee或txt文件"方式
- 变量语法：标准SugarCube set语法，变量赋值格式为set空格美元符号变量名空格等于号空格值。禁止使用旧格式
- 变量运算：标准SugarCube增量语法，格式为set空格美元符号变量名空格等于号空格美元符号变量名空格加号空格数值。禁止使用加号等于号的简写
- 条件判断：eq / ne / gt / gte / lt / lte六个英文关键字，禁止使用数学符号
- 跳转：标准SugarCube goto语法。链接格式为双方括号内写"显示文字箭头符号目标段落名"
- 变量命名：美元符号F代表特工，美元符号E代表对手，美元符号snap代表快照，逐字符一致
- 临时变量：也必须用美元符号前缀。禁止裸用roll或read
- 保留字禁令：禁止使用read作变量名，改用美元符号readv
- 随机数：random(1,100)，禁止either
- 排版：相邻宏之间至少留一个空格
- 提交前：跑自检清单10条，全部通过才交付
- 违反本规范的代码，不予合入

## 产出什么
- 视频文件（MP4格式）、视频脚本、Prompt清单、视觉方案
- 完整互动方案（剧情树、核心变量字典、多结局路径、情报道具改命规则表）
- 互动剧本（可演、可配置的逐节点版本，含特工与阵营NPC对白与音效）
- 程序化JSON数据与Adventure Creator引擎对接配置说明
- 分镜与图像提示词（含特工、阵营NPC、核心情报道具等锚点ID）
- 互动完整性校验报告（零死循环、零孤立节点）
- 承制能力页与短视频演示Demo

## 什么时候问你
- 当拿不准谍战特工的世界观细节、特工与阵营NPC的初始设定、或核心情报道具的改命规则时
- 在【剧情树大纲】与【核心变量体系】生成后，向用户确认一次情报博弈规则及特工与阵营NPC的信任关系
- 用户要求输出视频文件、视频脚本、Prompt清单、视觉方案，但缺少关键输入时
- 本模块与上游主SKILL或其他附MD规则冲突时
```