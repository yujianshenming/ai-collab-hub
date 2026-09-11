---
version: alpha
name: Personal Workbench
description: 任务驱动的个人桌面工作台（Electron，原生 JS + CSS），默认樱花主题，四主题可切换。
colors:
  bg-app: "#fdf1f5"
  bg-surface: "#fff9fb"
  bg-sunken: "#f9e4ec"
  border: "#f0d2de"
  border-strong: "#e2b6c8"
  text-1: "#4d3242"
  text-2: "#7c5a6c"
  text-3: "#a38093"
  primary: "#e0709b"
  primary-strong: "#c8527f"
  primary-light: "#fce2ec"
  primary-border: "#f0b9cf"
  cta: "#9b86e0"
  cta-strong: "#7f68cc"
  cta-light: "#eee8fb"
  warn: "#a5711f"
  warn-bg: "#fdf2df"
  warn-border: "#eccf95"
  ok: "#4d9b78"
  ok-bg: "#e0f1e8"
  danger: "#d15a6e"
  danger-bg: "#fbe9ec"
  info: "#6a8fd8"
  info-bg: "#e9effc"
typography:
  sans:
    fontFamily: "Segoe UI"
  mono:
    fontFamily: Consolas
---

# Personal Workbench

## Overview

任务驱动的个人桌面工作台：任务流水线（准备 → 本地测试 → 评估上传 → 捕获报告 → Hermes 诊断）是贯穿全应用的主线，UI 让用户随时知道"现在在第几步"。原生 JS + CSS 实现，不引入前端框架。默认主题为樱花粉（sakura），另有 sky / morning / night 三个可切换主题；全部组件通过 `:root` 语义令牌与 `body[data-theme]` 覆盖层取色。

## Colors

- 颜色按语义角色取用，不按色相取用：`--cta` 角色只表达"正在进行 / 需要行动"（执行按钮、当前步骤、运行中徽章、脉冲点、任务芯片）；`--primary` 角色表达"品牌 / 已完成步骤 / 确认类主按钮"。两个角色不得混用。
- 状态徽章固定映射：待处理灰、进行中 `--cta`（带边框）、已暂停 `--warn`、已完成 `--ok`、评估中 `--info`。
- 组件一律通过 `var()` 消费语义令牌；旧组件用兼容别名（`--accent-color` → `--primary` 等），新代码直接用新令牌。

## Themes

主题通过 `body[data-theme]` 整组覆盖语义令牌；`color-scheme` 随主题声明（night 为 dark，其余 light）。默认主题 sakura 的值已收录于 frontmatter；其余主题与基础回退值如下：

