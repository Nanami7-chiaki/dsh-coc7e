# dsh-coc7e · 克苏鲁的呼唤 7e 守秘人插件

给 DeepSeek Harness（DSH）用的 CoC 7 版跑团插件：AI 当 KP，你当调查员。提供一个 **开新对话时可选的「守秘人」模式** 与 **「剧情模式（spec）」**、一组 **跑团工具**，以及一个 **侧边栏设置页**（模组 / 规则书 / 角色卡）。

## 安装（DSH 0.3.0-rc.4）

兼容 DeepSeek Harness `0.3.0-rc.4`（已在 `0.3.0-rc.4` 上验证；`package.json` 中 `engines.dsh: "^0.3.0-rc.4"`）。

推荐用 DSH 自带的插件管理器安装本地目录：

```text
plugin_manager  action=install_bundle  target=<你本机的 dsh-coc7e 插件目录>
```

或在 DSH 侧边栏 **插件 → 添加插件** 中选择本目录。安装后插件包会以链接依赖写入 profile 的 `node_modules/dsh-coc7e`，插件行与「克苏鲁的呼唤 · 守秘人」「克苏鲁的呼唤 · 剧情模式（spec）」两个模式（preset）由 bundle 自带的 `cordis.patch.yml` 自动插入，**不需要重启**，新开会话即可选到这些模式。

> 旧版 `node scripts/install.mjs` 手工复制 + 手工写 profile 补丁的方式只适用于 0.2.x；0.3.x 下请使用 `plugin_manager install_bundle` 或插件面板安装。

装好后：

- 新建对话时，模式选择里出现 **「克苏鲁的呼唤 · 守秘人」** 与 **「克苏鲁的呼唤 · 剧情模式（spec）」**（后者用于审阅/修订模组整理稿、生成审查报告）；
- 侧边栏底部工作台（或右侧栏 + 标签）里出现 **「克苏鲁跑团」** 标签（模组 / 规则书 / 角色卡三个分页）。

## 数据位置

