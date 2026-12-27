# 排班管家（自动排班系统）

面向排班负责人的电脑端网页排班管理软件：录入员工、自定义班次、配置人力需求与排班规则，由确定性的约束优化算法自动生成排班表，支持人工微调、冲突检查、统计分析以及 Excel 导入导出。核心排班不使用 AI。

当前版本：**v1.2.1**

在线访问（GitHub Pages，由独立的 `gh-pages` 分支发布）：https://ahhallucination.github.io/schedule-app/

## 快速开始

环境要求：Node.js 18 及以上。

```bash
npm install            # 安装依赖（首次或依赖变化后执行）
npm run dev            # 启动本地开发服务器，浏览器预览
npm run build          # 常规打包，产物在 dist/
npm run build:single   # 生成单文件离线版 排班管家.html（双击即可用）
node --import tsx scripts/test-v110.ts   # 运行 v1.1.0 排班引擎回归测试脚本
node --import tsx scripts/test-v120.ts   # 运行 v1.2.0 算法优化测试脚本（11 组场景）
```

`node_modules/`、`dist/`、`dist-single/`、`排班管家.html` 属于依赖或构建产物，已写入 `.gitignore`，不纳入 Git 版本管理；需要单文件版时执行 `npm run build:single` 重新生成即可。`.gitattributes` 统一文本文件为 LF 换行、图片按二进制处理，避免不同系统间产生无意义改动。

## 目录结构

```
.
├── docs/
│   ├── 需求.txt                      # 完整产品需求（MVP 与 v1.0.0 依据）
│   └── 迭代需求/
│       ├── v1.1.0-更新任务.txt        # v1.1.0 迭代需求
│       └── v1.2.0-更新任务.txt        # v1.2.0 算法优化需求
├── scripts/
│   ├── inline-single.mjs             # 将构建产物内联为单文件 HTML
│   ├── test-v110.ts                  # v1.1.0 引擎测试（12 个场景）
│   └── test-v120.ts                  # v1.2.0 算法优化测试（11 组场景）
├── src/
│   ├── engine/                       # 排班算法（与 UI 解耦）
│   ├── pages/                        # 各功能页面
│   ├── components/                   # 通用 UI 组件
│   ├── excel.ts                      # Excel 导入导出
│   ├── storage.ts                    # 本地持久化与数据兼容
│   └── types.ts / store.tsx / utils.ts
├── index.html
├── package.json
└── vite.config.ts
```

## 版本历史

原来用 `MVP/`、`v1.0.0/`、`v1.1.0/` 三个独立文件夹保存版本，现已合并为同一个 Git 仓库：每个旧版本对应一次提交和一个标签，工作目录始终是最新版本。

| 标签 | 阶段 | 主要内容 |
| --- | --- | --- |
| `mvp` | MVP 初始版 | 完成排班管理基础功能：员工、班次、人力需求、规则、排班算法、人工调整、统计、Excel 导入导出、本地保存 |
| `v1.0.0` | 正式版 | 新增关于页与开发者信息，完善界面与类型配置 |
| `v1.1.0` | 历史版本 | 人力需求升级为四种模式（固定人数 / 最低人数 / 人数范围 / 自动合理排班）；新增夜班集中排布策略（均衡分散 / 尽量连续 / 指定连续天数）；引擎、统计、导出与界面同步适配 |
| `v1.2.0` | 历史版本 | 优化排班算法：新增每日/每班次分布均衡、夜班后次日不直接转班、夜班按公平连续段排布（每人的夜班尽量连在一起）；新增员工休假方式偏好（连休优先/分散休息）；新建班次默认“不设置人力需求”；新增每日分布均衡度评分 |
| `v1.2.1` | 当前版本 | 界面与交互修复：员工管理支持不勾选直接设置全员目标出勤；班次管理卡片自适应宽度；切换页面返回排班结果不再重复计算；排班表每行右侧显示个人各班次及休息天数、每列底部显示当天各班人数与休息人数 |

常用查看命令：

```bash
git log --oneline --decorate --graph    # 查看提交历史与标签
git tag                                 # 查看所有版本标签
git show v1.1.0 --stat                  # 查看某个版本的改动
git switch --detach v1.0.0              # 临时切到旧版本查看（只读，建议看完切回）
git switch main                         # 回到最新版本
```

## 后续迭代流程

```bash
# 1. 修改代码后查看改动
git status
git diff

# 2. 提交一次改动
git add -A
git commit -m "feat: 说明本次改动"

# 3. 发布新版本时打标签
git tag -a v1.2.0 -m "v1.2.0 版本说明"
```

如果只想恢复某个旧版本的文件，可执行 `git checkout v1.1.0 -- 文件路径`；需要撤销尚未提交的修改可执行 `git restore 文件路径`。

## 迁移说明

- 原 `MVP/`、`v1.0.0/`、`v1.1.0/` 文件夹已删除，其源码内容完整保留在对应标签中，各自文件夹里的 `需求.txt`（三份内容一致）合并为 `docs/需求.txt`。
- 迁移前的手动版本已备份到：`~/Desktop/自动排班系统-手动版本备份-20261222.zip`，确认 Git 历史无误后可自行删除。
- 本仓库已关联远程 `origin`：https://github.com/Ahhallucination/schedule-app；提交身份已设为 GitHub 账号 `Ahhallucination` 的 noreply 邮箱，提交可正确归属到该账号。