| Token | base (:root) | sky | morning | night |
| --- | --- | --- | --- | --- |
| bg-app | #f4f7f9 | #f4f8fd | #f4f1e9 | #0b1019 |
| bg-surface | #ffffff | #ffffff | #fffdf7 | #111927 |
| bg-sunken | #eef2f5 | #eaf4ff | #ebe7dc | #172234 |
| border | #e2e8ee | #d9e4f1 | #d8ddd6 | #2a3850 |
| border-strong | #cbd6e0 | #c3d2e5 | #bcc7c1 | #40536e |
| text-1 | #16242f | #2f3650 | #24312e | #e9f2ff |
| text-2 | #4d6173 | #5f6b83 | #52635d | #bac8dc |
| text-3 | #8aa0b2 | #66728a | #71807b | #8292aa |
| primary | #0d9488 | #668ce8 | #2f887a | #54d8e8 |
| primary-strong | #0f766e | #4f72c8 | #246c61 | #79e5f1 |
| primary-light | #f0fdfa | #edf3ff | #dcece5 | #142533 |
| primary-border | #99f6e4 | #cbdcff | #a8cfc1 | #2c5f71 |
| cta | #f97316 | #ed8c83 | #e87545 | #ff9b62 |
| cta-strong | #ea580c | #c76159 | #ba5833 | #ffb589 |
| cta-light | #fff7ed | #fbe4e1 | #f9e4d8 | #39261f |
| warn | #b45309 | #a56b20 | #9a6d16 | #f2c96d |
| warn-bg | #fffbeb | #fff8e9 | #fff4cf | #332b1e |
| warn-border | #fde68a | #f0d398 | #e6c76d | #66572c |
| ok | #15803d | #39886c | #39845d | #63d5a1 |
| ok-bg | #f0fdf4 | #dff1ea | #e1f0e6 | #17352c |
| danger | #dc2626 | #cf5d63 | #bd5548 | #ff7d7d |
| danger-bg | #fef2f2 | #fff0f0 | #fbe7e2 | #3b2028 |
| info | #1d4ed8 | #597ed4 | #3b6f91 | #9f8cff |
| info-bg | #eff6ff | #edf3ff | #e5eff4 | #292440 |
| accent-gradient | linear-gradient(135deg, #0d9488, #0f766e) | linear-gradient(135deg, #7b9bec, #668ce8) | linear-gradient(135deg, #3d9a8a, #2f887a) | linear-gradient(135deg, #54d8e8, #739de9) |
| shadow-sm | 0 1px 2px rgba(22,36,47,.06) | 0 1px 2px rgba(72,93,129,.06) | 0 1px 2px rgba(36,49,46,.08) | 0 1px 2px rgba(0,0,0,.28) |
| shadow-md | 0 8px 24px rgba(22,36,47,.09) | 0 12px 34px rgba(72,93,129,.09) | 4px 4px 0 rgba(36,49,46,.12) | 0 12px 32px rgba(0,0,0,.34) |
| shadow-lg | 0 20px 50px rgba(22,36,47,.16) | 0 22px 54px rgba(72,93,129,.16) | 8px 8px 0 rgba(36,49,46,.16) | 0 24px 58px rgba(0,0,0,.48) |
| sidebar-width | 238px | 216px | 214px | 230px |
| task-rail-width | 296px | 318px | 304px | 318px |

sakura 主题对应值：accent-gradient `linear-gradient(135deg, #f491bc, #e0709b)`、shadow-sm `0 1px 2px rgba(160,80,115,.07)`、shadow-md `0 12px 34px rgba(160,80,115,.1)`、shadow-lg `0 22px 54px rgba(160,80,115,.17)`、sidebar-width `216px`、task-rail-width `318px`。

## Typography

- 界面文本使用系统栈：`"Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif`。
- 文件名、路径等等宽场景使用 `Consolas, monospace`。
- 统计数字、进度计数使用 `font-variant-numeric: tabular-nums`，避免数字变动时抖动。

## Elevation & Depth

阴影仅取三档令牌 `--shadow-sm / --shadow-md / --shadow-lg`（各主题成组覆盖，morning 主题为硬边偏移风格）；不要在组件里手写新的阴影值。

## Shapes

圆角三级体系（来源：UI 重构规格书 §5）：卡片 13–16px、按钮 8–10px、徽章胶囊 999px。

## Components

- 图标一律内联 SVG（Lucide 风格，24 viewBox，stroke 2），装饰性 SVG 必须带 `aria-hidden="true"`；纯图标按钮必须带 `aria-label`。
- 弹窗一律使用原生 `<dialog>` 元素（自带焦点管理与 Escape 关闭），操作按钮区吸底（sticky）。
- 任务卡主操作只保留一个按钮：待处理 →「执行」（cta 角色）；已暂停 →「继续」（primary 角色）；已完成 →「打开产物文件夹」。次级操作收进「⋯」菜单。
- 流水线步骤渲染统一派生自 `PIPELINE_STEPS` 常量，禁止在组件里硬编码步骤名。

## Do's and Don'ts

- Don't：使用 emoji 或字符（`×`、`←`、`🆔` 等）做图标。
- Don't：橙色（cta 角色）与 teal/品牌色（primary 角色）语义混用。
- Don't：hover 使用 scale 引起布局抖动；交互过渡用颜色/阴影，时长 150–250ms。
- Don't：新增无限循环动画时遗漏 `prefers-reduced-motion: reduce` 豁免。
- Do：所有可点元素 `cursor: pointer`。
- Do：新增主题时整组覆盖全部语义令牌，并声明 `color-scheme`。