游戏期间的「进行中」数据（角色卡、战役、战斗、追逐）会**按会话分别暂存在当前工作区的 `.coc7e/sessions/<会话ID>/`**；一局结束调用 `coc_save_sheet` 时，才把角色卡与战役记录归档到 `%USERPROFILE%\.dsh\profile-data\coc7e\`。不同会话（同一工作区开多个对话）互不串卡、互不串战役；没有会话工作区时（侧边栏、离线测试、旧用法）仍直接读写 profile-data。

**工作区暂存** `<会话工作区>/.coc7e/sessions/<会话ID>/`：

| 文件/目录 | 内容 |
|---|---|
| `sheets/<角色名>.json` | 本局正在进行中的角色卡（`coc_sheet patch`、`coc_chargen`、`coc_combat` 等自动写回）；`coc_load_sheet` 会把本地存档复制一份到这里 |
| `campaigns/<战役>.json` | 本局战役进度、事件、标记、线索、游戏时钟 |
| `combats/<战役>.json` | 进行中的战斗状态（`end` 结束战斗） |
| `chases/<战役>.json` | 进行中的追逐状态（地点轨、险境/障碍、参战者 AP 与载具状态） |
| `active.json` | 本会话当前角色卡指针 |

另有 `<会话工作区>/.coc7e/session-campaigns.json` 记录「会话ID → 当前战役名」的绑定（供连续性状态卡自动注入查找）；旧版的工作区根 `.coc7e/sheets`、`.coc7e/campaigns` 仍作为兼容回退被读取（首次载入会复制进本会话目录）。

**本地持久数据** `%USERPROFILE%\.dsh\profile-data\coc7e\`：

| 目录 | 内容 |
|---|---|
| `modules/<id>/` | `index.md` 目录索引（AI 精读或固定切分生成）、`parts/part-NN.md` 分卷、`review/` AI 审查记录（`report.md`、每卷 `part-NN.md` 审查意见、`before/` 改写前备份）、`module.md` 正文、`kp.md`/`player.md`、`source.pdf` 原始 PDF、`notes/` KP 精读笔记、`module.json` 元数据（含 `aiSplit` 精读状态与 `review` 审查状态） |
| `library/<kind>/` | 规则书 `rules`、书籍 `books`、神话 `mythos`、法术 `spells`、怪物 `creatures`、野兽 `beasts`、诸神 `gods`、造物 `items` |
| `characters/` | **角色卡存档**：一局结束 `coc_save_sheet` 归档到这里（存档改名会同步清理旧名的暂存卡与旧归档）；`coc_load_sheet` 在新会话会先复制到 `.coc7e/sessions/<会话ID>/sheets/` |
| `campaigns/` | **战役存档**：一局结束 `coc_save_sheet` 时把本会话 `.coc7e/sessions/<会话ID>/campaigns/*.json` 归档到这里；新会话续团时 `coc_log get` 会按「本会话暂存 → 旧版根暂存 → 这里」回退读取 |
| `sheets/` | 旧版/无会话时的进行中角色卡（有会话工作区时不再写入，改为 `.coc7e/sheets/`） |
| `combats/` / `chases/` | 旧版/无会话时的进行中战斗、追逐状态（有会话工作区时不再写入） |
| `active.json` / `status.json` | 无会话时的当前角色卡指针 / 插件加载探针 |

## 工具

| 工具 | 用途 |
|---|---|
| `coc_roll` | 掷骰表达式（`2d6+3`、`1d100`…） |
| `coc_check` | d100 技能/属性检定，支持困难/极难、奖励骰/惩罚骰，自动从角色卡取目标值（属性名支持中文/英文，如 智力/INT、力量/STR）；返回结构化数据 `data`；成功自动标记技能成长，但净奖励骰 > 0（奖励骰多于惩罚骰）时成功不标记（仅惩罚骰或奖惩等量抵消时成功仍标记），属性/幸运/理智检定、克苏鲁神话与信用评级不标记 |
| `coc_push` | **孤注一掷**（5.3）：对上次失败的技能/属性检定再掷一次（一次性、不可孤注大失败/幸运/理智/战斗/对抗）；失败由 KP 施加严重后果 |
| `coc_opposed` | **对抗检定**（5.7）：双方各掷 1d100 比较成功等级，同级比目标值高者胜，仍平则僵局；不可孤注，仅胜者获成长标记 |
| `coc_combined` | **组合技能检定**（5.9）：只掷一次骰与多项技能比较，`mode` 为 `all`/`any` |
| `coc_spend_luck` | **可选规则·花费幸运**（5.16）：对上次 `coc_check` 1:1 花幸运改结果（最低 02，扣当前幸运，撤销本次成长标记，禁大成功/大失败/孤注后） |
| `coc_improve` | **幕间成长**（5.11）：对成长标记技能逐项骰 1D100 → >当前值或 >95 则 +1D10，跨 90% 给 SAN+2D6，清空标记 |
| `coc_san` | **理智检定与第八章疯狂状态机**：`loss` 成功/失败损失；自动处理大失败取最大值、单次损失 ≥5 的 INT 检定→临时性疯狂、当日累计 ≥ 当前理智 1/5→不定性疯狂、发作/潜伏/免疫、`source` 习惯恐惧封顶、`mythos` 神话疯狂副作用（克苏鲁神话 +5/+1、最大理智降低）；状态写入角色卡 `madness` 字段 |
| `coc_sheet` | `get` / `list` / `use` / `patch` 当前角色卡 |
| `coc_save_sheet` | **一局结束归档**：把当前角色卡存到 `characters/`，同时把本会话工作区 `.coc7e/sessions/<会话ID>/campaigns/` 的本局战役记录归档到 `campaigns/`（可附战役与备注） |
| `coc_load_sheet` | **开新局**：列出存档 / 载入某张存档；在会话工作区中会把存档复制到 `.coc7e/sessions/<会话ID>/sheets/` 作为本局暂存卡 |
| `coc_log` | 战役记录与场景检查点：`init`/`get`/`scene`/`event`/`flag`/`clue`/`clues`；`scene` 可同时更新 `present` 在场名单、`issues` 未解决事项与 `note`，并返回最新连续性状态卡 |
| `coc_brief` | **连续性简报**：结构化状态卡（幕/场景/在场/已确认协议/未答复提议/NPC/未解决事项）+ NPC 已确认事实与未证实说法 + 协议证据 + 线索 + 最近事件；只读，压缩风险前/场景转换时/玩家问到约定时先调用 |
| `coc_npc` | **NPC 连续性状态**：`set`（`attitude` 态度、`facts` 已确认事实、`claims` 未证实说法、`notes`）、`get`、`list`、`present`（设置在场名单）、`remove` |
| `coc_agreement` | **约定/承诺记录**：`propose` 记录提议（未答复）、`accept`/`reject`/`fulfill`/`unfulfilled`/`broken`/`list`/`get`/`remove`；涉及调查员/玩家的约定必须有 `evidenceKind:"player"` + 玩家原话引用才能 `accept`，否则拒绝；状态机严格按 提议→接受/拒绝、接受→履行/未履行/破裂 |
| `coc_map` | **模组地图拓扑**：`list` 列出含地图的模组/地图（可按 `module` 过滤）；`get` 查看某张地图的全部地点、通路、图例与说明；`neighbors` 查某地点可直达的相邻地点（区分双向/单向）；`route` 查两地点间最短可行路径（尊重单向通路）。地图由 PDF 导入后的独立 AI 识图会话生成，未识别时可在侧边栏「扫描地图」或 `coc_module { action:"scanMaps", id }` |
| `coc_table` | 掷第八章完整疯狂表：`table` = `immediate`/`bout`（表Ⅶ）、`summary`（表Ⅷ）、`phobia`（表Ⅸ）、`mania`（表Ⅹ）；可传 `roll` 指定结果（KP 选结果） |
| `coc_import_module` | 把粘贴来的模组文本导入本地库并猜分幕；默认开启独立 AI 精读会话按内容分卷（`splitMode`：`ai`/`fixed`/`none`） |
| `coc_import_pdf` | **导入 PDF 模组**：读文字层、按页转 markdown、保留原 PDF（扫描版会提示），随后默认开启独立 AI 精读会话；PDF 模组导入或重新切分后若尚未扫描过地图，会自动在后台开启独立的 AI 地图扫描会话 |
| `coc_module` | 读模组：`index` 目录索引、`readPart` 按卷读、`outline` 总览（含精读、审查与地图扫描状态）、`read` 分段、`pages` 按页、`search` 关键词检索、`splitAi` 开启 AI 精读、`review` 开启 AI 审查/修订、`reviewReport` 读审查报告、`scanMaps` 触发独立 AI 地图扫描（可传 `pageFrom`/`pageTo`）、`maps` 查看已识别地图列表、`split` 固定切分、`write`/`notes`/`readNote` 精读笔记 |
| `coc_lore` | **规则书知识库检索**（第 11–14 章）：`categories` 看分类、`browse` 按分类浏览、`search` 按关键词搜索；分类 `books` 书 / `spells` 法术 / `artifacts` 神话造物 / `creatures` 怪物与野兽 / `gods` 诸神 |
| `coc_lore_get` | 读取知识库完整条目：`id` 或 `name`（支持别名/包含匹配）；返回正文与数据（法术消耗/施法用时、典籍属性、怪物与诸神属性） |
| `coc_skill_list` | **技能基础值表**（第四章，87 项）：`list` 列出（`group` 按艺术与手艺/科学/格斗/射击专攻组过滤）、`search` 搜索、`get` 查详情并展开专攻组；`get` 会结合当前角色卡给出闪避（一半 DEX）与语言（母语）（EDU）的派生值 |
| `coc_occupation` | **职业表**（第三章，28 个范例职业）：`list`/`search`/`get`；含标签（原作向/现代）、本职技能列表、信用评级范围与本职技能点公式；`era=1920s` 时排除【现代】职业 |
| `coc_weapon` | **表XVII 武器列表**（104 件）：`sections` 看 8 个分节、`list`/`search`/`get`；返回技能、伤害、贯穿、基础射程、每轮、装弹量、价格（20s/现代）、故障值、时代 |
| `coc_equipment` | **附录Ⅲ 装备与物价表**（563 条）：`categories` 看分类、`list`（按 `era`/`category`/`subcategory` 过滤）、`search` 搜索、`blackmarket` 查 1920 年代黑市武器 |
| `coc_combat` | **战斗回合管理**（第六章）：`start` 建战（按 DEX 自动排序，也支持 `initiative:"check"` 先攻检定；可用 NPC 对象或角色卡名）、`add`/`remove` 增删参战者、`status` 查看战况、`next`/`turn` 推进回合（自动做轮末濒死检定；NPC 死后移出先攻）、`condition` 改状态、`damage` 直接结算伤害、`end` 结束战斗 |
| `coc_attack` | **攻击/射击/全自动**：近战对抗闪避/反击或放弃防御（可选战技联动）、大成功与极难伤害（非贯穿取满值、贯穿取满值再掷一次）、枪械故障、按距离调难度（基础射程的 2/4 倍）、瞄准/近距离/快速移动/掩体/装填/混战/体型/突袭等调整骰、霰弹枪按距离选档、全自动按弹幕与难度结算多发 |
| `coc_maneuver` | **战技**（6.3）：按体格差判定可行性（差 3 级绝对不可能），对抗闪避/格斗/反击，效果如推倒、缴械、压制、拉开距离等并自动写回目标状态 |
| `coc_heal` | **治疗与恢复**（6.6）：`firstAid` 急救（1 小时内、仅一次、濒死可稳定为 1 点临时 HP）、`medicine` 医学（濒死须先急救稳定，恢复 1D3）、`recovery` 每周重伤恢复（CON 检定：成功 1D3 / 极难 2D3，恢复至一半以上或极难时擦除重伤标记）、`daily` 轻伤每日 +1、`dyingCheck` 濒死体质检定 |
| `coc_madness` | **疯狂管理**（第八章）：`status` 查看状态/恐惧症/躁狂症/每日累计/习惯恐惧、`advance` 推进轮/小时/分钟、`endBout` 结束发作、`endTemporary` 临时性疯狂恢复、`realityCheck` 现实认知检定、`treat` 每月治疗（私人护理/收容所）、`psychotherapy` 心理治疗（可治愈恐惧症/躁狂症）、`selfHelp` 自救（可指定心理支柱/关键连接）、`addSymptom`/`removeSymptom`、`setKey`、`tick`、`clear` |
| `coc_magic` | **魔法引擎**（第九章）：`status` 查看魔法状态；`believe` 成为/标记不信者（成为相信者立刻损失等同克苏鲁神话的理智值）；`read` 读书（`mode`：`skim` 泛读 / `full` 精读 / `research` 查阅；自动做语言技能检定并按书数据结算 SAN、克苏鲁神话/神秘学与成长标记，`auto:true` 跳过检定）；`learn`/`relearn` 学习/重新学习法术（困难 INT 检定，来源 `book`/`teacher`/`entity`；`fromBook` 强制指定典籍来源并跳过建议列表校验，`force:true` 跳过已泛读检查）；`cast` 施放（首次困难 POW 检定，失败后下次必须孤注一掷或重新学习；孤注一掷失败仍生效但承受 1D6 倍额外消耗与 1D8 副作用，之后掌握并免检定；可变消耗传 `mpCost`/`sanCost`/`powCost`，多份/多人传 `units`，条件性消耗传 `costVariant`/`costCondition`，如血肉熔解术的「活的血肉」）；`recover` 魔法值回复（每小时 1 点，传 `hours`）；`powGrowth` POW 成长检定（`lucky:true` 用幸运 01 机会）；`spontaneous` 9.4 自发用法（KP 指定 `mpCost`/`sanCost`，可传 `targetPOW` 对抗或 `push:true` 孤注一掷） |
| `coc_time` | **战役游戏时钟**：`status` 查看当前游戏时间/已流逝/最近记录；`set` 设定或调整游戏时间（`at: "1925-09-12 19:30"`，或 `date`+`time`、`year/month/day/hour/minute/second`，`start:true` 重置计时起点）；`advance` 向前推进（`seconds/minutes/hours/days/weeks/months/years` + `reason`，不可倒退）；`note` 记说明。设置后：`coc_heal` 的 medicine/recovery/daily/dyingCheck、`coc_madness advance`、`coc_magic` 的 read(full/research)/cast(可确定用时)/recover、`coc_combat next`（每轮 10 秒）自动推进时钟；`coc_log` 时间戳改用游戏时间；`coc_san`/`coc_madness`/`coc_magic` 的倒计时按游戏时间计算 |
| `coc_chargen` | **角色创建**（第三章）：`action=roll` 掷调查员属性（`method: standard` 3D6×5 / `(2D6+6)×5`，含年龄调整、教育增强检定、幸运；`pointbuy` 购点合计 460；`manual` 手动属性，属性键支持英文 `STR` 等或中文 `力量` 等）并给出衍生值（HP/MP/SAN/MOV/DB/体格）；`action=budget` 按职业与最终属性列出本职技能点方案（公式如「教育x4」或有多个「或」选项）、兴趣技能点（INT×2）、信用评级范围与本职技能；`action=assets` 按信用评级与时代查表Ⅱ现金/其他资产/消费水平；`action=build` 建卡并保存为当前角色卡（写入会话工作区 `.coc7e/sheets/`，无会话时写 `sheets/`，同名且已有暂存卡或 `characters/` 归档时需 `overwrite:true`（overwrite 覆盖暂存卡；若 `characters/` 存在同名归档，也会同步覆盖该归档并备注「重建角色卡」，同时在 warnings 中提示，避免换工作区或清理暂存后旧归档复活）；可传 `customOccupation:true` 自建职业与 `background` 六项背景/关键连接）。信用评级占本职技能点；克苏鲁神话不可分配；兴趣点不可用于信用评级；未用完点数作废 |
| `coc_chase` | **追逐**（第七章）：`start` 开始追逐（`fleeing`/`pursuers`/`locations`/`startGap` 默认 2、初始 `hazards`/`obstacles`；自动速度检定并按 MOV 比较判断直接逃脱，AP=1+(MOV−全场最低 MOV)、按 DEX 排序，`force:true` 强制进入）；`status` 查看地点轨/险境/障碍/行动顺序/AP/HP/载具；`next` 结束当前行动者回合并在轮末自动推进 10 秒游戏时钟；`move` 1 AP 移动到下一地点（`cautious:1–2` 每点 +1 AP 换 1 奖励骰；险境自动检定，失败自动失 1D3 AP 并按难度处理事故/伤害）；`passObstacle` 角色以技能越过障碍（1 AP）；`breakObstacle` 破坏障碍（载具冲撞每点体格 1D10，摧毁则反冲一半耐久、未摧毁失事并中度事故）；`addLocation`/`addHazard`/`addObstacle`/`addParticipant`/`remove`/`accident`/`penalize`/`end`/`vehicles`。参战者可为角色卡名、载具对象（`{vehicle:"标准轿车", driver, passengers}`）或 NPC 对象 |

## 检定规则引擎（规则书第五章）

- **难度 / 大成功 / 大失败**（5.2 / 5.5）：`coc_check` 支持 `regular`/`hard`/`extreme`。大失败阈值按难度后的目标值（need）计算：need ≥ 50 时只有 100 是大失败，need < 50 时 96–100 都是大失败；01 永远是大成功。
- **孤注一掷**（5.3）：`coc_push`。只允许技能/属性检定、失败且非大失败、同一目标仅一次；仅净奖励骰 > 0（奖励骰多于惩罚骰）时成功不标记成长；仅惩罚骰或奖惩等量抵消时成功仍标记；失败时文本会提醒 KP 施加严重后果；幸运/理智/战斗/对抗/大失败均不可孤注。
- **对抗检定**（5.7）：`coc_opposed`。双方各自掷 1d100 比较成功等级（大成功 > 极难 > 困难 > 常规 > 失败/大失败）；同级比目标值高者胜，仍平局则僵局或重骰；不可孤注；只有 A 方胜出且净奖励骰为 0（无奖励骰、仅惩罚骰或奖惩等量抵消）时标记 A 方成长（净奖励骰 > 0 即奖励骰多于惩罚骰时不标记）。
- **组合技能检定**（5.9）：`coc_combined`。只掷一次骰与多项技能比较，`mode: "all"` 需全部成功、`"any"` 任一成功。
- **技能成长与幕间成长**（5.11）：`coc_check` 成功时自动往角色卡 `growthMarks` 写入标记（净奖励骰 > 0（奖励骰多于惩罚骰）时成功不标记；仅惩罚骰或奖惩等量抵消时成功仍标记；属性检定、幸运/理智检定、克苏鲁神话与信用评级不标记；对抗只有胜者标记）；模组结束或幕间用 `coc_improve` 结算：每个标记技能骰 1D100，> 当前值或 > 95 则 +1D10，技能达到 90% 或更高时 SAN +2D6（上限 99 − 克苏鲁神话），随后清空标记。
- **花费幸运（可选规则）**（5.16）：`coc_spend_luck`。对上一次 `coc_check` 1:1 花费幸运改变结果（最低改到 02，不能买出 01 大成功；不能改大成功/大失败；幸运/伤害/理智检定与孤注结果不可改；花费幸运会撤销本次技能成长标记）；幸运扣减写回当前角色卡。
- 所有检定工具返回 `{ text, data }`：`text` 供 KP 展示，`data` 含 `roll / result / ok / rank` 等结构化字段。
- 离线测试：`node scripts/rules-test.mjs`（假 ctx + 可控骰值，覆盖大成功/大失败阈值、孤注、对抗、组合、幸运、幕间成长）。

## 知识库（规则书第 11–14 章）

`data/lore/` 内置由 CoC 7e 守秘人规则书中文版抽取的结构化知识库（260 条）：

| 文件 | 分类 | 条数 | 来源 |
|---|---|---|---|
| `books.json` | 书（神话典籍 35 + 神秘学书籍 10） | 45 | 第 11 章 |
| `spells.json` | 法术（含请神/联络/通神/附魔/时空门/召唤/束缚等子法术） | 112 | 第 12 章 |
| `artifacts.json` | 神话造物（外星科技与造物） | 20 | 第 13 章 |
| `creatures.json` | 怪物与野兽（神话生物 35、经典妖魔 6、野兽 13） | 54 | 第 14 章 14.1/14.3/14.4 |
| `gods.json` | 神话诸神（旧日支配者、外神、旧神） | 29 | 第 14 章 14.2 |

知识库随插件分发，不需要在设置页导入；`coc_lore` / `coc_lore_get` 开箱即用。

## 规则数据表（第三章 / 第四章 / 第八章 / 表XVII / 附录Ⅲ）

`data/tables/` 内置从规则书抽取的结构化数据表（均随插件分发、开箱即用）：

| 文件 | 内容 | 条数 | 来源 |
|---|---|---|---|
| `skills.json` | 技能基础值表（含专攻组、非常规技能、现代 Ω 标记；含基础值数字与特殊基础如一半 DEX / EDU） | 87 | 第四章（PDF 47） |
| `occupations.json` | 职业表（标签、本职技能、信用评级范围、本职技能点公式） | 28 | 第三章（PDF 29–31） |
| `weapons.json` | 表XVII 武器列表（8 个分节：常规武器、手枪、步枪、霰弹枪、突击步枪、冲锋枪、机枪、爆炸物/重武器/其他；含 20s/现代价格、故障值、时代） | 104 | 表XVII（PDF 372–376） |
| `equipment.json` | 附录Ⅲ 装备与物价表（1920 年代 413 条 + 现代 150 条，按类别/子分类；另含 1920 年代黑市武器 9 条） | 563 + 9 | 附录Ⅲ（PDF 365–371） |
| `madness.json` | 第八章疯狂表（表Ⅶ 即时症状 10、表Ⅷ 总结症状 10、表Ⅸ 恐惧症 100、表Ⅹ 躁狂症 100） | 220 | 第八章（PDF 138–143） |
| `vehicles.json` | 表Ⅴ载具（汽车 9、空中 5、重型 3、其他 3、水面 7，含 MOV/体格/护甲/乘客/驾驶技能）与表Ⅵ事故（5 级伤害骰） | 27 + 5 | 第七章（PDF 123–124） |

查询工具：`coc_skill_list`、`coc_occupation`、`coc_weapon`、`coc_equipment`（用法见上表与 `prompts/keeper.md` 工具速查）。离线测试：`node scripts/tables-test.mjs`。

## 战斗系统（规则书第六章）

战斗状态在游戏期间保存于当前会话工作区的 `.coc7e/sessions/<会话ID>/combats/<战役>.json`（无会话工作区时为 `combats/<战役>.json`；PC 的 HP、状态在角色卡与战斗记录间同步；无战役名时使用 `default.json`）。核心约定：

- **先攻（6.1）**：默认按 DEX 从高到低行动、平手比战斗技能；`initiative:"check"` 用 DEX 检定排序（成功等级高者先，同级比 DEX、再比战斗技能；大成功首个攻击 +1 奖励骰，大失败失去首个攻击）。结果在战斗开始时写入记录；一次性先攻效果在首次攻击/全自动时消耗，首轮结束时未用即过期，不会重复生效。
- **近战（6.2）**：攻击方与守方各掷 1d100 比较成功等级——防守方选择闪避或反击（`defense` 可指定）；闪避平手守方胜；反击需**严格高于**攻方成功等级才算反击命中，否则攻方命中；只有攻击方命中才可能造成极难伤害。
- **大成功与极难伤害**：攻击检定结果大成功/极难成功时，若武器为贯穿则伤害取满值再次掷一次伤害骰，非贯穿取满值；**超出基础射程的极难成功只按普通伤害结算**。
- **射击（6.5）**：按距离改难度（≤基础射程常规，≤2 倍困难，≤4 倍极难，更远额外每 2 倍 +1 级）；瞄准 +1 奖励骰、近距离（≤DEX/5 尺）+1 奖励骰、目标高速/体型小 +1 惩罚骰、目标体型 ≥4 +1 奖励骰、装填后同轮射击/混战 +1 惩罚骰、掩体/半掩体按规则调整；霰弹枪按距离从 `X/Y/Z` 三段中选段；掷出 ≥ 故障值则枪械故障（未开火，相关检定按规则处理）。
- **全自动/连射（6.5）**：每轮可用弹幕数 `max(3, floor(技能/10))`；修正按有符号账本合并（奖励/惩罚/瞄准/体格/突袭/被压制等先互相抵消），每次齐射 +1 惩罚骰，超出 2 颗的部分转为难度升一级（常规→困难→极难→仅 01→不可能）；命中数：常规成功命中 `max(1, floor(齐射数/2))`，困难/极难/大成功命中全部；极难/大成功且本次齐射有效难度未到极难时，前 `min(命中数, max(1, floor(齐射数/2)))` 发按贯穿结算（满值+额外伤害骰、逐发无视护甲）；被压制的攻击者额外 +1 惩罚骰。
- **战技（6.3）**：体格差 3 级及以上不可能成功；2 级 2 惩罚骰、1 级 1 惩罚骰；对抗闪避/反击成功等级，结果写为状态（倒地、缴械、压制等）。
- **伤害、重伤、濒死与恢复（6.6）**：单次伤害 < 最大 HP 一半为轻伤；≥ 一半触发重伤（体质检定避免昏迷）并倒地；> 最大 HP 立即死亡；HP 归零时无重伤则昏迷，带重伤则濒死；新伤会记录 `injuredAt` 游戏时间并重置 `firstAidUsed`；急救须在伤后 1 小时内且仅一次（`coc_heal firstAid` 按游戏时钟校验，超时拒绝；KP 可传 `force:true` 覆盖；无时钟或无受伤记录时允许并提示），成功 +1 HP；稳定濒死后每小时/每轮末做体质检定；医学成功移除濒死 +1D3；每周重伤恢复按 CON 检定结果恢复 1D3（极难 2D3），恢复至一半以上擦除重伤；轻伤每日 +1。
- **行动限制与成长**：死亡/昏迷/濒死/眩晕（可选规则）的参战者不能攻击、全自动或发动战技（`coc_heal`/`coc_combat condition` 可调整）；死亡 NPC 自动移出先攻顺序（记录保留在参战者列表中）；攻击、全自动与战技成功且净奖励骰 ≤0 时会写入技能成长标记并持久化到角色卡（属性、不可成长技能、NPC 不标记）。可选规则（先攻检定、眩晕、花费幸运保持清醒等）按 KP 裁量使用。
- 离线测试：`node scripts/combat-test.mjs`（假 ctx + 可控骰值，覆盖 DB/体格与伤害表达式、射程难度、先攻与回合推进、闪避/反击/大成功/故障/全自动、战技、重伤/濒死/急救/医学/恢复/轮末死亡）；第三批规则修复补充 `node scripts/batch3-combat-test.mjs`。

## 理智与疯狂（规则书第八章）

疯狂状态保存在角色卡的 `madness` 字段（随 `coc_save_sheet` / `coc_load_sheet` 一起存档）。核心约定：

- **理智检定**（`coc_san`）：`loss` 传「成功/失败」损失（如 `"1/1d6"`）。大失败损失该遭遇最大理智值；单次损失 ≥5 时自动做 INT 检定，成功进入**临时性疯狂**（持续 1D10 小时）；一天内累计损失 ≥ 当前理智的 1/5（`ceil(当前理智/5)`）进入**不定性疯狂**；理智归零为**永久性疯狂**（角色退场）。
- **发作与潜伏**：进入疯狂后立刻进行疯狂发作（默认表Ⅶ即时症状，按轮；`boutKind:"summary"` 用表Ⅷ总结症状、按小时）。发作期间免疫进一步的理智检定与损失；发作结束后进入潜伏期，**任何额外理智损失都会立刻再次发作**。临时性疯狂 1D10 小时到期（或夜晚安全场所休息）恢复；不定性疯狂不会自行结束。
- **发作表**：表Ⅶ/Ⅷ 各 10 条，表Ⅸ 恐惧症 100 条、表Ⅹ 躁狂症 100 条（`data/tables/madness.json`，共 220 条）。表Ⅷ-3 遍体鳞伤自动将 HP 减半（不造成重伤）；表Ⅷ-9/10 自动新增恐惧症/躁狂症并写入角色背景；表Ⅶ-9/10 只在发作期间生效。
- **习惯恐惧**（8.5）：`coc_san` 传 `source`（如「深潜者」）时按该来源最大理智损失封顶累计，累计达上限后不再损失/不再检定；幕间用 `coc_improve` 结算成长时累计自动 −1（也可用 `coc_madness tick` 手动结算）。
- **神话引发的疯狂**：`coc_san` 传 `mythos:true`，首次触发疯狂时克苏鲁神话 +5、之后每次 +1，最大理智值上限降为 99 − 克苏鲁神话。
- **每月治疗/心理治疗/自救**（`coc_madness`）：`treat` 私人护理 01–95 成功、收容所 01–`threshold`（默认 50，可调 5–95）；成功后先 +1D3 SAN，再以恢复后的当前理智做理智检定，成功才从不定性疯狂恢复；96–100 拒绝治疗 −1D6 SAN。`psychotherapy` 成功 +1D3 SAN、大失败 −1D6；要治愈恐惧症/躁狂症需传 `cureKind` 与 `cureIndex`/`cureName`，治愈检定与随后理智检定都成功才移除症状（代替理智恢复）。`selfHelp` 以背景条目为心理支柱做 SAN 检定，成功 +1D6；失败 −1 SAN（可传 `removeAnchor` 自动删除该背景）；`keyConnection:true` 时获得奖励骰，成功并从不定性疯狂恢复，失败失去关键连接；大成功可传 `newKeyConnection`。
- **现实认知检定**（`realityCheck`）：成功看穿所有幻觉并对幻觉获得抗性（直到下次失去理智值）；失败 −1 SAN，处于潜在疯狂则立刻进入发作。
- 离线测试：`node scripts/madness-test.mjs`（假 ctx + 可控骰值，覆盖表数据/损失解析、临时/不定性/永久疯狂、发作与潜伏再发作、每日阈值、大失败、治疗、心理治疗、自救、现实认知检定、习惯恐惧、神话副作用）。

## 魔法（规则书第九章）

魔法状态保存在角色卡的 `magic` 字段（随角色卡存档）。核心约定：

- **典籍**（9.1）：`coc_magic { action:"read", book, mode? }`。神话典籍必须先泛读（`skim`：语言技能检定，成功 +CMI，按书数据损失 SAN 并标记成长；不信者不损失 SAN 但仍涨克苏鲁神话/降低最大理智），才能精读（`full`：每次 +CMF 且所需时间翻倍，最多精读 12 次（超过 12 次或投影用时超过 200000 周会被直接拒绝，状态不变）；克苏鲁神话达到该书的「神话等级」后改为 +CMI）；`research` 查阅（1D4 小时 + 1D100 ≤ 神话等级 得线索）。神秘学书（如《金枝》《光明篇》）只能泛读：涨神秘学并做 SAN 检定。没有对应语言技能时传 `languageSkill` 指定，或 `auto:true` 让 KP 判定。同名多版本需传编号（如 `book:"book-003"`）。
- **不信者/相信者**（RB150）：`coc_magic { action:"believe", believer:true|false }`。成为相信者立刻损失等同于当前克苏鲁神话的 SAN；不信者可以读书、学法术，但不能施放法术。
- **学习法术**（9.2）：`learn` 的来源：`book`（须已泛读该魔法书且书中建议法术/记载包含此法术，传 `source:"book", book`；`fromBook` 可强制指定来源典籍并跳过建议列表校验，`force:true` 进一步跳过已泛读检查）、`teacher`（一对一，通常 1D8 天）或 `entity`。分类总条目（无具体法术的「请神术」「束缚术」等）不能学习；典籍交叉引用（如《死灵之书》记载《阿齐夫》中的法术）会自动解析，同名多版本需传编号。学习结束时做困难 INT 检定，失败可孤注一掷（`push:true`，`pushSanLoss` 由 KP 裁定额外 SAN 损失）。`relearn` 让首次施放失败后的下一次施放回到「首次施放」。
- **施放**（9.2）：首次施放做困难 POW 检定，无论成败都支付消耗；失败后下一次必须 `push:true` 孤注一掷（或 `relearn`，或 `interrupted:true` 表示被打断）。孤注一掷失败：法术仍然生效，额外支付本次消耗的 1D6 倍（骰子消耗按颗数×倍率重掷），并承受 1D8 副作用（神祇/送神/召唤/消耗 POW 的法术用强力表，其余用较弱表），此后视为已掌握。首次施放成功或孤注一掷后即掌握，以后施放免检定。消耗含可变数值（「可变的魔法值」等）时由 KP 传 `mpCost`/`sanCost`/`powCost`；按份数/人数生效的法术传 `units`；有多个条件消耗变体的法术传 `costVariant`（如「活的血肉」或完整字段键「消耗（活的血肉）」，也可用 `costCondition`）。施放失败后的追加尝试或孤注一掷失败额外支付都自动处理。 施法用时从法术数据「施法用时」解析并自动推进时钟（即时=0、N 轮=N×10 秒、N 小时/天/周等；骰子/可变用时由 KP 裁定后用 `coc_time advance` 结算，或在 `cast` 传 `timeMinutes`）。
- **魔法值**：最大魔法值 = POW/5（向下取整）；`recover` 每小时回复 `1 + floor(POW/100)` 点（上限 POW/5，`hours`）；不足的魔法值按 1:1 从耐久值扣除；POW 消耗直接降低 POW 与最大魔法值。
- **POW 成长**：施法对抗胜出（`cast` 传 `powWon:true` 记录机会）或任何幸运检定掷出 01 时，可用 `powGrowth` 做 1D100 > POW 或 >95 → POW +1D10（`lucky:true` 表示使用幸运 01 机会）。
- **自发用法**（9.4 可选）：`spontaneous`，需 KP 决定 `mpCost`/`sanCost`（参考相似法术）；可传 `targetPOW` 做克苏鲁神话对抗目标 POW 的检定，或孤注一掷（`push:true`）失败承受 1D6 倍额外消耗与 1D8 副作用。
- 离线测试：`node scripts/magic-test.mjs`；第三批规则修复补充 `node scripts/batch3-magic-test.mjs`。

## 游戏时钟（时间流逝）

新增工具 `coc_time` 记录与推进战役的游戏内时间（保存在战役存档 `campaigns/<slug>.json` 的 `time` 字段），让「时间」成为跑团里真实存在的资源与压力：

- **开局设定**：`coc_time { action:"set", campaign, at:"1925-09-12 19:30", start:true }`（可传 `reason`）。之后 `coc_time { action:"status" }` 可看当前游戏时间、已流逝时长与最近记录。
- **主动推进**：KP 在玩家进行耗时行动（搜查、阅读、等待、旅行、休息、疗伤、施法准备等）时调用 `coc_time { action:"advance", minutes/hours/days/weeks/months/years: N, reason:"..." }`；时间不可倒退（调整用 `set`）。`note` 可在当前时间记一条说明。
- **自动推进**（仅当该战役已设置时钟）：
  - `coc_combat { action:"next" }`：每推进 1 轮 = 10 秒；
  - `coc_madness { action:"advance" }`：即时疯狂按轮（每轮 10 分钟）、总结疯狂/临时性疯狂按小时同步推进；
  - `coc_magic`：`read mode:"full"` 按「神话学时 × 2^已精读次数」推进周数、`read mode:"research"` 推进 1D4 小时、`cast` 按「施法用时」推进可确定的用时（骰子/可变时提示 KP 裁定；可传 `timeMinutes`）、`recover` 按 `hours` 推进；
  - `coc_heal`：`medicine` +1 小时、`daily` +1 天、`recovery` +7 天、`dyingCheck` 稳定 +1 小时 / 未稳定 +10 秒、`firstAid` 不自动推进（须在伤后 1 小时内）。
- **与状态机联动**：设置时钟后，临时性疯狂到期、每日理智损失累计、习惯恐惧幕间结算等倒计时都以游戏时间为准；`coc_log` 的场景/事件/线索时间戳使用游戏时间；`coc_magic` 读书/学习时间戳也记录游戏时间。
- 离线测试：`node scripts/time-test.mjs`（纯时间函数、set/advance/note、各工具自动推进、疯狂/魔法倒计时、持久化）。

## 角色创建（规则书第三章）

建卡状态在游戏期间写入当前会话工作区 `.coc7e/sessions/<会话ID>/sheets/`（无会话工作区时为 `sheets/`；与手动 `coc_sheet` 修改共用，一局结束由 `coc_save_sheet` 归档到 `characters/`）。核心约定：

- **属性**：STR/CON/DEX/APP/POW 为 3D6×5，SIZ/INT/EDU 为 (2D6+6)×5，幸运 3D6×5；`coc_chargen { action:"roll" }` 默认随机（`method:"standard"`），也支持购点（`method:"pointbuy"`，8 项合计 460、每项 15–90、INT/SIZ≥40，可 `allowLow:true` 放宽）或手动（`method:"manual"` + `attributes`，应用年龄调整）。
- **年龄调整**：15–19 岁 STR+SIZ 合减 5、EDU−5、幸运掷两次取高；40–49 岁 EDU 增强检定 ×2、STR/CON/DEX 合减 5、APP−5、MOV−1；50–59 岁 EDU×3、合减 10、APP−10、MOV−2；60–69 岁 EDU×4、合减 20、APP−15、MOV−3；70–79 岁 EDU×4、合减 40、APP−20、MOV−4；80–89 岁 EDU×4、合减 80、APP−25、MOV−5（`ageAlloc` 可指定扣减分配，默认按顺位自动扣减）。教育增强：每次骰 1D100，> EDU 则 EDU+1D10（上限 99）。
- **衍生值**：HP=floor((CON+SIZ)/10)、MP=floor(POW/5)、SAN=min(99,POW)（上限 99）、MOV 7/8/9（按 DEX、STR 与 SIZ 比较及各年龄扣减）、DB/体格按 STR+SIZ 表。
- **技能点**：`coc_chargen { action:"budget" }` 列出职业公式方案（多公式职业可选 `pointOption`）、兴趣点 INT×2、信用评级范围与本职技能；`build` 时 `occupational`/`interest` 传 `{技能名:点数}`，信用评级占本职技能点（须在职业范围内，`relaxCreditRange:true` 可放宽下限），克苏鲁神话不可分配，兴趣点不可用于信用评级，未用完点数作废。
- **表Ⅱ资产**：`action:"assets"`（或 `build` 自动写入 `sheet.assets`）按信用评级与时代（`era:"1920s"` 默认 / `modern`）返回现金、其他资产、消费水平各 6 档。
- **技能名写法**：职业与技能表里的专攻须写具体专攻（如「艺术与手艺（摄影）」「科学（物理学）」「格斗（斗殴）」「射击（步枪）」，并支持未单列的常见专攻如设计图纸/农事/乐器/文学）；可用常见别名（易容→乔装、会计学→会计）；占位写法（任一/自选/任选一项等）必须替换为具体技能，否则报错并列出可选专攻。
- **背景**：`build` 可传 `background` 对象（形象描述、思想/信念、重要之人、意义非凡之地、宝贵之物、特质、关键连接）或 `backgroundText`；关键连接同时写入 `sheet.madness.keyConnection`。
- 离线测试：`node scripts/chargen-test.mjs`；第三批规则修复补充 `node scripts/batch3-chargen-test.mjs`。

## 追逐（规则书第七章）

追逐状态在游戏期间保存于当前会话工作区的 `.coc7e/sessions/<会话ID>/chases/<战役>.json`（无会话工作区时为 `chases/<战役>.json`；同一战役同时只有一场追逐）。核心约定：

- **速度检定**：`start`/`addParticipant` 自动做速度检定（角色用 CON，载具用 `drivingSkill` 默认「驾驶」）；极难成功 +1、成功 +0、失败 −1 MOV；也可传 `speedResult`/`speedRoll`/`speedAdjust` 或 `skipSpeed:true` 手算。逃离者 MOV 全部严格高于追逐者时直接逃脱（返回 `escaped:true`，不写追逐文件；`force:true` 可强制进入）。
- **地点轨与 AP**：逃离者默认位于 `startGap` 个地点之后（`startGap` 默认 2，可缩为 1 不可更长），追逐者从地点 1 出发；每轮 AP=1+(MOV−全场最低 MOV)；按 DEX 降序行动，同值用 DEX 对抗（`order` 与 `opposed` 记录）。
- **行动**：`move` 1 AP 移动 1 地点；有险境时须检定（`skill` 或 `target`），可 `cautious:1–2` 每点 +1 AP 换 1 奖励骰（最多 2）；失败按 `apLoss`（默认 1D3）失去 AP（可记欠账），载具按难度自动结算表Ⅵ事故（普通→轻微、困难→中度、极难→严重；`accident` 可覆盖），角色按 `damage` 表达式受伤。`passObstacle` 仅角色（1 AP 技能检定）；`breakObstacle` 载具冲撞每点体格 1D10，摧毁则反冲一半耐久（每 10 伤害降 1 体格），未摧毁则失事并中度事故，角色默认用力量检定（可传 `damage`）。
- **障碍/险境**：`addHazard`/`addObstacle` 的 `gap` 为目的地地点序号（地点 1→地点 2 是 gap 2），重复需 `replace:true`；`addLocation` 追加地点；障碍耐久参考门 5–15、9 寸砖墙 25、大树 50、混凝土桥墩 100。
- **事故与恢复**：表Ⅵ为轻微 1D3−1、中度 1D6、严重 1D10、场面混乱 2D10、道路惨案 5D10；乘客先按乘客护甲（`armor` 字段，默认载具装甲）减免后再承受剩余 HP 伤害并失 1D3 AP；`accident` 可单独裁定，`penalize` 裁定额外丢失 AP。
- **成长标记**：追逐中的速度检定、险境检定、越障/破障与初速检定成功会给角色卡参战者（或载具驾驶员）按成长规则加技能成长标记并写回角色卡（属性检定、净奖励骰、不可成长技能与 NPC 不标记）。
- **时间**：轮末（`next` 结束一轮）自动推进 10 秒游戏时钟（`coc_time` 未设定时跳过）。离线测试：`node scripts/chase-test.mjs`；第三批规则修复补充 `node scripts/batch3-chase-test.mjs`。

## 连续性层（状态卡自动注入）

上下文变长后，模型会把「提议」误记成「已答应」、把 NPC 的猜测当成事实、或忘掉未解决事项/在场 NPC。本插件为此提供结构化的**连续性记录**与**自动注入的状态卡**：

- **数据**：保存在战役存档 `campaign.continuity` 中——`revision`、`present`（在场调查员/同行者）、`issues`（未解决事项）、`npcs`（`attitude`/`facts`/`claims`/`notes`）、`agreements`（`id`、`parties`、`terms`、`status`、`evidenceKind`、`evidence`、`source`、`createdAt`、`updatedAt`、`history`）。任何会改变状态卡内容的修改都会递增 `revision`。
- **协议状态机**：`proposed`（未答复提议）→ `accepted` / `rejected`；`accepted` → `fulfilled` / `unfulfilled` / `broken`。`accepted` 需要证据；若 `parties` 涉及调查员/玩家（或当前角色名），必须 `evidenceKind:"player"` 且 `evidence` 是玩家答应时的原话引用，「没反对/默认/失联/KP 自述」一律拒绝。
- **状态卡**：`lib/continuity.js` 的 `statusCard(camp)` 确定性渲染，≤1000 字符（约 300–500 token），包含 rev 头、战役/幕/场景、在场名单、已确认协议编号（无则写「无」）、未答复提议编号、已接受协议摘要、NPC 态度与已确认事实、未解决事项，以及固定规则句「与记忆/摘要冲突时以本卡为准」「NPC 未确认的说法不是事实」「完整信息用 coc_brief」。
- **自动注入**：`lib/preset-continuity.js` 通过 DSH 的 `systemPrompt.context` 注册动态上下文段（`name: coc7e:continuity`、`order: 130`、`required: true`、`interpolate: false`），只挂在「守秘人」预设（`scripts/install.mjs` 生成的 `cordis.patch.yml` 中 `preset-coc7e-keeper` 的 `coc7e-continuity` 行）。每轮组上下文时按会话读取工作区 `.coc7e/session-campaigns.json` 找到战役名，渲染状态卡；状态改变 → revision 变 → 文本变 → DSH 以新的 runtime-context 快照替换旧快照（最新快照受 bili 的 durable 保护，不占摘要预算）。没有连续性记录或没有会话时返回空，不注入。
- **会话绑定**：`lib/core.js` 的 AsyncLocalStorage 现在保存 `{cwd, sessionId}`；`registerTools` 把 `exec.agent.session.id` 传入；`saveCampaign` / `coc_log get` / `coc_brief` 会把「会话 → 战役」写进 `<工作区>/.coc7e/session-campaigns.json`。
- **提示词**：`prompts/keeper.md` 增「连续性硬规则」与工具速查三行，要求在换场景、时间跳跃、上下文变长或可能被压缩前先 `coc_brief` 核对，并明确未答复提议不是事实。
- 离线测试：`node scripts/continuity-test.mjs`（协议状态机与证据校验、NPC facts/claims、在场/事项、状态卡长度与确定性、场景检查点、会话绑定、`preset-continuity` 动态上下文注册与渲染）。

## 地图扫描与拓扑（PDF 模组）

PDF 模组里的地图（区域道路图、建筑平面图、场地示意图等）通常是内嵌图片，文字层里没有地点与通路。本插件在 PDF 模组导入（或重新切分）后自动启动**独立的 AI 地图扫描会话**：

- **提取候选图片**（`lib/maps.js`）：用内置 unpdf 的 `inspectPages`/`extractImages` 扫描 PDF 内嵌图片；过滤掉整页底图（覆盖率 >82%）、装饰小图（<180×140 px）、窄长条（长宽比不在 0.25–4）等，按内容去重（sha1），默认最多 24 张候选（`maxImages`，可用 API `pageFrom`/`pageTo` 限定页码范围）；候选图存 `<模组>/maps/images/p<页>-<sha1前8位>.png`。
- **视觉识图**（`lib/mapper.js`）：用当前默认模型开一个只给 `map_save`/`map_skip` 两个工具的独立会话（sessionId `coc7e-map-v1-<uuid>`，标题「地图扫描 · 模组名」），**每次只发一张候选图**（经 DSH `attachments.saveImages` 存入附件库后作为 user 消息的 ImageBlock），让视觉模型判断是不是地图（提示词明确禁止调用 `cua_run_code` 等额外工具、只凭视觉作答）：非地图调用 `map_skip`；是地图则调用 `map_save` 提交地点节点（`name`、编号 `number`、图例说明 `description`）和通路边（`from`/`to`/`direction`：`both` 双向、`forward`/`reverse` 单向），同一张图可含多张地图。模型需支持图片输入；启动前会查 `llm.resolveModelInfo().inputModalities`，不支持时返回 `unsupported` 并提示切换支持识图的模型（如 DeepSeek V4.1 Flash）。识别失败的候选图记入 `skipped`（模型未给出结论），连续 3 张失败即中止。
- **拓扑数据**：存 `<模组>/maps/maps.json`（`{moduleId,moduleTitle,updatedAt,model,maps,candidates,skipped,lastScan}`）。每张地图：`{id:"map-p<页>-<序号>", title, kind:"region"|"floorplan"|"site"|"other", directed, legend, notes, page, image, nodes:[{id,name,number,description,notes}], edges:[{from,to,label,notes,direction}]}`。`edges` 默认是双向的**无向图**；只要有一条边是 `forward`/`reverse`，`directed:true` 表示该图含**有向**（单向/不可返回）通路。`neighbors`/`route` 查询会严格按方向：单向边只能沿箭头走，最短路用 BFS。
- **查询**：KP 用 `coc_map { action: "list" | "get" | "neighbors" | "route", module?, map?, node?, from?, to? }`；`coc_module { action: "outline", id }` 会显示「尚未扫描地图 / 地图扫描中 / 地图扫描完成：识别出 N 张地图 / 地图扫描失败」；侧边栏模组卡片会显示扫描状态并提供「扫描地图 / 重扫地图 / 地图」按钮，PDF 导入后会自动轮询刷新状态。扫描进行中时 `modules.scanMaps` 返回 `already:true`；DSH 重启导致中断的扫描会在启动时标为失败并可重试。
- 当前限制：地图识别依赖视觉模型能力，识图失败的图片记入 skipped；区域图会把编号点落到其所在/紧邻的底图公路上，沿道路按路线顺序串成完整路线图（途经城镇可直接连边或作途经节点，按道路走向推断的连接会在 notes/label 注明；完全无路可循才不连边），平面图只把房间/区域/路口/大型载具等作为节点（人物与门窗字母写进所在房间说明，不单独建节点）；具体距离/路况仍由 KP 依模组文字裁定；纯文本模组不参与地图扫描。

## 设置页

侧边栏 → **+** → 「克苏鲁跑团」：

- **模组**：上传 PDF（推荐，自动按页提取文字并保留原 PDF）、文本文件或粘贴导入；导入后自动开启独立 AI 精读会话按内容分卷并写索引，精读完成后自动进入独立的 **AI 审查** 子阶段逐卷对照原文修订并生成审查报告（列表会显示「AI 精读中… / AI 审查中…」并自动刷新），也可手动点「AI 精读 / AI 审查 / 审查报告 / 固定切分 / 索引」；查看分幕/页码、导出、删除；
- **规则书**：按分类导入/导出/删除 markdown 文本；
- **角色卡**：查看当前调查员、保存到本地存档、载入/导出/删除、导入 JSON 卡。

HTTP API 走 `POST /coc7e/api`（同源、仅本机），实现见 `lib/index.js`。

## 开发

```
lib/core.js    数据层（骰子/判定/角色卡/模组/规则书/战役；会话级暂存路径与绑定、深合并校验）
lib/attributes.js 属性名中英文别名与标签（coc_check/coc_opposed/coc_chargen 共用）
lib/index.js   插件入口：工具 + /coc7e/api
lib/pdf.js     PDF 导入（内置 unpdf/pdf.js，无需联网安装）
lib/reader.js  AI 精读：为模组开启独立会话（agents.create，不挂 preset，只给 reader_* 工具），读全文后按内容分卷写 index.md；等待带超时/取消/运行锁，删除模组时先取消且不复活
lib/reviewer.js AI 审查（spec）：精读完成后自动开启独立会话（agents.create，只给 reviewer_* 工具）逐卷对照原文核查修订并写 review/report.md；重试保留已审卷与备份，不删 review/
lib/lore.js    规则书知识库加载与检索（data/lore/*.json）
lib/tables.js  规则数据表加载与查询（技能/职业/武器/装备，data/tables/*.json）
lib/combat.js  第六章战斗引擎（DB/体格、伤害表达式、射程难度、先攻、攻击/战技/治疗、濒死与恢复、战斗状态文件）
lib/madness.js 第八章理智与疯狂引擎（表Ⅶ–Ⅹ、发作/潜伏、每日阈值、习惯恐惧、神话副作用、治疗/心理治疗/自救、现实认知检定）
lib/magic.js 第九章魔法引擎（典籍泛读/精读/查阅、学习与重新学习法术、施放/孤注一掷/反噬、书本与教学、POW 成长、魔法值回复、9.4 自发用法）
lib/time.js   战役游戏时钟（解析/格式化/推进/自动推进/状态，campaign.time 持久化）
lib/continuity.js 战役连续性层（连续性记录、协议状态机与证据校验、NPC 状态、确定性状态卡、简报）
lib/preset-entry.js 守秘人模式内部挂载的插件半（注册 coc_* 工具，供 preset 行引用；写 preset-boot.log/preset-status.json）
lib/preset-continuity.js 守秘人预设专用动态上下文：每轮把当前战役连续性状态卡注册为 systemPrompt.context 段（coc7e:continuity）
lib/chargen.js 第三章角色创建引擎（属性掷骰/年龄调整/教育增强/衍生值/技能点预算/表Ⅱ资产/建卡）
lib/chase.js  第七章追逐引擎（速度检定、地点轨、AP 与行动顺序、险境、障碍、载具冲撞、表Ⅵ事故）
lib/maps.js   地图拓扑数据层（PDF 候选图片提取与去重、地图标准化、双向/单向通路与 BFS 寻路、格式化与模块选择）
lib/mapper.js 独立 AI 地图扫描会话（候选图经 attachments.saveImages 入附件库，逐张识图，map_save/map_skip 工具，结果写 maps/maps.json）
lib/playtest.js 自动对跑测试辅助（KP 与玩家双 AI 会话；KP 挂守秘人预设，玩家会话不挂预设、只通过 tools.restrict 放行宿主级 billion-context 的 compress 工具，其余工具全部隐藏，玩家上下文压缩由该插件负责；transcript.md 记录思考过程、工具参数与结果、正文与 Token 用量）
工作区暂存：每个会话经 AsyncLocalStorage 绑定 `<工作区>/.coc7e/sessions/<会话ID>/`（路径来自工具执行上下文的工作目录；无会话ID时退回旧版 `.coc7e/`）；`coc_save_sheet` 将本局角色卡与战役记录归档到 profile-data；检定记录也按「工作区+会话」隔离
lib/client.js  浏览器端 bundle：在 dsh-better-sidebar 注册「克苏鲁跑团」tab
icon.svg       插件列表图标（36×36 原创 SVG：青绿章鱼头 + 淡金眼）
locale/*.json  插件管理器显示名称与描述（zh / en）
prompts/keeper.md  KP 模式提示词
prompts/spec.md    剧情模式（spec）提示词（模组审查编辑）
modules/lighthouse 自带模组《雨夜灯塔》
data/lore/*.json  内置规则书知识库（第 11–14 章，260 条）
data/tables/*.json 内置规则数据表（技能 87 / 职业 28 / 武器 104 / 装备 563 + 黑市 9 / 疯狂表 220 / 载具 27 + 事故 5）
AI 精读/审查/对跑会话的事件读取使用 DSH 0.3.0-rc.4 的异步 `session.readEvents()`（旧同步 `eventAt/snapshotEvents` 已弃用）。
导入 PDF/文本时默认开启独立 AI 精读会话（sessionId 形如 `coc7e-read-v1-<uuid>`，出现在「最近会话」里，标题「模组精读 · 标题」）通读全文、按内容逻辑分卷写详细整理，并生成 index.md 目录索引；精读成功完成后自动开启独立 AI 审查会话（sessionId 形如 `coc7e-review-v1-<uuid>`，标题「模组审查 · 标题」），逐卷对照原文修订并生成 `review/report.md`；AI 精读不可用/失败时自动回退为固定切分（PDF 每 25 页、文本每 12000 字）。
scripts/test-harness.mjs 共享测试脚手架（临时 DSH_HOME、假 ctx、假 API、骰值队列、断言器）
scripts/test-all.mjs 测试总入口（npm test：隔离临时 DSH_HOME 逐个运行 scripts/*-test.mjs；可选 COC7E_TEST_PDF）
scripts/check.mjs 静态/一致性检查（npm run check：语法、README 工具表覆盖、补丁同步、数据文件）
scripts/install.mjs 安装/卸载/生成补丁块脚本（node scripts/install.mjs；--write-patch、--check-patch、--uninstall）
scripts/api-test.mjs HTTP API 与内置服务自测（node scripts/api-test.mjs [PDF 路径]）
scripts/smoke-test.mjs 冒烟测试（node scripts/smoke-test.mjs [PDF 路径]）
scripts/lore-test.mjs 知识库检索工具离线测试（node scripts/lore-test.mjs）
scripts/ai-test.mjs  假 agents 服务下的 AI 精读流程自测（node scripts/ai-test.mjs）
scripts/review-test.mjs 假 agents 服务下的 AI 审查流程自测（node scripts/review-test.mjs）
scripts/tables-test.mjs 规则数据表与 4 个查询工具的离线测试（node scripts/tables-test.mjs）
scripts/combat-test.mjs 第六章战斗系统离线测试（node scripts/combat-test.mjs）
scripts/madness-test.mjs 第八章理智与疯狂离线测试（node scripts/madness-test.mjs）
scripts/magic-test.mjs 第九章魔法离线测试（node scripts/magic-test.mjs）
scripts/time-test.mjs 游戏时钟与自动时间推进离线测试（node scripts/time-test.mjs）
scripts/chargen-test.mjs 第三章角色创建离线测试（node scripts/chargen-test.mjs）
scripts/chase-test.mjs 第七章追逐离线测试（node scripts/chase-test.mjs）
scripts/staging-test.mjs 工作区暂存与一局结束归档离线测试（node scripts/staging-test.mjs）
scripts/playtest-test.mjs 自动对跑辅助离线测试（假 agents 服务、完整记录与玩家提示词断言；node scripts/playtest-test.mjs）
scripts/continuity-test.mjs 连续性层离线测试（协议状态机/证据校验/NPC/状态卡/检查点/自动注入提供者；node scripts/continuity-test.mjs）
scripts/maps-test.mjs 地图拓扑与地图扫描离线测试（候选过滤、normalizeMap、单向/双向 neighbors 与 route、格式化、startMapScan 守卫与假 agents 完整识图流程；node scripts/maps-test.mjs）
scripts/audit-fixes-test.mjs 审计报告第一批修复的回归测试（slug/deleteModule/mergeSheet、净奖惩骰抵消、伤害状态词、战斗/追逐轮末时钟、追逐伤害写回角色卡、魔法实际支付与反噬强制 SAN、审查重试保留记录；node scripts/audit-fixes-test.mjs）
scripts/attrs-test.mjs 属性中英文别名与建卡覆盖语义离线测试（node scripts/attrs-test.mjs）
scripts/continuity-evidence-test.mjs 连续性玩家证据强制/称谓识别回归测试（node scripts/continuity-evidence-test.mjs）
scripts/ai-lifecycle-test.mjs AI 精读/审查/地图/对跑的超时、取消、锁释放、防复活与启动迁移测试（node scripts/ai-lifecycle-test.mjs）
scripts/session-isolation-test.mjs 会话级暂存与战役绑定/检定记录隔离/存档改名回归测试（node scripts/session-isolation-test.mjs）
scripts/batch3-magic-test.mjs 第三批魔法规则修复回归测试（分类总条目、别名候选、交叉引用典籍、血肉熔解术变体、精读上限、fromBook/force；node scripts/batch3-magic-test.mjs）
scripts/batch3-madness-clock-test.mjs 第三批疯狂与时钟联动回归测试（node scripts/batch3-madness-clock-test.mjs）
scripts/batch3-chase-test.mjs 第三批追逐规则修复回归测试（成长标记、乘客护甲；node scripts/batch3-chase-test.mjs）
scripts/batch3-chargen-test.mjs 第三批建卡职业专攻修复回归测试（node scripts/batch3-chargen-test.mjs）
scripts/batch3-combat-test.mjs 第三批战斗规则修复回归测试（全自动有符号修正/贯穿/压制、先攻一次性效果、死亡 NPC 移出先攻、昏迷/眩晕禁行动、急救 1 小时时限与新伤重置、战斗成功成长标记；node scripts/batch3-combat-test.mjs）
sheets/*.json  4 张预生成调查员
vendor/unpdf   PDF 解析库（MIT/Apache-2.0，随包分发）
```

手工卸载：在 插件 面板里禁用/移除 `dsh-coc7e`，或从 profile 的 `package.json` 删除 `dsh-coc7e` 依赖后重启 DSH。
